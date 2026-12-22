// Transfer questions (spec/09 §9.7) and the retention and come-back dashboard (spec/14 §14.7).
// A transfer question is a node's own `transfer_probe`, offered only once the memory is well
// settled. Its answer is graded like any other and kept as its own kind of receipt, which never
// moves the schedule or mastery. The dashboard counts; it estimates nothing.
//
// For an idea taught by sound, by picture or by writing a character the question may also come in
// that form (`transfer/form.ts`). The rules are a review card's: the written question can be
// answered instead, a picture question can be answered in words, and an answer that could not be
// measured records nothing and leaves the question open. A character to write is asked only while
// the installed stroke data has it; otherwise the written question is asked by itself.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  isAudioExercise,
  isMediaExercise,
  isMediaResponse,
  isStrokeExercise,
  isStrokeResponse,
  lessonResponseSchema,
  needsImageCall,
  publicExercise,
  readAudioResponse,
  slimAudioResponse,
  retentionReport,
  storeTransferItem,
  strokeDataForExercises,
  strokeDataReady,
  TRANSFER_FORM_ID,
  TRANSFER_ITEM_ID,
  TRANSFER_MISS_LINE,
  transferAnswerRefusal,
  transferBlocked,
  transferItems,
  transferReviewTask,
  transferTally,
  transferVersion,
  type DashboardDto,
  type ExamItem,
  type GradeAttemptResult,
  type LessonResponse,
  type NodeRow,
  type SkillRow,
  type TaughtIdea,
  type TransferBody,
  type TransferOfferDto,
  type TransferPlayDto,
} from '@pace/core';
import { and, asc, attempts, contentVersions, desc, eq, generationJobs, inArray, newId, nodes, receipts, reviewCards, skills, type Db, type Grade } from '@pace/db';
import { gradeExerciseAnswer } from './gradeAnswer';
import { attachAnswerMedia, removeScopedUploads, scopedUpload, takeUpload, transferScope, uploadRefused } from './media';
import type { Services } from './services';
import { ACTIVE_JOB, runJobTask } from './skills';

type AttemptRow = typeof attempts.$inferSelect;
type ReceiptRow = typeof receipts.$inferSelect;

/** Skills in these states take no part in what is offered. */
const INACTIVE = ['paused', 'retired', 'declined'];
const GRADING_FAILED: Record<string, string> = {
  rate_limited: "Your Claude plan's limit was reached, so this couldn't be graded yet. Your answer is saved. Try again once the limit resets.",
  budget: "Today's limit on AI calls is used up, so this couldn't be graded yet. Your answer is saved.",
  cancelled: 'Grading was stopped. Your answer is saved.',
  failed: "Grading didn't finish. Your answer is saved; try again.",
};
const GRADER_NOTE = 'These counts rest on an AI grader. No check of that grader is on record in the app, so read them as unvalidated.';

interface PendingMark {
  transfer: { confidenceDone: boolean; error: string | null };
}

/** The newest transfer answer on a node, and its receipt if it has been graded. */
function latestAnswer(db: Db, skillId: string, nodeKey: string): { attempt: AttemptRow; receipt: ReceiptRow | undefined } | undefined {
  const attempt = db
    .select()
    .from(attempts)
    .where(and(eq(attempts.skillId, skillId), eq(attempts.nodeKey, nodeKey), eq(attempts.context, 'transfer')))
    .orderBy(desc(attempts.submittedAt), desc(attempts.id))
    .get();
  if (!attempt) return undefined;
  return { attempt, receipt: db.select().from(receipts).where(eq(receipts.idempotencyKey, `receipt:${attempt.id}:transfer`)).get() };
}

/**
 * A receipt for the sound or picture form of the question that says "could not be measured". Such
 * an answer may always be given again (there is no skip or "later" in a transfer answer that could
 * make it final), so it counts for nothing: not as an answer, and not as the question being asked.
 */
const notMeasuredForm = (r: { itemId: string; grade: Grade }): boolean => r.itemId === TRANSFER_FORM_ID && r.grade === 'ungradable';

/** May this node's transfer question be asked now? Counted from the card and the receipts. */
function mayAsk(db: Db, node: NodeRow, now: number): boolean {
  const card = db.select().from(reviewCards).where(and(eq(reviewCards.skillId, node.skillId), eq(reviewCards.nodeKey, node.nodeKey))).get();
  const rows = db
    .select({ kind: receipts.kind, grade: receipts.grade, attemptNo: receipts.attemptNo, at: receipts.createdAt, itemId: receipts.itemId })
    .from(receipts)
    .where(and(eq(receipts.skillId, node.skillId), eq(receipts.nodeKey, node.nodeKey), inArray(receipts.kind, ['review', 'transfer'])))
    .all();
  // A sound or picture answer that could not be measured is not the question having been asked: it stays open.
  const asked = rows.filter((r) => r.kind === 'transfer' && !notMeasuredForm(r)).map((r) => r.at);
  return (
    transferBlocked(
      {
        hasProbe: !!node.transferProbe?.trim(),
        retired: node.state === 'retired',
        stabilityDays: card ? card.fsrs.stability : null,
        suspended: card?.suspended ?? false,
        recalledReviews: rows.filter((r) => r.kind === 'review' && r.attemptNo === 1 && r.grade === 'recalled').length,
        lastTransferAt: asked.length > 0 ? Math.max(...asked) : null,
        lastSkippedAt: node.transferSkippedAt,
      },
      now,
    ) === null
  );
}

/** Every node of a profile's active skills whose transfer question may be asked now, in course order. */
function askable(db: Db, profileId: string, now: number): { skill: SkillRow; node: NodeRow }[] {
  const out: { skill: SkillRow; node: NodeRow }[] = [];
  for (const skill of db.select().from(skills).where(eq(skills.profileId, profileId)).orderBy(desc(skills.updatedAt)).all()) {
    if (INACTIVE.includes(skill.status)) continue;
    for (const node of db.select().from(nodes).where(eq(nodes.skillId, skill.id)).orderBy(asc(nodes.createdAt), asc(nodes.order)).all()) {
      // An answer that is stored but not graded yet keeps its question open, whatever the clock says.
      const last = latestAnswer(db, skill.id, node.nodeKey);
      if ((last && !last.receipt) || mayAsk(db, node, now)) out.push({ skill, node });
    }
  }
  return out;
}

export function registerTransferJobs(s: Pick<Services, 'db' | 'jobs' | 'tasks' | 'pauseForRateLimit'>): void {
  // The independent review of one transfer question. A corrected question gets one more review.
  s.jobs.register('transfer.prepare', async (ctx) => {
    const nodeId = ctx.job.refId;
    // A question, its corrected version, and (when a sound or picture form was turned down) the written question by itself and its correction.
    for (let pass = 0; pass < 4; pass++) {
      const version = transferVersion(s.db, nodeId);
      if (!version || version.status !== 'checked') return;
      ctx.setStage('Checking a question independently', 20 + pass * 40);
      await runJobTask(s, ctx, transferReviewTask, { profileId: ctx.job.profileId, ref: { kind: 'content', id: version.id } }, `${ctx.job.id}:review:${version.id}`);
    }
  });
}

export function registerTransferRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  const prepareJob = (nodeId: string) =>
    db.select().from(generationJobs).where(and(eq(generationJobs.refKind, 'transfer'), eq(generationJobs.refId, nodeId))).orderBy(desc(generationJobs.createdAt), desc(generationJobs.id)).get();

  /**
   * Makes sure a node's transfer question has been through its checks. The question is built by
   * code from the course map the first time the node qualifies, then reviewed in the background.
   * Returns the published version, or undefined while it is being checked or if it was rejected.
   */
  const published = (skill: SkillRow, node: NodeRow, mayStart: boolean) => {
    let version = transferVersion(db, node.id);
    if (!version && mayStart) {
      db.transaction((tx) =>
        storeTransferItem(tx, { id: node.id, skillId: node.skillId, nodeKey: node.nodeKey, claim: node.claim, transferProbe: node.transferProbe ?? '', rubric: node.rubric, transferItem: node.transferItem }, s.now(), newId),
      );
      version = transferVersion(db, node.id);
    }
    if (version?.status === 'published') return version;
    // One review job per node; a job that failed outright is not started again by itself.
    if (version?.status === 'checked' && mayStart && !prepareJob(node.id)) {
      s.jobs.enqueue({ kind: 'transfer.prepare', profileId: skill.profileId, ref: { kind: 'transfer', id: node.id }, params: { skillId: skill.id }, priority: 3, reservedCalls: 3 });
    }
    return undefined;
  };

  // The one question on offer now. At most one is being checked in the background at a time.
  app.get('/api/transfer/offer', (c) => {
    const profileId = activeProfileId(c);
    if (!profileId) return c.json({ error: 'Pick a profile first.' }, 400);
    const body: TransferOfferDto = { offer: null };
    const checking = db
      .select({ id: generationJobs.id })
      .from(generationJobs)
      .where(and(eq(generationJobs.profileId, profileId), eq(generationJobs.kind, 'transfer.prepare'), inArray(generationJobs.status, ACTIVE_JOB as ('queued' | 'running' | 'paused')[])))
      .get();
    for (const { skill, node } of askable(db, profileId, s.now())) {
      if (published(skill, node, !checking)) {
        body.offer = { skillId: skill.id, skillTitle: skill.title, nodeKey: node.nodeKey, nodeTitle: node.title };
        break;
      }
      // It has just gone for its check; nothing else is started until that is back.
      const job = prepareJob(node.id);
      if (job && ACTIVE_JOB.includes(job.status)) break;
    }
    return c.json(body);
  });

  const own = (c: Context): { skill: SkillRow; node: NodeRow } | undefined => {
    const profileId = activeProfileId(c);
    if (!profileId) return undefined;
    const skill = db.select().from(skills).where(and(eq(skills.id, c.req.param('skillId') ?? ''), eq(skills.profileId, profileId))).get();
    const node = skill ? db.select().from(nodes).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, c.req.param('nodeKey') ?? ''))).get() : undefined;
    return skill && node ? { skill, node } : undefined;
  };
  const notFound = (c: Context) => c.json({ error: 'There is no such question.' }, 404);

  /** The exercise a stored answer was given to: the written question, or its sound or picture form. */
  const answeredItem = (attempt: AttemptRow): ExamItem | undefined => {
    const body = db.select().from(contentVersions).where(eq(contentVersions.id, attempt.contentVersionId)).get()?.body as TransferBody | undefined;
    return body?.exercises.find((e) => e.id === attempt.itemId);
  };
  /** What was handed in, as the page may show it back: a sound take without its readings, a drawing or a picture. Null for words. */
  const givenOf = (item: ExamItem | undefined, response: unknown): LessonResponse | null => {
    if (item && isAudioExercise(item)) {
      const heard = readAudioResponse(response);
      return heard ? slimAudioResponse(heard) : null;
    }
    // A character that was written is shown back as it was drawn. How it is written is not shown, here as for every
    // transfer question: the same question comes round again, and its answer stays on the server.
    if (item && isStrokeExercise(item)) return isStrokeResponse(response) ? response : null;
    return item && isMediaExercise(item) && isMediaResponse(response) ? response : null;
  };
  /** The form a question may be asked in now. A character to write only while the stroke data has it: its strokes come from nowhere else. */
  const formsOf = (body: TransferBody | undefined): { written: ExamItem | undefined; form: ExamItem | undefined } => {
    const { written, form } = transferItems(body);
    return { written, form: form && isStrokeExercise(form) && !strokeDataReady(form) ? undefined : form };
  };

  /** What the transfer screen may show now. The question's rubric and model answer are never part of it. */
  const play = (skill: SkillRow, node: NodeRow): TransferPlayDto => {
    const base = { skillId: skill.id, skillTitle: skill.title, nodeKey: node.nodeKey, nodeTitle: node.title, exercise: null, written: null, notMeasured: null, noImageCall: false, given: null, answeredWritten: false, error: null, result: null };
    const version = transferVersion(db, node.id);
    const body = version?.status === 'published' ? (version.body as TransferBody) : undefined;
    const { written, form } = formsOf(body);
    const last = latestAnswer(db, skill.id, node.nodeKey);
    // A character to write is a check from memory: nothing of it is sent before its answer is graded, and its strokes are never offered as a list here.
    const show = (e: ExamItem | undefined) => (e ? publicExercise(e, node.id, undefined, undefined, isStrokeExercise(e) ? { data: strokeDataForExercises([e]), check: 'memory', choosing: false } : undefined) : null);
    // Once an answer is in, the question shown is the one that was answered.
    const item = last ? (answeredItem(last.attempt) ?? written) : written;
    const answered = { exercise: show(item), given: last ? givenOf(item, last.attempt.response) : null, answeredWritten: !!last && last.attempt.itemId === TRANSFER_ITEM_ID && !!form };
    if (last && !last.receipt) {
      const mark = (last.attempt.result as PendingMark | null)?.transfer;
      return { ...base, ...answered, phase: mark?.confidenceDone ? 'grading' : 'confidence', error: mark?.error ?? null };
    }
    if (written && mayAsk(db, node, s.now())) {
      // The question waits in the form its idea is taught in, with the written question beside it as the other way through.
      // If the last try could not be measured, the page says why; nothing about the answer is shown.
      const retry = last?.receipt && notMeasuredForm(last.receipt) ? last.receipt : undefined;
      return {
        ...base,
        exercise: show(form ?? written),
        written: form ? show(written) : null,
        phase: 'answer',
        notMeasured: retry ? (retry.ungradableReason ?? retry.feedbackLine) : null,
        noImageCall: !!form && needsImageCall(form) && !s.budget.check(1).ok,
      };
    }
    if (last?.receipt) {
      const r = last.receipt;
      return {
        ...base,
        ...answered,
        phase: 'graded',
        result: {
          grade: r.grade,
          // A miss is framed honestly: the memory is there, the new setting is what's missing.
          line: r.grade === 'recalled' ? 'You used it in a new setting.' : r.grade === 'ungradable' ? "This answer couldn't be graded, so nothing was recorded for or against you." : TRANSFER_MISS_LINE,
          feedbackLine: r.feedbackLine,
          criteria: r.criteria.map((x) => ({ criterion: item?.rubric.find((row) => row.id === x.criterion_id)?.criterion ?? x.criterion_id, status: x.status })),
          ungradableReason: r.ungradableReason,
        },
      };
    }
    return { ...base, phase: 'closed' };
  };

  // Who grades it is decided where every answer's grader is decided (`gradeAnswer.ts`): code for what a device
  // measured and for a marked-up picture, the image grader for any other picture, the blind grader for words.
  const grade = async (attempt: AttemptRow): Promise<void> => {
    const graded: GradeAttemptResult = await gradeExerciseAnswer(s, answeredItem(attempt), attempt.id, 'transfer');
    if (graded.status === 'graded') return;
    if (graded.reason === 'rate_limited') s.pauseForRateLimit(graded.resetsAt);
    const mark: PendingMark = { transfer: { confidenceDone: true, error: GRADING_FAILED[graded.reason] ?? GRADING_FAILED.failed! } };
    db.update(attempts).set({ result: mark, updatedAt: s.now() }).where(eq(attempts.id, attempt.id)).run();
  };

  app.get('/api/transfer/:skillId/:nodeKey', (c) => {
    const found = own(c);
    return found ? c.json(play(found.skill, found.node)) : notFound(c);
  });

  // The answer is stored before anything else happens. An empty one is "I don't know".
  app.post('/api/transfer/:skillId/:nodeKey/answer', async (c) => {
    // Words for the written question, as always; or an answer in the shape of the question it names:
    // the sound or picture form, or the written question chosen in its place.
    const parsed = z
      .union([z.object({ text: z.string().max(8000) }), z.object({ itemId: z.enum([TRANSFER_ITEM_ID, TRANSFER_FORM_ID]), response: lessonResponseSchema })])
      .safeParse(await c.req.json().catch(() => null));
    const found = own(c);
    if (!found) return notFound(c);
    if (!parsed.success) return c.json({ error: "That answer isn't valid." }, 400);
    const { skill, node } = found;
    const version = transferVersion(db, node.id);
    const last = latestAnswer(db, skill.id, node.nodeKey);
    if (last && !last.receipt) return c.json({ error: 'Your answer to this question is already saved.' }, 409);
    if (version?.status !== 'published' || !mayAsk(db, node, s.now())) return c.json({ error: "This question isn't on offer right now." }, 409);
    const { written, form } = formsOf(version.body as TransferBody);
    const item = 'text' in parsed.data || parsed.data.itemId === TRANSFER_ITEM_ID ? written : form;
    if (!item) return c.json({ error: "This question isn't on offer in that form." }, 409);
    const response: LessonResponse = 'text' in parsed.data ? { type: 'free_response', text: parsed.data.text } : parsed.data.response;
    const why = transferAnswerRefusal(item, response);
    if (why) return c.json({ error: why }, 400);
    const scope = transferScope(node.id);
    // A picture may be named only if it was uploaded for this question.
    const upload = response.type === 'upload_critique' && response.image_id !== null ? scopedUpload(db, skill.profileId, scope, item.id, response.image_id) : undefined;
    if (response.type === 'upload_critique' && response.image_id !== null && !upload) return c.json({ error: 'That picture was not uploaded for this question. Choose it again.' }, 400);
    const now = s.now();
    const mark: PendingMark = { transfer: { confidenceDone: false, error: null } };
    const attemptId = newId();
    db.insert(attempts)
      .values({ id: attemptId, createdAt: now, updatedAt: now, profileId: skill.profileId, skillId: skill.id, lessonId: null, contentVersionId: version.id, itemId: item.id, nodeKey: node.nodeKey, context: 'transfer', response, result: mark, submittedAt: now })
      .run();
    // An uploaded picture now belongs to the answer that names it; one that was not handed in is not kept.
    attachAnswerMedia(db, skill.profileId, { attemptId, response }, now);
    if (form?.type === 'upload_critique') removeScopedUploads(s, skill.profileId, scope, form.id);
    return c.json(play(skill, node));
  });

  // A picture for a transfer question that asks for an upload. The body is the file itself. It is kept with the
  // question's idea (`scope`), checked and stripped exactly as in a lesson, and only while the question is on offer.
  app.post('/api/transfer/:skillId/:nodeKey/uploads', async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const found = own(c);
    if (!found) return notFound(c);
    const { skill, node } = found;
    const version = transferVersion(db, node.id);
    const { form } = transferItems(version?.status === 'published' ? (version.body as TransferBody) : undefined);
    const last = latestAnswer(db, skill.id, node.nodeKey);
    if (form?.type !== 'upload_critique' || c.req.query('item') !== form.id || (last && !last.receipt) || !mayAsk(db, node, s.now())) return c.json({ error: 'There is no question here that takes a picture.' }, 400);
    const taken = await takeUpload(s, { profileId: skill.profileId, skillId: skill.id, lessonId: null, itemId: form.id, scope: transferScope(node.id) }, bytes);
    return taken.ok ? c.json(taken.picture, 201) : uploadRefused(c, taken.refusal);
  });

  // "How sure are you?", picked or skipped before any feedback. Grading starts only after it.
  app.post('/api/transfer/:skillId/:nodeKey/confidence', async (c) => {
    const parsed = z.object({ value: z.union([z.literal(90), z.literal(70), z.literal(50), z.literal(25), z.null()]) }).safeParse(await c.req.json().catch(() => null));
    const found = own(c);
    if (!found) return notFound(c);
    if (!parsed.success) return c.json({ error: "That pick isn't valid." }, 400);
    const last = latestAnswer(db, found.skill.id, found.node.nodeKey);
    const mark = (last?.attempt.result as PendingMark | null)?.transfer;
    if (!last || last.receipt || !mark || mark.confidenceDone) return c.json({ error: 'There is no answer waiting for that.' }, 409);
    const done: PendingMark = { transfer: { confidenceDone: true, error: null } };
    // A skip is stored as null and never inferred.
    db.update(attempts).set({ confidence: parsed.data.value, result: done, updatedAt: s.now() }).where(eq(attempts.id, last.attempt.id)).run();
    await grade(last.attempt);
    return c.json(play(found.skill, found.node));
  });

  // "Not now": the question is put away, and this idea is not asked about in a new setting again
  // for as long as after an answer. Nothing else is recorded: a skip is not an attempt, has no
  // receipt, and is counted nowhere. An answer that is stored and waiting is never skipped.
  app.post('/api/transfer/:skillId/:nodeKey/skip', (c) => {
    const found = own(c);
    if (!found) return notFound(c);
    const { skill, node } = found;
    const last = latestAnswer(db, skill.id, node.nodeKey);
    if (last && !last.receipt) return c.json({ error: 'Your answer to this question is already saved.' }, 409);
    if (transferVersion(db, node.id)?.status !== 'published' || !mayAsk(db, node, s.now())) return c.json({ error: "This question isn't on offer right now." }, 409);
    const now = s.now();
    db.update(nodes).set({ transferSkippedAt: now, updatedAt: now }).where(eq(nodes.id, node.id)).run();
    return c.json({ ok: true });
  });

  app.post('/api/transfer/:skillId/:nodeKey/regrade', async (c) => {
    const found = own(c);
    if (!found) return notFound(c);
    const last = latestAnswer(db, found.skill.id, found.node.nodeKey);
    const mark = (last?.attempt.result as PendingMark | null)?.transfer;
    if (!last || last.receipt || !mark?.confidenceDone) return c.json({ error: 'There is nothing to grade again.' }, 409);
    const cleared: PendingMark = { transfer: { confidenceDone: true, error: null } };
    db.update(attempts).set({ result: cleared, updatedAt: s.now() }).where(eq(attempts.id, last.attempt.id)).run();
    await grade(last.attempt);
    return c.json(play(found.skill, found.node));
  });

  // ---- The retention and come-back dashboard ----
  app.get('/api/dashboard', (c) => {
    const profileId = activeProfileId(c);
    if (!profileId) return c.json({ error: 'Pick a profile first.' }, 400);
    const now = s.now();
    const owned = db.select().from(skills).where(eq(skills.profileId, profileId)).orderBy(desc(skills.updatedAt)).all();
    // Receipts go with their skill, so a deleted skill leaves nothing here to count.
    const rows = owned.length
      ? db
          .select({ skillId: receipts.skillId, nodeKey: receipts.nodeKey, kind: receipts.kind, grade: receipts.grade, attemptNo: receipts.attemptNo, at: receipts.createdAt })
          .from(receipts)
          .where(and(eq(receipts.profileId, profileId), inArray(receipts.skillId, owned.map((x) => x.id)), inArray(receipts.kind, ['encode', 'review', 'transfer'])))
          .orderBy(asc(receipts.createdAt))
          .all()
      : [];
    const ideasOf = (skillId: string): TaughtIdea[] => {
      const byNode = new Map<string, TaughtIdea>();
      for (const r of rows) {
        if (r.skillId !== skillId || r.grade === 'ungradable') continue;
        // An idea is taught at its first lesson check that could be graded.
        if (r.kind === 'encode' && !byNode.has(r.nodeKey)) byNode.set(r.nodeKey, { skillId, nodeKey: r.nodeKey, learnedAt: r.at, reviews: [] });
        // Only the first try at a review measures recall; a re-ask after a miss does not.
        else if (r.kind === 'review' && r.attemptNo === 1) byNode.get(r.nodeKey)?.reviews.push({ at: r.at, grade: r.grade as Exclude<Grade, 'ungradable'> });
      }
      return [...byNode.values()];
    };
    const transferOf = (skillId?: string) => transferTally(rows.filter((r) => r.kind === 'transfer' && (!skillId || r.skillId === skillId)).map((r) => r.grade));
    const perSkill = owned.map((skill) => ({ skill, ideas: ideasOf(skill.id) }));
    const body: DashboardDto = {
      now,
      overall: retentionReport(perSkill.flatMap((x) => x.ideas), now),
      transfer: transferOf(),
      skills: perSkill.filter((x) => x.ideas.length > 0).map((x) => ({ id: x.skill.id, title: x.skill.title, report: retentionReport(x.ideas, now), transfer: transferOf(x.skill.id) })),
      graderNote: GRADER_NOTE,
    };
    return c.json(body);
  });
}
