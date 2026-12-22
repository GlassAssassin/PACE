// Skills and courses: the background jobs that build them, the views the screens read, and the routes.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  JobCancelled,
  CODE_CHECK_WAITING,
  JobPaused,
  LESSON_NOT_WRITTEN,
  applyReviewDecision,
  assignExperimentArms,
  contentReviewTask,
  contentSolveTask,
  courseShape,
  courseLevelTask,
  courseOutlineTask,
  currentMap,
  estimateCourse,
  failLesson,
  getLesson,
  BELOW_START,
  gapHold,
  heldForCheck,
  heldForGap,
  isBelowStart,
  createUnitCheck,
  startCheckDue,
  unitCheckDue,
  isCalendarDate,
  latestMap,
  latestReport,
  lessonBuildTask,
  lessonInHand,
  lessonVersions,
  levelsToMap,
  localDate,
  mapLevels,
  nextLessonStep,
  openReports,
  reportsToAnswer,
  startLessonRewrite,
  startLessonRun,
  type JobHandler,
  teachabilityTask,
  weeklyMinutes,
  type AiTask,
  type CourseLevelDto,
  type CourseMapDto,
  type JobHandlerCtx,
  type JobRow,
  type LessonOutput,
  type LessonRow,
  type LessonSummaryDto,
  MODEL_KNOWLEDGE,
  type MapRow,
  type ReportRow,
  type SkillDetailDto,
  type SkillRow,
  type SkillStep,
  type SkillSummaryDto,
  type TaskContext,
} from '@pace/core';
import {
  and,
  asc,
  contentVersions,
  courseMaps,
  type Db,
  desc,
  eq,
  equipmentItems,
  exams,
  generationJobs,
  inArray,
  lessons,
  levels,
  nodes,
  or,
  placementSessions,
  profileChecks,
  profileProbes,
  skills,
  sql,
  stamp,
  taskInstances,
  unitChecks,
  units,
} from '@pace/db';
import { LIMIT_MESSAGE, toJob } from './dto';
import { dropStrandedGaps, GAP_REF, gapLessonNotes } from './levelGaps';
import { registerMaterialRoutes, sweepMaterials } from './materials';
import { sweepMedia } from './media';
import type { Services } from './services';
import { unitCheckLines } from './unitCheckLines';
import { dropStrandedChecks } from './unitChecks';

export const ACTIVE_JOB = ['queued', 'running', 'paused'];
/** One call, plus the two repair retries a task may need. */
export const CALLS_PER_TASK = 3;

/**
 * Runs one AI task as a step of a background job, and turns every way it can end into what the
 * job runner expects: a pause for limits, a stop for cancellation, an error for anything else.
 */
export async function runJobTask<I extends object, O>(
  s: Pick<Services, 'tasks' | 'pauseForRateLimit'>,
  ctx: JobHandlerCtx,
  task: AiTask<I, O>,
  taskCtx: TaskContext,
  key: string,
): Promise<O> {
  // A result is "stale" when the learner changed the skill while it was being written. Try again
  // with the new details instead of failing; the same key is safe because nothing was stored.
  for (let attempt = 0; attempt < 3; attempt++) {
    ctx.checkpoint();
    const outcome = await s.tasks.run(task, taskCtx, { idempotencyKey: key, jobId: ctx.job.id, signal: ctx.signal });
    if (outcome.status === 'succeeded') {
      if (!outcome.replayed) ctx.countCall();
      return outcome.output;
    }
    ctx.checkpoint();
    if (outcome.status === 'rate_limited') {
      s.pauseForRateLimit(outcome.resetsAt);
      throw new JobPaused(LIMIT_MESSAGE);
    }
    if (outcome.status === 'budget') throw new JobPaused(outcome.errors[0] ?? 'Daily usage cap reached.');
    if (outcome.status === 'stale') continue;
    const first = (outcome.errors[0] ?? `The task ${outcome.status}.`).slice(0, 300);
    throw new Error(outcome.errors.length > 1 ? `${first} (and ${outcome.errors.length - 1} more)` : first);
  }
  throw new Error('The skill kept changing while this was being generated. Try again.');
}

export function registerSkillJobs(s: Pick<Services, 'db' | 'jobs' | 'tasks' | 'pauseForRateLimit'>): void {
  const ctxFor = (job: JobRow, params?: Record<string, unknown>): TaskContext => ({
    profileId: job.profileId,
    ref: { kind: 'skill', id: job.refId },
    params,
  });

  s.jobs.register('skill.teachability', async (ctx) => {
    ctx.setStage('Checking what the app can teach', 10);
    await runJobTask(s, ctx, teachabilityTask, ctxFor(ctx.job), `${ctx.job.id}:check`);
  });

  s.jobs.register('course.outline', async (ctx) => {
    ctx.setStage(ctx.job.params.feedback ? 'Changing the course outline' : 'Designing the course outline', 10);
    await runJobTask(s, ctx, courseOutlineTask, ctxFor(ctx.job, { feedback: ctx.job.params.feedback }), `${ctx.job.id}:outline`);
  });

  s.jobs.register('course.levels', async (ctx) => {
    const keys = Array.isArray(ctx.job.params.levelKeys) ? ctx.job.params.levelKeys.map(String) : [];
    const map = latestMap(s.db, ctx.job.refId, ['approved']);
    const names = new Map(map ? mapLevels(s.db, map.id).map((l) => [l.levelKey, l.name]) : []);
    for (const [i, key] of keys.entries()) {
      ctx.setStage(`Writing the concepts for "${names.get(key) ?? key}" (${i + 1} of ${keys.length})`, 5 + (i / keys.length) * 90);
      await runJobTask(s, ctx, courseLevelTask, ctxFor(ctx.job, { levelKey: key }), `${ctx.job.id}:level:${key}`);
      // The first lesson is written as soon as its level has concepts, so it is ready when the learner is.
      if (map && key === map.startLevelKey && ctx.job.profileId) {
        const first = firstLesson(s.db, ctx.job.refId, key);
        if (first) enqueueLesson(s, first, ctx.job.profileId);
        // A course that starts above its lowest level may take something for granted that the learner has not shown.
        // A quick check on that is written beside the first lesson. It never holds the lesson.
        offerStartCheck(s, ctx.job.refId, ctx.job.profileId);
      }
    }
  });

  // One lesson: write it, solve its questions blind, review it, apply corrections, publish (DECISIONS §2.13).
  // A rewrite after "Report a problem" is the same work on a lesson the learner already has.
  const writeLesson: JobHandler = async (ctx) => {
    const lessonId = ctx.job.refId;
    const rewrite = ctx.job.kind === 'lesson.rewrite';
    /**
     * A rewrite is dropped when it has been overtaken: the course was replanned and the lesson is being written
     * afresh (which is told of the same reports), or another writing of it has started since.
     */
    const dropped = (): boolean => {
      const lesson = s.db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
      return rewrite && (!lesson || !lessonInHand(lesson) || lesson.run !== Number(ctx.job.params.run));
    };
    const on = (kind: string, id: string): TaskContext => ({ profileId: ctx.job.profileId, ref: { kind, id } });
    /**
     * Runs one step. A step that fails is reported in fixed words: the real reason can quote the
     * lesson or an answer, so it stays in the call log ("What was sent") and off the lesson page.
     */
    const step = async <I extends object, O>(task: AiTask<I, O>, taskCtx: TaskContext, key: string): Promise<void> => {
      try {
        await runJobTask(s, ctx, task, taskCtx, key);
      } catch (e) {
        if (e instanceof JobPaused || e instanceof JobCancelled) throw e;
        throw new Error(LESSON_NOT_WRITTEN);
      }
    };
    try {
      // Each pass applies any decision already made, then takes the one step the lesson needs next.
      // Everything is read back from the database, so a restart picks up exactly where it stopped.
      for (let pass = 0; pass < 12; pass++) {
        ctx.checkpoint();
        if (dropped()) return;
        s.db.transaction((tx) => applyReviewDecision(tx, lessonId, Date.now()));
        const next = nextLessonStep(s.db, lessonId);
        if (next.step === 'done') return;
        if (next.step === 'fail') throw new Error(next.reason);
        if (next.step === 'build') {
          const lesson = getLesson(s.db, lessonId);
          const builds = lessonVersions(s.db, lessonId).filter((v) => v.verification.run === lesson.run && !v.verification.patchedFrom).length;
          ctx.setStage(builds > 0 ? 'Writing the lesson again after its review' : rewrite ? 'Rewriting the lesson you reported' : 'Writing the lesson', builds === 0 ? 10 : 55);
          // Fixed here, before the call: publishing closes exactly the reports the builder was told about.
          await step(lessonBuildTask, { ...on('lesson', lessonId), params: { reports: reportsToAnswer(s.db, lessonId) } }, `${ctx.job.id}:build:${builds}`);
        } else if (next.step === 'code') {
          // The lesson holds code. The server never runs it (DECISIONS D12): an open app window does, in its sandbox,
          // and reports back. Until then the version stays `pending_verification` and this job waits, paused.
          // The report's route wakes it; so does the next start of the app.
          ctx.setStage("Checking the lesson's code", 30);
          throw new JobPaused(CODE_CHECK_WAITING);
        } else if (next.step === 'solve') {
          ctx.setStage('Solving every question without seeing the answers', 45);
          await step(contentSolveTask, on('content', next.versionId), `${ctx.job.id}:solve:${next.versionId}`);
        } else {
          ctx.setStage('Reviewing the lesson independently', 75);
          await step(contentReviewTask, on('content', next.versionId), `${ctx.job.id}:review:${next.versionId}`);
        }
      }
      throw new Error('The lesson needed too many steps to verify.');
    } catch (e) {
      if (e instanceof JobPaused) throw e;
      // An overtaken rewrite ends quietly. A rewrite that fails never touches the lesson: the learner still has the
      // published version, and whether a first writing is under way is not this job's to decide.
      if (rewrite && dropped()) return;
      if (rewrite) throw e;
      const reason = e instanceof JobCancelled ? 'Stopped before it was finished.' : e instanceof Error ? e.message : String(e);
      // The lesson is gone if its skill was deleted meanwhile.
      if (s.db.select({ id: lessons.id }).from(lessons).where(eq(lessons.id, lessonId)).get()) {
        s.db.transaction((tx) => failLesson(tx, lessonId, reason, Date.now()));
      }
      throw e;
    }
  };
  s.jobs.register('lesson.generate', writeLesson);
  s.jobs.register('lesson.rewrite', writeLesson);
}

/** One build, one solve and one review, plus room for a repair or a corrected version's extra review. */
const LESSON_CALLS = 6;

function latestLessonJob(db: Db, lessonId: string): JobRow | undefined {
  return db
    .select()
    .from(generationJobs)
    .where(and(eq(generationJobs.refKind, 'lesson'), eq(generationJobs.refId, lessonId)))
    .orderBy(desc(generationJobs.createdAt), desc(generationJobs.id))
    .get();
}

/**
 * The first lesson of a level, whatever state it is in. `enqueueLesson` decides whether it can
 * still be started, so a job that runs again after a restart never moves on to the second lesson.
 */
function firstLesson(db: Db, skillId: string, levelKey: string): LessonRow | undefined {
  const map = latestMap(db, skillId, ['approved']);
  const level = map && mapLevels(db, map.id).find((l) => l.levelKey === levelKey);
  if (!level) return undefined;
  return db.select().from(lessons).where(eq(lessons.levelId, level.id)).orderBy(asc(lessons.order)).get();
}

/** Starts writing a lesson, unless it is already being written or is done. Returns the job, or null. */
/**
 * Keeps one level mapped ahead (spec/09 §9.3): once the learner is working in a level, the level
 * after it gets its concepts written, so it reflects how the earlier ones went and is ready in time.
 */
export function mapLevelAhead(s: Pick<Services, 'db' | 'jobs'>, lesson: LessonRow, profileId: string): JobRow | null {
  // A lesson that goes over a gap sits in a level beneath the start. The level after it is one the learner was
  // placed above too, or is mapped already: nothing is mapped ahead from there.
  if (isBelowStart(s.db, lesson.skillId, lesson.levelId)) return null;
  const level = s.db.select().from(levels).where(eq(levels.id, lesson.levelId)).get();
  const next = level ? s.db.select().from(levels).where(and(eq(levels.mapId, level.mapId), eq(levels.order, level.order + 1))).get() : undefined;
  if (!next || next.mapState !== 'outline') return null;
  const job = latestSkillJob(s.db, lesson.skillId);
  // Level mapping already under way will get to it, or can be retried from the skill's page.
  if (job && job.kind === 'course.levels' && ACTIVE_JOB.includes(job.status)) return null;
  return s.jobs.enqueue({ kind: 'course.levels', profileId, ref: { kind: 'skill', id: lesson.skillId }, params: { levelKeys: [next.levelKey] }, priority: 0, reservedCalls: CALLS_PER_TASK });
}

/**
 * The quick check at the start of a unit (spec/09 §9.4, stage B). A lesson is not written while its unit's
 * check is waiting, because what it teaches depends on the answers. When the learner reaches a new unit
 * with a lesson still under way, the check is made here and its questions are written during that lesson.
 * Returns true when the lesson must wait.
 */
export function holdForUnitCheck(s: Pick<Services, 'db' | 'jobs'>, lesson: LessonRow, profileId: string): boolean {
  if (heldForCheck(s.db, lesson)) return true;
  const plan = unitCheckDue(s.db, lesson);
  if (!plan) return false;
  const check = s.db.transaction((tx) => createUnitCheck(tx, lesson, profileId, plan.targets, Date.now(), plan.assumed));
  // One call to write the questions, one to answer them blind, one to review them.
  s.jobs.enqueue({ kind: 'placement.pretest', profileId, ref: { kind: 'unit_check', id: check.id }, params: { skillId: lesson.skillId }, priority: 1, reservedCalls: 3 * CALLS_PER_TASK });
  return true;
}

/**
 * The check beside a course's first lesson (spec/09 §9.4, stage B, for the unit a course starts in). Made once, when
 * the starting level has just been mapped, and only when there is something to ask: the course starts above its
 * lowest level, and its starting level takes something for granted that the learner has shown nothing about
 * (`startCheckDue`). Its questions are written by the same job as every check's. Nothing waits for them: the first
 * lesson is written and can be started as always. Does nothing when no such check is due, so it costs no call then.
 */
export function offerStartCheck(s: Pick<Services, 'db' | 'jobs'>, skillId: string, profileId: string): void {
  const due = startCheckDue(s.db, skillId);
  if (!due) return;
  const check = s.db.transaction((tx) => createUnitCheck(tx, { skillId, unitId: due.unitId }, profileId, due.plan.targets, Date.now(), due.plan.assumed));
  // One call to write the questions, one to answer them blind, one to review them.
  s.jobs.enqueue({ kind: 'placement.pretest', profileId, ref: { kind: 'unit_check', id: check.id }, params: { skillId }, priority: 1, reservedCalls: 3 * CALLS_PER_TASK });
}

/**
 * The learner has started the last lesson of a level. The first lesson of the next level is not written ahead
 * (it never was), but its unit may start with a quick check, and this is the moment to have its questions
 * written: while the learner has a lesson to be getting on with. Does nothing when no check is due.
 */
export function checkAheadOfLevel(s: Pick<Services, 'db' | 'jobs'>, lesson: LessonRow, profileId: string): void {
  const rows = courseShape(s.db, lesson.skillId).lessons;
  const at = rows.findIndex((l) => l.id === lesson.id);
  const next = at === -1 ? undefined : rows.slice(at + 1).find((l) => l.status === 'queued' || l.status === 'generating' || l.status === 'ready');
  if (!next || next.levelId === lesson.levelId) return;
  // The last lesson that goes over a gap: the unit that waited for it comes next, and its first lesson is written
  // ahead like any next lesson (a check for that unit, if it is still to be taken, holds it as usual).
  if (isBelowStart(s.db, lesson.skillId, lesson.levelId)) enqueueLesson(s, next, profileId);
  else holdForUnitCheck(s, next, profileId);
}

export function enqueueLesson(s: Pick<Services, 'db' | 'jobs'>, lesson: LessonRow, profileId: string): JobRow | null {
  const job = latestLessonJob(s.db, lesson.id);
  const waiting = lesson.status === 'queued' || lesson.status === 'generating';
  if (!waiting || (job && ACTIVE_JOB.includes(job.status))) return null;
  // Something from an earlier level is gone over before this unit. Until those lessons are planned and the last of them
  // is under way, the unit waits.
  if (heldForGap(s.db, lesson)) return null;
  if (holdForUnitCheck(s, lesson, profileId)) return null;
  s.db.transaction((tx) => {
    // Each new concept is taught one of two ways, so its first review can show which suits the learner (spec/07 §7.6).
    assignExperimentArms(tx, lesson.id, Date.now());
    startLessonRun(tx, lesson.id, Date.now());
  });
  return s.jobs.enqueue({
    kind: 'lesson.generate',
    profileId,
    ref: { kind: 'lesson', id: lesson.id },
    params: { skillId: lesson.skillId },
    priority: 1,
    reservedCalls: LESSON_CALLS,
  });
}

const DAY_MS = 86_400_000;

/** The newest rewrite of a lesson, if it has ever had one. Kept apart from its first writing, so the course page is not touched. */
export function latestRewriteJob(db: Db, lessonId: string): JobRow | undefined {
  return db
    .select()
    .from(generationJobs)
    .where(and(eq(generationJobs.refKind, 'lesson_rewrite'), eq(generationJobs.refId, lessonId)))
    .orderBy(desc(generationJobs.createdAt), desc(generationJobs.id))
    .get();
}

/**
 * Starts rewriting a lesson that has a report waiting (spec/09 §9.12): written afresh with what was reported,
 * solved blind, reviewed, and published only if it passes, exactly as a first writing is. One lesson is rewritten
 * at a time, behind new lessons in the queue. By itself this happens at most once a day for a lesson; `manual`
 * is the learner asking for it. Returns the job, or null when there is nothing to do.
 */
export function enqueueRewrite(s: Pick<Services, 'db' | 'jobs'>, lessonId: string, profileId: string, now: number, manual = false): JobRow | null {
  const lesson = s.db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
  const open = lesson && lessonInHand(lesson) ? openReports(s.db, lessonId) : [];
  if (!lesson || open.length === 0) return null;
  const last = latestRewriteJob(s.db, lessonId);
  if (last && ACTIVE_JOB.includes(last.status)) return null;
  // `askedAt` is the app's own clock, the one reports are stamped with.
  if (!manual && last && now - Number(last.params.askedAt ?? 0) < DAY_MS) return null;
  s.db.transaction((tx) => startLessonRewrite(tx, lessonId, Date.now()));
  // `run` ties the job to this writing of the lesson; `reports` is what it was started for.
  return s.jobs.enqueue({ kind: 'lesson.rewrite', profileId, ref: { kind: 'lesson_rewrite', id: lessonId }, params: { skillId: lesson.skillId, run: lesson.run + 1, reports: open.map((r) => r.id), askedAt: now }, priority: 2, reservedCalls: LESSON_CALLS });
}

// ---- Views ----

export function latestSkillJob(db: Db, skillId: string): JobRow | undefined {
  return db
    .select()
    .from(generationJobs)
    .where(and(eq(generationJobs.refKind, 'skill'), eq(generationJobs.refId, skillId)))
    .orderBy(desc(generationJobs.createdAt), desc(generationJobs.id))
    .get();
}

/** Where the skill stands, from its status, what exists so far and its newest job. */
export function skillStep(skill: SkillRow, report: ReportRow | undefined, map: MapRow | undefined, job: JobRow | undefined): SkillStep {
  const working = !!job && ACTIVE_JOB.includes(job.status);
  switch (skill.status) {
    case 'declined':
      return 'declined';
    case 'intake':
      if (working) return 'checking';
      return report ? 'confirm_scope' : 'check_failed';
    case 'mapping':
      if (map?.status === 'approved') return working ? 'detailing' : 'detailing_failed';
      return working ? 'outlining' : 'outline_failed';
    case 'review_map':
      return 'review_outline';
    case 'placement':
      return 'placement';
    default:
      return 'ready';
  }
}

function counts(db: Db, skillId: string, map: MapRow | undefined): Pick<SkillSummaryDto, 'levelCount' | 'nodeCount' | 'learningCount' | 'masteredCount'> {
  const byState = db.select({ state: nodes.state, n: sql<number>`count(*)` }).from(nodes).where(eq(nodes.skillId, skillId)).groupBy(nodes.state).all();
  const of = (...states: string[]) => byState.filter((r) => states.includes(r.state)).reduce((sum, r) => sum + r.n, 0);
  // Concepts of a level beneath the start that no gap needed were never part of the learner's course: they are not counted.
  const setAside = of('retired') === 0 ? 0 : db.select({ retired: nodes.retired }).from(nodes).where(and(eq(nodes.skillId, skillId), eq(nodes.state, 'retired'))).all().filter((n) => n.retired?.reason === BELOW_START).length;
  return {
    levelCount: map ? map.outline.levels.length : 0,
    nodeCount: byState.reduce((sum, r) => sum + r.n, 0) - setAside,
    learningCount: of('learning', 'decaying'),
    masteredCount: of('mastered'),
  };
}

export function skillSummary(db: Db, skill: SkillRow): SkillSummaryDto {
  const report = latestReport(db, skill.id);
  const map = currentMap(db, skill.id);
  return {
    id: skill.id,
    title: skill.title,
    status: skill.status,
    step: skillStep(skill, report, map, latestSkillJob(db, skill.id)),
    domain: skill.domain,
    tier: report?.tier ?? null,
    ...counts(db, skill.id, map),
    createdAt: skill.createdAt,
    updatedAt: skill.updatedAt,
  };
}

function mapView(db: Db, skill: SkillRow, map: MapRow, today: string): CourseMapDto {
  const levelRows = mapLevels(db, map.id);
  const unitRows = db.select().from(units).where(eq(units.skillId, skill.id)).orderBy(asc(units.order)).all();
  const nodeRows = db.select().from(nodes).where(eq(nodes.skillId, skill.id)).orderBy(asc(nodes.order)).all();
  // In a course planned from the learner's own material, the outline says of each unit whether it rests on it.
  const basis = new Map(map.outline.levels.flatMap((l) => l.units.filter((u) => u.basis).map((u) => [`${l.id}/${u.id}`, u.basis!] as const)));
  const levels: CourseLevelDto[] = levelRows.map((l) => ({
    key: l.levelKey,
    name: l.name,
    frameworkEquivalent: l.frameworkEquivalent,
    canDo: l.canDo,
    estHours: l.estHours,
    hoursBasis: l.hoursBasis,
    inScopeNote: l.inScopeNote,
    mapState: l.mapState,
    examFormat: l.exam?.format ?? null,
    capstoneTitle: l.capstone?.title ?? null,
    warnings: [...(l.mapNotes?.warnings ?? []), ...(l.mapNotes?.uncertain_items ?? [])],
    units: unitRows
      .filter((u) => u.levelId === l.id)
      .map((u) => ({
        ...(basis.has(`${l.levelKey}/${u.unitKey}`) ? { basis: basis.get(`${l.levelKey}/${u.unitKey}`)! } : {}),
        key: u.unitKey,
        title: u.title,
        summary: u.summary,
        type: u.type,
        strands: u.strands,
        nodes: nodeRows
          // Beneath the start, only the concepts a gap brought back are part of the course.
          .filter((n) => n.unitId === u.id && !(n.state === 'retired' && n.retired?.reason === BELOW_START))
          .map((n) => ({
            key: n.nodeKey,
            title: n.title,
            kind: n.kind,
            claim: n.claim,
            strand: n.strand,
            estMinutes: n.estMinutes,
            threshold: n.threshold,
            requires: n.edges.requires,
            state: n.state,
            hasVariantTemplate: !!n.practice?.variant_template,
          })),
      })),
  }));
  return {
    id: map.id,
    version: map.version,
    status: map.status,
    title: map.title,
    framework: map.framework,
    strands: map.outline.strands,
    startLevelKey: map.startLevelKey,
    levels,
    outOfScopeGuidance: map.outline.out_of_scope_guidance,
    scopedTarget: map.outline.scoped_target,
    personalizationNotes: map.outline.personalization_notes,
    warnings: [...map.outline.warnings, ...map.outline.uncertain_items],
    ownerFeedback: map.ownerFeedback,
    estimate: estimateCourse(levelRows, map.startLevelKey, { weeklyMinutes: weeklyMinutes(skill), deadline: skill.deadline, today }),
  };
}

function lessonViews(db: Db, skill: SkillRow, map: MapRow | undefined): LessonSummaryDto[] {
  if (!map) return [];
  const levelRows = mapLevels(db, map.id);
  const rows = db.select().from(lessons).where(eq(lessons.skillId, skill.id)).all();
  if (rows.length === 0) return [];
  const unitKey = new Map(db.select().from(units).where(eq(units.skillId, skill.id)).all().map((u) => [u.id, u.unitKey]));
  const titles = new Map(db.select({ key: nodes.nodeKey, title: nodes.title }).from(nodes).where(eq(nodes.skillId, skill.id)).all().map((n) => [n.key, n.title]));
  const versions = new Map(db.select().from(contentVersions).where(eq(contentVersions.skillId, skill.id)).all().map((v) => [v.id, v]));
  const levelOrder = new Map(levelRows.map((l) => [l.id, l]));
  const goesOver = gapLessonNotes(db, skill.id);
  return rows
    .filter((l) => levelOrder.has(l.levelId))
    .sort((a, b) => levelOrder.get(a.levelId)!.order - levelOrder.get(b.levelId)!.order || a.order - b.order)
    .map((l) => {
      const job = latestLessonJob(db, l.id);
      const current = l.currentVersionId ? versions.get(l.currentVersionId) : undefined;
      const body = current?.body as LessonOutput | undefined;
      const parent = current?.verification.patchedFrom ? versions.get(current.verification.patchedFrom) : undefined;
      // Why a lesson that has not been started must wait, if it must. Decided here, by the same rules that refuse to
      // write or start it, so the page never offers what the server would turn down.
      const unstarted = l.status === 'queued' || l.status === 'generating' || l.status === 'ready';
      const hold = unstarted ? gapHold(db, l) : null;
      const heldBy = !unstarted ? null : l.status !== 'ready' && heldForCheck(db, l) ? ('check' as const) : hold === 'preparing' ? ('gap_preparing' as const) : hold === 'to_take' ? ('gap_to_take' as const) : null;
      // A lesson written from the learner's own material: how many passages of it the lesson points to, and how many
      // notes it carries where the material and the engine disagree. Counts only.
      const given = current?.verification.grounding;
      const explained = given && body ? body.segments.filter((x) => x.kind === 'resolve') : [];
      const material = given
        ? {
            pointsTo: new Set(explained.flatMap((x) => x.sources).filter((id) => id !== MODEL_KNOWLEDGE && given.some((g) => g.id === id))).size,
            notes: explained.filter((x) => !!x.source_note_md && x.sources.some((id) => given.some((g) => g.id === id))).length,
          }
        : null;
      return {
        ...(material ? { material } : {}),
        ...(goesOver.has(l.id) ? { goesOver: goesOver.get(l.id)! } : {}),
        ...(heldBy ? { heldBy } : {}),
        id: l.id,
        key: l.lessonKey,
        levelKey: levelOrder.get(l.levelId)!.levelKey,
        unitKey: unitKey.get(l.unitId) ?? '',
        order: l.order,
        title: l.title,
        nodeKeys: l.nodeKeys,
        nodeTitles: l.nodeKeys.map((k) => titles.get(k) ?? k),
        status: l.status,
        targetMinutes: l.targetMinutes,
        estMinutes: l.estMinutes,
        failure: l.failure,
        job: job ? toJob(job) : null,
        contents:
          body && current
            ? {
                steps: body.segments.length,
                practiceItems: body.exercises.length,
                reviewItems: body.review_items.length,
                // Counts only. The reviewer's notes are AI-written and may quote answers.
                correctionsApplied: parent?.verification.review?.patches.length ?? 0,
              }
            : null,
      };
    });
}

export function skillDetail(db: Db, skill: SkillRow, today = localDate(Date.now())): SkillDetailDto {
  const report = latestReport(db, skill.id);
  const map = currentMap(db, skill.id);
  const job = latestSkillJob(db, skill.id);
  return {
    id: skill.id,
    title: skill.title,
    status: skill.status,
    step: skillStep(skill, report, map, job),
    domain: skill.domain,
    tier: report?.tier ?? null,
    ...counts(db, skill.id, map),
    createdAt: skill.createdAt,
    updatedAt: skill.updatedAt,
    requestText: skill.requestText,
    goal: skill.goal,
    targetLevel: skill.targetLevel,
    deadline: skill.deadline,
    dailyMinutes: skill.dailyMinutes,
    daysPerWeek: skill.daysPerWeek,
    equipmentReported: skill.equipmentReported,
    priorExperience: skill.priorExperience,
    teachability: report
      ? {
          tier: report.tier,
          modelTier: report.modelTier,
          overallScore: report.overallScore,
          tierNotes: report.tierNotes,
          guardrail: report.guardrailMatches.map((m) => ({ label: m.label, reason: m.reason, alternatives: m.alternatives ?? [] })),
          report: report.report,
        }
      : null,
    equipment: db
      .select()
      .from(equipmentItems)
      .where(eq(equipmentItems.skillId, skill.id))
      .orderBy(asc(equipmentItems.order))
      .all()
      .map((e) => ({ id: e.id, name: e.name, required: e.required, userHas: e.userHas, alternativeNote: e.alternativeNote })),
    map: map ? mapView(db, skill, map, today) : null,
    lessons: lessonViews(db, skill, map),
    job: job ? toJob(job) : null,
    unitChecks: unitCheckLines(db, skill),
  };
}

// ---- Routes ----

const optionalText = (max: number) => z.string().trim().max(max);
const deadline = z
  .string()
  .nullable()
  .refine((d) => d === null || isCalendarDate(d), 'The deadline must be a date like 2027-03-31.')
  .refine((d) => d === null || d >= localDate(Date.now()), 'The deadline is in the past.');
const schedule = {
  deadline,
  dailyMinutes: z.number().int().min(5).max(480),
  daysPerWeek: z.number().int().min(1).max(7),
};
const skillInput = z.object({
  requestText: z.string().trim().min(2, 'Say what you want to learn.').max(300),
  goal: optionalText(600),
  targetLevel: optionalText(200).nullable(),
  ...schedule,
  equipmentReported: optionalText(600),
  priorExperience: optionalText(600),
});
const scheduleInput = z.object(schedule).partial();
const issuesOf = (error: z.ZodError): string[] => error.issues.map((i) => i.message);
/**
 * Adds one to the revision in the database itself, never from a value read earlier.
 * Every handler below also reads its request body before it looks at the skill, and from then on
 * runs without waiting, so the skill it checks is the skill it changes.
 */
const bumpRevision = sql`${skills.revision} + 1`;

export function registerSkillRoutes(app: Hono, s: Services, activeProfileId: (c: Context) => string | null): void {
  const { db } = s;
  // A skill's own material (`/api/skills/:id/materials…`) is part of the skill.
  registerMaterialRoutes(app, s, activeProfileId);
  const noProfile = (c: Context) => c.json({ error: 'Choose a profile first.' }, 400);
  /** The skill in the URL, if it belongs to the profile this window is using. */
  const ownSkill = (c: Context): SkillRow | undefined => {
    const profileId = activeProfileId(c);
    if (!profileId) return undefined;
    return db.select().from(skills).where(and(eq(skills.id, c.req.param('id') ?? ''), eq(skills.profileId, profileId))).get();
  };
  const notFound = (c: Context) => c.json({ error: 'No such skill.' }, 404);
  const fresh = (id: string): SkillRow => db.select().from(skills).where(eq(skills.id, id)).get()!;
  const busy = (skillId: string): boolean => {
    const job = latestSkillJob(db, skillId);
    return !!job && ACTIVE_JOB.includes(job.status);
  };
  const enqueue = (skill: SkillRow, kind: string, params: Record<string, unknown>, tasks = 1) =>
    s.jobs.enqueue({ kind, profileId: skill.profileId, ref: { kind: 'skill', id: skill.id }, params, priority: 0, reservedCalls: tasks * CALLS_PER_TASK });
  const startLevels = (skill: SkillRow): boolean => {
    const levelKeys = levelsToMap(db, skill.id);
    if (levelKeys.length === 0) return false;
    enqueue(skill, 'course.levels', { levelKeys }, levelKeys.length);
    return true;
  };
  const stepOf = (skill: SkillRow): SkillStep => skillStep(skill, latestReport(db, skill.id), currentMap(db, skill.id), latestSkillJob(db, skill.id));
  const wrongStep = (c: Context, what: string) => c.json({ error: `${what} isn't possible at this point.` }, 409);

  app.get('/api/skills', (c) => {
    const profileId = activeProfileId(c);
    if (!profileId) return noProfile(c);
    const rows = db.select().from(skills).where(eq(skills.profileId, profileId)).orderBy(desc(skills.createdAt), desc(skills.id)).all();
    return c.json(rows.map((row) => skillSummary(db, row)));
  });

  app.post('/api/skills', async (c) => {
    const profileId = activeProfileId(c);
    if (!profileId) return noProfile(c);
    const parsed = skillInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Check the form.', issues: issuesOf(parsed.error) }, 400);
    const meta = stamp();
    db.insert(skills)
      .values({
        ...meta,
        profileId,
        ...parsed.data,
        targetLevel: parsed.data.targetLevel || null,
        // The teachability check replaces this with a proper title.
        title: parsed.data.requestText.slice(0, 80),
        status: 'intake',
      })
      .run();
    const skill = fresh(meta.id);
    enqueue(skill, 'skill.teachability', {});
    return c.json(skillDetail(db, skill), 201);
  });

  app.get('/api/skills/:id', (c) => {
    const skill = ownSkill(c);
    // A quick check left with nothing writing its questions would hold its unit's lessons: it is dropped when the course page looks.
    if (skill) dropStrandedChecks(s, skill.profileId);
    // The same for a unit that waits for something from an earlier level, when nothing is mapping that level any more.
    if (skill) dropStrandedGaps(s, skill.profileId);
    return skill ? c.json(skillDetail(db, skill)) : notFound(c);
  });

  // Changing the time available or the deadline. Anything being generated is redone with the new figures.
  app.patch('/api/skills/:id', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    const parsed = scheduleInput.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Check the form.', issues: issuesOf(parsed.error) }, 400);
    db.update(skills)
      .set({ ...parsed.data, revision: bumpRevision, updatedAt: Date.now() })
      .where(eq(skills.id, skill.id))
      .run();
    return c.json(skillDetail(db, fresh(skill.id)));
  });

  app.delete('/api/skills/:id', (c) => {
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    // Work in progress is stopped first: the skill's own jobs, its lessons' jobs, and their AI calls.
    const lessonIds = db.select({ id: lessons.id }).from(lessons).where(eq(lessons.skillId, skill.id)).all().map((l) => l.id);
    const versionIds = db.select({ id: contentVersions.id }).from(contentVersions).where(eq(contentVersions.skillId, skill.id)).all().map((v) => v.id);
    // An exam or a project being written or graded, and a transfer question being checked, belong to the skill too.
    const examIds = db.select({ id: exams.id }).from(exams).where(eq(exams.skillId, skill.id)).all().map((e) => e.id);
    const nodeIds = db.select({ id: nodes.id }).from(nodes).where(eq(nodes.skillId, skill.id)).all().map((n) => n.id);
    // So do the questions of a unit's quick check, if they are still being written.
    const checkIds = db.select({ id: unitChecks.id }).from(unitChecks).where(eq(unitChecks.skillId, skill.id)).all().map((x) => x.id);
    // So does a written "Need more information" check on the skill's concepts.
    const probeIds = db.select({ id: profileProbes.id }).from(profileProbes).where(eq(profileProbes.skillId, skill.id)).all().map((p) => p.id);
    const refs = or(
      and(eq(generationJobs.refKind, 'unit_check'), inArray(generationJobs.refId, checkIds)),
      and(eq(generationJobs.refKind, 'skill'), eq(generationJobs.refId, skill.id)),
      // An earlier level being mapped because a check found a gap in it.
      and(eq(generationJobs.refKind, GAP_REF), eq(generationJobs.refId, skill.id)),
      and(eq(generationJobs.refKind, 'lesson'), inArray(generationJobs.refId, lessonIds)),
      and(eq(generationJobs.refKind, 'exam'), inArray(generationJobs.refId, examIds)),
      and(eq(generationJobs.refKind, 'transfer'), inArray(generationJobs.refId, nodeIds)),
      and(eq(generationJobs.refKind, 'probe'), inArray(generationJobs.refId, probeIds)),
    );
    for (const job of db.select({ id: generationJobs.id }).from(generationJobs).where(refs).all()) s.jobs.cancel(job.id);
    const taskRefs = or(
      and(eq(taskInstances.refKind, 'skill'), eq(taskInstances.refId, skill.id)),
      and(eq(taskInstances.refKind, 'lesson'), inArray(taskInstances.refId, lessonIds)),
      and(eq(taskInstances.refKind, 'content'), inArray(taskInstances.refId, versionIds)),
      and(eq(taskInstances.refKind, 'exam'), inArray(taskInstances.refId, examIds)),
      and(eq(taskInstances.refKind, 'unit_check'), inArray(taskInstances.refId, checkIds)),
      and(eq(taskInstances.refKind, 'probe'), inArray(taskInstances.refId, probeIds)),
    );
    for (const t of db.select({ id: taskInstances.id }).from(taskInstances).where(taskRefs).all()) s.tasks.cancel(t.id);
    db.transaction((tx) => {
      tx.delete(generationJobs).where(refs).run();
      // The record that a check was once offered stays (the weekly limit reads it), without the check it was about.
      if (probeIds.length > 0) tx.update(profileChecks).set({ probeId: null }).where(inArray(profileChecks.probeId, probeIds)).run();
      // Levels, units, nodes, lessons, content versions, reports and equipment go with the skill.
      // (So do its picture rows; their files are cleared by `sweepMedia` below.)
      // (And the learner's own material for it: rows here, files by `sweepMaterials`.)
      tx.delete(skills).where(eq(skills.id, skill.id)).run();
    });
    sweepMedia(s);
    sweepMaterials(s);
    return c.json({ ok: true });
  });

  app.put('/api/skills/:id/equipment/:itemId', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    const parsed = z.object({ userHas: z.boolean().nullable() }).safeParse(body);
    if (!parsed.success) return c.json({ error: 'Invalid answer.' }, 400);
    const res = db
      .update(equipmentItems)
      .set({ userHas: parsed.data.userHas, updatedAt: Date.now() })
      .where(and(eq(equipmentItems.id, c.req.param('itemId')), eq(equipmentItems.skillId, skill.id)))
      .run();
    if (!res.changes) return c.json({ error: 'No such item.' }, 404);
    return c.json(skillDetail(db, skill));
  });

  // The learner accepts the scope the check set. The outline is designed next.
  app.post('/api/skills/:id/confirm', (c) => {
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    if (stepOf(skill) !== 'confirm_scope') return wrongStep(c, 'Confirming the scope');
    const now = Date.now();
    db.update(skills).set({ status: 'mapping', scopeConfirmedAt: now, updatedAt: now }).where(eq(skills.id, skill.id)).run();
    enqueue(skill, 'course.outline', {});
    return c.json(skillDetail(db, fresh(skill.id)));
  });

  // Approving starts the course from the level its outline suggests, or, with `placement`, first
  // finds where the learner should start (spec/09 §9.4).
  app.post('/api/skills/:id/outline/approve', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { placement?: unknown } | null;
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    const draft = latestMap(db, skill.id, ['draft']);
    if (stepOf(skill) !== 'review_outline' || !draft) return wrongStep(c, 'Approving the outline');
    // With a single level there is nothing to place.
    const placement = body?.placement === true && draft.outline.levels.length > 1;
    const now = Date.now();
    db.transaction((tx) => {
      tx.update(courseMaps).set({ status: 'approved', approvedAt: now, updatedAt: now }).where(eq(courseMaps.id, draft.id)).run();
      tx.update(skills).set({ status: placement ? 'placement' : 'mapping', revision: bumpRevision, updatedAt: now }).where(eq(skills.id, skill.id)).run();
      if (placement) {
        tx.delete(placementSessions).where(eq(placementSessions.skillId, skill.id)).run();
        tx.insert(placementSessions)
          .values({ ...stamp(now), profileId: skill.profileId, skillId: skill.id, mapId: draft.id, status: 'checklist', ratings: {}, guess: 0, answers: [], pending: null, result: null, summary: null })
          .run();
      }
    });
    if (!placement) startLevels(fresh(skill.id));
    return c.json(skillDetail(db, fresh(skill.id)));
  });

  app.post('/api/skills/:id/outline/change', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    const parsed = z.object({ feedback: z.string().trim().min(3, 'Say what to change.').max(1000) }).safeParse(body);
    if (!parsed.success) return c.json({ error: 'Check the form.', issues: issuesOf(parsed.error) }, 400);
    if (stepOf(skill) !== 'review_outline') return wrongStep(c, 'Changing the outline');
    db.update(skills).set({ status: 'mapping', revision: bumpRevision, updatedAt: Date.now() }).where(eq(skills.id, skill.id)).run();
    enqueue(skill, 'course.outline', { feedback: parsed.data.feedback });
    return c.json(skillDetail(db, fresh(skill.id)));
  });

  // Writes one lesson now. The first lesson of a course is started automatically.
  app.post('/api/skills/:id/lessons/:lessonId/generate', (c) => {
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    const lesson = db.select().from(lessons).where(and(eq(lessons.id, c.req.param('lessonId')), eq(lessons.skillId, skill.id))).get();
    if (!lesson) return c.json({ error: 'No such lesson.' }, 404);
    if (!enqueueLesson(s, lesson, skill.profileId)) {
      // A quick check comes first for this unit: the page shows it, and the lesson is written once it is taken or passed over.
      if (heldForCheck(db, lesson)) return c.json({ error: 'A quick check comes before this unit. Take it or skip it, and this lesson is written straight after.' }, 409);
      const hold = gapHold(db, lesson);
      if (hold === 'preparing') return c.json({ error: 'Something from an earlier level is gone over before this unit, and it is still being prepared. This lesson is written straight after, or once you choose to go on without it.' }, 409);
      if (hold === 'to_take') return c.json({ error: 'Something from an earlier level is gone over before this unit. This lesson is written once you have started that.' }, 409);
      return c.json({ error: 'This lesson is already written or being written.' }, 409);
    }
    return c.json(skillDetail(db, skill));
  });

  // Picks up again after a step failed or was stopped.
  app.post('/api/skills/:id/retry', (c) => {
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    if (busy(skill.id)) return c.json({ error: 'Already working on this skill.' }, 409);
    const step = stepOf(skill);
    const last = latestSkillJob(db, skill.id);
    // The course can start while the level after the starting one is still unwritten.
    const nextLevelStopped = step === 'ready' && last?.kind === 'course.levels' && (last.status === 'failed' || last.status === 'cancelled');
    if (step === 'check_failed') enqueue(skill, 'skill.teachability', {});
    else if (step === 'outline_failed') enqueue(skill, 'course.outline', { feedback: last?.params.feedback });
    else if (step === 'detailing_failed' || nextLevelStopped) {
      if (!startLevels(skill)) return wrongStep(c, 'Trying again');
    } else return wrongStep(c, 'Trying again');
    return c.json(skillDetail(db, fresh(skill.id)));
  });

  // After a change request failed or was stopped, the learner can go back to the outline they had.
  app.post('/api/skills/:id/outline/keep', (c) => {
    const skill = ownSkill(c);
    if (!skill) return notFound(c);
    if (stepOf(skill) !== 'outline_failed' || !latestMap(db, skill.id, ['draft'])) return wrongStep(c, 'Keeping the outline');
    db.update(skills).set({ status: 'review_map', updatedAt: Date.now() }).where(eq(skills.id, skill.id)).run();
    return c.json(skillDetail(db, fresh(skill.id)));
  });
}
