import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GraderAudit } from './graderAudit';
import { currentSample, GOLD_SETS, goldSetFile, OwnerMarksError, parseOwnerMarks, withMark, withNewSample } from './ownerMarks';
import { auditIsOfGold, latestRealAudit, loadMarkableRows, ownerMarksPaths, ownerPartFor, readOwnerMarksFile, updateOwnerMarksFile } from './ownerMarksStore';

const REPO_EVALS = fileURLToPath(new URL('../../../../evals', import.meta.url));
const AT = '2026-11-19T10:00:00.000Z';
let dir: string;

/** A folder shaped like `evals/`, holding copies of the real gold sets and nothing else. */
function copyGold(to: string): void {
  mkdirSync(join(to, 'gold'), { recursive: true });
  for (const set of GOLD_SETS) copyFileSync(join(REPO_EVALS, 'gold', goldSetFile(set)), join(to, 'gold', goldSetFile(set)));
}
function saveAudit(folder: string, name: string, audit: Partial<GraderAudit>): void {
  mkdirSync(join(dir, 'results', folder), { recursive: true });
  writeFileSync(join(dir, 'results', folder, name), JSON.stringify({ schemaVersion: 1, items: [], runs: [], ...audit }));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pace-owner-marks-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('where the files are', () => {
  it('keeps the marks in evals/marks unless told otherwise, and never moves the gold sets', () => {
    expect(ownerMarksPaths(dir)).toEqual({ goldDir: join(dir, 'gold'), resultsDir: join(dir, 'results'), marksFile: join(dir, 'marks', 'owner-marks.jsonl') });
    expect(ownerMarksPaths(dir, join(dir, 'elsewhere'))).toEqual({ goldDir: join(dir, 'gold'), resultsDir: join(dir, 'results'), marksFile: join(dir, 'elsewhere', 'owner-marks.jsonl') });
  });
});

describe('reading the gold sets and audits', () => {
  it('returns null when there is no gold folder, as in a packaged copy of the app', () => {
    expect(loadMarkableRows(ownerMarksPaths(dir))).toBeNull();
    mkdirSync(join(dir, 'gold'));
    expect(loadMarkableRows(ownerMarksPaths(dir))).toBeNull();
  });

  it('reads all four sets, and refuses to go on with one missing or unreadable', () => {
    copyGold(dir);
    const rows = loadMarkableRows(ownerMarksPaths(dir))!;
    expect(rows).toHaveLength(224);
    expect(rows.filter((r) => r.disputed).map((r) => r.row.sid).sort()).toEqual(['cap_030', 'ex_029', 'g_009', 'g_032', 'g_034', 'g_038', 'g_039', 'g_076']);
    // With no audit on disk nothing is "moved" and the grader has no grades.
    expect(rows.every((r) => r.moved === 0 && r.graderGrades.length === 0)).toBe(true);
    writeFileSync(join(dir, 'gold', 'exam-gold.jsonl'), '{"sid":"broken"}\n');
    expect(() => loadMarkableRows(ownerMarksPaths(dir))).toThrow('The gold set exam-gold.jsonl could not be read.');
    rmSync(join(dir, 'gold', 'exam-gold.jsonl'));
    expect(() => loadMarkableRows(ownerMarksPaths(dir))).toThrow(OwnerMarksError);
    expect(() => loadMarkableRows(ownerMarksPaths(dir))).toThrow('The gold set exam-gold.jsonl is missing from evals/gold.');
  });

  it('uses the newest audit made with the real engine, never a mock one or a file that is not an audit', () => {
    expect(latestRealAudit(join(dir, 'results', 'grader-audit'))).toBeNull();
    saveAudit('grader-audit', '2026-11-12T10-00-00-000Z.json', { engine: 'claude_code', startedAt: 'older' });
    saveAudit('grader-audit', '2026-11-13T10-00-00-000Z.json', { engine: 'claude_code', startedAt: 'newer' });
    saveAudit('grader-audit', '2026-11-14T10-00-00-000Z.json', { engine: 'mock', startedAt: 'mock' });
    writeFileSync(join(dir, 'results', 'grader-audit', '2026-11-15T10-00-00-000Z.json'), 'not json');
    writeFileSync(join(dir, 'results', 'grader-audit', 'REPORT.md'), '# Report');
    expect(latestRealAudit(join(dir, 'results', 'grader-audit'))!.startedAt).toBe('newer');
  });

  it('uses an audit only for the gold file it was run on, whichever line endings that file was checked out with', () => {
    const lf = '{"sid":"a"}\n{"sid":"b"}\n';
    const crlf = lf.replaceAll('\n', '\r\n');
    const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
    for (const taken of [lf, crlf]) {
      const audit = { identity: { goldHash: hashOf(taken), model: 'm', promptVersion: 'p' } };
      expect(auditIsOfGold(audit, lf)).toBe(true);
      expect(auditIsOfGold(audit, crlf)).toBe(true);
      // One changed character anywhere in the file, and the audit is of something else.
      expect(auditIsOfGold(audit, lf.replace('"a"', '"A"'))).toBe(false);
      expect(auditIsOfGold(audit, `${lf}{"sid":"c"}\n`)).toBe(false);
    }
    expect(auditIsOfGold({ identity: undefined as never }, lf)).toBe(false);
    // The newest audit of the file as it is now is the one used, even when a newer audit of an older file exists.
    saveAudit('grader-audit', '2026-11-12T10-00-00-000Z.json', { engine: 'claude_code', startedAt: 'of this file', identity: { goldHash: hashOf(crlf), model: 'm', promptVersion: 'p' } });
    saveAudit('grader-audit', '2026-11-13T10-00-00-000Z.json', { engine: 'claude_code', startedAt: 'of an older file', identity: { goldHash: hashOf('older'), model: 'm', promptVersion: 'p' } });
    expect(latestRealAudit(join(dir, 'results', 'grader-audit'))!.startedAt).toBe('of an older file');
    expect(latestRealAudit(join(dir, 'results', 'grader-audit'), lf)!.startedAt).toBe('of this file');
    expect(latestRealAudit(join(dir, 'results', 'grader-audit'), 'something else')).toBeNull();
  });

  it('drops the grader’s grades for a set whose gold file has changed since its audit', () => {
    copyGold(dir);
    cpSync(join(REPO_EVALS, 'results', 'grader-audit'), join(dir, 'results', 'grader-audit'), { recursive: true });
    const paths = ownerMarksPaths(dir);
    expect(loadMarkableRows(paths)!.find((r) => r.row.sid === 'g_067')).toMatchObject({ moved: 3, graderGrades: ['lapsed', 'lapsed', 'lapsed'] });
    // One answer in the first set is reworded. The saved audit graded the old wording, and nothing says which answers changed.
    const file = join(dir, 'gold', 'assessor-gold.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8').replace('Factoring is quicker here', 'Factoring is faster here'));
    const rows = loadMarkableRows(paths)!;
    expect(rows.filter((r) => r.set === 'assessor').every((r) => r.moved === 0 && r.graderGrades.length === 0)).toBe(true);
    // And the report says so instead of comparing.
    updateOwnerMarksFile(paths.marksFile, (marks) => withMark(withNewSample(marks, rows, { at: AT })!, { sid: 'g_067', grade: 'lapsed', at: AT, row: rows.find((r) => r.row.sid === 'g_067')! }));
    const saved = JSON.parse(readFileSync(join(dir, 'results', 'grader-audit', readdirSync(join(dir, 'results', 'grader-audit')).find((f) => f.endsWith('.json'))!), 'utf8')) as GraderAudit;
    const body = ownerPartFor(paths, saved).section.join('\n');
    expect(body).toContain('The gold set has changed since this audit was run.');
    expect(body).not.toContain('Grader against owner |');
    expect(body).toContain('| g_067 | assessor | right-answer-wrong-method | lapsed | partial | not audited |');
  });

  it('compares the grader with the owner when the audit is of the gold file as it is', () => {
    const paths = ownerMarksPaths(REPO_EVALS, join(dir, 'marks'));
    const rows = loadMarkableRows(paths)!;
    updateOwnerMarksFile(paths.marksFile, (marks) => withMark(withNewSample(marks, rows, { at: AT })!, { sid: 'g_067', grade: 'lapsed', at: AT, row: rows.find((r) => r.row.sid === 'g_067')! }));
    const saved = latestRealAudit(join(REPO_EVALS, 'results', 'grader-audit'))!;
    const body = ownerPartFor(paths, saved).section.join('\n');
    expect(body).toContain('| Grader against owner | 1 | 3 | 3 | 0 | 0 | 0 | 0 |');
    expect(body).toContain('| Grader against gold, same answers | 1 | 3 | 0 | 0 | 3 | 0 | 0 |');
    expect(body).toContain('| g_067 | assessor | right-answer-wrong-method | lapsed | partial | lapsed, lapsed, lapsed |');
  });

  it('joins each set with its own results folder: the repo’s one real audit marks g_067 and g_073 as moved', () => {
    const rows = loadMarkableRows(ownerMarksPaths(REPO_EVALS))!;
    const by = new Map(rows.map((r) => [r.row.sid, r]));
    expect(by.get('g_067')).toMatchObject({ set: 'assessor', moved: 3, graderGrades: ['lapsed', 'lapsed', 'lapsed'] });
    expect(by.get('g_073')).toMatchObject({ moved: 1 });
    expect(rows.filter((r) => r.moved > 0).map((r) => r.row.sid)).toEqual(['g_067', 'g_073']);
    expect(rows.filter((r) => r.graderGrades.length > 0)).toHaveLength(36);
    // A mock audit of another set, were one saved, would change nothing.
    copyGold(dir);
    saveAudit('transfer-gold', '2026-11-14T10-00-00-000Z.json', {
      engine: 'mock', items: [{ sid: 'tr_001', case_type: 'x', gold: 'lapsed', disputed: false }],
      runs: [{ run: 1, judgments: [{ sid: 'tr_001', run: 1, status: 'graded', modelGrade: 'recalled', finalGrade: 'recalled', model: 'mock', seconds: 0, inputTokens: 0, outputTokens: 0, calls: 1, failure: null }] }],
    });
    expect(loadMarkableRows(ownerMarksPaths(dir))!.find((r) => r.row.sid === 'tr_001')).toMatchObject({ moved: 0, graderGrades: [] });
  });
});

describe('the marks file on disk', () => {
  const start = () => {
    copyGold(dir);
    const paths = ownerMarksPaths(dir);
    return { paths, rows: loadMarkableRows(paths)! };
  };

  it('reads a missing file as no marks, without creating it', () => {
    const { paths } = start();
    expect(readOwnerMarksFile(paths.marksFile)).toEqual({ samples: [], marks: [] });
    expect(existsSync(join(dir, 'marks'))).toBe(false);
    // A change that changes nothing writes nothing either.
    updateOwnerMarksFile(paths.marksFile, () => null);
    updateOwnerMarksFile(paths.marksFile, (marks) => marks);
    expect(existsSync(join(dir, 'marks'))).toBe(false);
  });

  it('writes the file, keeps what was marked, and leaves no half-written file behind', () => {
    const { paths, rows } = start();
    const withSample = updateOwnerMarksFile(paths.marksFile, (marks) => withNewSample(marks, rows, { at: AT }));
    const sid = currentSample(withSample)!.sids[0]!;
    const after = updateOwnerMarksFile(paths.marksFile, (marks) => withMark(marks, { sid, grade: 'partial', note: 'Why.', at: AT, row: rows.find((r) => r.row.sid === sid)! }));
    expect(readdirSync(join(dir, 'marks'))).toEqual(['owner-marks.jsonl']);
    const text = readFileSync(paths.marksFile, 'utf8');
    expect(text.includes('\r')).toBe(false);
    expect(parseOwnerMarks(text)).toEqual(after);
    expect(readOwnerMarksFile(paths.marksFile).marks).toHaveLength(1);
    // Only the one file was written: the gold folder is as it was.
    expect(readdirSync(dir).sort()).toEqual(['gold', 'marks']);
    for (const set of GOLD_SETS) expect(readFileSync(join(dir, 'gold', goldSetFile(set)), 'utf8')).toBe(readFileSync(join(REPO_EVALS, 'gold', goldSetFile(set)), 'utf8'));
  });

  it('refuses a damaged file with a plain message and never writes over it', () => {
    const { paths, rows } = start();
    updateOwnerMarksFile(paths.marksFile, (marks) => withNewSample(marks, rows, { at: AT }));
    const good = readFileSync(paths.marksFile, 'utf8');
    for (const damaged of [`${good}{"type":"mark","sid":"g_067","first":`, good.replace('"version":2', '"version":9'), 'not the marks file at all', good.replace('"type":"sample"', '"type":"sampel"')]) {
      writeFileSync(paths.marksFile, damaged);
      expect(() => readOwnerMarksFile(paths.marksFile)).toThrow(OwnerMarksError);
      let ran = false;
      expect(() => updateOwnerMarksFile(paths.marksFile, (marks) => { ran = true; return withNewSample(marks, rows, { at: AT }); })).toThrow(OwnerMarksError);
      // The change was never even worked out, and the file is byte for byte what it was.
      expect(ran).toBe(false);
      expect(readFileSync(paths.marksFile, 'utf8')).toBe(damaged);
      expect(readdirSync(join(dir, 'marks'))).toEqual(['owner-marks.jsonl']);
    }
  });

  it('reads a format 1 file and writes it back in the current format at the next change', () => {
    const { paths, rows } = start();
    mkdirSync(join(dir, 'marks'));
    const old = `{"type":"header","format":"pace-owner-marks","version":1}\n{"type":"sample","id":1,"seed":1,"created_at":"${AT}","sids":["g_067","tr_001"]}\n{"type":"mark","sid":"g_067","grade":"lapsed","at":"${AT}"}\n`;
    writeFileSync(paths.marksFile, old);
    expect(readOwnerMarksFile(paths.marksFile).marks[0]).toMatchObject({ sid: 'g_067', first: { grade: 'lapsed', at: AT }, rowHash: null });
    // Reading alone does not rewrite it.
    expect(readFileSync(paths.marksFile, 'utf8')).toBe(old);
    updateOwnerMarksFile(paths.marksFile, (marks) => withMark(marks, { sid: 'tr_001', grade: 'recalled', at: AT, row: rows.find((r) => r.row.sid === 'tr_001')! }));
    const text = readFileSync(paths.marksFile, 'utf8');
    expect(text.split('\n')[0]).toBe('{"type":"header","format":"pace-owner-marks","version":2}');
    expect(readOwnerMarksFile(paths.marksFile).marks.map((m) => [m.sid, m.first.grade])).toEqual([['g_067', 'lapsed'], ['tr_001', 'recalled']]);
  });
});

describe('the report part read from disk', () => {
  it('is the "no marks yet" form with no marks file, and never throws', () => {
    copyGold(dir);
    const paths = ownerMarksPaths(dir);
    expect(ownerPartFor(paths, null).section.join('\n')).toContain('**No answers have been marked yet.**');
    // Marks on disk are compared; a damaged file or a missing gold folder is said in the report instead.
    const rows = loadMarkableRows(paths)!;
    updateOwnerMarksFile(paths.marksFile, (marks) => withMark(withNewSample(marks, rows, { at: AT })!, { sid: 'g_067', grade: 'lapsed', at: AT, row: rows.find((r) => r.row.sid === 'g_067')! }));
    expect(ownerPartFor(paths, null).section.join('\n')).toContain('| g_067 | assessor | right-answer-wrong-method | lapsed | partial | not audited | no | no |  |');
    writeFileSync(paths.marksFile, 'broken');
    expect(ownerPartFor(paths, null).section.join('\n')).toContain('**The marks file could not be read, and was left as it is.** Line 1 of the marks file is not valid JSON.');
    expect(ownerPartFor(ownerMarksPaths(join(dir, 'nowhere')), null).section.join('\n')).toContain('There is no evals/gold folder here');
  });

  it('for the repo as committed: the audit document carries the section', () => {
    const doc = readFileSync(fileURLToPath(new URL('../../../../docs/GRADER_AUDIT.md', import.meta.url)), 'utf8');
    expect(doc).toContain('## The owner’s own marks');
    expect(doc).toContain('The verdict rests on the gold grades.');
  });
});
