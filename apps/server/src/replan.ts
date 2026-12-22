// Replanning (spec/09 §9.11): a look at how the course is going, as typed changes the learner
// accepts or declines one at a time. Code decides what may be touched, checks every change again
// when it is accepted, and applies it. A skip is applied only after its proof questions are passed.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  actionTitle,
  applyAction,
  checkReplan,
  courseReplanTask,
  courseShape,
  getReplan,
  gradeAttempt,
  gradeDeterministic,
  gradeNumeric,
  isOpenType,
  JobPaused,
  parseNumericAnswer,
  publicExercise,
  replanSignals,
  responseSchema,
  UNSTARTED,
  writeCodeReceipt,
  type Applied,
  type Exercise,
  type ExerciseResponse,
  type GradeAttemptResult,
  type LessonRow,
  type ReplanAction,
  type ReplanActionDto,
  type ReplanActionOf,
  type ReplanDto,
  type ReplanRow,
} from '@pace/core';
import { and, attempts, contentVersions, desc, eq, generationJobs, inArray, lessons, newId, replans, skills, stamp, type Db, type ReplanDecisionJson } from '@pace/db';
import type { Services } from './services';
import { ACTIVE_JOB, enqueueLesson, runJobTask } from './skills';

type SkillRow = typeof skills.$inferSelect;
const DAY = 86_400_000;
const GRADING_FAILED: Record<string, string> = {
  rate_limited: 'Your Claude plan\'s limit was reached, so this couldn\'t be checked yet. Your answer is saved. Try again once the limit resets.',
  budget: 'Today\'s limit on AI calls is used up, so this couldn\'t be checked yet. Your answer is saved.',
  cancelled: 'Checking was stopped. Your answer is saved.',
  failed: 'Checking didn\'t finish. Your answer is saved; try again.',
};
const NOT_WRITTEN = 'The plan check couldn\'t be finished this time. You can ask again; the details are under Settings, in What was sent.';
const MOVED_ON = 'The course has moved on since this was suggested, so it no longer fits. Nothing was changed.';

const latestReplan = (db: Db, skillId: string): ReplanRow | undefined => db.select().from(replans).where(eq(replans.skillId, skillId)).orderBy(desc(replans.createdAt), desc(replans.id)).get();
const actionsOf = (row: ReplanRow): ReplanAction[] => (row.proposal?.actions ?? []) as unknown as ReplanAction[];
const isOpen = (row: ReplanRow | undefined): boolean => row?.status === 'thinking' || row?.status === 'proposed';
const proofItems = (a: ReplanActionOf<'skip_with_proof'>): Exercise[] => a.proof_items;

/** Starts a plan check, unless one is already under way or waiting for the learner. */
export function startReplan(s: Pick<Services, 'db' | 'jobs' | 'now'>, skill: SkillRow, trigger: ReplanRow['trigger'], request: string | null): ReplanRow | null {
  if (isOpen(latestReplan(s.db, skill.id))) return null;
  const meta = stamp(s.now());
  s.db.insert(replans).values({ ...meta, profileId: skill.profileId, skillId: skill.id, trigger, learnerRequest: request, status: 'thinking', proposal: null, decisions: [], error: null }).run();
  s.jobs.enqueue({ kind: 'course.replan', profileId: skill.profileId, ref: { kind: 'replan', id: meta.id }, params: { skillId: skill.id }, priority: 0, reservedCalls: 2 });
  return getReplan(s.db, meta.id);
}

/**
 * After a lesson is finished: look at the plan when its unit is done, or when the receipts show a
 * concept that keeps being missed. Never when there is nothing left that could be changed.
 */
export function maybeReplan(s: Pick<Services, 'db' | 'jobs' | 'now'>, lesson: LessonRow): void {
  const skill = s.db.select().from(skills).where(eq(skills.id, lesson.skillId)).get();
  if (!skill || isOpen(latestReplan(s.db, skill.id))) return;
  const shape = courseShape(s.db, skill.id);
  if (shape.eligible.size === 0) return;
  const unitDone = shape.lessons.filter((l) => l.unitId === lesson.unitId).every((l) => l.status === 'done');
  const last = latestReplan(s.db, skill.id);
  // A concept that keeps slipping is looked at once a day at most, so one bad week doesn't mean a check after every lesson.
  const struggling = replanSignals(s.db, skill.id, s.now()).struggling.length > 0 && (!last || s.now() - last.createdAt > DAY);
  if (unitDone) startReplan(s, skill, 'unit_done', null);
  else if (struggling) startReplan(s, skill, 'pattern', null);
}

export function registerReplanJobs(s: Pick<Services, 'db' | 'jobs' | 'tasks' | 'pauseForRateLimit'>): void {
  s.jobs.register('course.replan', async (ctx) => {
    const id = ctx.job.refId;
    try {
      await runJobTask(s, ctx, courseReplanTask, { profileId: ctx.job.profileId, ref: { kind: 'replan', id } }, `${ctx.job.id}:replan`);
    } catch (e) {
      if (e instanceof JobPaused) throw e;
      // The real reason can quote the course; it stays in the call log.
      s.db.update(replans).set({ status: 'failed', error: NOT_WRITTEN, updatedAt: Date.now() }).where(and(eq(replans.id, id), eq(replans.status, 'thinking'))).run();
      throw e;
    }
  });
}

function replanDto(db: Db, row: ReplanRow): ReplanDto {
  const shape = courseShape(db, row.skillId);
  const actions: ReplanActionDto[] = actionsOf(row).map((a, index) => {
    const decision = row.decisions[index] ?? { state: 'pending' as const, decidedAt: null, proof: null };
    let proof: ReplanActionDto['proof'] = null;
    if (a.action === 'skip_with_proof' && decision.proof) {
      const items = proofItems(a);
      const next = items.find((e) => !decision.proof!.answers.some((x) => x.itemId === e.id));
      proof = {
        total: items.length,
        answered: decision.proof.answers.length,
        // The question only: no key, rubric or explanation leaves the server.
        current: decision.state === 'proving' && next ? publicExercise(next, `${row.id}.${index}`) : null,
        awaitingGrade: decision.proof.pending !== null,
        error: decision.proof.pending?.error ?? null,
      };
    }
    return { index, kind: a.action, title: actionTitle(a, shape), reason: a.reason, evidence: a.evidence, state: decision.state, proof };
  });
  return {
    id: row.id,
    status: row.status,
    trigger: row.trigger,
    request: row.learnerRequest,
    message: row.proposal?.learner_message_md ?? '',
    noChange: row.proposal?.no_change_reasons ?? [],
    actions,
    createdAt: row.createdAt,
    error: row.error,
  };
}

export function registerReplanRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  const ownSkill = (c: Context): SkillRow | undefined => {
    const profileId = activeProfileId(c);
    const skill = db.select().from(skills).where(eq(skills.id, c.req.param('id') ?? '')).get();
    return profileId && skill?.profileId === profileId ? skill : undefined;
  };
  const notFound = (c: Context) => c.json({ error: 'No such skill.' }, 404);
  /** The plan check and the action in the URL, when it belongs to this skill. */
  const target = (c: Context, skill: SkillRow): { row: ReplanRow; index: number; action: ReplanAction; decision: ReplanDecisionJson } | undefined => {
    const row = db.select().from(replans).where(eq(replans.id, c.req.param('rid') ?? '')).get();
    const index = Number(c.req.param('index'));
    const action = row && row.skillId === skill.id && row.status === 'proposed' ? actionsOf(row)[index] : undefined;
    const decision = row?.decisions[index];
    return row && action && decision ? { row, index, action, decision } : undefined;
  };
  const save = (row: ReplanRow, index: number, decision: ReplanDecisionJson): void => {
    const decisions = getReplan(db, row.id).decisions.map((d, i) => (i === index ? decision : d));
    const settled = decisions.every((d) => d.state !== 'pending' && d.state !== 'proving');
    db.update(replans).set({ decisions, status: settled ? 'closed' : 'proposed', updatedAt: s.now() }).where(eq(replans.id, row.id)).run();
  };

  /** After the lessons changed: stop writing the ones that are out of date, and write the one the learner will reach next. */
  const settleLessons = (skill: SkillRow, applied: Applied): void => {
    const stale = [...applied.changedLessonIds, ...applied.removedLessonIds];
    if (stale.length > 0) {
      const jobs = db.select().from(generationJobs).where(and(eq(generationJobs.refKind, 'lesson'), inArray(generationJobs.refId, stale))).all();
      for (const job of jobs) if (ACTIVE_JOB.includes(job.status)) s.jobs.cancel(job.id);
    }
    // The course's lessons come back in the order the learner meets them.
    const waiting = courseShape(db, skill.id).lessons.filter((l) => (UNSTARTED as readonly string[]).includes(l.status));
    const next = waiting[0] ? db.select().from(lessons).where(eq(lessons.id, waiting[0].id)).get() : undefined;
    if (next) enqueueLesson(s, next, skill.profileId);
  };

  /** Applies an accepted change, after checking it still fits the course as it is now. */
  const apply = (skill: SkillRow, action: ReplanAction): boolean => {
    const issues = checkReplan({ actions: [action], no_change_reasons: [], learner_message_md: 'x', warnings: [] }, courseShape(db, skill.id));
    if (issues.length > 0) return false;
    const applied = db.transaction((tx) => applyAction(tx, skill.id, action, s.now()));
    settleLessons(skill, applied);
    return true;
  };

  app.get('/api/skills/:id/replan', (c) => {
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    const row = latestReplan(db, skill.id);
    return c.json(row ? replanDto(db, row) : null);
  });

  // The learner asks for a look at the plan, in their own words or with none.
  app.post('/api/skills/:id/replan', async (c) => {
    const parsed = z.object({ request: z.string().trim().max(500).optional() }).safeParse(await c.req.json().catch(() => null));
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    if (!parsed.success) return c.json({ error: 'That request is too long.' }, 400);
    if (courseShape(db, skill.id).eligible.size === 0) return c.json({ error: 'There is nothing left to change yet: every lesson that is planned has been started.' }, 409);
    const row = startReplan(s, skill, 'request', parsed.data.request || null);
    if (!row) return c.json({ error: 'A plan check is already under way. Decide on it first.' }, 409);
    return c.json(replanDto(db, row), 201);
  });

  app.post('/api/skills/:id/replan/:rid/actions/:index', async (c) => {
    const parsed = z.object({ decision: z.enum(['accept', 'decline']) }).safeParse(await c.req.json().catch(() => null));
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    const found = target(c, skill);
    if (!parsed.success || !found) return c.json({ error: 'That change is no longer on offer.' }, 409);
    const { row, index, action, decision } = found;
    const now = s.now();
    // Declining also ends a set of proof questions the learner would rather not finish.
    if (parsed.data.decision === 'decline') {
      if (decision.state !== 'pending' && decision.state !== 'proving') return c.json({ error: 'That change has already been decided.' }, 409);
      // An answer whose check failed is no longer being checked: the learner can still walk away.
      if (decision.proof?.pending && !decision.proof.pending.error) return c.json({ error: 'Your last answer is still being checked.' }, 409);
      save(row, index, { ...decision, state: 'declined', decidedAt: now });
      return c.json(replanDto(db, getReplan(db, row.id)));
    }
    if (decision.state !== 'pending') return c.json({ error: 'That change has already been decided.' }, 409);
    if (action.action === 'skip_with_proof') {
      // Accepting a skip starts its questions; nothing is skipped until they are passed.
      const versionId = newId();
      db.insert(contentVersions)
        .values({
          id: versionId,
          createdAt: now,
          updatedAt: now,
          skillId: skill.id,
          kind: 'proof',
          ownerId: `${row.id}.${index}`,
          version: 1,
          status: 'published',
          body: { items: proofItems(action).map((exercise) => ({ exercise })) },
          checks: null,
          verification: { run: 1, generation: 0, patchedFrom: null, solve: null, review: null, rejected: null },
        })
        .run();
      save(row, index, { state: 'proving', decidedAt: null, proof: { versionId, answers: [], pending: null } });
      return c.json(replanDto(db, getReplan(db, row.id)));
    }
    const ok = apply(skill, action);
    save(row, index, { ...decision, state: ok ? 'applied' : 'declined', decidedAt: now });
    if (!ok) return c.json({ error: MOVED_ON, replan: replanDto(db, getReplan(db, row.id)) }, 409);
    return c.json(replanDto(db, getReplan(db, row.id)));
  });

  /** Grades the stored proof answer, and decides the skip once every question is answered. */
  const gradeProof = async (skill: SkillRow, rowId: string, index: number): Promise<void> => {
    const row = getReplan(db, rowId);
    const action = actionsOf(row)[index];
    const decision = row.decisions[index];
    const pending = decision?.proof?.pending;
    if (!action || action.action !== 'skip_with_proof' || !decision?.proof || !pending) return;
    const e = proofItems(action).find((x) => x.id === pending.itemId);
    const attempt = db.select().from(attempts).where(eq(attempts.id, pending.attemptId)).get();
    if (!e || !attempt) return save(row, index, { ...decision, proof: { ...decision.proof, pending: null } });
    let graded: GradeAttemptResult;
    if (isOpenType(e.type)) graded = await gradeAttempt({ db, tasks: s.tasks, now: s.now }, attempt.id, 'pretest');
    else graded = writeCodeReceipt(db, attempt.id, 'pretest', gradeDeterministic(e, attempt.response as ExerciseResponse).correct, '', { now: s.now() });
    // Read again: grading can take a while, and the learner may have declined meanwhile.
    const latest = getReplan(db, rowId);
    const current = latest.decisions[index];
    if (current?.state !== 'proving' || current.proof?.pending?.attemptId !== pending.attemptId) return;
    if (graded.status === 'failed') {
      if (graded.reason === 'rate_limited') s.pauseForRateLimit(graded.resetsAt);
      return save(latest, index, { ...current, proof: { ...current.proof, pending: { ...pending, error: GRADING_FAILED[graded.reason] ?? GRADING_FAILED.failed! } } });
    }
    const answers = [...current.proof.answers, { itemId: pending.itemId, attemptId: pending.attemptId, receiptId: graded.receiptId, grade: graded.judged.grade }];
    const proof = { ...current.proof, answers, pending: null };
    if (answers.length < proofItems(action).length) return save(latest, index, { ...current, proof });
    // Every question must be fully right: part-right is not "already knows this".
    const passed = answers.every((x) => x.grade === 'recalled') && apply(skill, action);
    save(latest, index, { state: passed ? 'applied' : 'proof_failed', decidedAt: s.now(), proof });
  };

  app.post('/api/skills/:id/replan/:rid/actions/:index/answer', async (c) => {
    const parsed = z.object({ itemId: z.string().max(40), response: responseSchema.optional(), idk: z.boolean().optional() }).safeParse(await c.req.json().catch(() => null));
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    const found = target(c, skill);
    if (!found || found.action.action !== 'skip_with_proof' || found.decision.state !== 'proving' || !found.decision.proof) return c.json({ error: 'There is no question waiting for an answer.' }, 409);
    if (!parsed.success || (!parsed.data.idk && !parsed.data.response)) return c.json({ error: 'That answer isn\'t valid.' }, 400);
    const { row, index, action, decision } = found;
    const proof = decision.proof!;
    if (proof.pending) return c.json({ error: 'Your last answer is still being checked.' }, 409);
    const e = proofItems(action).find((x) => !proof.answers.some((a) => a.itemId === x.id));
    // The answer must be for the question on screen.
    if (!e || parsed.data.itemId !== e.id) return c.json({ error: 'That question has already been answered.' }, 409);
    const idk = parsed.data.idk === true;
    const response: ExerciseResponse = idk ? (e.type === 'worked_problem' ? { type: 'worked_problem', text: '', final: '' } : ({ type: e.type, text: '' } as ExerciseResponse)) : parsed.data.response!;
    if (response.type !== e.type) return c.json({ error: 'That answer does not fit this question.' }, 400);
    // A numeric key is checked by code, and the grader is told the result rather than left to do sums.
    const key = e.type === 'worked_problem' ? parseNumericAnswer(e.answer.final_answer_md) : null;
    const numeric = response.type === 'worked_problem' && key !== null && !idk ? { ...gradeNumeric(response.final ?? '', key), key } : null;
    const now = s.now();
    const attemptId = newId();
    // The answer is stored before anything is graded.
    db.insert(attempts)
      .values({
        id: attemptId,
        createdAt: now,
        updatedAt: now,
        profileId: skill.profileId,
        skillId: skill.id,
        lessonId: null,
        contentVersionId: proof.versionId,
        itemId: e.id,
        nodeKey: e.node_id ?? action.node_ids[0]!,
        context: 'proof',
        response,
        result: numeric ? { numeric } : null,
        submittedAt: now,
      })
      .run();
    save(row, index, { ...decision, proof: { ...proof, pending: { itemId: e.id, attemptId, error: null } } });
    await gradeProof(skill, row.id, index);
    return c.json(replanDto(db, getReplan(db, row.id)));
  });

  // The last answer is stored but could not be checked: check it again.
  app.post('/api/skills/:id/replan/:rid/actions/:index/regrade', async (c) => {
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    const found = target(c, skill);
    if (!found?.decision.proof?.pending?.error) return c.json({ error: 'There is nothing waiting to be checked.' }, 409);
    const { row, index, decision } = found;
    save(row, index, { ...decision, proof: { ...decision.proof!, pending: { ...decision.proof!.pending!, error: null } } });
    await gradeProof(skill, row.id, index);
    return c.json(replanDto(db, getReplan(db, row.id)));
  });
}
