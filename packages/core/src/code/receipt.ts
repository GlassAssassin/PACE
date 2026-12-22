// Grading a stored code answer and writing its receipt. The grade is code's, worked out from what
// the sandbox reported (`judgeRun`); the receipt is a row like any other, and mastery and review
// dates follow from it by the usual rules. An `ungradable` receipt carries no rating, so it lowers
// nothing and schedules nothing (spec/10 §10.9).
import { attempts, contentVersions, eq, type Db, type ReceiptKind } from '@pace/db';
import { writeDecidedReceipt, type GradeAttemptResult, type GradeKind } from '../grading/receipts';
import type { Judged } from '../grading/grade';
import type { LessonOutput } from '../lessons/schema';
import { judgeRun } from './grade';
import { isRunnable, isRunnableResponse, type ExpectedRows, type RunnableExercise } from './schema';

/** The rows a right answer gives for one SQL exercise of a version, from that version's sandbox check. */
export function expectedRowsOf(version: { verification: { code?: { expected: Record<string, ExpectedRows> } } } | undefined, exerciseId: string): ExpectedRows | null {
  return version?.verification.code?.expected[exerciseId] ?? null;
}

/** The code exercise a stored answer was for, with its expected rows; null when the answer is not a code answer. */
export function runnableFor(db: Db, attemptId: string): { exercise: RunnableExercise; expected: ExpectedRows | null; code: string; run: unknown; postponed: boolean } | null {
  const attempt = db.select().from(attempts).where(eq(attempts.id, attemptId)).get();
  if (!attempt) return null;
  const version = db.select().from(contentVersions).where(eq(contentVersions.id, attempt.contentVersionId)).get();
  const exercise = (version?.body as Partial<LessonOutput> | undefined)?.exercises?.find((e) => e.id === attempt.itemId);
  const response = attempt.response as { type?: string; code?: string; run?: unknown; postponed?: unknown } | null;
  if (!exercise || !isRunnable(exercise) || !response || typeof response.type !== 'string' || !isRunnableResponse({ type: response.type })) return null;
  return { exercise, expected: expectedRowsOf(version, exercise.id), code: String(response.code ?? ''), run: response.run ?? null, postponed: response.postponed === true };
}

/**
 * Grades one stored code answer by its tests. `practice` is graded for feedback only; any other kind
 * gets its receipt, written exactly once (a second call returns the first receipt's grade).
 */
export function gradeCodeAttempt(deps: { db: Db; now?: () => number }, attemptId: string, kind: GradeKind, opts: { attemptNo?: number } = {}): GradeAttemptResult {
  const found = runnableFor(deps.db, attemptId);
  if (!found) return { status: 'failed', reason: 'failed', errors: ['That answer is not a code answer, or no longer exists.'] };
  const judgement = judgeRun(found.exercise, { code: found.code, run: found.run as never, postponed: found.postponed }, found.expected);
  const judged: Judged = { grade: judgement.grade, modelGrade: judgement.grade, score: judgement.score, criteria: [], flags: [] };
  if (kind === 'practice') return { status: 'graded', judged, feedbackLine: judgement.feedbackLine, ungradableReason: judgement.ungradableReason, receiptId: null };
  return writeDecidedReceipt(
    deps.db,
    attemptId,
    kind as ReceiptKind,
    {
      grade: judgement.grade,
      score: judgement.score,
      feedbackLine: judgement.feedbackLine,
      notes: judgement.postponed ? 'Left for the computer: this device has no code runner.' : judgement.grade === 'ungradable' ? 'The sandbox gave no verdict.' : `Checked by running the tests in the sandbox: ${judgement.passed} of ${judgement.total} passed.`,
      ungradableReason: judgement.ungradableReason,
      production: found.code,
    },
    { now: deps.now?.(), attemptNo: opts.attemptNo },
  );
}
