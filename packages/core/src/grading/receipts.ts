// Grading an open answer and writing its receipt (DECISIONS §2.8; spec/09 §9.7).
// The grader is a separate fresh call that sees only the item, its rubric or key, the learner's
// own words and their confidence: never the lesson, the hints or the tutor chat.
import { aiCallLog, and, attempts, contentVersions, desc, eq, nodes, receipts, stamp, taskInstances, type Db, type ReceiptKind, type Tx } from '@pace/db';
import type { RubricRow } from '../content/exercise';
import { storedExercise } from '../content/stored';
import { projectFilesIndex, projectGradedItem, projectLearnerRun, projectProduction, readProjectHandIn } from '../exams/handin';
import type { LessonOutput } from '../lessons/schema';
import { erroneousGradeItem, isErroneous } from '../procedures/erroneous';
import { mediaGradedItem, mediaProduction } from '../media/item';
import { isMediaExercise, isMediaResponse } from '../media/schema';
import { isStrokeExercise, isStrokeResponse, STROKE_KEY_NOTE, strokeProduction } from '../handwriting/schema';
import { afterReceipt } from '../reviews/cards';
import type { TaskRunner } from '../tasks/runner';
import type { AiTask, DbLike } from '../tasks/types';
import { checkGradeOutput, combine, gradeOutput, judge, needsSecondGrade, ratingFor, type GradeItem, type GradeOutput, type GradeResult, type Judged } from './grade';

export type AttemptRow = typeof attempts.$inferSelect;
export type ReceiptRow = typeof receipts.$inferSelect;
/** `practice` answers are graded for feedback only: never scheduled, never a receipt. */
export type GradeKind = ReceiptKind | 'practice';

const MAX_PRODUCTION = 6000;

/** The learner's own words, as the grader will read them. */
export function productionText(response: unknown): string {
  // A picture answer is kept in words: "[A drawing: 3 strokes.]", or what was written instead of one.
  if (isMediaResponse(response)) return mediaProduction(response);
  // A stroke-order answer too: "[Handwriting: 5 strokes drawn.]". The strokes stay in the stored answer.
  if (isStrokeResponse(response)) return strokeProduction(response);
  // A level's project handed in as pictures, as a description in their place, or as a program (`exams/handin.ts`).
  const project = readProjectHandIn(response);
  if (project) return projectProduction(project);
  const r = (response ?? {}) as { text?: string; final?: string | null };
  const text = (r.text ?? '').trim();
  const final = (r.final ?? '').trim();
  return final ? `${text}${text ? '\n\n' : ''}Final answer: ${final}` : text;
}

interface GradedItem {
  type: string;
  prompt_md: string;
  rubric: RubricRow[];
  answer_key: unknown;
}

/** The exercise or review item an answer was for, reduced to what a grader may see. */
function itemFor(db: DbLike, attempt: AttemptRow): GradedItem {
  const version = db.select().from(contentVersions).where(eq(contentVersions.id, attempt.contentVersionId)).get();
  const body = version?.body as Partial<LessonOutput> | undefined;
  // A project handed in as pictures, in words in their place, or as a program: the brief, said the way that hand-in needs.
  // A written project is not one of these and goes on below, as it always did.
  const project = projectGradedItem(body, attempt.response);
  if (project) return project;
  // A lesson keeps its questions in `exercises`; a placement keeps them with its items (`content/stored.ts`).
  const e = storedExercise(body, attempt.itemId) as LessonOutput['exercises'][number] | undefined;
  // A step of an erroneous example put right in words: the grader reads the solution as shown and the fix.
  if (e && isErroneous(e)) return erroneousGradeItem(e);
  // A picture exercise: the question, the rubric and what a right answer shows (`media/item.ts`).
  if (e && isMediaExercise(e)) return mediaGradedItem(e, attempt.response);
  // Stroke order is graded by code and never sent to a grader. Should one ever be asked, it gets the question and no strokes.
  if (e && isStrokeExercise(e)) return { type: e.type, prompt_md: e.prompt_md, rubric: [], answer_key: { note: STROKE_KEY_NOTE } };
  if (e) {
    return {
      type: e.type,
      prompt_md: e.prompt_md,
      rubric: e.rubric,
      answer_key:
        e.type === 'worked_problem'
          ? { final_answer: e.answer.final_answer_md, check_md: e.answer.check_md }
          : e.type === 'free_recall' || e.type === 'free_response'
            ? { model_answer_md: e.answer.model_answer_md }
            : null,
    };
  }
  // A review item is a recall question with its own rubric and no written key.
  const review = body?.review_items?.find((x) => x.id === attempt.itemId);
  if (review?.prompt_md) return { type: 'free_recall', prompt_md: review.prompt_md, rubric: review.rubric, answer_key: null };
  throw new Error('The item this answer was for no longer exists.');
}

/** Builds the one item the blind grader sees for an attempt. */
export function gradeItemFor(db: DbLike, attempt: AttemptRow, kind: GradeKind, pass: number): GradeItem {
  const e = itemFor(db, attempt);
  const node = db.select().from(nodes).where(and(eq(nodes.skillId, attempt.skillId), eq(nodes.nodeKey, attempt.nodeKey))).get();
  const numeric = (attempt.result as { numeric?: { parsed: number | null; correct: boolean; key: number } } | null)?.numeric;
  const production = productionText(attempt.response);
  const learnerRun = projectLearnerRun(attempt.response);
  const projectFiles = projectFilesIndex(attempt.response);
  return {
    sid: `${attempt.id}.${pass}`,
    kind: kind as ReceiptKind,
    item: {
      type: e.type,
      node_kind: node?.kind ?? 'concept',
      claim: node?.claim ?? '',
      prompt_md: e.prompt_md,
      rubric: e.rubric,
      answer_key: e.answer_key,
    },
    production: production.slice(0, MAX_PRODUCTION),
    production_truncated: production.length > MAX_PRODUCTION,
    confidence: attempt.confidence,
    // Arithmetic is checked by code, never by reading (prompt 12, rule 7).
    tool_results: numeric
      ? [{ tool: 'math_checker', check: "the learner's final answer compared with the computed key", learner_value: numeric.parsed, key_value: numeric.key, equal: numeric.correct }]
      : [],
    measurement_notes: [],
    appeal: null,
    // For a project handed in as a program: what the learner's own run printed, marked as theirs and not as proof. Left out for everything else.
    ...(learnerRun ? { learner_run: learnerRun } : {}),
    // For a project handed in as several files: the app's own list of them, apart from the learner's text. Left out for everything else.
    ...(projectFiles ? { project_files: projectFiles } : {}),
  };
}

export interface GradeInput {
  items: GradeItem[];
  feedback_tone: string;
}

const kindOf = (params: Record<string, unknown> | undefined): GradeKind => (typeof params?.kind === 'string' ? (params.kind as GradeKind) : 'encode');
const passOf = (params: Record<string, unknown> | undefined): number => (typeof params?.pass === 'number' ? params.pass : 1);
const attemptRow = (db: DbLike, id: string): AttemptRow | undefined => db.select().from(attempts).where(eq(attempts.id, id)).get();

export const answerGradeTask: AiTask<GradeInput, GradeOutput> = {
  id: 'answer.grade',
  promptFile: '12_answer_grader.md',
  tier: 'standard',
  schemaVersion: 1,
  // An attempt never changes once stored; it can only disappear with its skill.
  getRevision: (db, ctx) => (attemptRow(db, ctx.ref.id) ? 0 : -1),
  buildInput(db, ctx) {
    const attempt = attemptRow(db, ctx.ref.id);
    if (!attempt) throw new Error('That answer no longer exists.');
    return { items: [gradeItemFor(db, attempt, kindOf(ctx.params), passOf(ctx.params))], feedback_tone: 'warm and plain' };
  },
  outputSchema: gradeOutput,
  postValidate(db, ctx, out) {
    const attempt = attemptRow(db, ctx.ref.id);
    return attempt ? checkGradeOutput(out, [gradeItemFor(db, attempt, kindOf(ctx.params), passOf(ctx.params))]) : [];
  },
  // The receipt is written by `gradeAttempt`, which may combine two graders first.
  onResult: () => {},
};

export type GradeAttemptResult =
  | { status: 'graded'; judged: Judged; feedbackLine: string; ungradableReason: string | null; receiptId: string | null }
  | { status: 'failed'; reason: 'rate_limited' | 'budget' | 'cancelled' | 'failed'; errors: string[]; resetsAt?: number };

const receiptKey = (attemptId: string, kind: GradeKind): string => `receipt:${attemptId}:${kind}`;

/**
 * How many of the AI calls planned for one stored answer have already been made and kept: every
 * one of them once its receipt is written, and one when the first of two readings is in and the
 * second was stopped (by the day's limit, say). A reading that is in is not made again
 * (`gradeAttempt` asks for it under the same key), so a job that carries on needs that many fewer.
 */
export function readingsKept(db: DbLike, attemptId: string, kind: GradeKind, planned: number): number {
  if (planned <= 0) return 0;
  if (db.select({ id: receipts.id }).from(receipts).where(eq(receipts.idempotencyKey, receiptKey(attemptId, kind))).get()) return planned;
  const first = db.select({ status: taskInstances.status }).from(taskInstances).where(eq(taskInstances.idempotencyKey, `grade:${attemptId}:${kind}:1`)).get();
  return first?.status === 'succeeded' ? 1 : 0;
}

function fromReceipt(r: ReceiptRow): GradeAttemptResult {
  return {
    status: 'graded',
    judged: { grade: r.grade, modelGrade: r.modelGrade, score: r.score, criteria: r.criteria, flags: r.flags },
    feedbackLine: r.feedbackLine,
    ungradableReason: r.ungradableReason,
    receiptId: r.id,
  };
}

/**
 * Grades one stored answer. An empty answer ("I don't know") is lapsed by code with no AI call.
 * Otherwise a blind grader runs; a result on a boundary gets a second, independent grader, and
 * the lower grade stands. Anything but `practice` then gets its receipt, written exactly once.
 */
export async function gradeAttempt(
  deps: { db: Db; tasks: TaskRunner; now?: () => number },
  attemptId: string,
  kind: GradeKind,
  opts: {
    attemptNo?: number;
    /** Every level-exam open answer gets a second, independent grader (spec/09 §9.7). */
    alwaysSecond?: boolean;
    /** The grading task to run in place of `answer.grade`: the image grader, for an answer that is a picture. */
    task?: AiTask<GradeInput, GradeOutput>;
    /** The job this grading is part of, so that its calls come out of the allowance that job reserved. */
    jobId?: string;
  } = {},
): Promise<GradeAttemptResult> {
  const { db } = deps;
  const attempt = attemptRow(db, attemptId);
  if (!attempt) return { status: 'failed', reason: 'failed', errors: ['That answer no longer exists.'] };
  const existing = db.select().from(receipts).where(eq(receipts.idempotencyKey, receiptKey(attemptId, kind))).get();
  if (existing) return fromReceipt(existing);

  const item = gradeItemFor(db, attempt, kind, 1);
  const rubric = item.item.rubric;
  let judged: Judged;
  let result: Pick<GradeResult, 'error_class' | 'misconceptions' | 'rubric_notes' | 'probe_gap' | 'feedback_line' | 'ungradable_reason'>;
  let identity = 'code';

  if (!item.production.trim()) {
    judged = judge(rubric, { grade: 'lapsed', criteria: [] });
    result = { error_class: null, misconceptions: [], rubric_notes: 'No answer was given.', probe_gap: [], feedback_line: 'No answer this time. The explanation below shows what a full answer holds.', ungradable_reason: null };
  } else {
    const run = async (pass: number) => {
      const outcome = await deps.tasks.run(
        opts.task ?? answerGradeTask,
        { profileId: attempt.profileId, ref: { kind: 'attempt', id: attemptId }, params: { kind, pass } },
        { idempotencyKey: `grade:${attemptId}:${kind}:${pass}`, ...(opts.jobId ? { jobId: opts.jobId } : {}) },
      );
      if (outcome.status !== 'succeeded') return { ok: false as const, outcome };
      return { ok: true as const, instanceId: outcome.instanceId, graded: outcome.output.results.find((r) => r.sid === `${attemptId}.${pass}`)! };
    };
    const first = await run(1);
    if (!first.ok) {
      const o = first.outcome;
      const reason = o.status === 'rate_limited' || o.status === 'budget' || o.status === 'cancelled' ? o.status : 'failed';
      return { status: 'failed', reason, errors: o.errors, resetsAt: o.resetsAt };
    }
    judged = judge(rubric, first.graded);
    result = first.graded;
    identity = graderIdentity(db, first.instanceId);
    // An ungradable first reading stands whatever a second grader says (`combine`), so none is asked:
    // it would spend a call and change nothing. An exam with such an answer is deferred, never passed.
    if (kind !== 'practice' && judged.grade !== 'ungradable' && (opts.alwaysSecond || needsSecondGrade(rubric, judged))) {
      const second = await run(2);
      if (second.ok) {
        const other = judge(rubric, second.graded);
        const combined = combine(judged, other);
        // The stricter grader's notes go with the grade that stands.
        if (combined.grade !== judged.grade || combined.score !== judged.score) result = second.graded;
        judged = combined;
      } else {
        // A boundary grade needs both graders. Nothing is written; a retry reuses the first grader's answer.
        const o = second.outcome;
        const reason = o.status === 'rate_limited' || o.status === 'budget' || o.status === 'cancelled' ? o.status : 'failed';
        return { status: 'failed', reason, errors: o.errors, resetsAt: o.resetsAt };
      }
    }
  }

  const graded: GradeAttemptResult = { status: 'graded', judged, feedbackLine: result.feedback_line, ungradableReason: result.ungradable_reason, receiptId: null };
  if (kind === 'practice') return graded;

  const written = db.transaction((tx) =>
    writeReceipt(tx, attempt, kind as ReceiptKind, judged, result, identity, item.production, { now: deps.now?.() ?? Date.now(), attemptNo: opts.attemptNo ?? 1 }),
  );
  return { ...graded, receiptId: written };
}

type ReceiptText = Pick<GradeResult, 'error_class' | 'misconceptions' | 'rubric_notes' | 'probe_gap' | 'feedback_line' | 'ungradable_reason'>;

/**
 * Writes the one receipt an answer gets for a kind, then lets it take effect: the node's review
 * card and its state follow from receipts alone. A second call returns the receipt already there.
 */
function writeReceipt(
  tx: Tx,
  attempt: AttemptRow,
  kind: ReceiptKind,
  judged: Judged,
  result: ReceiptText,
  identity: string,
  production: string,
  at: { now: number; attemptNo: number },
): string {
  const key = receiptKey(attempt.id, kind);
  const raced = tx.select().from(receipts).where(eq(receipts.idempotencyKey, key)).get();
  if (raced) return raced.id;
  const row: ReceiptRow = {
    ...stamp(at.now),
    idempotencyKey: key,
    profileId: attempt.profileId,
    skillId: attempt.skillId,
    attemptId: attempt.id,
    nodeKey: attempt.nodeKey,
    contentVersionId: attempt.contentVersionId,
    itemId: attempt.itemId,
    kind,
    production,
    confidence: attempt.confidence,
    grade: judged.grade,
    modelGrade: judged.modelGrade,
    // Asking again after a lapse never touches the schedule (DECISIONS §2.8); nor does a transfer question (spec/09 §9.7).
    rating: kind === 'relearn' || kind === 'transfer' || kind === 'probe' ? null : ratingFor(judged.grade, attempt.confidence, attempt.told),
    score: judged.score,
    errorClass: judged.grade === 'partial' || judged.grade === 'lapsed' ? result.error_class : null,
    criteria: judged.criteria,
    misconceptions: result.misconceptions,
    rubricNotes: result.rubric_notes,
    probeGap: result.probe_gap,
    feedbackLine: result.feedback_line,
    ungradableReason: judged.grade === 'ungradable' ? result.ungradable_reason : null,
    graderIdentity: identity,
    flags: judged.flags,
    hintsUsed: attempt.hintsUsed,
    told: attempt.told,
    attemptNo: at.attemptNo,
  };
  tx.insert(receipts).values(row).run();
  afterReceipt(tx, row);
  return row.id;
}

/**
 * A receipt for an answer code graded by itself: a generated problem checked by its number.
 * It is right or it is not; there is no rubric and no AI call.
 */
export function writeCodeReceipt(
  db: Db,
  attemptId: string,
  kind: ReceiptKind,
  correct: boolean,
  feedbackLine: string,
  opts: {
    now?: number;
    attemptNo?: number;
    /** What the check was, for the receipt. Defaults to a number check. */
    notes?: string;
    /**
     * Set when nothing could be measured (spec/10 §10.9), for example a listening question the
     * learner chose not to hear. The receipt is `ungradable`: it has no rating, so it never lowers
     * mastery and never moves the schedule. `correct` is ignored.
     */
    notMeasured?: string;
  } = {},
): GradeAttemptResult {
  const attempt = attemptRow(db, attemptId);
  if (!attempt) return { status: 'failed', reason: 'failed', errors: ['That answer no longer exists.'] };
  const grade = opts.notMeasured ? 'ungradable' : correct ? 'recalled' : 'lapsed';
  const judged: Judged = { grade, modelGrade: grade, score: grade === 'recalled' ? 1 : 0, criteria: [], flags: [] };
  const text: ReceiptText = { error_class: null, misconceptions: [], rubric_notes: opts.notes ?? 'Checked by number.', probe_gap: [], feedback_line: feedbackLine, ungradable_reason: opts.notMeasured ?? null };
  const receiptId = db.transaction((tx) =>
    writeReceipt(tx, attempt, kind, judged, text, 'code', productionText(attempt.response), { now: opts.now ?? Date.now(), attemptNo: opts.attemptNo ?? 1 }),
  );
  return { status: 'graded', judged, feedbackLine, ungradableReason: opts.notMeasured ?? null, receiptId };
}

/** Provider, model and prompt version of the call that produced a grade. */
function graderIdentity(db: DbLike, instanceId: string): string {
  const call = db
    .select({ adapter: aiCallLog.adapter, model: aiCallLog.model, prompt: aiCallLog.promptVersion })
    .from(aiCallLog)
    .where(and(eq(aiCallLog.taskInstanceId, instanceId), eq(aiCallLog.status, 'ok')))
    .orderBy(desc(aiCallLog.createdAt))
    .get();
  return call ? `${call.adapter}:${call.model ?? 'unknown'}:${call.prompt}` : 'unknown';
}

/**
 * A receipt for an answer that code graded with more to say than right or wrong: a run of tests in the
 * code sandbox, which can also come out partly right, or `ungradable` when the sandbox could not decide
 * (spec/10 §10.9). No rubric and no AI call. Written once, like every receipt.
 */
export function writeDecidedReceipt(
  db: Db,
  attemptId: string,
  kind: ReceiptKind,
  decided: { grade: Judged['grade']; score: number; feedbackLine: string; notes: string; ungradableReason: string | null; production: string },
  opts: { now?: number; attemptNo?: number } = {},
): GradeAttemptResult {
  const attempt = attemptRow(db, attemptId);
  if (!attempt) return { status: 'failed', reason: 'failed', errors: ['That answer no longer exists.'] };
  const judged: Judged = { grade: decided.grade, modelGrade: decided.grade, score: decided.score, criteria: [], flags: [] };
  const text: ReceiptText = { error_class: null, misconceptions: [], rubric_notes: decided.notes, probe_gap: [], feedback_line: decided.feedbackLine, ungradable_reason: decided.ungradableReason };
  const receiptId = db.transaction((tx) =>
    writeReceipt(tx, attempt, kind, judged, text, 'code', decided.production.slice(0, MAX_PRODUCTION), { now: opts.now ?? Date.now(), attemptNo: opts.attemptNo ?? 1 }),
  );
  return { status: 'graded', judged, feedbackLine: decided.feedbackLine, ungradableReason: decided.grade === 'ungradable' ? decided.ungradableReason : null, receiptId };
}
