// Grading a stored stroke-order answer and writing its receipt (spec/10 §10.7, §10.9). Code decides,
// with no AI call: the answer's own strokes are read back and checked against the stroke data again
// here, whatever was worked out when the answer came in. Nothing the browser says about right or
// wrong is ever stored or used.
//
//   skipped                   not measured: an `ungradable` receipt
//   the data is not installed not measured: an `ungradable` receipt, and the learner may try again
//   anything else             `recalled`, `partial` or `lapsed`, by code
import { attempts, contentVersions, eq, lessonProgress, receipts, type Db, type ReceiptKind } from '@pace/db';
import { writeCodeReceipt, writeDecidedReceipt, type AttemptRow, type GradeAttemptResult, type GradeKind } from '../grading/receipts';
import type { Judged } from '../grading/grade';
import { storedExercise } from '../content/stored';
import type { DbLike } from '../tasks/types';
import { judgeStrokeAnswer, UNGRADABLE_STROKES, type StrokeAnswerJudged } from './judge';
import { isStrokeExercise, strokeCharsOf, strokeDataKey, strokeExerciseSchema, strokeProduction, strokeResponseSchema, type StrokeData, type StrokeExercise, type StrokeResponse } from './schema';
import { loadStrokeChar } from './store';

/** The stroke data for the characters of some exercises, from the installed data sets. A character the data lacks is null. */
export function strokeDataForExercises(exercises: readonly { type: string }[]): StrokeData {
  const data: StrokeData = {};
  for (const e of exercises) {
    if (!isStrokeExercise(e)) continue;
    for (const ch of strokeCharsOf(e)) data[strokeDataKey(e.script, ch)] ??= loadStrokeChar(e.script, ch);
  }
  return data;
}

/**
 * Whether a stroke-order answer could be checked at all, decided by code the moment it arrives: the
 * reason it could not (a skip, stroke data that has gone, an answer that cannot be read), or null.
 * Nothing here says whether the answer was right.
 */
export function strokeNotMeasured(e: StrokeExercise, r: StrokeResponse, seed: string): string | null {
  const judged = judgeStrokeAnswer(e, strokeDataForExercises([e]), r, { check: 'memory', seed });
  return judged.grade === 'ungradable' ? (judged.ungradableReason ?? judged.line) : null;
}

const attemptRow = (db: DbLike, id: string): AttemptRow | undefined => db.select().from(attempts).where(eq(attempts.id, id)).get();

/** True when the installed stroke data has every character this exercise asks for, so an answer to it can be checked now. */
export const strokeDataReady = (e: Pick<StrokeExercise, 'script' | 'characters'>): boolean => strokeCharsOf(e).every((ch) => loadStrokeChar(e.script, ch) !== null);

/** The exercise a stored answer was given to, wherever its content keeps it: a lesson, an exam, a transfer question or a placement. */
function exerciseFor(db: DbLike, attempt: AttemptRow): StrokeExercise | null {
  const version = db.select().from(contentVersions).where(eq(contentVersions.id, attempt.contentVersionId)).get();
  const e = storedExercise(version?.body, attempt.itemId);
  if (!e || !isStrokeExercise(e)) return null;
  const parsed = strokeExerciseSchema.safeParse(e);
  return parsed.success ? parsed.data : null;
}

/**
 * The seed the strokes to choose from were shuffled with. In a lesson it is the lesson's own. Outside
 * a lesson (a review, an exam) it is the one the server kept beside the answer when it stored it.
 */
function seedFor(db: DbLike, attempt: AttemptRow): string {
  if (attempt.lessonId) return db.select({ seed: lessonProgress.seed }).from(lessonProgress).where(eq(lessonProgress.lessonId, attempt.lessonId)).get()?.seed ?? '';
  const kept = (attempt.result as { strokeSeed?: unknown } | null)?.strokeSeed;
  return typeof kept === 'string' ? kept : '';
}

/** Judges a stored answer again from its own strokes. Null when the answer or its exercise is gone. */
export function judgeStoredStrokes(db: DbLike, attemptId: string): { judged: StrokeAnswerJudged; production: string } | null {
  const attempt = attemptRow(db, attemptId);
  const e = attempt ? exerciseFor(db, attempt) : null;
  if (!attempt || !e) return null;
  const r = strokeResponseSchema.safeParse(attempt.response);
  if (!r.success) {
    return {
      judged: { mode: 'blank', grade: 'ungradable', score: 0, complete: false, line: UNGRADABLE_STROKES.unreadable, detail: [], notes: 'Not measured: the stored answer is not a stroke-order answer.', characters: [], ungradableReason: UNGRADABLE_STROKES.unreadable },
      production: '',
    };
  }
  // Strokes that were chosen from the list are read back with the seed they were shuffled with.
  // In a level exam a chosen answer counts only when every stroke is right (`chosenWhole`).
  const judged = judgeStrokeAnswer(e, strokeDataForExercises([e]), r.data, { check: attempt.context === 'practice' ? 'practice' : 'memory', seed: seedFor(db, attempt), chosenWhole: attempt.context === 'exam' });
  return { judged, production: strokeProduction(r.data) };
}

const MAX_NOTES = 1800;

/** Grades one stored stroke-order answer and, for anything but practice, writes its receipt exactly once. */
export function gradeStrokeAttempt(deps: { db: Db; now?: () => number }, attemptId: string, kind: GradeKind, opts: { attemptNo?: number } = {}): GradeAttemptResult {
  const { db } = deps;
  const found = judgeStoredStrokes(db, attemptId);
  if (!found) return { status: 'failed', reason: 'failed', errors: ['That answer no longer exists.'] };
  if (kind !== 'practice') {
    const existing = db.select().from(receipts).where(eq(receipts.idempotencyKey, `receipt:${attemptId}:${kind}`)).get();
    if (existing) {
      return {
        status: 'graded',
        judged: { grade: existing.grade, modelGrade: existing.modelGrade, score: existing.score, criteria: existing.criteria, flags: existing.flags },
        feedbackLine: existing.feedbackLine,
        ungradableReason: existing.ungradableReason,
        receiptId: existing.id,
      };
    }
  }
  const { judged, production } = found;
  const now = deps.now?.() ?? Date.now();
  if (judged.grade === 'ungradable') {
    const reason = judged.ungradableReason ?? UNGRADABLE_STROKES.unreadable;
    const none: Judged = { grade: 'ungradable', modelGrade: 'ungradable', score: 0, criteria: [], flags: [] };
    return kind === 'practice'
      ? { status: 'graded', judged: none, feedbackLine: reason, ungradableReason: reason, receiptId: null }
      : writeCodeReceipt(db, attemptId, kind as ReceiptKind, false, reason, { now, notes: judged.notes, notMeasured: reason, attemptNo: opts.attemptNo });
  }
  if (kind === 'practice') {
    return { status: 'graded', judged: { grade: judged.grade, modelGrade: judged.grade, score: judged.score, criteria: [], flags: [] }, feedbackLine: judged.line, ungradableReason: null, receiptId: null };
  }
  // The receipt keeps what the check found for each stroke that was not right, in words.
  const notes = [judged.notes, ...judged.detail].join(' ').slice(0, MAX_NOTES);
  return writeDecidedReceipt(db, attemptId, kind as ReceiptKind, { grade: judged.grade, score: judged.score, feedbackLine: judged.line, notes, ungradableReason: null, production }, { now, attemptNo: opts.attemptNo });
}
