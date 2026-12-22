// A gap below the level (spec/09 §9.3, item 3), on the server: the job that maps an earlier level
// when a unit's quick check finds something missing in it, what the learner is told meanwhile, and
// the ways the wait can end. The rules live in packages/core (`placement/gaps.ts`, `placement/gapStore.ts`).
//
// Nobody is held up for ever, and nothing is mapped for nothing:
//   - mapping the earlier level is one deep-tier call. It reserves its calls and waits for the daily
//     limit like any job. One level is mapped once: a second gap in it costs no call;
//   - while it is being mapped, the unit that needs it waits (its lessons are not written). The
//     lesson under way, the reviews and every other course carry on;
//   - the learner can go on without it at any time: while it is being prepared, and with one button
//     once its lessons are in the course (those that have not been started leave it again). If the
//     level cannot be mapped, or holds nothing for the gap, the gap is dropped and the unit goes on
//     as it was planned.
import { courseLevelTask, courseLevels, courseShape, dropGap, dropPlannedGap, gapCanBeDropped, gapLessons, gapsOf, gapStage, JobPaused, levelsToMapForGaps, planGapLessons, UNSTARTED, type LevelGapDto, type LevelGapRow, type TaskContext } from '@pace/core';
import { and, eq, generationJobs, inArray, lessonProgress, levelGaps, levels, lessons, nodes, skills, units, type Db } from '@pace/db';
import type { Services } from './services';
import { ACTIVE_JOB, CALLS_PER_TASK, enqueueLesson, runJobTask } from './skills';

type Jobs = Pick<Services, 'db' | 'jobs'>;

/** The reference kind of a job that maps an earlier level for a gap. Its id is the skill's. Kept apart from the skill's own jobs, which the course page shows. */
export const GAP_REF = 'gap_level';
const GAP_JOB = 'course.gap';

const gapJobs = (db: Db, skillId: string) => db.select().from(generationJobs).where(and(eq(generationJobs.refKind, GAP_REF), eq(generationJobs.refId, skillId))).all();
const mappingJob = (db: Db, skillId: string, levelKey: string) => gapJobs(db, skillId).find((job) => ACTIVE_JOB.includes(job.status) && job.params.levelKey === levelKey);

/** Has the lesson the learner reaches next written. A lesson that is waiting for a check or for a gap stays unwritten. */
function writeNext(s: Jobs, skillId: string, profileId: string): void {
  const next = courseShape(s.db, skillId).lessons.find((l) => (UNSTARTED as readonly string[]).includes(l.status));
  if (next) enqueueLesson(s, next, profileId);
}

/** Has every earlier level mapped that a waiting gap needs and that nobody is mapping yet: one job, one level. */
export function mapForGaps(s: Jobs, skillId: string, profileId: string): void {
  for (const levelKey of levelsToMapForGaps(s.db, skillId)) {
    if (mappingJob(s.db, skillId, levelKey)) continue;
    s.jobs.enqueue({ kind: GAP_JOB, profileId, ref: { kind: GAP_REF, id: skillId }, params: { skillId, levelKey }, priority: 0, reservedCalls: CALLS_PER_TASK });
  }
}

/** The waiting gaps that name this earlier level. */
const waitingFor = (db: Db, skillId: string, levelKey: string): LevelGapRow[] => gapsOf(db, skillId).filter((g) => g.status === 'waiting' && g.belowLevelKey === levelKey);

/** The earlier level could not be mapped: its gaps are dropped, and the units that waited go on as planned. */
function giveUp(s: Jobs, skillId: string, levelKey: string, profileId: string): void {
  const now = Date.now();
  const dropped = s.db.transaction((tx) => waitingFor(s.db, skillId, levelKey).filter((g) => dropGap(tx, g.id, 'not_mapped', now)).length);
  if (dropped > 0) writeNext(s, skillId, profileId);
}

/**
 * A gap left waiting with nothing mapping its level (the work failed or was stopped in a way its
 * own job could not tidy up) would hold its unit for ever. It is looked at the next time anyone
 * opens Today or the course page: lessons are planned if the level is mapped after all, and the gap
 * is dropped if it is not.
 */
export function dropStrandedGaps(s: Jobs, profileId: string): void {
  const waiting = s.db.select().from(levelGaps).where(and(eq(levelGaps.profileId, profileId), eq(levelGaps.status, 'waiting'))).all();
  for (const skillId of new Set(waiting.map((g) => g.skillId))) {
    const planned = s.db.transaction((tx) => planGapLessons(tx, skillId, Date.now()));
    if (planned.planned.length + planned.dropped.length > 0) writeNext(s, skillId, profileId);
    for (const levelKey of levelsToMapForGaps(s.db, skillId)) if (!mappingJob(s.db, skillId, levelKey)) giveUp(s, skillId, levelKey, profileId);
  }
}

/**
 * The learner would rather go on with the unit.
 *
 * While the gap is being prepared: it is dropped, and the mapping is stopped if no other gap needs
 * that level. Once its lessons are in the course: those that have not been started leave it again,
 * and whatever was writing them is stopped (`dropPlannedGap`). Either way the lessons that waited
 * behind the gap wait no longer, and the next one is written. No call is made for any of it.
 * Returns false when there was nothing left to go on without.
 */
export function goOnWithout(s: Jobs, gap: LevelGapRow): boolean {
  const now = Date.now();
  if (gap.status === 'planned') {
    const gone = s.db.transaction((tx) => dropPlannedGap(tx, gap.id, now));
    if (!gone) return false;
    const stale = [...gone.removedLessonIds, ...gone.changedLessonIds];
    if (stale.length > 0) {
      const jobs = s.db.select().from(generationJobs).where(and(eq(generationJobs.refKind, 'lesson'), inArray(generationJobs.refId, stale))).all();
      for (const job of jobs) if (ACTIVE_JOB.includes(job.status)) s.jobs.cancel(job.id);
    }
    writeNext(s, gap.skillId, gap.profileId);
    return true;
  }
  const dropped = s.db.transaction((tx) => dropGap(tx, gap.id, 'learner', now));
  if (!dropped) return false;
  if (waitingFor(s.db, gap.skillId, gap.belowLevelKey).length === 0) {
    for (const job of gapJobs(s.db, gap.skillId)) if (ACTIVE_JOB.includes(job.status) && job.params.levelKey === gap.belowLevelKey) s.jobs.cancel(job.id);
  }
  writeNext(s, gap.skillId, gap.profileId);
  return true;
}

export function registerGapJobs(s: Pick<Services, 'db' | 'jobs' | 'tasks' | 'pauseForRateLimit'>): void {
  const { db } = s;
  // One earlier level, mapped because a unit's check found a gap in it. The level's concepts are set aside as they
  // are written, and only what the waiting gaps need gets lessons (`courseLevelTask`, `planGapLessons`).
  s.jobs.register(GAP_JOB, async (ctx) => {
    const skillId = ctx.job.refId;
    const levelKey = String(ctx.job.params.levelKey ?? '');
    const profileId = ctx.job.profileId;
    try {
      // The learner went on without it meanwhile: nothing is mapped for nothing.
      if (waitingFor(db, skillId, levelKey).length === 0) return;
      const level = courseLevels(db, skillId)?.rows.find((l) => l.levelKey === levelKey);
      if (!level) throw new Error(`The course has no level "${levelKey}".`);
      if (level.mapState === 'outline') {
        ctx.setStage(`Writing the concepts for "${level.name}", to go over what was missing`, 10);
        const taskCtx: TaskContext = { profileId, ref: { kind: 'skill', id: skillId }, params: { levelKey } };
        await runJobTask(s, ctx, courseLevelTask, taskCtx, `${ctx.job.id}:level:${levelKey}`);
      }
      // Mapped by an earlier job that stopped before its lessons were planned, or by this one: plan what is still waiting.
      db.transaction((tx) => planGapLessons(tx, skillId, Date.now()));
    } catch (e) {
      // Waiting for a limit: the job carries on by itself, and the unit waits (the learner can go on without it).
      if (e instanceof JobPaused) throw e;
      if (profileId) giveUp(s, skillId, levelKey, profileId);
      throw e;
    }
    if (profileId) writeNext(s, skillId, profileId);
  });
}

/** A gap as the learner is told about it. Words only. */
export function gapView(db: Db, gap: LevelGapRow): LevelGapDto {
  const stage = gapStage(db, gap);
  const below = db.select({ name: levels.name }).from(levels).where(and(eq(levels.skillId, gap.skillId), eq(levels.levelKey, gap.belowLevelKey))).all().at(-1);
  const unit = db.select({ title: units.title }).from(units).where(eq(units.id, gap.unitId)).get();
  const job = stage === 'preparing' ? mappingJob(db, gap.skillId, gap.belowLevelKey) : undefined;
  const titles = new Map(db.select({ key: nodes.nodeKey, title: nodes.title }).from(nodes).where(eq(nodes.skillId, gap.skillId)).all().map((n) => [n.key, n.title]));
  // A lesson of the unit that was started before the gap was found: the gap is gone over before the rest of the unit, not before the unit.
  const unitLessonIds = db.select({ id: lessons.id }).from(lessons).where(eq(lessons.unitId, gap.unitId)).all().map((l) => l.id);
  const begun = unitLessonIds.length > 0 ? db.select({ at: lessonProgress.createdAt }).from(lessonProgress).where(inArray(lessonProgress.lessonId, unitLessonIds)).all() : [];
  return {
    id: gap.id,
    statement: gap.statement,
    fromLevel: below?.name ?? gap.belowLevelKey,
    unitTitle: unit?.title ?? '',
    unitUnderWay: begun.some((p) => p.at < gap.createdAt),
    // `known` never reaches a list of gaps; it is mapped to `done` only so the type has no fifth word.
    stage: stage === 'known' ? 'done' : stage,
    waitingFor: stage === 'preparing' ? (job?.status === 'paused' ? 'limit' : 'writing') : null,
    reason: gap.status === 'dropped' ? gap.reason : null,
    canDrop: gapCanBeDropped(db, gap),
    lessons: gap.status === 'planned' ? gapLessons(db, gap).map((l) => ({ id: l.id, status: l.status, title: l.title ?? l.nodeKeys.map((k) => titles.get(k) ?? k).join(' · ') })) : [],
  };
}

/** The gaps a check found, oldest first. A statement answered fully right is no gap and is not among them. */
export function gapsOfCheck(db: Db, checkId: string): LevelGapDto[] {
  return db
    .select()
    .from(levelGaps)
    .where(eq(levelGaps.checkId, checkId))
    .all()
    .filter((g) => g.status !== 'known')
    .sort((a, b) => a.createdAt - b.createdAt || (a.assumedId < b.assumedId ? -1 : 1))
    .map((g) => gapView(db, g));
}

/** The statements a check asked about and the learner showed they can already do. */
export function inPlaceOfCheck(db: Db, checkId: string): string[] {
  return db.select().from(levelGaps).where(and(eq(levelGaps.checkId, checkId), eq(levelGaps.status, 'known'))).all().map((g) => g.statement);
}

/** True when a gap of this profile's skill is still in front of the learner: being prepared, or with lessons to take. */
export function hasOpenGap(db: Db, checkId: string): boolean {
  return gapsOfCheck(db, checkId).some((g) => g.stage === 'preparing' || g.stage === 'to_take');
}

/** The gap in the URL, if it belongs to this check and this profile's skill. */
export function ownGap(db: Db, checkId: string, gapId: string, profileId: string): LevelGapRow | undefined {
  const gap = db.select().from(levelGaps).where(and(eq(levelGaps.id, gapId), eq(levelGaps.checkId, checkId))).get();
  const skill = gap ? db.select({ profileId: skills.profileId }).from(skills).where(eq(skills.id, gap.skillId)).get() : undefined;
  return gap && skill?.profileId === profileId && gap.profileId === profileId ? gap : undefined;
}

/** The units whose lessons wait for a gap, for the course page. */
export function unitsWaitingForGaps(db: Db, skillId: string): string[] {
  return [...new Set(gapsOf(db, skillId).filter((g) => g.status === 'waiting').map((g) => g.unitId))];
}

/** The lessons that are in the course because of a gap, with the statement each goes over. */
export function gapLessonNotes(db: Db, skillId: string): Map<string, string> {
  const out = new Map<string, string>();
  const rows = db.select({ id: lessons.id, nodeKeys: lessons.nodeKeys }).from(lessons).where(eq(lessons.skillId, skillId)).all();
  for (const gap of gapsOf(db, skillId).filter((g) => g.status === 'planned')) {
    for (const l of rows) if (!out.has(l.id) && l.nodeKeys.some((k) => gap.nodeKeys.includes(k))) out.set(l.id, gap.statement);
  }
  return out;
}
