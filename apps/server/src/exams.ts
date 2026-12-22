// Level exams and capstones (spec/09 §9.7; spec/13, screen 10). The rules are in packages/core
// (`exams/policy.ts`, `exams/checks.ts`, `exams/tasks.ts`); this file writes an exam in the
// background, stores each answer before anything is graded, grades a handed-in sitting in a job,
// and never sends a key before the result. A sitting is timed: the start and the deadline are the
// server's (`exams/timing.ts`), and a sitting whose time is up is handed in as it stands.
//
// A question may be a sound-input or a picture question (`exams/performance.ts`). It is asked with
// the lesson's own answer forms and graded where every such answer is graded (`gradeAnswer.ts`).
// A sound question can be answered through its written stand-in instead, and a picture question in
// words; a take or a picture that code can tell could not be measured is kept beside the question
// (`draft.notMeasured`) so it can be made again, and is never stored as a miss.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  answerText,
  applyExamReviewDecision,
  askedItem,
  blankExamResponse,
  CAPSTONE_ITEM_ID,
  capstonePassed,
  draftHoldsAnswer,
  EXAM_NOT_WRITTEN,
  examAnswerForm,
  examAnswerIsLate,
  examAnswerRefusal,
  examBuildTask,
  examDeadline,
  examGraderCalls,
  examPauseLimits,
  examPauseRefusal,
  examPolicy,
  examReadiness,
  examResponseSchema,
  examReviewTask,
  examSolveTask,
  examTimeAllowed,
  examTimeIsUp,
  examTimeLeft,
  examVersions,
  failExam,
  getExam,
  gradeAttempt,
  gradeDeterministic,
  gradeNumeric,
  isAudioExercise,
  isMediaExercise,
  isMediaResponse,
  isOpenType,
  isPerformanceItem,
  isStrokeExercise,
  isStrokeResponse,
  JobCancelled,
  JobPaused,
  latestMap,
  levelNodes,
  mapLevels,
  mediaAnswerMode,
  mediaReveal,
  needsImageCall,
  nextExamStep,
  parseNumericAnswer,
  pauseExamClock,
  productionText,
  PROJECT_DRAFT_TOO_LONG,
  projectScope,
  publicExercise,
  publicMedia,
  readAudioResponse,
  readExamClock,
  readingsKept,
  resumeExamClock,
  partLabels,
  scoreExam,
  settleExamClock,
  skipCapstoneSolve,
  slimAudioResponse,
  soundNotMeasured,
  standInOf,
  strokeAnswerText,
  strokeDataForExercises,
  strokeDataReady,
  strokeModeRefusal,
  strokeNotMeasured,
  strokeReveal,
  strokeSeedKept,
  startExamRun,
  writeCodeReceipt,
  type AiTask,
  type CapstoneBody,
  type CapstoneState,
  type ExamBody,
  type ExamClockState,
  type ExamItem,
  type ExamResponse,
  type ExamResultDto,
  type ExamRow,
  type ExamSittingDto,
  type ExamState,
  type ExamTodayDto,
  type ExerciseResponse,
  type GradeAttemptResult,
  type JobHandlerCtx,
  type JobRow,
  type LevelCheckDto,
  type LevelRow,
  type ScoredItem,
  type SkillRow,
  type TaskContext,
} from '@pace/core';
import {
  and,
  attempts,
  capstoneSubmissions,
  contentVersions,
  desc,
  eq,
  examAttempts,
  exams,
  generationJobs,
  inArray,
  lessons,
  mediaAssets,
  newId,
  profiles,
  receipts,
  skills,
  stamp,
  type Db,
  type ExamAnswerJson,
  type ExamMode,
  type ExamTimingJson,
  type SessionMode,
  type Tx,
} from '@pace/db';
import {
  attachProjectPictures,
  clearProjectDraft,
  clearReplacedPictures,
  deliverableKind,
  handInKindProblem,
  handInPictures,
  handInPicturesProblem,
  PictureGone,
  projectForm,
  projectGiven,
  projectHandInDto,
  readHandIn,
  saveProjectDraft,
  storedHandIn,
  sweepProjectPictures,
  takeProjectPicture,
} from './capstone';
import { LIMIT_MESSAGE, toJob } from './dto';
import { gradeExerciseAnswer, gradeProjectHandIn, projectHandInCalls } from './gradeAnswer';
import { attachAnswerMedia, examScope, pictureProblem, removeScopedUpload, removeScopedUploads, scopedUpload, takeUpload, uploadDto, uploadRefused } from './media';
import type { Services } from './services';
import { ACTIVE_JOB, runJobTask } from './skills';

type AttemptRow = typeof examAttempts.$inferSelect;
type SubmissionRow = typeof capstoneSubmissions.$inferSelect;

/** One build, one solve and one review, plus room for a repair or a corrected version's extra review. */
const EXAM_CALLS = 6;
const NOT_UPLOADED = 'One of those pictures was not uploaded for this project. Add it again.';
const GRADING_STOPPED = "Grading didn't finish. Your answers are saved; try again.";
const TIME_UP = 'The time for this exam is up, so it was handed in as it stood.';
const PAUSED = 'This sitting is paused. Carry on with it first.';
/** Skills in these states take no part in what Today offers. */
const INACTIVE = ['paused', 'retired', 'declined'];

const latestExamJob = (db: Db, examId: string, kinds: string[]): JobRow | undefined =>
  db
    .select()
    .from(generationJobs)
    .where(and(eq(generationJobs.refKind, 'exam'), eq(generationJobs.refId, examId), inArray(generationJobs.kind, kinds)))
    .orderBy(desc(generationJobs.createdAt), desc(generationJobs.id))
    .get();
const active = (job: JobRow | undefined): job is JobRow => !!job && ACTIVE_JOB.includes(job.status);

const examOf = (db: Db, levelId: string, mode: ExamMode): ExamRow | undefined => db.select().from(exams).where(and(eq(exams.levelId, levelId), eq(exams.mode, mode))).get();
const sittingsOf = (db: Db, examId: string): AttemptRow[] => db.select().from(examAttempts).where(eq(examAttempts.examId, examId)).orderBy(desc(examAttempts.createdAt), desc(examAttempts.id)).all();
const submissionsOf = (db: Db, examId: string): SubmissionRow[] =>
  db.select().from(capstoneSubmissions).where(eq(capstoneSubmissions.examId, examId)).orderBy(desc(capstoneSubmissions.createdAt), desc(capstoneSubmissions.id)).all();

function bodyOf<T extends ExamBody | CapstoneBody>(db: Db, versionId: string | null): T | undefined {
  return versionId ? (db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get()?.body as T | undefined) : undefined;
}

/** True for a content version that came in a course file: written before this learner had learned anything of its level. */
const cameFromFile = (db: Db, versionId: string | null): boolean => !!versionId && !!db.select({ verification: contentVersions.verification }).from(contentVersions).where(eq(contentVersions.id, versionId)).get()?.verification.imported;

/** The exam's questions in the order they are asked: component by component. */
const orderedItems = (body: ExamBody): { item: ExamItem; componentId: string }[] =>
  body.components.flatMap((c) => c.item_ids.map((id) => ({ item: body.exercises.find((e) => e.id === id), componentId: c.id }))).filter((x): x is { item: ExamItem; componentId: string } => !!x.item);

/**
 * The question a sitting has on screen: the first with no answer yet (`slot`), and the exercise that
 * is asked for it (`asked`), which is its written stand-in once the learner has chosen that.
 */
function onScreen(row: Pick<AttemptRow, 'answers' | 'standIns'>, body: ExamBody | undefined): { slot: ExamItem; asked: ExamItem; index: number } | undefined {
  if (!body) return undefined;
  const items = orderedItems(body);
  const answered = new Set(row.answers.map((a) => a.itemId));
  const index = items.findIndex((x) => !answered.has(x.item.id));
  if (index === -1) return undefined;
  const slot = items[index]!.item;
  return { slot, asked: askedItem(body.exercises, slot, row.standIns), index };
}

/**
 * True once the learner has asked to choose the strokes of this question's character in place of
 * drawing them. It is kept where a sound question's chosen stand-in is kept (`standIns`), and like
 * that choice it is for good: the list shows the shape of the character, so drawing is over.
 */
const choosingStrokes = (row: Pick<AttemptRow, 'standIns'>, slot: ExamItem): boolean => isStrokeExercise(slot) && (row.standIns ?? []).includes(slot.id);

/** How a character to write is put in front of the learner: a check from memory, with nothing of it sent unless they are choosing its strokes. */
const strokeView = (row: Pick<AttemptRow, 'standIns'>, slot: ExamItem, asked: ExamItem) =>
  isStrokeExercise(asked) ? { data: strokeDataForExercises([asked]), check: 'memory' as const, choosing: choosingStrokes(row, slot) } : undefined;

/** The exercise a stored answer is graded as: the question's own, or the stand-in it was answered through. */
const answeredItem = (body: ExamBody, answer: ExamAnswerJson): ExamItem | undefined => body.exercises.find((e) => e.id === (answer.via ?? answer.itemId));

/** What counting a sitting's grading calls needs. Without `paths` and `getAdapter`, a picture is taken to be one a grader can be shown. */
type CallCount = Pick<Services, 'db'> & { paths?: Services['paths']; getAdapter?: Services['getAdapter'] };

/**
 * How many AI calls grading one stored answer still takes. It follows the grading itself step by
 * step (`exam.grade`, `gradeAttempt`, `gradeMediaAttempt`), so that the job holds exactly the calls
 * it will make: two for an answer in words or a picture a grader must look at; none for what code
 * decides, for an answer with nothing in it, and for a picture that code can already tell cannot be
 * shown to a grader; and one fewer for each reading that is already in.
 */
function answerCalls(s: CallCount, item: ExamItem, row: { id: string; response: unknown }, idk: boolean): number {
  const planned = examGraderCalls(item, row.response, idk);
  if (planned === 0) return 0;
  // Nothing written is settled by code, like "I don't know".
  if (!productionText(row.response).trim()) return 0;
  if (isMediaExercise(item) && isMediaResponse(row.response) && mediaAnswerMode(item, row.response) === 'picture' && s.getAdapter) {
    // A picture the engine in use cannot be sent is recorded by code as not measured, and so is an uploaded one whose file has gone or is too small.
    if (s.getAdapter().supportsImages !== true) return 0;
    if (item.type === 'upload_critique' && s.paths) {
      const image = s.db.select().from(mediaAssets).where(and(eq(mediaAssets.attemptId, row.id), eq(mediaAssets.kind, 'upload'))).get();
      if (!image || pictureProblem({ paths: s.paths, getAdapter: s.getAdapter }, image)) return 0;
    }
  }
  return planned - readingsKept(s.db, row.id, 'exam', planned);
}

/** How many AI calls grading the answers that have no grade yet will take, exactly (`answerCalls`). */
function gradingCalls(s: CallCount, body: ExamBody | undefined, answers: readonly ExamAnswerJson[]): number {
  const waiting = answers.filter((a) => !a.receiptId);
  if (!body || waiting.length === 0) return 0;
  const stored = s.db.select({ id: attempts.id, response: attempts.response }).from(attempts).where(inArray(attempts.id, waiting.map((a) => a.attemptId))).all();
  return waiting.reduce((sum, a) => {
    const item = answeredItem(body, a);
    const row = stored.find((r) => r.id === a.attemptId);
    // An answer already known to be unmeasured is recorded by code.
    return sum + (item && row && !a.notMeasured ? answerCalls(s, item, row, a.idk) : 0);
  }, 0);
}

/**
 * Brings a grading job's count of calls up to date: what it reserved, less what grading still
 * needs. A job that was stopped by the day's limit and carries on later then holds exactly the
 * calls that are left, and no more.
 */
function callsCounter(ctx: JobHandlerCtx): (left: number) => void {
  let used = ctx.job.usedCalls;
  return (left) => {
    for (const target = Math.max(0, ctx.job.reservedCalls - left); used < target; used++) ctx.countCall();
  };
}

const isPictureAnswer = (e: ExamItem, r: ExamResponse): boolean => isMediaExercise(e) && isMediaResponse(r) && mediaAnswerMode(e, r) === 'picture';
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The levels of a skill's course that have an exam plan, in order. */
function mappedLevels(db: Db, skillId: string): LevelRow[] {
  const map = latestMap(db, skillId, ['approved']);
  return map ? mapLevels(db, map.id).filter((l) => l.mapState === 'mapped' && !!l.exam && !!l.capstone) : [];
}

/**
 * A sitting that ended with nothing to grade and used its written exam up: it was given up, or its
 * time ran out before anything was answered, under the rule that a written exam is sat once
 * (`policy.one_sitting`, fixed when the sitting starts). It has no result and is no evidence about
 * any idea; another try needs a newly written exam. A sitting from before that rule is not one of
 * these: it could be left and the same exam sat again, and still can.
 */
const usedUp = (a: Pick<AttemptRow, 'status' | 'policy'>): boolean => a.status === 'abandoned' && a.policy.one_sitting === true;

const capstoneDone = (db: Db, cap: ExamRow | undefined): boolean => !!cap && submissionsOf(db, cap.id).some((s) => s.status === 'graded' && s.passed === true);

/** How long a sitting of this exam lasts for this learner, worked out now. Accommodations are read when the sitting starts. */
function timingFor(db: Db, profileId: string, body: ExamBody, policy: { max_total_minutes: number }): ExamTimingJson | null {
  const settings = db.select({ settings: profiles.settings }).from(profiles).where(eq(profiles.id, profileId)).get()?.settings;
  // The questions that are asked. A written stand-in is answered in place of its sound question, never as well, so it adds no time.
  return examTimeAllowed(orderedItems(body).map((x) => x.item), policy, { extendedTime: settings?.extendedTime === true });
}

/**
 * Stores one answer as an attempt, before anything is graded, and returns the sitting's record of it.
 * `e` is the exercise that was answered; `slotId` is the question it counts for, which differs when
 * a sound question was answered through its written stand-in.
 */
function storeAnswer(tx: Tx, row: AttemptRow, e: ExamItem, slotId: string, response: ExamResponse, idk: boolean, at: number, notMeasured?: string): ExamAnswerJson {
  // A numeric key is checked by code, and the grader is told the result rather than left to do sums.
  const key = e.type === 'worked_problem' ? parseNumericAnswer(e.answer.final_answer_md) : null;
  const numeric = response.type === 'worked_problem' && key !== null && !idk ? { ...gradeNumeric(response.final ?? '', key), key } : null;
  const attemptId = newId();
  tx.insert(attempts)
    // For a character to write, the sitting's seed is kept with the answer: strokes that were chosen from the list are read back with it.
    .values({ id: attemptId, createdAt: at, updatedAt: at, profileId: row.profileId, skillId: row.skillId, lessonId: null, contentVersionId: row.examVersionId, itemId: e.id, nodeKey: e.node_id ?? '', context: 'exam', response, result: numeric ? { numeric } : isStrokeExercise(e) ? strokeSeedKept(row.id) : null, submittedAt: at })
    .run();
  // An answer the learner was told could not be measured keeps that decision: it is never graded as anything else.
  return { itemId: slotId, attemptId, idk, receiptId: null, ...(e.id === slotId ? {} : { via: e.id }), ...(notMeasured ? { notMeasured } : {}) };
}

/** What handing a sitting in needs. With `paths`, pictures uploaded for it and never handed in are removed at once; without, the daily sweep removes them. */
type Clock = Pick<Services, 'db' | 'jobs' | 'now'> & { paths?: Services['paths']; getAdapter?: Services['getAdapter'] };

/** Removes a closed sitting's uploads that never became part of an answer. Housekeeping: it never stops a hand-in. */
function clearUploads(s: Clock, row: Pick<AttemptRow, 'id' | 'profileId'>): void {
  if (!s.paths) return;
  try {
    removeScopedUploads({ db: s.db, paths: s.paths }, row.profileId, examScope(row.id));
  } catch {
    /* the sweep at start-up removes what is left */
  }
}

/** Where a sitting's clock stands, as its row holds it. */
const clockOf = (row: AttemptRow): ExamClockState => ({ deadlineAt: row.deadlineAt, pausedAt: row.pausedAt, pauseCount: row.pauseCount, pausedMs: row.pausedMs });
const sameClock = (a: ExamClockState, b: ExamClockState): boolean => a.deadlineAt === b.deadlineAt && a.pausedAt === b.pausedAt && a.pauseCount === b.pauseCount && a.pausedMs === b.pausedMs;

/**
 * Brings an open sitting's stored clock up to date and returns the row as it now stands. A pause
 * that ran past its limit is ended where the limit fell: the clock started again there, by
 * itself, and the deadline moved on by the length of the pause. Everything that reads or changes
 * a sitting does this first, so nobody acts on a pause that is already over.
 */
function settledSitting(s: Pick<Services, 'db' | 'now'>, attemptId: string): AttemptRow | undefined {
  const now = s.now();
  return s.db.transaction((tx) => {
    const row = tx.select().from(examAttempts).where(eq(examAttempts.id, attemptId)).get();
    if (!row || row.status !== 'open' || row.pausedAt === null) return row;
    const next = settleExamClock(clockOf(row), examPauseLimits(row.timing), now);
    if (sameClock(next, clockOf(row))) return row;
    tx.update(examAttempts).set({ ...next, updatedAt: now }).where(and(eq(examAttempts.id, row.id), eq(examAttempts.status, 'open'))).run();
    return { ...row, ...next, updatedAt: now };
  });
}

/**
 * Queues the grading of a handed-in sitting. The job holds exactly the AI calls it will make. With
 * none to make (every answer is graded by code) it holds none, and the job queue then starts it at
 * once: it does not wait for the day's limit, for a plan-limit pause or for other work to finish.
 */
const enqueueGrading = (s: Pick<Services, 'jobs'>, row: AttemptRow, calls: number): void => {
  s.jobs.enqueue({ kind: 'exam.grade', profileId: row.profileId, ref: { kind: 'exam', id: row.examId }, params: { attemptId: row.id }, priority: 0, reservedCalls: Math.max(0, calls) });
};

/**
 * Hands a sitting in because its time is up. The answers already stored stand as they are. What
 * was typed for the question on screen (the draft the browser saved as the learner went) becomes
 * that question's answer, so nothing typed before the deadline is lost. A sitting with no answer
 * and nothing typed is closed with nothing graded: an exam nobody answered is not evidence.
 * Everything happens in one transaction that first checks the sitting is still open, so however
 * many requests arrive together (or a request and the server's own sweep), exactly one of them
 * hands it in. The same transaction checks the clock for itself: a sitting that is paused, or
 * that still has time, is not handed in, whoever asks. Returns whether this call did.
 */
export function handInAtTimeUp(s: Clock, attemptId: string): boolean {
  const { db } = s;
  const now = s.now();
  const closed = db.transaction((tx) => {
    const row = tx.select().from(examAttempts).where(eq(examAttempts.id, attemptId)).get();
    if (!row || row.status !== 'open') return null;
    const clock = settleExamClock(clockOf(row), examPauseLimits(row.timing), now);
    if (clock.pausedAt !== null || !examTimeIsUp(clock.deadlineAt, now)) return null;
    const body = bodyOf<ExamBody>(tx as unknown as Db, row.examVersionId);
    const at = onScreen(row, body);
    let answers = row.answers;
    if (at && row.draft?.itemId === at.asked.id) {
      // What was typed, drawn or recorded for the question on screen is its answer: words, a finished take, a drawing,
      // an uploaded picture. A take that was still being made when the time ended is not among them: it was never saved,
      // and half a rhythm is not a measurement of the rhythm. A saved picture must be one uploaded for this very question.
      // A character that was being written is handed in as far as it got: the strokes made so far, or the choices made so far.
      const saved = examResponseSchema.safeParse(row.draft.response);
      const usable =
        saved.success &&
        examAnswerRefusal(at.asked, saved.data, choosingStrokes(row, at.slot)) === null &&
        draftHoldsAnswer(at.asked, saved.data) &&
        (saved.data.type !== 'upload_critique' || saved.data.image_id === null || !!scopedUpload(tx as unknown as Db, row.profileId, examScope(row.id), at.asked.id, saved.data.image_id));
      if (usable) {
        const answer = storeAnswer(tx, row, at.asked, at.slot.id, saved.data, false, row.draft.savedAt, row.draft.notMeasured);
        attachAnswerMedia(tx as unknown as Db, row.profileId, { attemptId: answer.attemptId, response: saved.data }, now);
        answers = [...answers, answer];
      }
    }
    const status = answers.length > 0 ? ('grading' as const) : ('abandoned' as const);
    tx.update(examAttempts)
      .set({ ...clock, status, answers, draft: null, endedBy: 'time', submittedAt: status === 'grading' ? now : null, error: null, updatedAt: now })
      .where(and(eq(examAttempts.id, row.id), eq(examAttempts.status, 'open')))
      .run();
    return { row, status, body, answers };
  });
  if (!closed) return false;
  clearUploads(s, closed.row);
  if (closed.status === 'grading') enqueueGrading(s, closed.row, gradingCalls(s, closed.body, closed.answers));
  return true;
}

/**
 * Closes every open sitting whose deadline and grace have both passed: for one profile, or for
 * everyone. It is done whenever exams are read, and by the server's own timer (`createExamSweep`)
 * when nobody is looking. Either way the result is the same as handing in at the deadline,
 * because the deadline is stored and nothing is taken after it.
 *
 * A paused sitting is settled first. One still inside its pause is left alone: its clock is
 * standing still. One whose pause ran past its limit has had its clock running again since the
 * limit, and is handed in if that clock has since run out.
 */
export function closeExpiredSittings(s: Clock, profileId?: string): number {
  const now = s.now();
  const open = s.db
    .select({ id: examAttempts.id })
    .from(examAttempts)
    .where(profileId ? and(eq(examAttempts.status, 'open'), eq(examAttempts.profileId, profileId)) : eq(examAttempts.status, 'open'))
    .all();
  return open.filter(({ id }) => {
    const row = settledSitting(s, id);
    return !!row && row.status === 'open' && row.pausedAt === null && examAnswerIsLate(row.deadlineAt, now, row.timing?.grace_ms) && handInAtTimeUp(s, row.id);
  }).length;
}

/**
 * Queues the grading of every handed-in sitting that has no grading job at all. A hand-in stores
 * "handed in" first and queues the job straight after; if that second step failed (the disk was
 * full, say), the sitting would wait for a grade that nothing was going to give, and with nobody
 * looking nobody would press "Grade it again". Only a sitting with no job on record and no error
 * is touched: one whose job failed, was stopped or is waiting keeps the state it has, and the
 * learner decides. The job is safe to run twice, so a doubled one could do no harm.
 */
export function requeueLostGrading(s: Clock): number {
  const waiting = s.db.select().from(examAttempts).where(eq(examAttempts.status, 'grading')).all().filter((row) => row.error === null);
  if (waiting.length === 0) return 0;
  const queued = new Set(
    s.db
      .select({ params: generationJobs.params })
      .from(generationJobs)
      .where(eq(generationJobs.kind, 'exam.grade'))
      .all()
      .map((j) => String(j.params.attemptId)),
  );
  const lost = waiting.filter((row) => !queued.has(row.id));
  for (const row of lost) enqueueGrading(s, row, gradingCalls(s, bodyOf<ExamBody>(s.db, row.examVersionId), row.answers));
  return lost.length;
}

/** How often the server looks for sittings whose time has run out, when nothing else is reading exams. */
export const EXAM_SWEEP_MS = 20_000;

export interface ExamSweep {
  /** Looks once now, then on every tick of the timer. Calling it twice changes nothing. */
  start(): void;
  stop(): void;
}

/**
 * The server's own timer for exams: at start-up and then every `everyMs`, every sitting whose time
 * (and grace) has passed is handed in exactly as the time-up request would, and its grading is
 * queued; a handed-in sitting whose grading was never queued has it queued (`requeueLostGrading`).
 * Grading goes through the job queue like all other background work, so it waits for the
 * daily cap or a plan-limit pause as they do; the hand-in itself needs no AI and never waits.
 * The timer does not keep the process alive, and `stop()` ends it before the database closes.
 * Time is read from `s.now()` only, so a test moves the clock and calls `closeExpiredSittings`.
 */
export function createExamSweep(s: Clock, everyMs: number = EXAM_SWEEP_MS): ExamSweep {
  let timer: NodeJS.Timeout | null = null;
  const look = (): void => {
    // Each step is tried by itself, and again at the next tick if it fails. The reason is logged without any learner text.
    for (const step of [closeExpiredSittings, requeueLostGrading]) {
      try {
        step(s);
      } catch (e) {
        console.error(`Exam sweep failed: ${e instanceof Error ? e.name : 'error'}`);
      }
    }
  };
  return {
    start() {
      if (timer) return;
      look();
      timer = setInterval(look, Math.max(250, everyMs));
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

/** A capstone submission with the receipt that graded it, for the result on screen. */
function capstoneResult(db: Db, sub: SubmissionRow, body: CapstoneBody | undefined): LevelCheckDto['capstone']['result'] {
  const receipt = sub.receiptIds[0] ? db.select().from(receipts).where(eq(receipts.id, sub.receiptIds[0])).get() : undefined;
  const attempt = db.select().from(attempts).where(eq(attempts.id, sub.submissionRef)).get();
  if (!receipt) return null;
  const rubric = body?.capstone.rubric ?? [];
  const given = projectGiven(db, attempt);
  return {
    passed: sub.passed,
    points: receipt.criteria.reduce((sum, c) => sum + c.points_awarded, 0),
    outOf: rubric.reduce((sum, r) => sum + r.points, 0),
    criteria: receipt.criteria.map((c) => ({ criterion: rubric.find((r) => r.id === c.criterion_id)?.criterion ?? c.criterion_id, status: c.status })),
    feedbackLine: receipt.feedbackLine,
    // The words of a written project, or of a description given in place of pictures. Pictures and a program are in `given`.
    text: given && given.type !== 'words' ? '' : productionText(attempt?.response),
    given,
    // A hand-in nobody could read was not judged: it is said so, with the reason, and is never shown as a "not yet".
    notRead: receipt.grade === 'ungradable' ? (receipt.ungradableReason ?? receipt.feedbackLine) : null,
  };
}

/**
 * Where each mapped level's exam and capstone stand. `canSeeImages`: whether the engine in use can
 * be sent a picture, which a project handed in as pictures says before anything is uploaded; left
 * out, nothing is said.
 */
export function levelChecks(db: Db, skill: SkillRow, opts: { canSeeImages?: () => boolean } = {}): LevelCheckDto[] {
  return mappedLevels(db, skill.id).map((level) => {
    const readiness = examReadiness(levelNodes(db, level.id).map((n) => n.state));
    const policy = examPolicy(level.exam!);
    const exam = examOf(db, level.id, 'level_exam');
    const cap = examOf(db, level.id, 'capstone');

    // ---- The exam ----
    const sittings = exam ? sittingsOf(db, exam.id) : [];
    const graded = sittings.filter((a) => a.status === 'graded');
    const passed = graded.find((a) => a.passed === true);
    const live = sittings.find((a) => a.status === 'open' || a.status === 'grading');
    const examJob = exam ? latestExamJob(db, exam.id, ['exam.generate']) : undefined;
    const body = bodyOf<ExamBody>(db, exam?.currentVersionId ?? null);
    // A written exam can be sat once. After that, a retake is a new exam. A sitting that was given up counts as that one sitting.
    const unsat = !!exam && exam.status === 'ready' && !!exam.currentVersionId && !sittings.some((a) => a.examVersionId === exam.currentVersionId && (a.status === 'graded' || usedUp(a)));
    // An exam that came in a course file is there before its level has been learned. Until the level is far enough along it
    // waits unseen, exactly as an exam that has not been written does: it cannot be started, and the page says what is still to do.
    const unused = unsat && !(sittings.length === 0 && !readiness.ready && cameFromFile(db, exam.currentVersionId));
    // The newest sitting that is over: one with a result, or one that was given up.
    const last = sittings.find((a) => a.status === 'graded' || usedUp(a));
    const timing = body && unused ? timingFor(db, skill.profileId, body, policy) : null;
    const asked = body ? orderedItems(body).map((x) => x.item) : [];
    const sound = asked.filter(isAudioExercise).length;
    const picture = asked.filter(isMediaExercise).length;
    const writing = asked.filter(isStrokeExercise).length;
    let state: ExamState;
    if (passed) state = 'passed';
    else if (active(examJob)) state = 'writing';
    else if (live) state = live.status === 'open' ? 'open' : 'grading';
    else if (unused) state = 'ready';
    else if (last && usedUp(last)) state = 'left';
    else if (graded[0]) state = graded[0].result?.outcome === 'deferred' ? 'deferred' : 'failed';
    else if (!readiness.ready) state = 'not_ready';
    else if (exam?.failure) state = 'stopped';
    else state = 'offer';

    // ---- The capstone: it opens once the exam is passed ----
    const subs = cap ? submissionsOf(db, cap.id) : [];
    const capJob = cap ? latestExamJob(db, cap.id, ['exam.generate']) : undefined;
    const capBody = bodyOf<CapstoneBody>(db, cap?.currentVersionId ?? null);
    const lastSub = subs[0];
    let capState: CapstoneState;
    if (subs.some((s) => s.status === 'graded' && s.passed === true)) capState = 'passed';
    else if (!passed) capState = 'locked';
    else if (active(capJob)) capState = 'writing';
    else if (lastSub?.status === 'grading') capState = 'grading';
    else if (lastSub?.status === 'graded') capState = 'not_yet';
    else if (cap?.status === 'ready' && capBody) capState = 'ready';
    else if (cap?.failure) capState = 'stopped';
    else capState = 'offer';
    const gradeJob = cap && capState === 'grading' ? latestExamJob(db, cap.id, ['capstone.grade']) : undefined;
    const showBrief = capBody && (capState === 'ready' || capState === 'grading' || capState === 'not_yet' || capState === 'passed');

    return {
      levelKey: level.levelKey,
      levelName: level.name,
      frameworkEquivalent: level.frameworkEquivalent,
      readiness,
      policy: { minOverall: policy.min_overall, minComponent: policy.min_component, capstoneMin: policy.capstone_min_score },
      exam: {
        state,
        job: examJob && (active(examJob) || state === 'stopped') ? toJob(examJob) : null,
        failure: state === 'stopped' || state === 'failed' || state === 'deferred' || state === 'left' ? (exam?.failure ?? null) : null,
        attemptId: (passed ?? live ?? (state === 'left' ? last : graded[0]))?.id ?? null,
        questions: body && state === 'ready' ? asked.length : null,
        minutes: body && state === 'ready' ? Math.max(1, Math.round(asked.reduce((sum, e) => sum + e.est_minutes, 0))) : null,
        timeAllowedMinutes: state === 'ready' ? (timing?.allowed_minutes ?? null) : null,
        extendedTime: state === 'ready' && timing?.extended_time === true,
        pause: state === 'ready' && timing?.max_pauses && timing.pause_minutes ? { times: timing.max_pauses, minutes: timing.pause_minutes } : null,
        sittings: graded.length,
        performance: state === 'ready' && sound + picture + writing > 0 ? { sound, picture, ...(writing > 0 ? { writing } : {}) } : null,
      },
      capstone: {
        state: capState,
        // While it is being written: the writing. While it is being read: the grading, so the page can say when that is waiting for the day's limit.
        job: capState === 'grading' ? (gradeJob ? toJob(gradeJob) : null) : capJob && active(capJob) ? toJob(capJob) : null,
        failure: capState === 'stopped' ? (cap?.failure ?? null) : null,
        brief: showBrief
          ? {
              title: capBody.capstone.title,
              brief_md: capBody.capstone.brief_md,
              deliverable_md: capBody.capstone.deliverable.description_md,
              self_check_md: capBody.capstone.self_check_md,
              milestones: capBody.capstone.milestones.map((m) => ({ description_md: m.description_md, estMinutes: m.est_minutes })),
              safetyNotes: capBody.capstone.safety_notes,
              estMinutes: capBody.capstone.est_minutes,
              criteria: capBody.capstone.rubric.map((r) => ({ criterion: r.criterion, points: r.points, core: r.core })),
              handIn: projectHandInDto(db, skill.profileId, cap?.id, capBody, opts.canSeeImages?.() !== false),
            }
          : null,
        result: lastSub?.status === 'graded' ? capstoneResult(db, lastSub, capBody) : null,
        error: lastSub?.status === 'grading' ? lastSub.error : null,
      },
      achieved: !!passed && capState === 'passed',
    };
  });
}

/**
 * What Today says about a level's exam and its project: at most one line per level, and never a
 * score or a result. The line is about whatever is next for that level.
 *
 * Until the exam is passed it is about the exam, in order of what matters most now: a sitting
 * under way (its clock is running, or paused), one being graded, a result not yet opened, an exam
 * being written, one written and waiting, one that can be written, one whose writing failed, and
 * last, once per result, a new exam after a result that was not a pass. That offer appears only
 * after the result has been opened, and goes for good when the learner says "not now" or has the
 * new exam written; the skill's page keeps offering it.
 *
 * Once the exam is passed and its result opened, the line is about the project: being graded, a
 * result not yet seen, its brief being written, written and waiting, handed in once and open to be
 * handed in again, a brief that can be written, and one whose writing failed. A project that has
 * passed and been seen leaves nothing to say.
 *
 * Quick mode is reviews only, so there it mentions just the sitting under way.
 */
export function examsToday(s: Clock, profileId: string, mode: SessionMode): ExamTodayDto[] {
  const { db } = s;
  closeExpiredSittings(s, profileId);
  const now = s.now();
  const lines: ExamTodayDto[] = [];
  for (const skill of db.select().from(skills).where(eq(skills.profileId, profileId)).orderBy(desc(skills.updatedAt)).all()) {
    if (INACTIVE.includes(skill.status)) continue;
    for (const check of levelChecks(db, skill)) {
      const e = check.exam;
      const base = { skillId: skill.id, skillTitle: skill.title, levelKey: check.levelKey, levelName: check.levelName, attemptId: null, questions: null, timeAllowedMinutes: null, minutesLeft: null, paused: false };
      const examLine = { ...base, subject: 'exam' as const };
      const projectLine = { ...base, subject: 'project' as const };
      const level = mappedLevels(db, skill.id).find((l) => l.levelKey === check.levelKey);
      const exam = level ? examOf(db, level.id, 'level_exam') : undefined;
      const sittings = exam ? sittingsOf(db, exam.id) : [];
      const open = sittings.find((a) => a.status === 'open');
      // Only the newest result counts: an older one that was never opened is not brought up again after a later sitting.
      const newest = sittings.find((a) => a.status === 'graded');
      const unread = newest?.resultUnread === true ? newest : undefined;
      if (open) {
        const reading = readExamClock(clockOf(open), examPauseLimits(open.timing), now);
        lines.push({ ...examLine, kind: 'open', attemptId: open.id, minutesLeft: reading.remainingMs === null ? null : Math.floor(reading.remainingMs / 60_000), paused: reading.paused });
      } else if (mode === 'quick') continue;
      else if (e.state === 'grading') lines.push({ ...examLine, kind: 'grading', attemptId: e.attemptId });
      else if (unread) lines.push({ ...examLine, kind: 'result', attemptId: unread.id });
      else if (e.state === 'passed') {
        // The exam is behind the learner: the project is what is next for this level.
        const cap = level ? examOf(db, level.id, 'capstone') : undefined;
        const lastSub = cap ? submissionsOf(db, cap.id)[0] : undefined;
        const c = check.capstone.state;
        if (c === 'grading') lines.push({ ...projectLine, kind: 'grading' });
        else if (lastSub?.status === 'graded' && lastSub.resultUnread === true) lines.push({ ...projectLine, kind: 'result' });
        else if (c === 'writing') lines.push({ ...projectLine, kind: 'writing' });
        else if (c === 'ready') lines.push({ ...projectLine, kind: 'ready' });
        else if (c === 'not_yet') lines.push({ ...projectLine, kind: 'open' });
        else if (c === 'offer') lines.push({ ...projectLine, kind: 'offer' });
        else if (c === 'stopped') lines.push({ ...projectLine, kind: 'stopped' });
      } else if (e.state === 'writing') lines.push({ ...examLine, kind: 'writing' });
      else if (e.state === 'ready') lines.push({ ...examLine, kind: 'ready', questions: e.questions, timeAllowedMinutes: e.timeAllowedMinutes });
      else if (e.state === 'offer') lines.push({ ...examLine, kind: 'offer' });
      else if (e.state === 'stopped') lines.push({ ...examLine, kind: 'stopped' });
      // A result that was not a pass, opened, with a new exam allowed: offered once, with no word about how the last one went.
      else if ((e.state === 'failed' || e.state === 'deferred') && newest && newest.resultUnread === false && newest.retakeOfferClosedAt === null) lines.push({ ...examLine, kind: 'retake', attemptId: newest.id });
      // A sitting that was given up (or ran out with nothing answered) used its exam up: a new one is offered once, in the same words.
      else if (e.state === 'left' && sittings.some((a) => a.id === e.attemptId && a.retakeOfferClosedAt === null)) lines.push({ ...examLine, kind: 'retake', attemptId: e.attemptId });
    }
  }
  return lines;
}

/** The result of a graded sitting, with the keys and explanations that may be shown only now. */
function resultView(db: Db, attempt: AttemptRow, body: ExamBody, level: LevelRow): ExamResultDto | null {
  const result = attempt.result;
  if (attempt.status !== 'graded' || !result) return null;
  const strands = new Map((latestMap(db, attempt.skillId, ['approved'])?.outline.strands ?? []).map((s) => [s.id, s.label]));
  const nodeRows = levelNodes(db, level.id);
  const title = (key: string) => nodeRows.find((n) => n.nodeKey === key)?.title ?? key;
  const levelLessons = db.select().from(lessons).where(eq(lessons.levelId, level.id)).all();
  const receiptRows = attempt.answers.some((a) => a.receiptId)
    ? db.select().from(receipts).where(inArray(receipts.id, attempt.answers.map((a) => a.receiptId).filter((id): id is string => !!id))).all()
    : [];
  const answerRows = attempt.answers.length ? db.select().from(attempts).where(inArray(attempts.id, attempt.answers.map((a) => a.attemptId))).all() : [];
  const unanswered = new Set(result.items.filter((i) => i.unanswered).map((i) => i.itemId));
  // Two parts on one strand would otherwise be two rows with the same name.
  const parts = partLabels((attempt.componentScores ?? []).map((c) => strands.get(c.strand) ?? c.strand));
  return {
    outcome: result.outcome,
    overall: result.overall,
    deferredReason: result.deferredReason,
    components: (attempt.componentScores ?? []).map((c, i) => ({ id: c.id, label: parts[i]!, weight: c.weight, score: c.score, met: c.met, questions: c.items, graded: c.graded, recalled: c.recalled })),
    revisit: result.revisit.map((key) => ({ nodeKey: key, title: title(key), lessonId: levelLessons.find((l) => l.nodeKeys.includes(key) && l.status !== 'queued' && l.status !== 'generating')?.id ?? null })),
    items: orderedItems(body).map(({ item: slot }, i) => {
      const answer = attempt.answers.find((a) => a.itemId === slot.id);
      const receipt = receiptRows.find((r) => r.id === answer?.receiptId);
      // What was answered: the question itself, or the written stand-in the learner chose in place of a sound question.
      const item = (answer && answeredItem(body, answer)) ?? slot;
      const response = answerRows.find((a) => a.id === answer?.attemptId)?.response;
      const heard = isAudioExercise(item) ? readAudioResponse(response) : null;
      const drawn = isMediaExercise(item) && isMediaResponse(response) ? response : null;
      // A character that was written: shown as it was drawn, beside how it is written and what code found for each stroke.
      const written = isStrokeExercise(item) && isStrokeResponse(response) ? response : null;
      const strokeData = isStrokeExercise(item) ? strokeDataForExercises([item]) : undefined;
      return {
        number: i + 1,
        nodeTitle: title(item.node_id ?? ''),
        prompt_md: item.prompt_md,
        // A sound answer is shown from what was measured (`given`), never as words; everything else as it was written.
        yourAnswer: answer?.idk || isAudioExercise(item) || isStrokeExercise(item) ? '' : productionText(response),
        form: answer && isPerformanceItem(slot) ? examAnswerForm(item, response) : null,
        given: answer?.idk ? null : heard ? slimAudioResponse(heard) : (drawn ?? written),
        media: isMediaExercise(item) ? publicMedia(item) : null,
        mediaReveal: isMediaExercise(item) ? mediaReveal(item) : null,
        ...(isStrokeExercise(item) ? { strokeReveal: strokeReveal(item, strokeData, answer?.idk ? null : written, attempt.id) } : {}),
        standIn: !!answer?.via,
        unanswered: unanswered.has(slot.id),
        grade: receipt?.grade ?? null,
        feedbackLine: receipt?.feedbackLine ?? '',
        criteria: (receipt?.criteria ?? []).map((c) => ({ criterion: item.rubric.find((r) => r.id === c.criterion_id)?.criterion ?? c.criterion_id, status: c.status })),
        // For a character the key is written out from the stroke data, never from the exam.
        answer_md: isStrokeExercise(item) ? strokeAnswerText(item, strokeData) : answerText(item),
        explanation_md: item.explanation_md,
      };
    }),
    levelAchieved: attempt.passed === true && capstoneDone(db, examOf(db, level.id, 'capstone')),
    timedOut: attempt.endedBy === 'time',
    unanswered: unanswered.size,
  };
}

/** Everything the exam screen may show now. Built field by field: no key, rubric or mark before the result. */
export function sittingView(db: Db, attempt: AttemptRow, now: number, opts: { noImageCall?: () => boolean } = {}): ExamSittingDto {
  const skill = db.select().from(skills).where(eq(skills.id, attempt.skillId)).get()!;
  const exam = getExam(db, attempt.examId);
  const level = mappedLevels(db, attempt.skillId).find((l) => l.id === attempt.levelId)!;
  const body = bodyOf<ExamBody>(db, attempt.examVersionId)!;
  const items = orderedItems(body);
  const answered = new Set(attempt.answers.map((a) => a.itemId));
  const isOpen = attempt.status === 'open';
  const limits = examPauseLimits(attempt.timing);
  const reading = readExamClock(clockOf(attempt), limits, now);
  // While a sitting is paused its question is not sent at all: it is hidden on the server, not only on the screen.
  const paused = isOpen && reading.paused;
  const at = isOpen && !paused ? onScreen(attempt, body) : undefined;
  // What is saved for the question on screen. A sound take comes back without its pitch readings: the page
  // only says that it is there, and "use it" hands in the server's own copy.
  const saved = at && attempt.draft?.itemId === at.asked.id ? examResponseSchema.safeParse(attempt.draft.response) : null;
  const draft = saved?.success ? saved.data : null;
  const heard = draft && isAudioExercise(at!.asked) ? readAudioResponse(draft) : null;
  const picture = draft?.type === 'upload_critique' ? scopedUpload(db, attempt.profileId, examScope(attempt.id), at!.asked.id, draft.image_id) : undefined;
  const job = latestExamJob(db, exam.id, ['exam.grade']);
  return {
    id: attempt.id,
    skillId: skill.id,
    skillTitle: skill.title,
    levelKey: level.levelKey,
    levelName: level.name,
    frameworkEquivalent: level.frameworkEquivalent,
    status: attempt.status,
    intro_md: body.learner_intro_md,
    total: items.length,
    answered: items.filter((x) => answered.has(x.item.id)).length,
    question: at
      ? { number: at.index + 1, exercise: publicExercise(at.asked, attempt.id, undefined, undefined, strokeView(attempt, at.slot, at.asked)), standIn: at.asked.id !== at.slot.id, canStandIn: at.asked.id === at.slot.id && !!standInOf(body.exercises, at.slot) }
      : null,
    job: attempt.status === 'grading' && job ? toJob(job) : null,
    error: attempt.status === 'grading' ? attempt.error : null,
    policy: { minOverall: attempt.policy.min_overall, minComponent: attempt.policy.min_component },
    result: resultView(db, attempt, body, level),
    // The time left is the server's figure, sent fresh with every response. A sitting that is no longer open has none.
    clock:
      attempt.deadlineAt !== null && attempt.timing
        ? {
            allowedMinutes: attempt.timing.allowed_minutes,
            extendedTime: attempt.timing.extended_time,
            remainingMs: isOpen ? (reading.remainingMs ?? 0) : 0,
            pause: {
              paused,
              canPause: isOpen && reading.canPause,
              times: limits.maxPauses,
              used: attempt.pauseCount,
              minutes: attempt.timing.pause_minutes ?? 0,
              leftMs: isOpen ? reading.pauseLeftMs : 0,
              // A sitting that is closed was not paused when it closed: its finished pauses are the whole of it.
              pausedMs: isOpen ? reading.pausedMs : attempt.pausedMs,
            },
          }
        : null,
    draft: at && draft ? { itemId: at.asked.id, response: heard ? slimAudioResponse(heard) : draft } : null,
    draftPicture: picture ? uploadDto(picture) : null,
    notMeasured: draft ? (attempt.draft?.notMeasured ?? null) : null,
    // Asked only when the question on screen is one a grader has to look at.
    noImageCall: !!at && needsImageCall(at.asked) && opts.noImageCall?.() === true,
    endedBy: attempt.endedBy,
    oneSitting: attempt.policy.one_sitting === true,
  };
}

export function registerExamJobs(s: Pick<Services, 'db' | 'jobs' | 'tasks' | 'pauseForRateLimit' | 'now' | 'paths' | 'getAdapter'>): void {
  const { db } = s;

  // One exam or capstone brief: write it, solve its questions blind, review it, apply corrections, publish.
  s.jobs.register('exam.generate', async (ctx) => {
    const examId = ctx.job.refId;
    const on = (kind: string, id: string): TaskContext => ({ profileId: ctx.job.profileId, ref: { kind, id } });
    // A step that fails is reported in fixed words: the real reason can quote a question or its answer.
    const step = async <I extends object, O>(task: AiTask<I, O>, taskCtx: TaskContext, key: string): Promise<void> => {
      try {
        await runJobTask(s, ctx, task, taskCtx, key);
      } catch (e) {
        if (e instanceof JobPaused || e instanceof JobCancelled) throw e;
        throw new Error(EXAM_NOT_WRITTEN);
      }
    };
    try {
      // Everything is read back from the database each pass, so a restart picks up where it stopped.
      for (let pass = 0; pass < 12; pass++) {
        ctx.checkpoint();
        db.transaction((tx) => applyExamReviewDecision(tx, examId, s.now()));
        const next = nextExamStep(db, examId);
        if (next.step === 'done') return;
        if (next.step === 'fail') throw new Error(next.reason);
        const exam = getExam(db, examId);
        const what = exam.mode === 'capstone' ? 'project' : 'exam';
        if (next.step === 'build') {
          const builds = examVersions(db, examId).filter((v) => v.verification.run === exam.run && !v.verification.patchedFrom).length;
          ctx.setStage(builds === 0 ? `Writing your ${what}` : `Writing your ${what} again after its review`, builds === 0 ? 10 : 55);
          await step(examBuildTask, on('exam', examId), `${ctx.job.id}:build:${builds}`);
        } else if (next.step === 'solve') {
          if (exam.mode === 'capstone') {
            db.transaction((tx) => skipCapstoneSolve(tx, next.versionId, s.now()));
            continue;
          }
          ctx.setStage('Answering every question without seeing the answers', 45);
          await step(examSolveTask, on('content', next.versionId), `${ctx.job.id}:solve:${next.versionId}`);
        } else {
          ctx.setStage(`Reviewing the ${what} independently`, 75);
          await step(examReviewTask, on('content', next.versionId), `${ctx.job.id}:review:${next.versionId}`);
        }
      }
      throw new Error('This needed too many steps to verify.');
    } catch (e) {
      if (e instanceof JobPaused) throw e;
      const reason = e instanceof JobCancelled ? 'Stopped before it was finished.' : e instanceof Error ? e.message : String(e);
      // The exam is gone if its skill was deleted meanwhile.
      if (db.select({ id: exams.id }).from(exams).where(eq(exams.id, examId)).get()) db.transaction((tx) => failExam(tx, examId, reason, s.now()));
      throw e;
    }
  });

  /** Turns a grade that could not be had into what the job runner expects. */
  const orStop = (graded: GradeAttemptResult): Extract<GradeAttemptResult, { status: 'graded' }> => {
    if (graded.status === 'graded') return graded;
    if (graded.reason === 'rate_limited') {
      s.pauseForRateLimit(graded.resetsAt);
      throw new JobPaused(LIMIT_MESSAGE);
    }
    if (graded.reason === 'budget') throw new JobPaused(graded.errors[0] ?? 'Daily usage cap reached.');
    if (graded.reason === 'cancelled') throw new JobCancelled();
    throw new Error(GRADING_STOPPED);
  };

  // A handed-in sitting: each answer is graded by code or by two blind graders, each grade is a
  // receipt on the idea it tested, and then code applies the policy. Safe to run again: an answer
  // that already has its receipt is not graded twice, and a sitting is finished exactly once.
  // A sound or a picture answer goes where every such answer goes (`gradeAnswer.ts`): code for what
  // a device measured and for a marked-up picture, the image grader for any other picture, the
  // blind grader for a picture question answered in words. A picture's calls are AI calls like the
  // rest: when the day's limit is reached the job is paused, the answers stay saved, and the
  // sitting is finished when the limit lets it go on.
  s.jobs.register('exam.grade', async (ctx) => {
    const attemptId = String(ctx.job.params.attemptId);
    const setError = (error: string | null) => db.update(examAttempts).set({ error, updatedAt: s.now() }).where(and(eq(examAttempts.id, attemptId), eq(examAttempts.status, 'grading'))).run();
    // Every reading is made out of the calls this job holds (`jobId`), and the count of calls made is kept in step with what is left to make.
    const count = callsCounter(ctx);
    const countCalls = (): void => {
      const now = db.select().from(examAttempts).where(eq(examAttempts.id, attemptId)).get();
      if (now) count(gradingCalls(s, bodyOf<ExamBody>(db, now.examVersionId), now.answers));
    };
    try {
      const first = db.select().from(examAttempts).where(eq(examAttempts.id, attemptId)).get();
      if (!first || first.status !== 'grading') return;
      const body = bodyOf<ExamBody>(db, first.examVersionId);
      if (!body) throw new Error(GRADING_STOPPED);
      for (const [i, answer] of first.answers.entries()) {
        ctx.checkpoint();
        ctx.setStage(`Grading answer ${i + 1} of ${first.answers.length}`, 5 + (i / first.answers.length) * 90);
        const item = answeredItem(body, answer);
        const stored = db.select().from(attempts).where(eq(attempts.id, answer.attemptId)).get();
        if (!item || !stored) continue;
        let graded: GradeAttemptResult;
        if (answer.notMeasured) {
          // The learner was told during the sitting that this could not be measured, and left it. That stands: it is
          // recorded as not measured, with the reason they were given, and no grader is asked.
          graded = writeCodeReceipt(db, stored.id, 'exam', false, answer.notMeasured, { now: s.now(), notes: 'Not measured: found unmeasurable during the sitting and left as it was.', notMeasured: answer.notMeasured });
        } else if (isPerformanceItem(item)) {
          graded = await gradeExerciseAnswer(s, item, stored.id, 'exam', { alwaysSecond: true, jobId: ctx.job.id });
        } else if (isOpenType(item.type)) {
          // Every open answer of a level exam is read by two independent graders; the lower grade stands.
          graded = await gradeAttempt({ db, tasks: s.tasks, now: s.now }, stored.id, 'exam', { alwaysSecond: true, jobId: ctx.job.id });
        } else {
          const correct = !answer.idk && gradeDeterministic(item, stored.response as ExerciseResponse).correct;
          graded = writeCodeReceipt(db, stored.id, 'exam', correct, '', { now: s.now() });
        }
        const done = orStop(graded);
        // The sitting is read again each time: the grader may have taken a while.
        const latest = db.select().from(examAttempts).where(eq(examAttempts.id, attemptId)).get();
        if (!latest || latest.status !== 'grading') return;
        db.update(examAttempts)
          .set({ answers: latest.answers.map((a) => (a.itemId === answer.itemId ? { ...a, receiptId: done.receiptId } : a)), updatedAt: s.now() })
          .where(and(eq(examAttempts.id, attemptId), eq(examAttempts.status, 'grading')))
          .run();
        countCalls();
      }
      db.transaction((tx) => {
        const latest = tx.select().from(examAttempts).where(eq(examAttempts.id, attemptId)).get();
        // A result for a sitting that is no longer waiting for one is dropped.
        if (!latest || latest.status !== 'grading') return;
        const level = mappedLevels(tx as unknown as Db, latest.skillId).find((l) => l.id === latest.levelId);
        if (!level?.exam) return;
        const ids = latest.answers.map((a) => a.receiptId).filter((id): id is string => !!id);
        const rows = ids.length ? tx.select().from(receipts).where(inArray(receipts.id, ids)).all() : [];
        const items: ScoredItem[] = orderedItems(body).map(({ item, componentId }) => {
          const answer = latest.answers.find((a) => a.itemId === item.id);
          // A question the clock cut off has no answer and no receipt: it earns nothing, and is no evidence about its idea.
          if (!answer && latest.endedBy === 'time') return { itemId: item.id, nodeKey: item.node_id ?? '', componentId, grade: 'lapsed', score: 0, unanswered: true };
          const receipt = rows.find((r) => r.id === answer?.receiptId);
          return { itemId: item.id, nodeKey: item.node_id ?? '', componentId, grade: receipt?.grade ?? null, score: receipt ? receipt.score : null };
        });
        const scored = scoreExam(latest.policy, level.exam.components, items, levelNodes(tx as unknown as Db, level.id).map((n) => n.nodeKey));
        const now = s.now();
        tx.update(examAttempts)
          .set({ status: 'graded', componentScores: scored.components, result: scored.result, passed: scored.passed, gradedAt: now, error: null, resultUnread: true, updatedAt: now })
          .where(and(eq(examAttempts.id, attemptId), eq(examAttempts.status, 'grading')))
          .run();
      });
    } catch (e) {
      if (e instanceof JobPaused) {
        // The first of an answer's two readings may be in. It is not made again, so it is counted as made.
        countCalls();
        throw e;
      }
      // The same when grading fails or is stopped: a reading that is in stays in, and the next try does not make it again.
      // (The count is bookkeeping. If it cannot be made, the failure itself is still what is recorded and thrown.)
      try {
        countCalls();
      } catch {
        // Nothing to add.
      }
      setError(e instanceof JobCancelled ? 'Grading was stopped. Your answers are saved.' : GRADING_STOPPED);
      throw e;
    }
  });

  // A handed-in capstone: graded as a whole against its rubric, read twice with the lower grade standing, then judged by
  // code. Who reads it depends on how it was handed in (`gradeProjectHandIn`): the image grader for pictures, the blind
  // grader for words and for a program. A hand-in that could not be read at all is stored as that, never as a "not yet".
  s.jobs.register('capstone.grade', async (ctx) => {
    const submissionId = String(ctx.job.params.submissionId);
    const waiting = and(eq(capstoneSubmissions.id, submissionId), eq(capstoneSubmissions.status, 'grading'));
    const count = callsCounter(ctx);
    let ref: string | null = null;
    try {
      const sub = db.select().from(capstoneSubmissions).where(eq(capstoneSubmissions.id, submissionId)).get();
      if (!sub || sub.status !== 'grading') return;
      const level = mappedLevels(db, sub.skillId).find((l) => l.id === sub.levelId);
      if (!level?.exam) return;
      ref = sub.submissionRef;
      ctx.setStage('Reading your project against its rubric', 30);
      const done = orStop(await gradeProjectHandIn(s, sub.submissionRef, ctx.job.id));
      count(0);
      const now = s.now();
      db.update(capstoneSubmissions)
        .set({ status: 'graded', receiptIds: done.receiptId ? [done.receiptId] : [], score: done.judged.score, passed: capstonePassed(examPolicy(level.exam), done.judged.grade, done.judged.score), error: null, resultUnread: true, updatedAt: now })
        .where(waiting)
        .run();
    } catch (e) {
      if (e instanceof JobPaused) {
        // A first reading that is in is not made again: the job carries on holding only the call that is left.
        if (ref) count(projectHandInCalls(s, ref));
        throw e;
      }
      try {
        if (ref) count(projectHandInCalls(s, ref));
      } catch {
        // The count is bookkeeping: the failure itself is what is recorded and thrown.
      }
      db.update(capstoneSubmissions).set({ error: e instanceof JobCancelled ? 'Grading was stopped. Your project is saved.' : "Grading didn't finish. Your project is saved; try again.", updatedAt: s.now() }).where(waiting).run();
      throw e;
    }
  });
}

export function registerExamRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  // Pictures of a hand-in that a later hand-in replaced, left behind if the app stopped in between, are cleared when it starts.
  try {
    sweepProjectPictures(s);
  } catch {
    /* housekeeping only */
  }
  const ownSkill = (c: Context): SkillRow | undefined => {
    const profileId = activeProfileId(c);
    if (!profileId) return undefined;
    return db.select().from(skills).where(and(eq(skills.id, c.req.param('id') ?? ''), eq(skills.profileId, profileId))).get();
  };
  /** The skill and one of its mapped levels, if both belong to the profile this window is using. */
  const ownLevel = (c: Context): { skill: SkillRow; level: LevelRow } | undefined => {
    const skill = ownSkill(c);
    const level = skill ? mappedLevels(db, skill.id).find((l) => l.levelKey === c.req.param('levelKey')) : undefined;
    return skill && level ? { skill, level } : undefined;
  };
  /** The profile's own sitting, with its clock brought up to date: a pause that ran past its limit has ended. */
  const ownSitting = (c: Context): AttemptRow | undefined => {
    const profileId = activeProfileId(c);
    const row = db.select().from(examAttempts).where(eq(examAttempts.id, c.req.param('attemptId') ?? '')).get();
    if (!profileId || row?.profileId !== profileId) return undefined;
    return settledSitting(s, row.id);
  };
  const noLevel = (c: Context) => c.json({ error: 'There is no exam for that level.' }, 404);
  const noSitting = (c: Context) => c.json({ error: 'No such exam sitting.' }, 404);
  const refuse = (c: Context, error: string) => c.json({ error }, 409);
  /**
   * Where a skill's exams stand now. A sitting whose time ran out while nobody was looking is
   * handed in first. This is what the course page shows, and a project's result is shown nowhere
   * else, so sending it counts as the result being seen: Today stops saying one is ready.
   */
  const canSeeImages = (): boolean => s.getAdapter().supportsImages === true;
  const checks = (c: Context, skill: SkillRow) => {
    closeExpiredSittings(s, skill.profileId);
    const dto = levelChecks(db, skill, { canSeeImages });
    db.update(capstoneSubmissions)
      .set({ resultUnread: false })
      .where(and(eq(capstoneSubmissions.skillId, skill.id), eq(capstoneSubmissions.status, 'graded'), eq(capstoneSubmissions.resultUnread, true)))
      .run();
    return c.json(dto);
  };
  const freshSitting = (id: string): AttemptRow => db.select().from(examAttempts).where(eq(examAttempts.id, id)).get()!;
  // A picture can be judged only while an AI call is left today; the page says so before anything is drawn.
  const noImageCall = (): boolean => !s.budget.check(1).ok;
  const view = (id: string): ExamSittingDto => sittingView(db, freshSitting(id), s.now(), { noImageCall });
  /**
   * The profile's own sitting as it stands now. If its time, and the grace after it, have passed,
   * it is handed in before anything else is done with it: nothing is taken after the deadline.
   * A sitting that is paused has a clock that stands still, so it is never late.
   */
  const liveSitting = (c: Context): AttemptRow | undefined => {
    const row = ownSitting(c);
    if (!row || row.status !== 'open' || row.pausedAt !== null || !examAnswerIsLate(row.deadlineAt, s.now(), row.timing?.grace_ms)) return row;
    handInAtTimeUp(s, row.id);
    return freshSitting(row.id);
  };
  /** Why a sitting that is no longer open takes nothing more. */
  const closedReason = (row: AttemptRow): string => (row.endedBy === 'time' ? TIME_UP : 'This sitting has been handed in.');
  /** The typed words a request may carry for the question on screen: stored as the draft only if they are for that question and of its kind. */
  const draftFrom = (row: AttemptRow, typed: { itemId: string; response: ExamResponse } | undefined, now: number): AttemptRow['draft'] | undefined => {
    if (!typed) return undefined;
    const at = onScreen(row, bodyOf<ExamBody>(db, row.examVersionId));
    if (!at || typed.itemId !== at.asked.id || typed.response.type !== at.asked.type) return undefined;
    // A character is saved as it is being answered: drawn, or chosen once the learner has asked for the list. Never a skip.
    if (isStrokeResponse(typed.response) && (typed.response.skipped || strokeModeRefusal(typed.response, choosingStrokes(row, at.slot)) !== null)) return undefined;
    // A picture may be named only if it was uploaded for this question in this sitting.
    if (typed.response.type === 'upload_critique' && typed.response.image_id !== null && !scopedUpload(db, row.profileId, examScope(row.id), at.asked.id, typed.response.image_id)) return undefined;
    // The same take or picture as the one already saved keeps what is known about it: that it could not be measured.
    if (row.draft?.itemId === at.asked.id && sameJson(row.draft.response, typed.response)) return row.draft;
    return { itemId: at.asked.id, response: typed.response, savedAt: now };
  };
  const stillOpen = (row: AttemptRow) => and(eq(examAttempts.id, row.id), eq(examAttempts.status, 'open'));

  /** The exam row of a level, made the first time it is needed. */
  const ensure = (skill: SkillRow, level: LevelRow, mode: ExamMode): ExamRow => {
    const existing = examOf(db, level.id, mode);
    if (existing) return existing;
    const meta = stamp(s.now());
    db.insert(exams).values({ ...meta, profileId: skill.profileId, skillId: skill.id, levelId: level.id, mode, status: 'queued', currentVersionId: null, failure: null, run: 0 }).run();
    return getExam(db, meta.id);
  };
  const write = (skill: SkillRow, exam: ExamRow): void => {
    db.transaction((tx) => startExamRun(tx, exam.id, s.now()));
    s.jobs.enqueue({ kind: 'exam.generate', profileId: skill.profileId, ref: { kind: 'exam', id: exam.id }, params: { skillId: skill.id }, priority: 1, reservedCalls: EXAM_CALLS });
  };

  app.get('/api/skills/:id/exams', (c) => {
    const skill = ownSkill(c);
    return skill ? checks(c, skill) : c.json({ error: 'No such skill.' }, 404);
  });

  // Has the level's exam written: a first one once the level is far enough along, or a new one after a sitting.
  app.post('/api/skills/:id/levels/:levelKey/exam/prepare', (c) => {
    const found = ownLevel(c);
    if (!found) return noLevel(c);
    const { skill, level } = found;
    closeExpiredSittings(s, skill.profileId);
    const check = levelChecks(db, skill).find((l) => l.levelKey === level.levelKey)!;
    switch (check.exam.state) {
      case 'not_ready':
        return refuse(c, "This exam opens once every idea in the level has been taught and most of them are mastered.");
      case 'passed':
        return refuse(c, "You've already passed this exam.");
      case 'writing':
        return refuse(c, 'This exam is already being written.');
      case 'ready':
        return refuse(c, 'This exam is written and waiting for you.');
      case 'open':
      case 'grading':
        return refuse(c, 'Finish the sitting that is under way first.');
      default:
        // offer, stopped, failed, deferred or left: a first exam, another try at writing it, or a new exam made of new questions.
        write(skill, ensure(skill, level, 'level_exam'));
        return checks(c, skill);
    }
  });

  // Starts a sitting on the written exam. One sitting per written exam: a retake needs a new one, and so does
  // another try after a sitting that was given up. Asked again while a sitting is under way (from the course page,
  // Today, another window, or after the page was closed), it gives back that same sitting, with the same clock
  // still running and the pauses it has had: nothing here starts a sitting over.
  app.post('/api/skills/:id/levels/:levelKey/exam/start', (c) => {
    const found = ownLevel(c);
    if (!found) return noLevel(c);
    const { skill, level } = found;
    closeExpiredSittings(s, skill.profileId);
    const check = levelChecks(db, skill).find((l) => l.levelKey === level.levelKey)!;
    const exam = examOf(db, level.id, 'level_exam');
    // A sitting already under way is opened again as it is: its clock started when it started.
    if (check.exam.state === 'open' && check.exam.attemptId) return c.json(view(check.exam.attemptId));
    const body = bodyOf<ExamBody>(db, exam?.currentVersionId ?? null);
    if (check.exam.state !== 'ready' || !exam?.currentVersionId || !body) return refuse(c, 'There is no written exam to start right now.');
    // The clock is the server's: the start is now, and the deadline is fixed here, once, with the
    // learner's accommodations as they are at this moment. Nothing the browser sends can move it.
    const now = s.now();
    const meta = stamp(now);
    const policy = examPolicy(level.exam!);
    const timing = timingFor(db, skill.profileId, body, policy);
    // A character whose strokes were shown as a list in an earlier sitting of this same written exam (one that was left, or
    // that ran out of time with nothing answered) is still answered by choosing: the shape has been seen, and leaving the
    // sitting does not unsee it. A sound question's chosen stand-in is not carried over: it showed nothing.
    const shown = new Set(sittingsOf(db, exam.id).filter((a) => a.examVersionId === exam.currentVersionId).flatMap((a) => a.standIns ?? []));
    const choosing = body.exercises.filter((e) => isStrokeExercise(e) && shown.has(e.id)).map((e) => e.id);
    db.insert(examAttempts)
      .values({ ...meta, profileId: skill.profileId, skillId: skill.id, levelId: level.id, examId: exam.id, examVersionId: exam.currentVersionId, status: 'open', answers: [], policy, startedAt: now, deadlineAt: examDeadline(now, timing), timing, ...(choosing.length > 0 ? { standIns: choosing } : {}) })
      .run();
    return c.json(view(meta.id), 201);
  });

  app.get('/api/exams/:attemptId', (c) => {
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    const dto = sittingView(db, row, s.now(), { noImageCall });
    // Opening a graded sitting is reading its result: Today stops saying one is ready.
    if (row.status === 'graded' && row.resultUnread) db.update(examAttempts).set({ resultUnread: false }).where(eq(examAttempts.id, row.id)).run();
    return c.json(dto);
  });

  // One answer, stored before anything is graded. Nothing comes back about it until the result.
  app.post('/api/exams/:attemptId/answer', async (c) => {
    // The body is read first; from here to the save nothing waits, so the state checked is the state changed.
    // `saved`: hand in what the sitting already holds for this question (a take or a picture saved before a
    // pause or a reload, or one that could not be measured and is being left as it is).
    const parsed = z
      .object({ itemId: z.string().max(40), response: examResponseSchema.optional(), idk: z.boolean().optional(), saved: z.boolean().optional() })
      .safeParse(await c.req.json().catch(() => null));
    // An answer that arrives after the deadline and its grace is refused, and the sitting is handed in as it stood.
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    if (!parsed.success || (!parsed.data.idk && !parsed.data.saved && !parsed.data.response)) return c.json({ error: "That answer isn't valid." }, 400);
    if (row.status !== 'open') return refuse(c, closedReason(row));
    if (row.pausedAt !== null) return refuse(c, PAUSED);
    const at = onScreen(row, bodyOf<ExamBody>(db, row.examVersionId));
    if (!at) return refuse(c, 'Every question has an answer. Hand the exam in when you are ready.');
    // The answer must be for the question on screen: a repeated or late one is refused, not re-aimed.
    if (parsed.data.itemId !== at.asked.id) return refuse(c, 'That question already has an answer. Here is the next one.');
    const e = at.asked;
    const idk = parsed.data.idk === true;
    const kept = parsed.data.saved && !idk && row.draft?.itemId === e.id ? examResponseSchema.safeParse(row.draft.response) : null;
    if (parsed.data.saved && !idk && !kept?.success) return refuse(c, 'There is nothing saved for this question to hand in.');
    const response: ExamResponse = idk ? blankExamResponse(e) : kept?.success ? kept.data : parsed.data.response!;
    // An exam has no "later" and no skip, and an answer has the shape of its question.
    const why = examAnswerRefusal(e, response, choosingStrokes(row, at.slot));
    if (why) return c.json({ error: why }, 400);
    const now = s.now();
    const scope = examScope(row.id);
    const upload = response.type === 'upload_critique' && response.image_id !== null ? scopedUpload(db, row.profileId, scope, e.id, response.image_id) : undefined;
    if (response.type === 'upload_critique' && response.image_id !== null && !upload) return c.json({ error: 'That picture was not uploaded for this question. Choose it again.' }, 400);
    // A take or a picture that code can already tell could not be measured is not stored as the answer: it is kept
    // beside the question with the reason, so the learner can make it again, answer in writing instead, or leave it.
    // Nothing here says whether an answer was right. One that is being left as it is has been through this already.
    const leaving = !!kept?.success && typeof row.draft?.notMeasured === 'string';
    // A character whose stroke data has gone from this computer cannot be checked however it is written, so there is
    // nothing to make again: it is recorded at once as not measured, and the sitting moves on.
    const noStrokeData = !idk && isStrokeExercise(e) && isStrokeResponse(response) && !strokeDataReady(e) ? strokeNotMeasured(e, response, row.id) : null;
    if (!idk && !leaving && !noStrokeData) {
      const notMeasured =
        soundNotMeasured(e, response) ?? (isPictureAnswer(e, response) ? pictureProblem(s, upload ?? null) : null) ?? (isStrokeExercise(e) && isStrokeResponse(response) ? strokeNotMeasured(e, response, row.id) : null);
      if (notMeasured) {
        db.update(examAttempts).set({ draft: { itemId: e.id, response, savedAt: now, notMeasured }, updatedAt: now }).where(stillOpen(row)).run();
        return c.json(view(row.id));
      }
    }
    db.transaction((tx) => {
      const answer = storeAnswer(tx, row, e, at.slot.id, response, idk, now, leaving ? row.draft?.notMeasured : (noStrokeData ?? undefined));
      // An uploaded picture now belongs to the answer that names it.
      attachAnswerMedia(tx as unknown as Db, row.profileId, { attemptId: answer.attemptId, response }, now);
      // The draft was for this question; it is not carried to the next one.
      tx.update(examAttempts).set({ answers: [...row.answers, answer], draft: null, updatedAt: now }).where(stillOpen(row)).run();
    });
    // A picture uploaded for this question and not handed in (it was answered in words, say) is not kept.
    if (e.type === 'upload_critique') removeScopedUploads(s, row.profileId, scope, e.id);
    return c.json(view(row.id));
  });

  // "Do the other question instead": the written stand-in of the sound question on screen is asked in its place.
  // Once chosen it is the question that counts; what was recorded for the sound question is dropped. Asking twice changes nothing.
  // For a character to write, the same request is "Choose the strokes instead": the question stays, and from now on it is
  // answered by choosing each stroke from a list. That list shows the shape of the character, so there is no going back
  // to drawing, and what was drawn so far is dropped.
  app.post('/api/exams/:attemptId/stand-in', async (c) => {
    const parsed = z.object({ itemId: z.string().max(40) }).safeParse(await c.req.json().catch(() => null));
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    if (row.status !== 'open') return refuse(c, closedReason(row));
    if (row.pausedAt !== null) return refuse(c, PAUSED);
    const body = bodyOf<ExamBody>(db, row.examVersionId);
    const at = onScreen(row, body);
    if (!parsed.success || !body || !at || (parsed.data.itemId !== at.slot.id && parsed.data.itemId !== at.asked.id)) return refuse(c, 'That question is not the one on screen.');
    if (at.asked.id !== at.slot.id || choosingStrokes(row, at.slot)) return c.json(view(row.id));
    if (isStrokeExercise(at.slot)) {
      if (!strokeDataReady(at.slot)) return refuse(c, 'The strokes of this character can’t be shown on this computer.');
    } else if (!standInOf(body.exercises, at.slot)) return refuse(c, 'This question has no written question to do instead.');
    const now = s.now();
    db.update(examAttempts).set({ standIns: [...(row.standIns ?? []), at.slot.id], draft: null, updatedAt: now }).where(stillOpen(row)).run();
    return c.json(view(row.id));
  });

  // A picture for the upload question on screen. The body is the file itself; which question it answers is in the
  // address, as an id, and must be the one on screen in this sitting. It is kept with the sitting (`scope`), checked
  // and stripped exactly as in a lesson, and removed if it never becomes part of an answer.
  app.post('/api/exams/:attemptId/uploads', async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    if (row.status !== 'open') return refuse(c, closedReason(row));
    if (row.pausedAt !== null) return refuse(c, PAUSED);
    const at = onScreen(row, bodyOf<ExamBody>(db, row.examVersionId));
    if (!at || at.asked.type !== 'upload_critique' || at.asked.id !== c.req.query('item')) return c.json({ error: 'There is no question here that takes a picture.' }, 400);
    const scope = examScope(row.id);
    const taken = await takeUpload(s, { profileId: row.profileId, skillId: row.skillId, lessonId: null, itemId: at.asked.id, scope }, bytes);
    // The picture was being checked for a moment: if the sitting closed or moved on meanwhile, it is not kept.
    const after = freshSitting(row.id);
    if (after.status !== 'open' || onScreen(after, bodyOf<ExamBody>(db, after.examVersionId))?.asked.id !== at.asked.id) {
      // Only the picture this request made: another question's picture, uploaded meanwhile, is not this request's to remove.
      if (taken.ok) removeScopedUpload(s, row.profileId, scope, taken.picture.id);
      return refuse(c, after.status === 'open' ? 'That question already has an answer.' : closedReason(after));
    }
    return taken.ok ? c.json(taken.picture, 201) : uploadRefused(c, taken.refusal);
  });

  // What is typed so far for the question on screen, saved as the learner goes. It is never graded
  // as it is; it becomes the question's answer only if the time runs out before one is given.
  // Nothing comes back but the time left. Like an answer, it is refused once the deadline and its grace have passed.
  app.post('/api/exams/:attemptId/draft', async (c) => {
    const parsed = z.object({ itemId: z.string().max(40), response: examResponseSchema, pauses: z.number().int().min(0).max(1000).optional() }).safeParse(await c.req.json().catch(() => null));
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    if (!parsed.success) return c.json({ error: "That draft isn't valid." }, 400);
    if (row.status !== 'open') return refuse(c, closedReason(row));
    // The pause request itself carried the words as they were; a save that lands after it is an older one.
    if (row.pausedAt !== null) return refuse(c, PAUSED);
    // The same holds after the sitting has been carried on with: a save says how many pauses its page
    // knew of, and one sent before the latest pause began is older than the words that pause saved.
    // The count is the server's own, so no browser clock is trusted for the order.
    if (parsed.data.pauses !== undefined && parsed.data.pauses < row.pauseCount) return refuse(c, 'That save is from before the pause, so it was not kept.');
    const at = onScreen(row, bodyOf<ExamBody>(db, row.examVersionId));
    if (!at || parsed.data.itemId !== at.asked.id) return refuse(c, 'That question already has an answer.');
    if (parsed.data.response.type !== at.asked.type) return c.json({ error: 'That draft does not fit this question.' }, 400);
    const now = s.now();
    const draft = draftFrom(row, parsed.data, now);
    if (!draft) return c.json({ error: 'That draft does not fit this question.' }, 400);
    db.update(examAttempts).set({ draft, updatedAt: now }).where(stillOpen(row)).run();
    return c.json({ saved: true, remainingMs: examTimeLeft(row.deadlineAt, now) });
  });

  // The browser's countdown has reached zero. The server decides whether the time is really up, by
  // its own clock; if it is, the sitting is handed in as it stands. Asking twice changes nothing.
  // The request may carry what is typed at that instant for the question on screen. Inside the
  // grace it replaces the saved draft before the hand-in, in the same step, so the last words and
  // the hand-in cannot arrive in the wrong order. After the grace the sitting is already closed and
  // the words are not read.
  app.post('/api/exams/:attemptId/timeup', async (c) => {
    const typed = z.object({ itemId: z.string().max(40), response: examResponseSchema }).safeParse(await c.req.json().catch(() => null));
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    if (row.status === 'open') {
      const now = s.now();
      if (row.pausedAt !== null) return refuse(c, 'This sitting is paused, so its clock is standing still.');
      if (!examTimeIsUp(row.deadlineAt, now)) return refuse(c, row.deadlineAt === null ? 'This sitting has no time limit.' : 'There is still time on the clock.');
      const draft = draftFrom(row, typed.success ? typed.data : undefined, now);
      if (draft) db.update(examAttempts).set({ draft, updatedAt: now }).where(and(eq(examAttempts.id, row.id), eq(examAttempts.status, 'open'))).run();
      handInAtTimeUp(s, row.id);
    }
    return c.json(view(row.id));
  });

  // A pause: the clock stops and the question is no longer sent, until the learner carries on or
  // the sitting's pause time runs out, whichever comes first. The request may carry what is typed
  // at that instant; it is saved in the same step, before the question is hidden, so nothing typed
  // is lost and an older save that lands afterwards is refused. Asking twice changes nothing and
  // is not counted twice.
  app.post('/api/exams/:attemptId/pause', async (c) => {
    const typed = z.object({ itemId: z.string().max(40), response: examResponseSchema }).safeParse(await c.req.json().catch(() => null));
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    if (row.status !== 'open') return refuse(c, closedReason(row));
    const now = s.now();
    const limits = examPauseLimits(row.timing);
    const why = examPauseRefusal(clockOf(row), limits, now);
    if (why === 'paused') return c.json(view(row.id));
    if (why === 'untimed') return refuse(c, 'This sitting has no clock, so there is nothing to pause. You can close it and carry on later.');
    if (why === 'time_up') return refuse(c, 'The time is up, so there is nothing left to pause.');
    if (why === 'none_left') {
      return refuse(c, limits.maxPauses === 0 ? 'This sitting can’t be paused.' : row.pauseCount >= limits.maxPauses ? 'This sitting’s pauses are used up. The clock keeps running.' : 'This sitting’s pause time is used up. The clock keeps running.');
    }
    const draft = draftFrom(row, typed.success ? typed.data : undefined, now);
    db.update(examAttempts)
      .set({ ...pauseExamClock(clockOf(row), limits, now), ...(draft ? { draft } : {}), updatedAt: now })
      .where(and(eq(examAttempts.id, row.id), eq(examAttempts.status, 'open')))
      .run();
    return c.json(view(row.id));
  });

  // Carrying on after a pause: the clock starts again with exactly the time that was left, because
  // the deadline moves on by as long as the pause lasted. A sitting whose clock is already running
  // (the pause ran out by itself, or this was asked twice) is returned as it stands.
  app.post('/api/exams/:attemptId/resume', (c) => {
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    if (row.status !== 'open') return refuse(c, closedReason(row));
    if (row.pausedAt !== null) {
      const now = s.now();
      db.update(examAttempts)
        .set({ ...resumeExamClock(clockOf(row), examPauseLimits(row.timing), now), updatedAt: now })
        .where(and(eq(examAttempts.id, row.id), eq(examAttempts.status, 'open')))
        .run();
    }
    return c.json(view(row.id));
  });

  // "Not now" to Today's offer of a new exam after a result that was not a pass. The offer is made
  // once per result: after this Today does not make it again. The course page still does.
  app.post('/api/exams/:attemptId/retake/later', (c) => {
    const row = ownSitting(c);
    if (!row) return noSitting(c);
    if (!(row.status === 'graded' && row.passed !== true) && !usedUp(row)) return refuse(c, 'There is no offer to put away.');
    if (row.retakeOfferClosedAt === null) db.update(examAttempts).set({ retakeOfferClosedAt: s.now() }).where(eq(examAttempts.id, row.id)).run();
    return c.json({ ok: true });
  });

  // Handing in: from here the sitting can't be changed, and grading starts. A second hand-in is refused.
  app.post('/api/exams/:attemptId/submit', (c) => {
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    if (row.status !== 'open') return refuse(c, row.endedBy === 'time' ? TIME_UP : 'This sitting has already been handed in.');
    if (row.pausedAt !== null) return refuse(c, PAUSED);
    // Once the time is up, a hand-in is the clock's hand-in: whatever is there is handed in.
    if (examTimeIsUp(row.deadlineAt, s.now())) {
      handInAtTimeUp(s, row.id);
      return c.json(view(row.id));
    }
    const body = bodyOf<ExamBody>(db, row.examVersionId);
    const total = body ? orderedItems(body).length : 0;
    if (!body || row.answers.length < total) return refuse(c, 'Answer every question first. “I don’t know” counts as an answer.');
    const now = s.now();
    const res = db
      .update(examAttempts)
      .set({ status: 'grading', submittedAt: now, endedBy: 'learner', draft: null, error: null, updatedAt: now })
      .where(and(eq(examAttempts.id, row.id), eq(examAttempts.status, 'open')))
      .run();
    if (!res.changes) return refuse(c, 'This sitting has already been handed in.');
    clearUploads(s, row);
    enqueueGrading(s, row, gradingCalls(s, body, row.answers));
    return c.json(view(row.id));
  });

  // Grading stopped part-way (a limit, or a failure): pick it up again. Answers already graded are not graded twice.
  app.post('/api/exams/:attemptId/regrade', (c) => {
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    if (row.status !== 'grading') return refuse(c, 'There is nothing to grade again.');
    if (active(latestExamJob(db, row.examId, ['exam.grade']))) return refuse(c, 'Grading is already under way.');
    db.update(examAttempts).set({ error: null, updatedAt: s.now() }).where(eq(examAttempts.id, row.id)).run();
    enqueueGrading(s, row, gradingCalls(s, bodyOf<ExamBody>(db, row.examVersionId), row.answers));
    return c.json(view(row.id));
  });

  // Giving a sitting up: it ends here for good. Nothing is graded and nothing is recorded against any idea, so it is
  // no result and no evidence. It still counts as the one sitting its written exam gets (`usedUp`): that exam cannot
  // be started again, and another try needs a newly written exam with new questions. This is the only way a sitting
  // ends without a hand-in; closing the page ends nothing, and the clock hands the sitting in when it runs out.
  // (A sitting started before that rule is left as it always was: nothing recorded, and its exam can be sat again.)
  // Once the time is up there is nothing left to give up: the sitting was handed in as it stood.
  app.post('/api/exams/:attemptId/abandon', (c) => {
    const row = liveSitting(c);
    if (!row) return noSitting(c);
    const now = s.now();
    if (row.status === 'open' && row.pausedAt === null && examTimeIsUp(row.deadlineAt, now)) handInAtTimeUp(s, row.id);
    // A sitting left while paused: the pause ends here, so the record of how long it was paused is complete.
    const clock = resumeExamClock(clockOf(row), examPauseLimits(row.timing), now);
    const res = db.update(examAttempts).set({ ...clock, status: 'abandoned', draft: null, endedBy: 'learner', updatedAt: now }).where(and(eq(examAttempts.id, row.id), eq(examAttempts.status, 'open'))).run();
    if (!res.changes) return refuse(c, freshSitting(row.id).endedBy === 'time' ? TIME_UP : 'This sitting has been handed in, so it can no longer be left.');
    clearUploads(s, row);
    return c.json(view(row.id));
  });

  // The capstone brief is written once the exam is passed.
  app.post('/api/skills/:id/levels/:levelKey/capstone/prepare', (c) => {
    const found = ownLevel(c);
    if (!found) return noLevel(c);
    const { skill, level } = found;
    const check = levelChecks(db, skill).find((l) => l.levelKey === level.levelKey)!;
    if (check.capstone.state === 'locked') return refuse(c, "The project opens once you've passed this level's exam.");
    if (check.capstone.state !== 'offer' && check.capstone.state !== 'stopped') return refuse(c, 'The project is already written or being written.');
    write(skill, ensure(skill, level, 'capstone'));
    return checks(c, skill);
  });

  // A picture for a project that is handed in as pictures. The body is the file itself. It is checked and stripped
  // exactly as a lesson's upload is, kept under the project's own scope, and becomes part of a hand-in only when
  // that hand-in names it. Up to four may wait; one that is never handed in is removed with the other unused uploads.
  app.post('/api/skills/:id/levels/:levelKey/capstone/uploads', async (c) => {
    // Whose project it is comes first: nothing is read from a request for somebody else's.
    const found = ownLevel(c);
    if (!found) return noLevel(c);
    const { skill, level } = found;
    /** The project, while it takes pictures: its brief asks for them, and it is waiting for a hand-in. */
    const open = (): ExamRow | undefined => {
      const check = levelChecks(db, skill).find((l) => l.levelKey === level.levelKey)!;
      const cap = examOf(db, level.id, 'capstone');
      const takes = (check.capstone.state === 'ready' || check.capstone.state === 'not_yet') && !!cap?.currentVersionId && deliverableKind(bodyOf<CapstoneBody>(db, cap.currentVersionId)) === 'upload';
      return takes ? cap : undefined;
    };
    const cap = open();
    if (!cap) return c.json({ error: 'There is no project here that takes a picture right now.' }, 400);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const taken = await takeProjectPicture(s, { profileId: skill.profileId, skillId: skill.id, examId: cap.id }, bytes);
    if (!taken.ok) return 'full' in taken ? refuse(c, taken.full) : uploadRefused(c, taken.refusal);
    // The picture was being checked for a moment: if the project was handed in or passed meanwhile, it is not kept.
    if (!open()) {
      removeScopedUpload(s, skill.profileId, projectScope(cap.id), taken.picture.id);
      return refuse(c, "The project can't take a picture right now.");
    }
    return c.json(taken.picture, 201);
  });

  // What the learner has written for the project so far, saved as they go so that closing the window loses nothing.
  // It replaces what was kept before; an empty one removes it. It is kept only while the project can be handed in,
  // and only the parts that fit the way this project is handed in. It is never graded and never sent to a model:
  // nothing reads it but the course page, for the profile it belongs to.
  app.post('/api/skills/:id/levels/:levelKey/capstone/draft', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null);
    const found = ownLevel(c);
    if (!found) return noLevel(c);
    const { skill, level } = found;
    const check = levelChecks(db, skill).find((l) => l.levelKey === level.levelKey)!;
    const cap = examOf(db, level.id, 'capstone');
    const brief = bodyOf<CapstoneBody>(db, cap?.currentVersionId ?? null);
    if ((check.capstone.state !== 'ready' && check.capstone.state !== 'not_yet') || !cap || !brief) return refuse(c, "The project can't keep a draft right now.");
    const saved = saveProjectDraft(db, skill.profileId, cap.id, projectForm(brief), raw, s.now(), check.capstone.state === 'not_yet');
    if (saved === 'invalid') return c.json({ error: PROJECT_DRAFT_TOO_LONG }, 400);
    return c.json(saved);
  });

  // Handing in the capstone. It can be handed in again after a "not yet". The request carries `{ text }` for a written
  // project, as it always did, or `{ handIn }`: pictures already uploaded for this project with a short note, the same
  // work described in words by a learner who cannot make or photograph it, or a program (one file, or the few named
  // files of a brief that asks for several) with what the learner's own last run of it printed. The hand-in must be of
  // the kind the brief asks for. Files that are too many, too long or badly named are refused here, in words, before
  // anything is stored and before any AI call is reserved.
  app.post('/api/skills/:id/levels/:levelKey/capstone/submit', async (c) => {
    const read = readHandIn(await c.req.json().catch(() => null));
    const found = ownLevel(c);
    if (!found) return noLevel(c);
    if (!read.ok) return c.json({ error: read.error }, 400);
    const { skill, level } = found;
    const check = levelChecks(db, skill).find((l) => l.levelKey === level.levelKey)!;
    const cap = examOf(db, level.id, 'capstone');
    const brief = bodyOf<CapstoneBody>(db, cap?.currentVersionId ?? null);
    if ((check.capstone.state !== 'ready' && check.capstone.state !== 'not_yet') || !cap?.currentVersionId || !brief) return refuse(c, "The project can't be handed in right now.");
    const unfit = handInKindProblem(brief, read.handIn);
    if (unfit) return c.json({ error: unfit }, 400);
    const handIn = storedHandIn(read.handIn);
    // The hand-in this one replaces: its pictures may be handed in again, and the ones that are not go with it.
    const replaces = submissionsOf(db, cap.id)[0]?.submissionRef ?? null;
    if (handIn.type === 'capstone_pictures') {
      const pictures = handInPictures(db, skill.profileId, cap.id, handIn.image_ids, replaces);
      if (!pictures) return c.json({ error: NOT_UPLOADED }, 400);
      // What code can already tell could not be judged is said now, while the learner can still do something about it.
      const unreadable = handInPicturesProblem(s, pictures);
      if (unreadable) return refuse(c, unreadable);
    }
    const now = s.now();
    const attemptId = newId();
    const meta = stamp(now);
    let stored: boolean;
    try {
      stored = db.transaction((tx) => {
        // Two hand-ins sent together: the second finds the first already being graded.
        const live = tx.select().from(capstoneSubmissions).where(eq(capstoneSubmissions.examId, cap.id)).all();
        if (live.some((x) => x.status === 'grading' || x.passed === true)) return false;
        tx.insert(attempts)
          .values({ id: attemptId, createdAt: now, updatedAt: now, profileId: skill.profileId, skillId: skill.id, lessonId: null, contentVersionId: cap.currentVersionId!, itemId: CAPSTONE_ITEM_ID, nodeKey: `capstone:${level.levelKey}`, context: 'capstone', response: handIn, submittedAt: now })
          .run();
        // The pictures now belong to this hand-in. Each must still be one this hand-in may use.
        if (handIn.type === 'capstone_pictures' && attachProjectPictures(tx, skill.profileId, cap.id, handIn.image_ids, attemptId, replaces, now) !== handIn.image_ids.length) {
          // A picture was taken away while it was being handed in. Nothing of this hand-in is kept.
          throw new PictureGone();
        }
        tx.insert(capstoneSubmissions)
          .values({ ...meta, profileId: skill.profileId, skillId: skill.id, levelId: level.id, examId: cap.id, briefVersionId: cap.currentVersionId!, submissionRef: attemptId, status: 'grading', receiptIds: [], score: null, passed: null, error: null })
          .run();
        // What was handed in is the work now: the draft kept while it was being written goes, in the same step.
        clearProjectDraft(tx, cap.id, now);
        return true;
      });
    } catch (e) {
      if (e instanceof PictureGone) return c.json({ error: NOT_UPLOADED }, 400);
      throw e;
    }
    if (!stored) return refuse(c, "The project can't be handed in right now.");
    // A hand-in replaces the one before it: that one's pictures, and any uploaded and left out, are removed.
    clearReplacedPictures(s, skill.profileId, cap.id, attemptId);
    s.jobs.enqueue({ kind: 'capstone.grade', profileId: skill.profileId, ref: { kind: 'exam', id: cap.id }, params: { submissionId: meta.id }, priority: 0, reservedCalls: projectHandInCalls(s, attemptId) });
    return checks(c, skill);
  });

  app.post('/api/skills/:id/levels/:levelKey/capstone/regrade', (c) => {
    const found = ownLevel(c);
    if (!found) return noLevel(c);
    const cap = examOf(db, found.level.id, 'capstone');
    const sub = cap ? submissionsOf(db, cap.id)[0] : undefined;
    if (!cap || !sub || sub.status !== 'grading') return refuse(c, 'There is nothing to grade again.');
    if (active(latestExamJob(db, cap.id, ['capstone.grade']))) return refuse(c, 'Grading is already under way.');
    db.update(capstoneSubmissions).set({ error: null, updatedAt: s.now() }).where(eq(capstoneSubmissions.id, sub.id)).run();
    s.jobs.enqueue({ kind: 'capstone.grade', profileId: found.skill.profileId, ref: { kind: 'exam', id: cap.id }, params: { submissionId: sub.id }, priority: 0, reservedCalls: projectHandInCalls(s, sub.submissionRef) });
    return checks(c, found.skill);
  });
}
