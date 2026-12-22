// Reading the gold sets and past audits, and reading and writing the owner's marks file.
// The calculations are in `ownerMarks.ts`; this file only touches the disk.
//
// The marks are a file in the repo (`evals/marks/owner-marks.jsonl`) and not a table in the app's
// database, because they are about the installation's grader and not about a learner: they sit
// beside the gold answers they judge, can be committed and reviewed like them, and are untouched
// by deleting, exporting or importing any profile (docs/DECISIONS.md, 19 Nov 2026).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { readGold } from './goldSet';
import type { GoldRow, GraderAudit, OwnerReportPart } from './graderAudit';
import {
  compareOwnerMarks, GOLD_SETS, goldSetFile, goldSetResultsFolder, markableRows, OWNER_MARKS_FILE, OwnerMarksError,
  ownerReportPart, parseOwnerMarks, serializeOwnerMarks,
  type GoldSetName, type MarkableRow, type OwnerMarksFile,
} from './ownerMarks';

export interface OwnerMarksPaths {
  /** `evals/gold`: the four gold sets. Only ever read. */
  goldDir: string;
  /** `evals/results`: past audits. Only ever read here. */
  resultsDir: string;
  /** The one file that is written. */
  marksFile: string;
}

/** `marksDir` moves the marks file only (the tests use it); the gold sets and audits are always read from `evalsDir`. */
export function ownerMarksPaths(evalsDir: string, marksDir?: string): OwnerMarksPaths {
  return { goldDir: join(evalsDir, 'gold'), resultsDir: join(evalsDir, 'results'), marksFile: join(marksDir ?? join(evalsDir, 'marks'), OWNER_MARKS_FILE) };
}

/**
 * Was this audit run on this gold file as it is now? A saved audit keeps no answer text, only a
 * hash of the whole gold file, and its judgments are joined to answers by id. If the file has
 * changed since, a judgment could be of an answer as it used to be, so the audit must not be used.
 * The hash was taken of the file as it was checked out, so both kinds of line ending are tried.
 */
export function auditIsOfGold(audit: Pick<GraderAudit, 'identity'>, goldText: string): boolean {
  const lf = goldText.replace(/\r\n/g, '\n');
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  return typeof audit.identity?.goldHash === 'string' && [goldText, lf, lf.replace(/\n/g, '\r\n')].some((text) => hash(text) === audit.identity.goldHash);
}

/**
 * The newest saved audit in a results folder that was run with the real engine. A mock audit is
 * never used. With `goldText`, only an audit of that gold file as it is now counts.
 */
export function latestRealAudit(dir: string, goldText?: string): GraderAudit | null {
  if (!existsSync(dir)) return null;
  for (const file of readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}T[\d-]+Z\.json$/.test(f)).sort().reverse()) {
    try {
      const audit = JSON.parse(readFileSync(join(dir, file), 'utf8')) as GraderAudit;
      if (audit.schemaVersion === 1 && audit.engine === 'claude_code' && Array.isArray(audit.items) && Array.isArray(audit.runs) && (goldText === undefined || auditIsOfGold(audit, goldText))) return audit;
    } catch { /* Not an audit result: pass over it. */ }
  }
  return null;
}

/**
 * Every gold answer with its set's last real audit joined on. Returns null when there is no gold
 * folder at all (a packaged copy of the app). A gold file that is there but cannot be read is an
 * error: marking against half the sets would give a lopsided sample without saying so.
 */
export function loadMarkableRows(paths: OwnerMarksPaths): MarkableRow[] | null {
  if (!GOLD_SETS.some((set) => existsSync(join(paths.goldDir, goldSetFile(set))))) return null;
  const sets: Partial<Record<GoldSetName, GoldRow[]>> = {};
  const audits: Partial<Record<GoldSetName, GraderAudit | null>> = {};
  for (const set of GOLD_SETS) {
    const file = join(paths.goldDir, goldSetFile(set));
    if (!existsSync(file)) throw new OwnerMarksError(`The gold set ${goldSetFile(set)} is missing from evals/gold.`);
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
      sets[set] = readGold(text);
    } catch { throw new OwnerMarksError(`The gold set ${goldSetFile(set)} could not be read. Run “pnpm test” to see what is wrong with it.`); }
    // An audit of the gold file as it used to be says nothing sure about the answers as they are now.
    audits[set] = latestRealAudit(join(paths.resultsDir, goldSetResultsFolder(set)), text);
  }
  const rows = markableRows(sets, audits);
  if (new Set(rows.map((r) => r.row.sid)).size !== rows.length) throw new OwnerMarksError('Two gold answers share an id, so a mark could not say which one it is for.');
  return rows;
}

/** Reads the marks file. No file is a file with no marks. A damaged file throws, and is left exactly as it is. */
export function readOwnerMarksFile(file: string): OwnerMarksFile {
  if (!existsSync(file)) return parseOwnerMarks('');
  let text: string;
  try { text = readFileSync(file, 'utf8'); }
  catch { throw new OwnerMarksError('The marks file could not be opened.'); }
  return parseOwnerMarks(text);
}

/**
 * The only way the marks file is written: read it, change it, write it back. A file that cannot be
 * read is never written over, because the read throws first. The new text goes to a file beside it
 * and is then renamed into place, so a crash half-way leaves the old file whole.
 * `change` may return null to leave the file alone.
 */
export function updateOwnerMarksFile(file: string, change: (marks: OwnerMarksFile) => OwnerMarksFile | null): OwnerMarksFile {
  const before = readOwnerMarksFile(file);
  const after = change(before);
  if (after === null || after === before) return before;
  const text = serializeOwnerMarks(after);
  // What is written must read back as what was meant, or it is not written at all.
  if (serializeOwnerMarks(parseOwnerMarks(text)) !== text) throw new OwnerMarksError('The marks could not be saved in a form that reads back correctly. Nothing was changed.');
  mkdirSync(dirname(file), { recursive: true });
  const draft = `${file}.writing`;
  try {
    writeFileSync(draft, text, 'utf8');
    renameSync(draft, file);
  } catch {
    rmSync(draft, { force: true });
    throw new OwnerMarksError('The marks file could not be written. Nothing was changed.');
  }
  return after;
}

/**
 * The owner's part of an audit report, read from the repo's own files. It never throws: a marks
 * file or gold set that cannot be read is said in the report instead of stopping it.
 */
export function ownerPartFor(paths: OwnerMarksPaths, audit: Pick<GraderAudit, 'engine' | 'items' | 'runs' | 'identity' | 'goldSet'> | null): OwnerReportPart {
  try {
    const rows = loadMarkableRows(paths);
    if (rows === null) return ownerReportPart(null, 'There is no evals/gold folder here to compare the marks with.');
    const marks = readOwnerMarksFile(paths.marksFile);
    // The audit's grades are used only if it graded the gold file as it is now. An audit saved before
    // the newer sets existed names no file: it is of the first set.
    const goldFile = join(paths.goldDir, basename(audit?.goldSet?.file ?? goldSetFile('assessor')));
    const auditOutOfDate = audit !== null && !(existsSync(goldFile) && auditIsOfGold(audit, readFileSync(goldFile, 'utf8')));
    return ownerReportPart(marks.marks.length ? compareOwnerMarks(marks, rows, audit, { auditOutOfDate }) : null);
  } catch (error) {
    return ownerReportPart(null, error instanceof OwnerMarksError ? error.message : 'The marks or the gold sets could not be read.');
  }
}
