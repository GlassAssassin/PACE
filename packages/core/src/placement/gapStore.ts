// A gap below the level, on the database side (spec/09 §9.3, item 3): which statements about
// earlier levels a unit's check may ask about, what an answer to one does, and how the lessons for a
// missed one are put into the course. The rules themselves are pure and live in `gaps.ts`.
//
// A level beneath the one the course started at is mapped only when a gap asks for it. The learner
// was placed above it, so its concepts are set aside as they are written (state `retired`, reason
// `below_start`): they are not part of the learner's course, they count towards nothing, and the
// level has no exam and no project. Only the concepts a gap needs are brought back, and only those
// get lessons. Those lessons belong to the earlier level, so they sort before every lesson of the
// level the learner is in.
import { and, asc, contentVersions, courseMaps, eq, gte, inArray, lessons, levelGaps, levels, nodes, placementSessions, skills, stamp, unitChecks, units, type LevelGapReason, type Tx, type UnitCheckAnswerJson, type UnitCheckAssumedJson } from '@pace/db';
import { defaultTeachingPlan, groupIntoLessons, teachingOrder } from '../lessons/plan';
import { sessionMinutesInEffect } from '../profile/sessionShapeStore';
import type { DbLike } from '../tasks/types';
import { assumedId, gapConcepts, pickAssumed, shownLevels, type AssumedEntry } from './gaps';
import { outlineCells } from './items';

export type LevelGapRow = typeof levelGaps.$inferSelect;
type LevelRow = typeof levels.$inferSelect;
type NodeRow = typeof nodes.$inferSelect;
type LessonRow = typeof lessons.$inferSelect;

/** Why a concept of a level beneath the start is not part of the learner's course. */
export const BELOW_START = 'below_start';
const UNSTARTED_LESSON = ['queued', 'generating', 'ready'];
const TAUGHT_STATES = ['learning', 'mastered', 'decaying'];
const MIN_TARGET_MINUTES = 10;

interface CourseLevels {
  rows: LevelRow[];
  keys: string[];
  startKey: string;
  /** The place of the starting level in `rows`. */
  start: number;
}

/** The levels of a skill's approved course, lowest first, and where the course started. Null before the outline is approved. */
export function courseLevels(db: DbLike, skillId: string): CourseLevels | null {
  const map = db.select().from(courseMaps).where(and(eq(courseMaps.skillId, skillId), eq(courseMaps.status, 'approved'))).orderBy(asc(courseMaps.version)).all().at(-1);
  if (!map) return null;
  const rows = db.select().from(levels).where(eq(levels.mapId, map.id)).orderBy(asc(levels.order)).all();
  const keys = rows.map((l) => l.levelKey);
  const start = Math.max(0, keys.indexOf(map.startLevelKey));
  return { rows, keys, startKey: keys[start] ?? map.startLevelKey, start };
}

/** True for a level beneath the one the course started at: the learner was placed above it. */
export function isBelowStart(db: DbLike, skillId: string, levelId: string): boolean {
  const course = courseLevels(db, skillId);
  const at = course ? course.rows.findIndex((l) => l.id === levelId) : -1;
  return !!course && at !== -1 && at < course.start;
}

/** What stage A of placement showed for this skill, strand by strand: the index of the highest level handled. Empty with no placement. */
export function placementShown(db: DbLike, skillId: string): Map<string, number> {
  const course = courseLevels(db, skillId);
  const session = db.select().from(placementSessions).where(eq(placementSessions.skillId, skillId)).get();
  const map = session ? db.select().from(courseMaps).where(eq(courseMaps.id, session.mapId)).get() : undefined;
  if (!course || !session || !map) return new Map();
  const cells = new Map(outlineCells(map.outline).map((c) => [c.cellId, c]));
  const answers = session.answers.flatMap((a) => {
    const cell = cells.get(a.cellId);
    return cell ? [{ levelKey: cell.levelKey, strand: cell.strand, outcome: a.outcome }] : [];
  });
  return shownLevels(course.keys, answers);
}

/** The concepts on a strand that placement showed at their level or above. A unit's check may ask about them whatever they build on. */
export function shownConcepts(db: DbLike, skillId: string, rows: readonly Pick<NodeRow, 'nodeKey' | 'levelId' | 'strand'>[]): Set<string> {
  const shown = placementShown(db, skillId);
  if (shown.size === 0) return new Set();
  const course = courseLevels(db, skillId)!;
  const at = new Map(course.rows.map((l, i) => [l.id, i]));
  return new Set(rows.filter((n) => (shown.get(n.strand) ?? -1) >= (at.get(n.levelId) ?? Infinity)).map((n) => n.nodeKey));
}

export function gapsOf(db: DbLike, skillId: string): LevelGapRow[] {
  // Oldest first; two found by the same check stay in the order they were asked (the map's order).
  return db.select().from(levelGaps).where(eq(levelGaps.skillId, skillId)).all().sort((a, b) => a.createdAt - b.createdAt || (a.assumedId < b.assumedId ? -1 : 1));
}

/**
 * The statements about earlier levels that a check for this unit would ask about now, in asking
 * order and before the check's places are shared out. `openKeys` are the unit's concepts that are
 * still to be taught. Empty for a course that started at its lowest level: nothing lies beneath it.
 */
export function unitAssumed(db: DbLike, skillId: string, unitId: string, openKeys: ReadonlySet<string>, cap?: number): AssumedEntry[] {
  const course = courseLevels(db, skillId);
  const unit = db.select().from(units).where(eq(units.id, unitId)).get();
  const level = unit && course ? course.rows.find((l) => l.id === unit.levelId) : undefined;
  if (!course || !unit || !level || course.start === 0 || !level.assumedPrerequisites?.length) return [];
  const entries: AssumedEntry[] = level.assumedPrerequisites.map((a, index) => ({ id: assumedId(level.levelKey, index), levelKey: level.levelKey, index, belowLevelKey: a.level_id, strand: a.strand, statement: a.description_md }));
  const nodeRows = db.select().from(nodes).where(eq(nodes.skillId, skillId)).all();
  const unitStrands = new Set(nodeRows.filter((n) => n.unitId === unitId && openKeys.has(n.nodeKey)).map((n) => n.strand));
  // What the level still has to teach, in this unit or after it: the concepts of its lessons that have not been started.
  const ahead = new Set(db.select().from(lessons).where(eq(lessons.levelId, level.id)).all().filter((l) => UNSTARTED_LESSON.includes(l.status)).flatMap((l) => l.nodeKeys));
  const strandsAhead = new Set(nodeRows.filter((n) => n.levelId === level.id && n.state !== 'retired' && ahead.has(n.nodeKey)).map((n) => n.strand));
  // Asked before, whatever came of it; or on the list of a check that is still to be taken.
  const asked = new Set<string>(gapsOf(db, skillId).map((g) => g.assumedId));
  for (const check of db.select().from(unitChecks).where(and(eq(unitChecks.skillId, skillId), inArray(unitChecks.status, ['preparing', 'ready']))).all()) {
    for (const a of check.assumed ?? []) asked.add(a.id);
  }
  // Taught here since: every concept the map says teaches the statement has been met in a lesson.
  const state = new Map(nodeRows.map((n) => [n.nodeKey, n.state]));
  const taught = new Set<string>();
  for (const below of course.rows.slice(0, course.start)) {
    for (const cover of below.assumedCover ?? []) {
      if (cover.node_ids.length > 0 && cover.node_ids.every((k) => TAUGHT_STATES.includes(state.get(k) ?? ''))) taught.add(cover.id);
    }
  }
  return pickAssumed({ entries, levelKeys: course.keys, startLevelKey: course.startKey, unitStrands, strandsAhead, asked, shown: placementShown(db, skillId), taught, ...(cap === undefined ? {} : { cap }) });
}

/**
 * The unit a course starts in: the first unit of its starting level that has concepts. Null before
 * that level is mapped.
 */
export function startUnitId(db: DbLike, skillId: string): string | null {
  const course = courseLevels(db, skillId);
  const level = course?.rows[course.start];
  if (!level || level.mapState !== 'mapped') return null;
  const withConcepts = new Set(db.select({ unitId: nodes.unitId }).from(nodes).where(eq(nodes.levelId, level.id)).all().map((n) => n.unitId));
  return db.select().from(units).where(eq(units.levelId, level.id)).orderBy(asc(units.order)).all().find((u) => withConcepts.has(u.id))?.id ?? null;
}

/** Where each unit of a skill's course stands, in the order the learner meets them: level by level, then unit by unit. */
function unitPlaces(db: DbLike, skillId: string): Map<string, number> {
  const course = courseLevels(db, skillId);
  if (!course) return new Map();
  const levelAt = new Map(course.rows.map((l, i) => [l.id, i]));
  const rows = db.select({ id: units.id, levelId: units.levelId, order: units.order }).from(units).where(eq(units.skillId, skillId)).all().filter((u) => levelAt.has(u.levelId));
  rows.sort((a, b) => levelAt.get(a.levelId)! - levelAt.get(b.levelId)! || a.order - b.order);
  return new Map(rows.map((u, i) => [u.id, i]));
}

export const asAssumedJson = (e: AssumedEntry): UnitCheckAssumedJson => ({ id: e.id, levelKey: e.levelKey, index: e.index, belowLevelKey: e.belowLevelKey, strand: e.strand, statement: e.statement });

export interface GapsRecorded {
  /** Statements answered fully right: nothing changes. */
  known: string[];
  /** Statements that were missed: a gap. */
  gaps: string[];
}

/**
 * Writes down what a finished check's answers about earlier levels mean. A fully right answer is
 * `known`. A miss or "I don't know" is a gap, `waiting` for its lessons. An answer nobody could
 * read says nothing either way: it is recorded as dropped (`unreadable`), so that nothing is gone
 * over and, like every answered statement, it is not asked a second time. A statement that was not
 * reached (the check was left, skipped or dropped) is not recorded, and can be asked at a later unit.
 */
export function recordAssumedAnswers(tx: Tx, check: Pick<typeof unitChecks.$inferSelect, 'id' | 'profileId' | 'skillId' | 'unitId' | 'assumed'>, answers: readonly UnitCheckAnswerJson[], now: number): GapsRecorded {
  const out: GapsRecorded = { known: [], gaps: [] };
  const have = new Set(gapsOf(tx, check.skillId).map((g) => g.assumedId));
  for (const entry of check.assumed ?? []) {
    const answer = answers.find((a) => a.nodeKey === entry.id);
    if (!answer || have.has(entry.id)) continue;
    const known = answer.outcome === 'known';
    const missed = answer.outcome === 'missed' || answer.outcome === 'idk';
    tx.insert(levelGaps)
      .values({
        ...stamp(now),
        profileId: check.profileId,
        skillId: check.skillId,
        assumedId: entry.id,
        levelKey: entry.levelKey,
        belowLevelKey: entry.belowLevelKey,
        strand: entry.strand,
        statement: entry.statement,
        checkId: check.id,
        unitId: check.unitId,
        status: known ? 'known' : missed ? 'waiting' : 'dropped',
        reason: known || missed ? null : 'unreadable',
        nodeKeys: [],
        endedAt: missed ? null : now,
      })
      .run();
    if (known) out.known.push(entry.id);
    else if (missed) out.gaps.push(entry.id);
  }
  return out;
}

/** Ends a gap with nothing gone over. Returns false when it was not waiting any more. */
export function dropGap(tx: Tx, gapId: string, reason: LevelGapReason, now: number): boolean {
  const res = tx.update(levelGaps).set({ status: 'dropped', reason, endedAt: now, updatedAt: now }).where(and(eq(levelGaps.id, gapId), eq(levelGaps.status, 'waiting'))).run();
  return res.changes > 0;
}

export interface GapLessonsDropped {
  /** Lessons that were only there for this gap: they are gone. */
  removedLessonIds: string[];
  /** Lessons that also go over something another gap needs: they stay, without this gap's concepts, and are written again. */
  changedLessonIds: string[];
}

/**
 * The learner goes on without a gap whose lessons are already in the course. Every lesson for it
 * that has not been started leaves the course, and its concepts are set aside again, as they were
 * before the gap brought them back. Returns null when the gap's lessons were not in the course.
 *
 *   - a lesson that is under way or done stays, with its concepts: what was studied is not undone;
 *   - a concept that another gap still needs stays in its lesson;
 *   - a concept the learner skipped by proof keeps that record.
 * Nothing is mapped and no call is made. The lessons that waited behind the gap wait no longer.
 */
export function dropPlannedGap(tx: Tx, gapId: string, now: number): GapLessonsDropped | null {
  const gap = tx.select().from(levelGaps).where(eq(levelGaps.id, gapId)).get();
  if (!gap || !gapCanBeDropped(tx, gap) || gap.status !== 'planned') return null;
  const out: GapLessonsDropped = { removedLessonIds: [], changedLessonIds: [] };
  const mine = new Set(gap.nodeKeys);
  // What other gaps that are still in the course go over: not this gap's to take away.
  const shared = new Set(gapsOf(tx, gap.skillId).filter((g) => g.id !== gap.id && g.status === 'planned').flatMap((g) => g.nodeKeys));
  const leaving = new Set<string>();
  for (const lesson of gapLessons(tx, gap)) {
    if (!UNSTARTED_LESSON.includes(lesson.status)) continue;
    const gone = lesson.nodeKeys.filter((k) => mine.has(k) && !shared.has(k));
    if (gone.length === 0) continue;
    for (const key of gone) leaving.add(key);
    const rest = lesson.nodeKeys.filter((k) => !gone.includes(k));
    if (rest.length === 0) {
      // What was written for it goes with it. Nobody started the lesson, so nothing else points at that content; and
      // content with no lesson behind it would make the profile's export one that cannot be read back in.
      tx.delete(contentVersions).where(and(eq(contentVersions.ownerId, lesson.id), eq(contentVersions.kind, 'lesson'))).run();
      tx.delete(lessons).where(eq(lessons.id, lesson.id)).run();
      out.removedLessonIds.push(lesson.id);
    } else {
      // Anything written for the lesson as it was is no longer its content.
      tx.update(contentVersions).set({ status: 'superseded', updatedAt: now }).where(eq(contentVersions.ownerId, lesson.id)).run();
      tx.update(lessons)
        .set({ nodeKeys: rest, teachingPlan: lesson.teachingPlan.filter((p) => rest.includes(p.node_id)), status: 'queued', title: null, currentVersionId: null, estMinutes: null, failure: null, revision: lesson.revision + 1, updatedAt: now })
        .where(eq(lessons.id, lesson.id))
        .run();
      out.changedLessonIds.push(lesson.id);
    }
  }
  if (leaving.size > 0) {
    // Only a concept nothing has touched goes back to being set aside.
    const rows = tx.select().from(nodes).where(and(eq(nodes.skillId, gap.skillId), inArray(nodes.nodeKey, [...leaving]))).all().filter((n) => n.state === 'untouched');
    if (rows.length > 0) tx.update(nodes).set({ state: 'retired', retired: { reason: BELOW_START, at: now }, updatedAt: now }).where(inArray(nodes.id, rows.map((n) => n.id))).run();
  }
  tx.update(levelGaps).set({ status: 'dropped', reason: 'learner', endedAt: now, updatedAt: now }).where(eq(levelGaps.id, gap.id)).run();
  return out;
}

/** True when the learner can still go on without this gap: it is being prepared, or a lesson for it has not been started. */
export function gapCanBeDropped(db: DbLike, gap: LevelGapRow): boolean {
  if (gap.status === 'waiting') return true;
  return gap.status === 'planned' && gapLessons(db, gap).some((l) => UNSTARTED_LESSON.includes(l.status));
}

/** The earlier levels that waiting gaps of this skill still need mapped. */
export function levelsToMapForGaps(db: DbLike, skillId: string): string[] {
  const course = courseLevels(db, skillId);
  if (!course) return [];
  const wanted = new Set(gapsOf(db, skillId).filter((g) => g.status === 'waiting').map((g) => g.belowLevelKey));
  return course.rows.filter((l) => wanted.has(l.levelKey) && l.mapState === 'outline').map((l) => l.levelKey);
}

/**
 * Why this lesson must wait, if it must: something from an earlier level is gone over before it.
 * `preparing`: those lessons are not planned yet (the earlier level is being mapped). `to_take`:
 * they are planned, and one of them has not been started. Null when nothing holds it.
 *
 * The one rule for a lesson and a gap. A gap is found by the check of one unit, and what is missing
 * is gone over before the learner goes further from there. So it stands in front of every lesson
 * that has not been started in that unit and in every unit after it, in the order the learner meets
 * them. While it does:
 *   - such a lesson is not written (`enqueueLesson`);
 *   - one that was written already is not started (the lesson's start route), and Today does not
 *     offer it. This is the case of a check that stands beside a course's first lesson: that lesson
 *     may be written, or under way, when the gap turns up.
 * A lesson that is under way is never touched: it carries on. A lesson of an earlier unit is not
 * held, and neither is a lesson that goes over a gap itself. Once the last lesson for the gap is
 * under way the hold ends, so the next lesson is written ahead like any other. The learner can end
 * the hold at any time by going on without the gap (`dropGap`, `dropPlannedGap`).
 */
export function gapHold(db: DbLike, lesson: Pick<LessonRow, 'skillId' | 'levelId' | 'unitId' | 'purpose'>): 'preparing' | 'to_take' | null {
  if (lesson.purpose !== 'new') return null;
  const open = db.select().from(levelGaps).where(and(eq(levelGaps.skillId, lesson.skillId), inArray(levelGaps.status, ['waiting', 'planned']))).all();
  if (open.length === 0 || isBelowStart(db, lesson.skillId, lesson.levelId)) return null;
  const places = unitPlaces(db, lesson.skillId);
  const here = places.get(lesson.unitId);
  // A gap of this unit always counts, also if the unit's place cannot be read.
  const ahead = open.filter((g) => g.unitId === lesson.unitId || (here !== undefined && (places.get(g.unitId) ?? Infinity) < here));
  if (ahead.some((g) => g.status === 'waiting')) return 'preparing';
  return ahead.some((g) => gapLessons(db, g).some((l) => UNSTARTED_LESSON.includes(l.status))) ? 'to_take' : null;
}

/** True while this lesson must not be written or started because of a gap (`gapHold`). */
export const heldForGap = (db: DbLike, lesson: Pick<LessonRow, 'skillId' | 'levelId' | 'unitId' | 'purpose'>): boolean => gapHold(db, lesson) !== null;

const nextLessonKey = (tx: Tx, skillId: string): number =>
  Math.max(0, ...tx.select({ key: lessons.lessonKey }).from(lessons).where(eq(lessons.skillId, skillId)).all().map((l) => Number(l.key.replace(/^les/, '')) || 0)) + 1;

export interface GapsPlanned {
  /** Lessons made for gaps, in the order they are taught. */
  lessonIds: string[];
  planned: string[];
  dropped: string[];
}

/**
 * Puts the lessons for every waiting gap of a skill into the course, as far as the earlier level
 * each one names is mapped. Costs no AI call: the level's map already says which of its concepts
 * teach each statement.
 *
 * For each gap, the concepts it needs (`gapConcepts`) are brought back from being set aside and
 * grouped into lessons by the usual rule, unit by unit, in the earlier level. A concept another gap
 * already brought back, or that the learner has skipped by proof, gets no second lesson. A gap whose
 * level holds nothing for it is dropped (`nothing_found`), so its unit is not kept waiting.
 */
export function planGapLessons(tx: Tx, skillId: string, now: number): GapsPlanned {
  const out: GapsPlanned = { lessonIds: [], planned: [], dropped: [] };
  const course = courseLevels(tx, skillId);
  const waiting = gapsOf(tx, skillId).filter((g) => g.status === 'waiting');
  if (!course || waiting.length === 0) return out;
  const below = course.rows.slice(0, course.start);
  const belowIds = below.map((l) => l.id);
  const levelKey = new Map(below.map((l) => [l.id, l.levelKey]));
  const skill = tx.select().from(skills).where(eq(skills.id, skillId)).get();
  const target = Math.max(MIN_TARGET_MINUTES, Math.min(skill?.dailyMinutes ?? MIN_TARGET_MINUTES, sessionMinutesInEffect(tx, skill?.profileId ?? '') ?? skill?.dailyMinutes ?? MIN_TARGET_MINUTES));

  for (const gap of waiting) {
    const level = below.find((l) => l.levelKey === gap.belowLevelKey);
    if (!level) {
      // The level it named is not beneath the start (any more): there is nothing to go back to.
      if (dropGap(tx, gap.id, 'not_mapped', now)) out.dropped.push(gap.id);
      continue;
    }
    if (level.mapState !== 'mapped') continue;
    const rows = belowIds.length ? tx.select().from(nodes).where(inArray(nodes.levelId, belowIds)).orderBy(asc(nodes.order)).all() : [];
    const byKey = new Map(rows.map((n) => [n.nodeKey, n]));
    // True when `key` builds, at any distance, on one of `on`. Followed all the way back: a lesson made for an earlier
    // gap may hold a concept that builds on this group only through one that neither holds.
    const buildsOn = (key: string, on: ReadonlySet<string>, seen = new Set<string>()): boolean => {
      if (seen.has(key)) return false;
      seen.add(key);
      return (byKey.get(key)?.edges.requires ?? []).some((p) => on.has(p) || buildsOn(p, on, seen));
    };
    const cover = level.assumedCover?.find((c) => c.id === gap.assumedId)?.node_ids;
    const keys = gapConcepts(
      rows.map((n) => ({ key: n.nodeKey, levelKey: levelKey.get(n.levelId)!, strand: n.strand, requires: n.edges.requires })),
      gap,
      cover,
    )
      // A concept the learner skipped by proof is known, and is not taught for a gap.
      .filter((k) => byKey.get(k)!.retired?.reason !== 'skipped_with_proof');
    if (keys.length === 0) {
      if (dropGap(tx, gap.id, 'nothing_found', now)) out.dropped.push(gap.id);
      continue;
    }
    const setAside = keys.map((k) => byKey.get(k)!).filter((n) => n.state === 'retired' && n.retired?.reason === BELOW_START);
    if (setAside.length > 0) {
      tx.update(nodes).set({ state: 'untouched', retired: null, updatedAt: now }).where(inArray(nodes.id, setAside.map((n) => n.id))).run();
    }
    // One level at a time, lowest first, and inside a level one unit at a time: the order the lessons are taught in.
    for (const levelRow of below) {
      const unitRows = tx.select().from(units).where(eq(units.levelId, levelRow.id)).orderBy(asc(units.order)).all();
      for (const unit of unitRows) {
        const fresh = setAside.filter((n) => n.unitId === unit.id);
        if (fresh.length === 0) continue;
        for (const group of groupIntoLessons(teachingOrder(fresh), target)) {
          const existing = tx.select().from(lessons).where(eq(lessons.levelId, levelRow.id)).orderBy(asc(lessons.order)).all();
          const unitAt = new Map(unitRows.map((u, i) => [u.id, i]));
          const groupKeys = new Set(group.map((n) => n.nodeKey));
          // Before the first waiting lesson that belongs to a later unit, or that teaches something built on this group
          // (at any distance); otherwise last. The lessons already there are in an order that keeps every concept after
          // what it builds on, so this place is also after everything this group builds on.
          const later = existing.find((l) => UNSTARTED_LESSON.includes(l.status) && ((unitAt.get(l.unitId) ?? 0) > (unitAt.get(unit.id) ?? 0) || l.nodeKeys.some((k) => buildsOn(k, groupKeys))));
          const order = later ? later.order : Math.max(-1, ...existing.map((l) => l.order)) + 1;
          if (later) {
            for (const l of tx.select().from(lessons).where(and(eq(lessons.levelId, levelRow.id), gte(lessons.order, order))).all()) {
              tx.update(lessons).set({ order: l.order + 1 }).where(eq(lessons.id, l.id)).run();
            }
          }
          const meta = stamp(now);
          tx.insert(lessons)
            .values({
              ...meta,
              skillId,
              levelId: levelRow.id,
              unitId: unit.id,
              lessonKey: `les${nextLessonKey(tx, skillId)}`,
              order,
              purpose: 'new',
              nodeKeys: group.map((n) => n.nodeKey),
              targetMinutes: target,
              // A method that is there because of a miss starts at the lowest rung, which is also the default.
              teachingPlan: group.map((n) => defaultTeachingPlan(n)),
              status: 'queued',
            })
            .run();
          out.lessonIds.push(meta.id);
        }
      }
    }
    tx.update(levelGaps).set({ status: 'planned', nodeKeys: keys, updatedAt: now }).where(eq(levelGaps.id, gap.id)).run();
    out.planned.push(gap.id);
  }
  return out;
}

/**
 * The concepts that are in the course because of a gap: the lessons that teach them were made for
 * a miss, so a method among them starts at the lowest rung, also when replanning writes its lesson again.
 */
export function gapConceptKeys(db: DbLike, skillId: string): Set<string> {
  return new Set(gapsOf(db, skillId).filter((g) => g.status === 'planned').flatMap((g) => g.nodeKeys));
}

export type GapStage = 'known' | 'preparing' | 'to_take' | 'done' | 'dropped';

/**
 * Where a gap stands, as the learner would say it: the earlier level is still being mapped
 * (`preparing`), its lessons are in the course and not all taken (`to_take`), or they are all taken
 * (`done`). A concept skipped by proof counts as taken.
 */
export function gapStage(db: DbLike, gap: LevelGapRow): GapStage {
  if (gap.status === 'known') return 'known';
  if (gap.status === 'dropped') return 'dropped';
  if (gap.status === 'waiting') return 'preparing';
  const holding = db.select().from(lessons).where(eq(lessons.skillId, gap.skillId)).all().filter((l) => l.nodeKeys.some((k) => gap.nodeKeys.includes(k)));
  return holding.some((l) => l.status !== 'done') ? 'to_take' : 'done';
}

/** The lessons that go over a gap's concepts, in the order they are taught. */
export function gapLessons(db: DbLike, gap: Pick<LevelGapRow, 'skillId' | 'nodeKeys'>): LessonRow[] {
  if (gap.nodeKeys.length === 0) return [];
  const levelAt = new Map(db.select({ id: levels.id, order: levels.order }).from(levels).where(eq(levels.skillId, gap.skillId)).all().map((l) => [l.id, l.order]));
  return db
    .select()
    .from(lessons)
    .where(eq(lessons.skillId, gap.skillId))
    .all()
    .filter((l) => l.nodeKeys.some((k) => gap.nodeKeys.includes(k)))
    .sort((a, b) => (levelAt.get(a.levelId) ?? 0) - (levelAt.get(b.levelId) ?? 0) || a.order - b.order);
}
