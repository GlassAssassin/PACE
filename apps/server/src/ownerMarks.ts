// "Check the grader by hand" (PROGRESS, Phase 1, Part 8): the owner marks a sample of the grader's
// gold answers, blind, so the grader audit no longer rests only on a model agreeing with a model.
//
// These routes are about the installation, not a learner. They read no profile and write nothing
// to the database: the marks are one file in the repo, `evals/marks/owner-marks.jsonl`. They call no
// AI and send nothing anywhere. The gold answers are written examples, not anyone's real answers.
//
// Blind until marked: the gold grade, its reason, the kind of case and the grader's own grades are
// only ever sent for an answer that already has a mark (`ownerMarksState`). No error message here
// names a grade.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  canFlag,
  currentSample,
  loadMarkableRows,
  OWNER_GRADES,
  OWNER_NOTE_MAX,
  OwnerMarksError,
  ownerMarksPaths,
  ownerMarksState,
  readOwnerMarksFile,
  updateOwnerMarksFile,
  withFlag,
  withMark,
  withNewSample,
  type MarkableRow,
  type OwnerMarksDto,
  type OwnerMarksFile,
  type OwnerMarksPaths,
} from '@pace/core';

export interface OwnerMarksOptions {
  /** The repo's `evals` folder. Defaults to the one beside this source tree. */
  evalsDir?: string;
  /** Where the marks file is kept, when not in `evals/marks`. The tests use a folder of their own. */
  marksDir?: string;
  /** The current time, for the dates in the file. */
  now?: () => Date;
}

const NO_GOLD =
  'This copy of PACE has no grader test answers (no evals folder), so there is nothing to mark here. Marking works in the copy of PACE that is run from its source folder.';

const markInput = z.object({ sid: z.string().min(1).max(160), grade: z.enum(OWNER_GRADES), note: z.string().max(OWNER_NOTE_MAX * 4).optional() }).strict();
const flagInput = z.object({ sid: z.string().min(1).max(160), flagged: z.boolean(), note: z.string().max(OWNER_NOTE_MAX * 4).optional() }).strict();
const sampleInput = z.object({ size: z.number().int().min(1).max(60).optional() }).strict();

/**
 * Where the files are. `PACE_OWNER_MARKS_DIR` moves the marks file (and only that) out of the repo:
 * the browser tests set it, so a test run never leaves marks in the real `evals` folder.
 */
export function resolveOwnerMarksPaths(options: OwnerMarksOptions = {}): OwnerMarksPaths {
  const evalsDir = options.evalsDir ?? process.env.PACE_EVALS_DIR ?? fileURLToPath(new URL('../../../evals', import.meta.url));
  return ownerMarksPaths(resolve(evalsDir), options.marksDir ?? process.env.PACE_OWNER_MARKS_DIR ?? undefined);
}

export function registerOwnerMarkRoutes(app: Hono, options: OwnerMarksOptions = {}): void {
  // Fixed when the server starts. Nothing a request sends is ever used as, or joined into, a path.
  const paths = resolveOwnerMarksPaths(options);
  const repo = resolve(paths.goldDir, '..', '..');
  const inRepo = relative(repo, paths.marksFile);
  // Shown to the owner: the path inside the repo when the file is there, the whole path when it is not.
  const shownFile = inRepo.startsWith('..') || isAbsolute(inRepo) ? paths.marksFile : inRepo.split(sep).join('/');
  const now = () => (options.now?.() ?? new Date()).toISOString();

  const state = (marks: OwnerMarksFile, rows: MarkableRow[]): OwnerMarksDto => ownerMarksState(marks, rows, shownFile);
  const unavailable = (reason: 'no_gold' | 'damaged', message: string): OwnerMarksDto => ({ available: false, reason, message });
  const damaged = (error: unknown): OwnerMarksDto =>
    unavailable('damaged', `${error instanceof OwnerMarksError ? error.message : 'The marks or the gold sets could not be read.'} Nothing was changed. Put the file right by hand, or bring back the last good copy from Git; the page works again once it can be read.`);

  /** A change that cannot be made because the page cannot work: the same plain line the page shows, as an error. */
  const refuse = (c: Context, why: OwnerMarksDto) => c.json({ ...why, error: 'message' in why ? why.message : '' }, 409);
  /** The gold answers, or the answer to send when they cannot be used. */
  const gold = (c: Context): { rows: MarkableRow[] } | { response: Response } => {
    try {
      const rows = loadMarkableRows(paths);
      return rows === null ? { response: refuse(c, unavailable('no_gold', NO_GOLD)) } : { rows };
    } catch (error) {
      return { response: refuse(c, damaged(error)) };
    }
  };

  // What the page shows. Reading never writes: a sample is only made when the owner asks for one.
  app.get('/api/owner-marks', (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const rows = loadMarkableRows(paths);
      if (rows === null) return c.json(unavailable('no_gold', NO_GOLD));
      return c.json(state(readOwnerMarksFile(paths.marksFile), rows));
    } catch (error) {
      return c.json(damaged(error));
    }
  });

  /** Changes the marks file and sends the page's new view, or a plain refusal. */
  const change = async <T>(c: Context, schema: z.ZodType<T>, apply: (marks: OwnerMarksFile, input: T, rows: MarkableRow[]) => OwnerMarksFile | { error: string; status: 404 | 409 }) => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'That request is not one this page makes.' }, 400);
    const g = gold(c);
    if ('response' in g) return g.response;
    const refused: { error: string; status: 404 | 409 }[] = [];
    try {
      const after = updateOwnerMarksFile(paths.marksFile, (marks) => {
        const result = apply(marks, parsed.data, g.rows);
        if (!('error' in result)) return result;
        refused.push(result);
        return null;
      });
      const refusal = refused[0];
      if (refusal) return c.json({ error: refusal.error }, refusal.status);
      return c.json(state(after, g.rows));
    } catch (error) {
      return refuse(c, damaged(error));
    }
  };

  // A new sample, drawn from the answers that have no mark yet. Marks already made are kept.
  app.post('/api/owner-marks/sample', (c) =>
    change(c, sampleInput, (marks, input, rows) => withNewSample(marks, rows, { size: input.size, at: now() }) ?? { error: 'Every answer in the gold sets has been marked. There is nothing left to sample.', status: 409 }),
  );

  // One mark. The first on an answer is the blind one and is kept; a later, different one is recorded as a change.
  app.post('/api/owner-marks/mark', (c) =>
    change(c, markInput, (marks, input, rows) => {
      const row = currentSample(marks)?.sids.includes(input.sid) ? rows.find((r) => r.row.sid === input.sid) : undefined;
      if (!row) return { error: 'That answer is not in the sample being marked.', status: 404 };
      return withMark(marks, { sid: input.sid, grade: input.grade, note: input.note, at: now(), row });
    }),
  );

  // "The gold grade looks wrong": recorded in the marks file. No gold row is changed, here or anywhere in the app.
  app.post('/api/owner-marks/flag', (c) =>
    change(c, flagInput, (marks, input, rows) => {
      const row = currentSample(marks)?.sids.includes(input.sid) ? rows.find((r) => r.row.sid === input.sid) : undefined;
      if (!row) return { error: 'That answer is not in the sample being marked.', status: 404 };
      const mark = marks.marks.find((m) => m.sid === input.sid);
      if (!mark) return { error: 'Mark the answer first. A gold grade can only be flagged once you have given your own.', status: 409 };
      if (input.flagged && !canFlag(mark, row.row.gold_grade)) return { error: 'There is nothing to flag on this answer.', status: 409 };
      return withFlag(marks, { sid: input.sid, flagged: input.flagged, note: input.note, at: now() });
    }),
  );
}
