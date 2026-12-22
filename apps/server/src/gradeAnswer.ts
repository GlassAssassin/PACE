// How one stored answer to a lesson's exercise is graded. Decided here and nowhere else, for the
// lesson player and for a review card that asks one of its lesson's exercises again:
//
//   code and SQL            by their tests, from what the sandbox reported
//   a sound-input answer    by code, from what the device measured; `ungradable` when that can't be trusted
//   a drawing or an upload  `gradeMedia`: code for a marked-up picture, an image grader for the rest
//   stroke-order writing    by code, from the strokes drawn and the stroke data; `ungradable` when that data is not installed
//   a music answer          by the key code computed (`code`)
//   everything else         the blind grader
//
// A level's project is one answer too, and who reads it is decided here as well (`gradeProjectHandIn`):
//
//   pictures of the work    the image grader, sent every picture of the hand-in in one call
//   words, or a program     the blind grader; a program is read as written work, and the server never runs it
//                           (a program of several files is one reading of all its files, not a reading for each)
//
// Every project is read twice, and the lower grade stands.
import {
  audioAttemptOf,
  gradeAttempt,
  gradeAudioAttempt,
  gradeCodeAttempt,
  gradeProjectAttempt,
  gradeStrokeAttempt,
  isMediaExercise,
  isRunnable,
  isStrokeExercise,
  projectGraderCalls,
  writeCodeReceipt,
  type GradeAttemptResult,
  type GradeKind,
  type LessonExercise,
} from '@pace/core';
import type { ReceiptKind } from '@pace/db';
import { gradeMedia, type MediaServices } from './media';

/** What code already found for an answer it grades itself. `notMeasured` makes the receipt `ungradable`: never a miss. */
export interface DecidedByCode {
  correct: boolean;
  line: string;
  notes?: string;
  notMeasured?: string;
}

export async function gradeExerciseAnswer(
  s: MediaServices,
  /** The exercise that was answered, when the answer was to one. */
  item: LessonExercise | undefined,
  attemptId: string,
  kind: GradeKind,
  /**
   * `alwaysSecond`: a level exam has every answer a grader reads read by a second, independent grader. Lessons and reviews leave it out.
   * `jobId`: the grading job this answer is graded in (a handed-in exam), so that its readings use the calls that job reserved.
   */
  opts: { code?: DecidedByCode | null; attemptNo?: number; alwaysSecond?: boolean; jobId?: string } = {},
): Promise<GradeAttemptResult> {
  const { db } = s;
  const { code, attemptNo, alwaysSecond, jobId } = opts;
  // A code exercise is graded by its tests, and a music answer by the key code computed: neither needs an AI call.
  // A drawing or an upload has its own path (`media.ts`): code decides a marked-up picture, an image grader the rest.
  // Everything else goes to the blind grader.
  return item && isRunnable(item)
    ? gradeCodeAttempt({ db, now: s.now }, attemptId, kind)
    : // A sound-input answer is graded by code from what the device measured; `ungradable` when that can't be trusted.
      audioAttemptOf(db, attemptId)
      ? gradeAudioAttempt({ db, now: s.now }, attemptId, kind, { attemptNo })
      : item && isMediaExercise(item)
        ? await gradeMedia(s, attemptId, kind, { alwaysSecond, jobId })
        : // Stroke order is read back from the stored strokes and checked against the stroke data again: no AI call.
          item && isStrokeExercise(item)
          ? gradeStrokeAttempt({ db, now: s.now }, attemptId, kind, { attemptNo })
          : code && kind !== 'practice'
          ? writeCodeReceipt(db, attemptId, kind as ReceiptKind, code.correct, code.line, { now: s.now(), attemptNo, notes: code.notes, notMeasured: code.notMeasured })
          : await gradeAttempt({ db, tasks: s.tasks, now: s.now }, attemptId, kind, { attemptNo, alwaysSecond, jobId });
}

/**
 * Grades a handed-in project (`exams/handinGrade.ts`). Safe to call again: a receipt already written is returned.
 * `jobId`: the grading job it runs in, so that its readings use the calls that job reserved.
 */
export function gradeProjectHandIn(s: MediaServices, attemptId: string, jobId?: string): Promise<GradeAttemptResult> {
  return gradeProjectAttempt({ db: s.db, tasks: s.tasks, now: s.now, mediaDir: s.paths.uploads, canSeeImages: () => s.getAdapter().supportsImages === true }, attemptId, 'exam', { jobId });
}

/** How many AI calls grading that project still takes, for the job to reserve: none once it is read, one when the first of its two readings is already in. */
export const projectHandInCalls = (s: Pick<MediaServices, 'db' | 'paths' | 'getAdapter'>, attemptId: string): number =>
  projectGraderCalls(s.db, attemptId, s.paths.uploads, s.getAdapter().supportsImages === true);
