// "Need more information", the written kind (spec/07 §7.7; `profile.probe`): the job that writes and checks one,
// its place on Today, and the routes its page talks to. The rules are in packages/core (`profile/probe.ts`); the
// steps are a lesson's, so the lesson's session logic plays them and the same graders grade them.
//
// There are three designs, one for each teaching question (Part 2m). Everything in this file is the same for all
// three: one check at a time, one job that writes, solves blind and reviews it, the same limits on offering it,
// and the same closing of what is no longer wanted. What differs is in `profile/probe.ts`: which two concepts a
// design may use, what the engine writes, and when a result counts.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  act,
  activeProfile,
  applyPracticeGrade,
  applyProbeDecision,
  applyVerifyGrade,
  buildSteps,
  CHECK_RULES,
  dropPendingGrade,
  dropProbe,
  EXPERIMENT_ORDER,
  EXPERIMENTS,
  failProbe,
  hasExplanation,
  initialProgress,
  JobCancelled,
  JobPaused,
  lessonResponseSchema,
  localDay,
  nextProbeStep,
  planProbe,
  PROBE_NOT_WRITTEN,
  PROBE_OPEN,
  PROBE_RULES,
  PROBE_TRAITS,
  probeBlocked,
  probeQuestion,
  probeReviewTask,
  probeSolveTask,
  probeVersions,
  probeWanted,
  profileProbeTask,
  recapHoldMs,
  settleProbe,
  viewLesson,
  type AiTask,
  type ExperimentId,
  type ProbeBody,
  type ProbePlayDto,
  type ProbeRow,
  type ProbeState,
  type ProgressState,
  type QuickCheckTodayDto,
  type SessionContext,
  type TaskContext,
  type VerifyResult,
} from '@pace/core';
import { and, attempts, contentVersions, desc, eq, experiments, generationJobs, inArray, isNull, newId, nodes, profileChecks, profileProbes, profiles, reviewSessions, skills, stamp, type Db, type SessionMode, type TeachingPlanEntryJson } from '@pace/db';
import { gradeExerciseAnswer } from './gradeAnswer';
import type { Services } from './services';
import { ACTIVE_JOB, runJobTask } from './skills';

const DAY = 86_400_000;
/** One writing, one blind solve, one review and the review of a corrected copy; and room for all four once more. */
const PROBE_CALLS = 8;
/** A check left half done for this long is closed. It is not counted: half a pair compares nothing. */
const ABANDONED_MS = 7 * DAY;

// The two answers from memory are the only thing in a check that a model grades.
const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('continue') }),
  // The one try at a practice problem of a design with an explanation: the words of a choice, what was typed, or "I have no idea".
  z.object({ type: z.literal('commit'), text: z.string().max(600).optional(), noIdea: z.boolean().optional() }),
  z.object({ type: z.literal('hint') }),
  z.object({ type: z.literal('answer'), response: lessonResponseSchema }),
  z.object({ type: z.literal('retry') }),
  z.object({ type: z.literal('tell') }),
  z.object({ type: z.literal('confidence'), value: z.union([z.literal(90), z.literal(70), z.literal(50), z.literal(25), z.null()]) }),
  z.object({ type: z.literal('regrade') }),
]);

const GRADING_FAILED: Record<string, string> = {
  rate_limited: 'Your Claude plan\'s limit was reached, so this couldn\'t be graded yet. Your answer is saved. Try again once the limit resets.',
  budget: 'Today\'s limit on AI calls is used up, so this couldn\'t be graded yet. Your answer is saved.',
  cancelled: 'Grading was stopped. Your answer is saved.',
  failed: 'Grading didn\'t finish. Your answer is saved; try again.',
};

export function registerProbeJobs(s: Pick<Services, 'db' | 'jobs' | 'tasks' | 'pauseForRateLimit' | 'now'>): void {
  // One check: write it, solve its questions blind, review it, and write it once more if the review says so.
  s.jobs.register('profile.probe', async (ctx) => {
    const probeId = ctx.job.refId;
    const exists = (): boolean => s.db.select({ id: profileProbes.id }).from(profileProbes).where(eq(profileProbes.id, probeId)).get() !== undefined;
    const on = (kind: string, id: string): TaskContext => ({ profileId: ctx.job.profileId, ref: { kind, id } });
    // A step that fails is reported in fixed words: the real reason can quote the check, so it stays in the call log.
    const step = async <I extends object, O>(task: AiTask<I, O>, taskCtx: TaskContext, key: string): Promise<void> => {
      try {
        await runJobTask(s, ctx, task, taskCtx, key);
      } catch (e) {
        if (e instanceof JobPaused || e instanceof JobCancelled) throw e;
        throw new Error(PROBE_NOT_WRITTEN);
      }
    };
    try {
      // Everything is read back from the database each pass, so a restart picks up exactly where it stopped.
      for (let pass = 0; pass < 12; pass++) {
        ctx.checkpoint();
        if (!exists()) return;
        s.db.transaction((tx) => applyProbeDecision(tx, probeId, s.now()));
        const next = nextProbeStep(s.db, probeId);
        if (next.step === 'done') return;
        if (next.step === 'fail') throw new Error(next.reason);
        if (next.step === 'build') {
          const builds = probeVersions(s.db, probeId).filter((v) => !v.verification.patchedFrom).length;
          ctx.setStage(builds > 0 ? 'Writing the quick check again after its review' : 'Writing a quick check', builds === 0 ? 10 : 55);
          await step(profileProbeTask, on('probe', probeId), `${ctx.job.id}:build:${builds}`);
        } else if (next.step === 'solve') {
          ctx.setStage('Solving its questions without seeing the answers', 45);
          await step(probeSolveTask, on('content', next.versionId), `${ctx.job.id}:solve:${next.versionId}`);
        } else {
          ctx.setStage('Reviewing the quick check independently', 75);
          await step(probeReviewTask, on('content', next.versionId), `${ctx.job.id}:review:${next.versionId}`);
        }
      }
      throw new Error('The check needed too many steps to verify.');
    } catch (e) {
      if (e instanceof JobPaused) throw e;
      const reason = e instanceof JobCancelled ? 'Stopped before it was finished.' : e instanceof Error ? e.message : String(e);
      if (exists()) s.db.transaction((tx) => failProbe(tx, probeId, reason, s.now()));
      if (e instanceof JobCancelled) throw e;
      // A check is an extra. One that can't be had is noted on its own row and is nothing the learner need be told.
    }
  });
}

type ProbeServices = Pick<Services, 'db' | 'jobs' | 'now' | 'budget'>;

const openProbe = (db: Db, profileId: string): ProbeRow | undefined =>
  db.select().from(profileProbes).where(and(eq(profileProbes.profileId, profileId), inArray(profileProbes.status, [...PROBE_OPEN]))).orderBy(desc(profileProbes.createdAt), desc(profileProbes.id)).get();

const beingWritten = (db: Db, probeId: string): boolean =>
  db.select({ id: generationJobs.id }).from(generationJobs).where(and(eq(generationJobs.kind, 'profile.probe'), eq(generationJobs.refId, probeId), inArray(generationJobs.status, ACTIVE_JOB as never[]))).get() !== undefined;

/**
 * Keeps one check in hand while one is wanted: closes what is no longer needed, and has the next one written.
 * Nothing here is shown to the learner; a check is offered only once it has been written and reviewed.
 */
/** The skill a learner is studying now: the one they answered in last. */
const studiedSkill = (db: Db, profileId: string): string | undefined =>
  db.select({ skillId: attempts.skillId }).from(attempts).where(eq(attempts.profileId, profileId)).orderBy(desc(attempts.submittedAt), desc(attempts.id)).get()?.skillId;

/**
 * Closes or drops the check in hand when it is no longer wanted. Today does this before it offers one; the routes
 * that start, skip and answer a check do it too, because a page left open has not been to Today since. True when
 * there was a check in hand, kept or not.
 */
export function tidyOpenProbe(s: Pick<ProbeServices, 'db'>, profileId: string, now: number): boolean {
  const { db } = s;
  const open = openProbe(db, profileId);
  if (!open) return false;
  // The teaching question this check was written for, whichever of the three that is.
  const question = probeQuestion(db, profileId, open.design.experiment, now);
  const skillId = studiedSkill(db, profileId);
  const focus = db.select().from(profiles).where(eq(profiles.id, profileId)).get()?.settings.focusProfile === true;
  {
    // The Focus profile means no checks. One that is under way when it is switched on is closed like one left for a
    // week: it takes no more answers and is never counted. One nobody has started simply stays unoffered.
    if (focus && open.status === 'started') db.update(profileProbes).set({ status: 'done', updatedAt: now }).where(eq(profileProbes.id, open.id)).run();
    // The question was settled first: a check for it would be asked for nothing.
    else if (question.settled && open.status !== 'started') db.transaction((tx) => dropProbe(tx, open.id, now));
    // The learner has moved on to another skill, or a change to the course took one of its concepts away: a check
    // nobody has seen is dropped, and its two concepts are free again.
    else if (open.status !== 'started' && (open.skillId !== skillId || !conceptsStand(db, open))) db.transaction((tx) => dropProbe(tx, open.id, now));
    // Left half done for a week: closed, and never counted.
    else if (open.status === 'started' && now - (open.startedAt ?? open.updatedAt) > ABANDONED_MS) {
      db.update(profileProbes).set({ status: 'done', updatedAt: now }).where(eq(profileProbes.id, open.id)).run();
    }
    // Its writing was stopped (the app closed, or the job was cancelled) and nothing will finish it.
    else if (open.status === 'writing' && !beingWritten(db, open.id) && now - open.updatedAt > 60_000) db.transaction((tx) => failProbe(tx, open.id, 'Its writing was stopped.', now));
  }
  return true;
}

export function prepareProbe(s: ProbeServices, profileId: string, now: number): void {
  const { db } = s;
  const profile = db.select().from(profiles).where(eq(profiles.id, profileId)).get();
  // Someone who has not said how they want to be taught has no teaching questions open, and Focus means no checks.
  if (!profile || !activeProfile(db, profileId)) return;
  if (tidyOpenProbe(s, profileId, now) || profile.settings.focusProfile === true) return;
  // The three teaching questions, in the order lessons take them. A check is for the first that has no verdict and
  // that a fair check can be planned for now. Whether lessons are slow is one fact, the same for all three.
  const wanted = EXPERIMENT_ORDER.filter((experiment) => probeWanted(probeQuestion(db, profileId, experiment, now), now));
  if (wanted.length === 0) return;
  const skillId = studiedSkill(db, profileId);
  // A skip of a written check holds for all three designs: the learner cannot tell one from another.
  const history = db.select().from(profileChecks).where(and(eq(profileChecks.profileId, profileId), inArray(profileChecks.traitId, [...PROBE_TRAITS]))).all();
  if (history.some((h) => h.outcome === 'skipped' && now - h.createdAt < CHECK_RULES.skipDays * DAY)) return;
  const failed = db.select({ at: profileProbes.updatedAt }).from(profileProbes).where(and(eq(profileProbes.profileId, profileId), eq(profileProbes.status, 'failed'))).all();
  if (failed.some((f) => now - f.at < PROBE_RULES.retryDays * DAY)) return;
  if (!skillId) return;
  for (const experiment of wanted) {
    // Null when this question's design has no two concepts it can fairly use (`PAIR_NEEDS`); the next question is tried.
    const probe = db.transaction((tx) => planProbe(tx, profileId, skillId, now, experiment));
    if (!probe) continue;
    // After everything else that is waiting to be written: a check is never worth holding a lesson up for.
    // Every design is written, solved blind and reviewed the same way, so every design reserves the same calls.
    s.jobs.enqueue({ kind: 'profile.probe', profileId, ref: { kind: 'probe', id: probe.id }, params: {}, priority: 5, reservedCalls: PROBE_CALLS });
    return;
  }
}

/** Both of a check's concepts are still in the course. */
function conceptsStand(db: Db, probe: ProbeRow): boolean {
  const keys = probe.design.arms.map((a) => a.node_id);
  const rows = db.select({ key: nodes.nodeKey, state: nodes.state }).from(nodes).where(and(eq(nodes.skillId, probe.skillId), inArray(nodes.nodeKey, keys))).all();
  return keys.every((key) => rows.some((n) => n.key === key && n.state !== 'retired'));
}

const skillTitle = (db: Db, skillId: string): string => db.select({ title: skills.title }).from(skills).where(eq(skills.id, skillId)).get()?.title ?? '';

/** Why a check that is ready is not offered in this session; null when it may be. */
function offerBlocked(s: Pick<Services, 'db' | 'budget'>, profileId: string, now: number, mode: SessionMode): string | null {
  const { db } = s;
  const profile = db.select().from(profiles).where(eq(profiles.id, profileId)).get();
  const tz = profile?.timezone ?? 'UTC';
  // Its two answers from memory are graded by a model. With too few calls left today, the learner would answer and
  // be told to wait: it is offered tomorrow instead.
  if (!s.budget.check(PROBE_RULES.gradingCalls).ok) return 'no_calls_left';
  // Never beside a review sitting that is under way: one thing at a time.
  if (db.select({ at: reviewSessions.createdAt }).from(reviewSessions).where(and(eq(reviewSessions.profileId, profileId), isNull(reviewSessions.endedAt))).all().some((r) => localDay(r.at, tz) === localDay(now, tz))) return 'sitting_under_way';
  const history = db.select().from(profileChecks).where(eq(profileChecks.profileId, profileId)).all();
  return probeBlocked({
    hasProfile: !!profile && !!activeProfile(db, profileId),
    mode,
    focusProfile: profile?.settings.focusProfile === true,
    history: history.map((h) => ({ traitId: h.traitId, outcome: h.outcome, at: h.createdAt, today: localDay(h.createdAt, tz) === localDay(now, tz) })),
    now,
  });
}

/** A written check the learner has started and not finished. While there is one, no other check of either kind is offered. */
export function probeUnderWay(db: Db, profileId: string): ProbeRow | undefined {
  const probe = openProbe(db, profileId);
  return probe?.status === 'started' ? probe : undefined;
}

/** The written check Today shows: one under way, or one that may be offered now. Usually none. */
export function probeToday(s: ProbeServices, profileId: string, now: number, mode: SessionMode): QuickCheckTodayDto | null {
  prepareProbe(s, profileId, now);
  // Quick is reviews only.
  if (mode === 'quick') return null;
  const probe = openProbe(s.db, profileId);
  if (!probe || probe.status === 'writing') return null;
  if (probe.status === 'ready' && offerBlocked(s, profileId, now, mode)) return null;
  // The offer may say what the check is made of, never what it is looking at.
  return { probeId: probe.id, skillTitle: skillTitle(s.db, probe.skillId), started: probe.status === 'started', ...(hasExplanation(probe.design) ? { recap: true as const } : {}) };
}

/**
 * What the lesson player is told about each concept. A check varies one thing and holds the rest the same: the
 * help after a miss in the first design. In the two with an explanation nothing here is acted on: their practice
 * problems are asked as a first try, which has no help, and each explanation was already put in its order or form
 * when it was stored. The plan only says, for the record, what each concept was given.
 */
function playPlan(probe: ProbeRow): TeachingPlanEntryJson[] {
  const design = probe.design;
  if (design.kind === 'feedback_pair') return design.arms.map((arm) => ({ node_id: arm.node_id, sequencing: 'example_first', primary_format: 'text', ladder_start: null, feedback_condition: arm.condition }));
  if (design.kind === 'sequencing_pair') return design.arms.map((arm) => ({ node_id: arm.node_id, sequencing: arm.condition, primary_format: 'text', ladder_start: null, feedback_condition: 'worked_solution' }));
  return design.arms.map((arm) => ({ node_id: arm.node_id, sequencing: 'example_first', primary_format: arm.condition, ladder_start: null, feedback_condition: 'worked_solution' }));
}

function probeContext(db: Db, probe: ProbeRow): SessionContext {
  const version = probe.currentVersionId ? db.select().from(contentVersions).where(eq(contentVersions.id, probe.currentVersionId)).get() : undefined;
  if (!version) throw new Error('This check\'s content is missing.');
  const keys = probe.design.arms.map((a) => a.node_id);
  const rows = db.select().from(nodes).where(and(eq(nodes.skillId, probe.skillId), inArray(nodes.nodeKey, keys))).all();
  return {
    lesson: version.body as ProbeBody,
    nodes: keys.map((key) => {
      const row = rows.find((n) => n.nodeKey === key);
      return { key, title: row?.title ?? key, kind: row?.kind ?? 'concept', template: null, confusable: [] };
    }),
    // The one thing a check varies. The lesson player already acts on the help after a miss.
    plan: playPlan(probe),
    seed: probe.seed,
  };
}

const progressOf = (probe: ProbeRow): ProgressState => {
  const state = (probe.state ?? {}) as Partial<ProgressState>;
  return { stepIndex: probe.stepIndex, steps: state.steps ?? {}, completed: probe.completedAt !== null };
};

/**
 * When each explanation was last put on screen, by this server's clock, for a check that has explanations: the
 * learner cannot carry on from one until it has been there a few seconds (`recapHoldMs`). The first design keeps none.
 */
const shownOf = (probe: ProbeRow): Record<string, number> | undefined => (hasExplanation(probe.design) ? (((probe.state ?? {}) as ProbeState).shown ?? {}) : undefined);

function saveProgress(db: Db, probe: ProbeRow, progress: ProgressState, now: number, shown: Record<string, number> | undefined = shownOf(probe)): void {
  db.update(profileProbes)
    .set({ stepIndex: progress.stepIndex, state: shown ? { steps: progress.steps, shown } : { steps: progress.steps }, completedAt: progress.completed ? (probe.completedAt ?? now) : null, status: progress.completed ? 'done' : probe.status, updatedAt: now })
    .where(eq(profileProbes.id, probe.id))
    .run();
}

/** The explanation a check under way is on now: its step id, or null when the step to take is anything else. */
function recapNow(probe: ProbeRow, body: ProbeBody | undefined): string | null {
  if (!body || !hasExplanation(probe.design) || probe.status !== 'started' || probe.completedAt !== null) return null;
  const step = buildSteps(body)[probe.stepIndex];
  return step?.type === 'explain' ? step.id : null;
}

/**
 * Called when a check's page is loaded: an explanation that is put on screen again starts its few seconds again.
 * So leaving the page and coming back does not count as time the explanation was in front of the learner.
 */
function shownAgain(db: Db, probe: ProbeRow, now: number): ProbeRow {
  const body = probe.currentVersionId ? (db.select().from(contentVersions).where(eq(contentVersions.id, probe.currentVersionId)).get()?.body as ProbeBody | undefined) : undefined;
  const recap = recapNow(probe, body);
  if (recap === null) return probe;
  const state = (probe.state ?? {}) as ProbeState;
  db.update(profileProbes).set({ state: { steps: state.steps ?? {}, shown: { ...state.shown, [recap]: now } } }).where(eq(profileProbes.id, probe.id)).run();
  return db.select().from(profileProbes).where(eq(profileProbes.id, probe.id)).get()!;
}

function probePlay(db: Db, probe: ProbeRow, now: number): ProbePlayDto {
  const playable = probe.currentVersionId !== null && (probe.status === 'ready' || probe.status === 'started' || probe.status === 'done');
  const body = playable ? (db.select().from(contentVersions).where(eq(contentVersions.id, probe.currentVersionId!)).get()?.body as ProbeBody | undefined) : undefined;
  const recap = recapNow(probe, body);
  const holdMs = recap === null ? 0 : recapHoldMs(shownOf(probe)?.[recap], now);
  return {
    // What the check is made of, never what it looks at; and how long the explanation on screen is still held.
    ...(hasExplanation(probe.design) ? { recap: true as const } : {}),
    ...(holdMs > 0 ? { holdMs } : {}),
    probeId: probe.id,
    skillId: probe.skillId,
    skillTitle: skillTitle(db, probe.skillId),
    // One that was closed half done is gone too: it has a start and no end.
    status: probe.status === 'writing' ? 'writing' : playable && body && !(probe.status === 'done' && probe.completedAt === null) ? (probe.status as 'ready' | 'started' | 'done') : 'gone',
    intro: body?.probe.intro_md ?? '',
    // A check that was closed half done has no steps to go back to.
    view: body && probe.startedAt !== null && (probe.status === 'started' || probe.completedAt !== null) ? viewLesson(probeContext(db, probe), progressOf(probe)) : null,
  };
}

export function registerProbeRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null, options: { test?: boolean } = {}): void {
  const { db } = s;

  // Tests only, and never registered in normal use: gives one teaching question of the profile in use the verdict
  // "no clear difference", as thirty lessons' worth of first reviews would. A check is written for the first
  // question without a verdict, so a browser test can reach the later designs only once the earlier ones have theirs.
  if (options.test) {
    app.post('/api/test/verdict', async (c) => {
      const profileId = activeProfileId(c);
      const parsed = z.object({ experiment: z.enum(EXPERIMENT_ORDER as [ExperimentId, ...ExperimentId[]]) }).safeParse(await c.req.json().catch(() => null));
      if (!profileId || !parsed.success) return c.json({ error: 'Pick a profile, and name the question.' }, 400);
      const experiment = parsed.data.experiment;
      const now = s.now();
      const arms = EXPERIMENTS[experiment].arms.map((arm) => ({ arm, count: 15, mean: 0.5 }));
      const readout = { experiment, trait: EXPERIMENTS[experiment].trait, status: 'cannot_tell' as const, arms, difference: 0, pValue: 1 };
      const row = db.select().from(experiments).where(and(eq(experiments.profileId, profileId), eq(experiments.experiment, experiment))).get();
      if (row) db.update(experiments).set({ status: 'settled', readout, settledAt: now, updatedAt: now }).where(eq(experiments.id, row.id)).run();
      else db.insert(experiments).values({ ...stamp(now), profileId, experiment, seed: newId(), status: 'settled', readout, settledAt: now }).run();
      return c.json({ ok: true });
    });
  }
  /** The check in the URL, if it belongs to the profile this window is using. */
  const own = (c: Context): ProbeRow | undefined => {
    const profileId = activeProfileId(c);
    const probe = db.select().from(profileProbes).where(eq(profileProbes.id, c.req.param('probeId') ?? '')).get();
    return profileId && probe && probe.profileId === profileId ? probe : undefined;
  };
  const notFound = (c: Context) => c.json({ error: 'No such check.' }, 404);
  const fresh = (id: string): ProbeRow => db.select().from(profileProbes).where(eq(profileProbes.id, id)).get()!;
  const modeOf = async (c: Context): Promise<SessionMode | null> => {
    const parsed = z.object({ mode: z.enum(['quick', 'standard', 'deep']) }).safeParse(await c.req.json().catch(() => null));
    return parsed.success ? parsed.data.mode : null;
  };

  app.get('/api/probes/:probeId', (c) => {
    const probe = own(c);
    return probe ? c.json(probePlay(db, shownAgain(db, probe, s.now()), s.now())) : notFound(c);
  });

  app.post('/api/probes/:probeId/start', async (c) => {
    const mode = await modeOf(c);
    const found = own(c);
    if (!found) return notFound(c);
    if (!mode) return c.json({ error: 'That request isn\'t valid.' }, 400);
    const now = s.now();
    // A page left open may offer a check that is no longer wanted: its question was settled, the learner moved to
    // another skill, or one of its concepts left the course. That is found out here, not only on Today.
    tidyOpenProbe(s, found.profileId, now);
    const probe = fresh(found.id);
    if (probe.status === 'started' || probe.status === 'done') return c.json(probePlay(db, shownAgain(db, probe, now), now));
    // Only an offer the learner could have been shown can be started: the limits are checked again here.
    if (probe.status !== 'ready' || offerBlocked(s, probe.profileId, now, mode)) return c.json({ error: 'There is no check to do right now.' }, 409);
    db.transaction((tx) => {
      tx.update(profileProbes).set({ status: 'started', startedAt: now, stepIndex: 0, state: { steps: initialProgress().steps }, updatedAt: now }).where(eq(profileProbes.id, probe.id)).run();
      tx.insert(profileChecks).values({ ...stamp(now), profileId: probe.profileId, traitId: probe.traitId, outcome: 'started', sessionId: null, probeId: probe.id }).run();
    });
    return c.json(probePlay(db, fresh(probe.id), now), 201);
  });

  // Skipping is recorded, and the same thing is not asked about again for a week.
  app.post('/api/probes/:probeId/skip', async (c) => {
    const mode = await modeOf(c);
    const found = own(c);
    if (!found) return notFound(c);
    if (!mode) return c.json({ error: 'That request isn\'t valid.' }, 400);
    const now = s.now();
    tidyOpenProbe(s, found.profileId, now);
    const probe = fresh(found.id);
    if (probe.status !== 'ready' || offerBlocked(s, probe.profileId, now, mode)) return c.json({ error: 'There is no check to skip right now.' }, 409);
    db.transaction((tx) => {
      tx.update(profileProbes).set({ status: 'skipped', updatedAt: now }).where(eq(profileProbes.id, probe.id)).run();
      tx.insert(profileChecks).values({ ...stamp(now), profileId: probe.profileId, traitId: probe.traitId, outcome: 'skipped', sessionId: null, probeId: probe.id }).run();
    });
    return c.json({ ok: true });
  });

  app.post('/api/probes/:probeId/act', async (c) => {
    // The body is read first; from here to the save nothing waits, so the state checked is the state changed.
    const parsed = z.object({ action: actionSchema }).safeParse(await c.req.json().catch(() => null));
    const found = own(c);
    if (!found) return notFound(c);
    if (!parsed.success) return c.json({ error: 'That action isn\'t valid.' }, 400);
    // A check left half done for a week is closed and never counted, whether or not Today was opened since.
    tidyOpenProbe(s, found.profileId, s.now());
    const probe = fresh(found.id);
    if (probe.startedAt === null || probe.status === 'ready' || probe.status === 'writing' || !probe.currentVersionId) return c.json({ error: 'Start the check first.' }, 409);
    // One that was finished takes the player's own "already done"; one that was closed half done, or skipped, takes nothing.
    if (probe.status !== 'started' && !(probe.status === 'done' && probe.completedAt !== null)) return c.json({ error: 'This check is closed.' }, 409);

    const ctx = probeContext(db, probe);
    const stood = progressOf(probe);
    const now = s.now();
    // An explanation is held for a few seconds before the learner can carry on from it: one passed at once was not
    // read. Every explanation of every such check is held alike, by this server's clock and whatever the page says,
    // so it is something everyone gets and never a reason to leave a result out.
    const steps = buildSteps(ctx.lesson);
    const at = steps[stood.stepIndex];
    const kept = shownOf(probe);
    if (kept && !stood.completed && at?.type === 'explain' && parsed.data.action.type === 'continue') {
      const holdMs = recapHoldMs(kept[at.id], now);
      if (holdMs > 0) {
        if (kept[at.id] === undefined) saveProgress(db, probe, stood, now, { ...kept, [at.id]: now });
        return c.json({ error: 'Take a moment with this one first. You can carry on in a few seconds.', holdMs }, 409);
      }
    }
    const result = act(ctx, stood, parsed.data.action, newId);
    // The player's refusals are worded for a lesson.
    if (!result.ok) return c.json({ error: result.error.replace(/\blesson\b/g, 'check') }, 409);
    // The step the learner is taken to: if it is an explanation, this is when it was put on screen.
    const next = result.progress.completed || result.progress.stepIndex === stood.stepIndex ? undefined : steps[result.progress.stepIndex];
    const times = kept && next?.type === 'explain' ? { ...kept, [next.id]: now } : kept;
    db.transaction((tx) => {
      const a = result.attempt;
      if (a) {
        tx.insert(attempts)
          .values({
            id: a.attemptId,
            createdAt: now,
            updatedAt: now,
            profileId: probe.profileId,
            skillId: probe.skillId,
            // A check is not a lesson: its answers are tied to its own content and to nothing in the course.
            lessonId: null,
            contentVersionId: probe.currentVersionId!,
            itemId: a.itemId,
            nodeKey: a.nodeKey,
            context: a.context,
            response: a.response,
            variant: a.variant,
            hintsUsed: a.hintsUsed,
            told: a.told,
            confidence: a.confidence,
            result: a.result,
            submittedAt: now,
          })
          .run();
      }
      if (result.confidenceFor) tx.update(attempts).set({ confidence: result.confidenceFor.confidence, updatedAt: now }).where(eq(attempts.id, result.confidenceFor.attemptId)).run();
      saveProgress(tx as unknown as Db, probe, result.progress, now, times);
    });

    if (result.grade) {
      const { stepId, attemptId, kind } = result.grade;
      const itemId = result.grade.itemId ?? stepId.split('.').pop();
      const item = ctx.lesson.exercises.find((e) => e.id === itemId);
      // An answer from memory here is off the schedule: a `probe` receipt, which moves no review card and counts
      // toward no mastery. The practice problem is graded for its feedback only, as in a lesson.
      const graded = await gradeExerciseAnswer(s, item, attemptId, kind === 'practice' ? 'practice' : 'probe');
      if (graded.status === 'failed' && graded.reason === 'rate_limited') s.pauseForRateLimit(graded.resetsAt);
      // Other actions may have been saved while the grader ran, so the result is applied to the newest state.
      const latest = fresh(probe.id);
      // Closed while the grader ran (left for a week, or its skill went): the grade is not applied and nothing is counted.
      if (latest.status !== 'started' && !(latest.status === 'done' && latest.completedAt !== null)) return c.json({ error: 'This check is closed.' }, 409);
      const before = progressOf(latest);
      let after: ProgressState;
      if (kind === 'practice') {
        after =
          graded.status === 'graded'
            ? applyPracticeGrade(before, stepId, attemptId, { grade: graded.judged.grade, score: graded.judged.score, feedbackLine: graded.feedbackLine })
            : dropPendingGrade(before, stepId, attemptId);
      } else if (graded.status === 'graded') {
        const rubric = item?.rubric ?? [];
        const verdict: VerifyResult = {
          grade: graded.judged.grade,
          feedbackLine: graded.feedbackLine,
          criteria: graded.judged.criteria.map((x) => ({ criterion: rubric.find((r) => r.id === x.criterion_id)?.criterion ?? x.criterion_id, status: x.status })),
          ungradableReason: graded.ungradableReason,
        };
        after = applyVerifyGrade(before, stepId, { receiptId: graded.receiptId ?? '', result: verdict }, attemptId);
      } else {
        after = applyVerifyGrade(before, stepId, { error: GRADING_FAILED[graded.reason] ?? GRADING_FAILED.failed! }, attemptId);
      }
      saveProgress(db, latest, after, s.now());
      // Both answers from memory graded: the check has found what it can, and its question is settled if it now can be.
      if (kind !== 'practice' && graded.status === 'graded') db.transaction((tx) => settleProbe(tx, probe.id, s.now()));
    }
    return c.json(probePlay(db, fresh(probe.id), s.now()));
  });
}
