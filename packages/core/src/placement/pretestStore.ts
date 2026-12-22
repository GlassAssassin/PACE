// The quick check at the start of a unit, on the database side (spec/09 §9.4, stage B): when a
// unit gets one, what it may ask, and what its answers do to the unit's lessons and review cards.
// The rules themselves are pure and live in `pretest.ts`.
//
// What a right answer does ("taught briefly", "a light schedule"):
//   - the concept gets no lesson of its own;
//   - it gets a review card at once, started from that answer. The card asks the concept's own
//     question from the course map (or a fresh generated problem, for a method that has a template),
//     which was reviewed together with the check's questions;
//   - its first review is due within 3 days, like any new card: that review is the proof. After it,
//     the card comes back only when the scheduler says: the second early review that a taught
//     concept gets (within 9 days) is not booked. That is the light schedule;
//   - a lesson that teaches something built on it is told the learner already knows it, and recaps
//     it in a sentence or two (`lessons/tasks.ts`). That is the brief teaching.
// A pretest receipt never counts towards mastery. A missed review of such a concept puts it back
// into the lessons (`teachAfterAll`), and its lesson then gives it a card of its own.
import { and, asc, contentVersions, desc, eq, gte, inArray, lessons, levels, nodes, receipts, reviewCards, skills, stamp, unitChecks, units, type TeachingPlanEntryJson, type Tx, type UnitCheckAnswerJson, type UnitCheckAssumedJson, type UnitCheckOutcomeJson, type UnitCheckResultJson, type UnitCheckStatus } from '@pace/db';
import { defaultTeachingPlan, groupIntoLessons } from '../lessons/plan';
import type { ReviewItem } from '../lessons/schema';
import { scheduleParams } from '../scheduling/fitStore';
import { DEFAULT_RETENTION, firstSchedule, SCHEDULER_ID } from '../scheduling/fsrs';
import type { DbLike } from '../tasks/types';
import { asAssumedJson, gapConceptKeys, isBelowStart, planGapLessons, recordAssumedAnswers, shownConcepts, startUnitId, unitAssumed } from './gapStore';
import { isAssumedId, shareCheck } from './gaps';
import type { PlacementItem } from './items';
import { pickTargets, PRETEST_CAP, settleCheck, type PretestNode } from './pretest';

export type UnitCheckRow = typeof unitChecks.$inferSelect;
type LessonRow = typeof lessons.$inferSelect;
type NodeRow = typeof nodes.$inferSelect;
type ReceiptRow = typeof receipts.$inferSelect;
type CardRow = typeof reviewCards.$inferSelect;

/** While a unit's check is in one of these states, the unit's lessons are not written: what they teach depends on its answers. */
export const CHECK_HOLDS: readonly UnitCheckStatus[] = ['preparing', 'ready'];
const UNSTARTED_LESSON = ['queued', 'generating', 'ready'];
const MIN_TARGET_MINUTES = 10;

/** What a check's content version holds: its questions, and the review question for each concept, in the shape a review card reads. */
export interface PretestBody {
  items: PlacementItem[];
  review_items: ReviewItem[];
  exercises: never[];
  segments: never[];
  variant_templates: never[];
}

/** The id of a concept's review question inside a check's content version. */
export const pretestReviewId = (nodeKey: string): string => `rv_${nodeKey}`.slice(0, 24);

export function getUnitCheck(db: DbLike, id: string): UnitCheckRow {
  const row = db.select().from(unitChecks).where(eq(unitChecks.id, id)).get();
  if (!row) throw new Error('That check no longer exists.');
  return row;
}

export function unitCheckOf(db: DbLike, unitId: string): UnitCheckRow | undefined {
  return db.select().from(unitChecks).where(eq(unitChecks.unitId, unitId)).get();
}

/** The newest content version of a check, whatever its state. */
export function pretestVersion(db: DbLike, checkId: string) {
  return db.select().from(contentVersions).where(and(eq(contentVersions.ownerId, checkId), eq(contentVersions.kind, 'pretest'))).orderBy(desc(contentVersions.version)).get();
}

/** The questions a check may ask: only those of a published version, which has passed the blind solve and the review. */
export function pretestItems(db: DbLike, checkId: string): { versionId: string; body: PretestBody } | null {
  const version = pretestVersion(db, checkId);
  return version && version.status === 'published' ? { versionId: version.id, body: version.body as PretestBody } : null;
}

/**
 * What every check of a skill has found, concept by concept. Only finished checks count: an answer
 * in a check that is still open has not been acted on yet.
 */
export function checkOutcomes(db: DbLike, skillId: string): Map<string, UnitCheckOutcomeJson> {
  const out = new Map<string, UnitCheckOutcomeJson>();
  for (const check of db.select().from(unitChecks).where(and(eq(unitChecks.skillId, skillId), eq(unitChecks.status, 'done'))).all()) {
    // An answer about an earlier level is about no concept of the course: it is kept apart (`level_gaps`).
    for (const a of check.answers) if (!isAssumedId(a.nodeKey)) out.set(a.nodeKey, a.outcome);
  }
  // A concept that is in the course because of a gap is there for a miss: a method among them starts at the lowest rung.
  for (const key of gapConceptKeys(db, skillId)) if (!out.has(key)) out.set(key, 'missed');
  return out;
}

/** True for an answer that says the concept is to be taught from the start: a miss, "I don't know", or a right answer a later review overturned. */
const missedOutcome = (outcome: UnitCheckOutcomeJson | undefined): boolean => outcome === 'missed' || outcome === 'idk' || outcome === 'overturned';

/**
 * A concept's teaching plan, given what a check found. A method the learner missed starts its
 * ladder at the lowest rung (spec/09 §9.5), whatever else suggested a higher one. For a concept
 * that is not a method there is no ladder to move; it is simply taught in full.
 */
export function planAfterCheck(node: Pick<NodeRow, 'nodeKey' | 'kind' | 'viz'>, outcome: UnitCheckOutcomeJson | undefined, base?: TeachingPlanEntryJson): TeachingPlanEntryJson {
  const entry = base ?? defaultTeachingPlan(node);
  return missedOutcome(outcome) && node.kind === 'procedure' ? { ...entry, ladder_start: 'L1' } : entry;
}

interface UnitFacts {
  nodes: NodeRow[];
  unitLessons: LessonRow[];
  /** The unit's lessons that teach new concepts and have not been started. */
  holders: LessonRow[];
  open: Set<string>;
  taughtHere: Set<string>;
  known: Set<string>;
  /** Concepts on a strand that placement showed at their level or above. */
  shown: Set<string>;
}

/** Everything the picking rule needs to know about one unit, read from the course as it stands. */
function unitFacts(db: DbLike, skillId: string, unitId: string): UnitFacts {
  const nodeRows = db.select().from(nodes).where(eq(nodes.skillId, skillId)).all();
  const live = nodeRows.filter((n) => n.state !== 'retired');
  const lessonRows = db.select().from(lessons).where(eq(lessons.skillId, skillId)).orderBy(asc(lessons.order)).all();
  const unitLessons = lessonRows.filter((l) => l.unitId === unitId);
  const holders = unitLessons.filter((l) => l.purpose === 'new' && UNSTARTED_LESSON.includes(l.status));
  const graded = db.select({ nodeKey: receipts.nodeKey, kind: receipts.kind, grade: receipts.grade }).from(receipts).where(eq(receipts.skillId, skillId)).all().filter((r) => r.grade !== 'ungradable');
  const answered = new Set(graded.map((r) => r.nodeKey));
  const liveKeys = new Set(live.map((n) => n.nodeKey));
  const open = new Set(holders.flatMap((l) => l.nodeKeys).filter((k) => liveKeys.has(k) && !answered.has(k)));
  const taughtHere = new Set<string>([
    ...graded.filter((r) => r.kind === 'encode').map((r) => r.nodeKey),
    ...lessonRows.filter((l) => l.status === 'started' || l.status === 'done').flatMap((l) => l.nodeKeys),
    // Planned for another unit and not started yet: `requires` only points back, so that unit comes before this one.
    ...lessonRows.filter((l) => l.unitId !== unitId && UNSTARTED_LESSON.includes(l.status)).flatMap((l) => l.nodeKeys),
  ]);
  const outcomes = checkOutcomes(db, skillId);
  const known = new Set<string>([
    ...[...outcomes.entries()].filter(([, outcome]) => outcome === 'known').map(([key]) => key),
    // Skipped after passing its proof questions: the learner showed they know it.
    ...nodeRows.filter((n) => n.state === 'retired' && n.retired?.reason === 'skipped_with_proof').map((n) => n.nodeKey),
  ]);
  return { nodes: live, unitLessons, holders, open, taughtHere, known, shown: shownConcepts(db, skillId, live) };
}

const asPretestNode = (n: NodeRow): PretestNode => ({ key: n.nodeKey, order: n.order, requires: n.edges.requires });

/** The concepts a check for this unit would ask about now, deepest first. Empty when there is nothing to ask. */
export function unitTargets(db: DbLike, skillId: string, unitId: string): string[] {
  const facts = unitFacts(db, skillId, unitId);
  // A skipped concept is known, but it is no longer a concept of the course: it is passed to the rule only as "known".
  const retired = db.select().from(nodes).where(and(eq(nodes.skillId, skillId), eq(nodes.state, 'retired'))).all();
  return pickTargets({ nodes: [...facts.nodes, ...retired].map(asPretestNode), open: facts.open, taughtHere: facts.taughtHere, known: facts.known, shown: facts.shown });
}

/** What a check for a unit would ask, in asking order: first about earlier levels, then about the unit's own concepts. */
export interface UnitCheckPlan {
  /** Every question's target, in the order asked. */
  targets: string[];
  /** The statements about earlier levels among them. Empty for a check that asks none. */
  assumed: UnitCheckAssumedJson[];
}

/**
 * Everything a check for this unit would ask about now. The unit's own concepts are picked as
 * always (`unitTargets`); statements its level takes for granted from below are added where the
 * learner has shown nothing about them yet (`unitAssumed`), and the check's five places are shared
 * out (`shareCheck`). A unit of a level beneath the start is asked nothing: it is in the course
 * because of a miss.
 */
export function unitCheckPlan(db: DbLike, skillId: string, unitId: string): UnitCheckPlan {
  const unit = db.select({ levelId: units.levelId }).from(units).where(eq(units.id, unitId)).get();
  if (!unit || isBelowStart(db, skillId, unit.levelId)) return { targets: [], assumed: [] };
  const facts = unitFacts(db, skillId, unitId);
  const shared = shareCheck(unitTargets(db, skillId, unitId), unitAssumed(db, skillId, unitId, facts.open), PRETEST_CAP);
  return { targets: [...shared.assumed.map((a) => a.id), ...shared.own], assumed: shared.assumed.map(asAssumedJson) };
}

/**
 * Whether the unit this lesson belongs to should get a check now, and what it would ask.
 *
 * A check is made only at the start of a unit the learner reaches while they have a lesson to be
 * getting on with: the questions are written during that lesson, so nobody waits for them. So:
 *   - the lesson teaches new concepts, and nothing of its unit is written, under way or done;
 *   - the unit has had no check yet;
 *   - the learner has a lesson under way in this course. The unit a course starts in therefore has
 *     no check: its first lesson is written straight away, as before;
 *   - there is something to ask.
 * Returns what to ask about, or null when no check is due.
 */
export function unitCheckDue(db: DbLike, lesson: LessonRow): UnitCheckPlan | null {
  if (lesson.purpose !== 'new' || lesson.status !== 'queued' || lesson.currentVersionId) return null;
  if (unitCheckOf(db, lesson.unitId)) return null;
  const all = db.select().from(lessons).where(eq(lessons.skillId, lesson.skillId)).all();
  const ofUnit = all.filter((l) => l.unitId === lesson.unitId && l.purpose === 'new');
  if (ofUnit.some((l) => l.status !== 'queued' || l.currentVersionId)) return null;
  if (!all.some((l) => l.status === 'started')) return null;
  const plan = unitCheckPlan(db, lesson.skillId, lesson.unitId);
  return plan.targets.length > 0 ? plan : null;
}

/**
 * True for the check that stands beside a course's first lesson: the check of the unit the course
 * starts in, asking only about earlier levels. A unit has one check, and the other rule never gives
 * that unit one (`unitCheckDue` needs a lesson under way), so this is read from the check itself and
 * nothing more is stored.
 *
 * It differs from every other check in one thing: it holds nothing. The unit's lessons are written
 * and can be started while it is being prepared, on offer or half taken. It asks only about earlier
 * levels, so no answer to it changes what those lessons teach.
 */
export function standsBeside(db: DbLike, check: Pick<UnitCheckRow, 'skillId' | 'unitId' | 'targets'>): boolean {
  return check.targets.length > 0 && check.targets.every(isAssumedId) && startUnitId(db, check.skillId) === check.unitId;
}

/**
 * Whether a course gets a check beside its first lesson, and what it would ask.
 *
 * Only a course that starts above its lowest level, and only when its starting level takes something
 * for granted that the learner has shown nothing about and that the unit it starts in needs: the same
 * rule every unit's check uses (`unitAssumed`). The unit's own concepts are not asked about: nothing
 * has been taught yet. With no concept of the unit competing for a place, all of the check's places
 * are open to statements about earlier levels.
 * Returns null when there is nothing to ask, or the unit has (or had) a check already.
 */
export function startCheckDue(db: DbLike, skillId: string): { unitId: string; plan: UnitCheckPlan } | null {
  const unitId = startUnitId(db, skillId);
  if (!unitId || unitCheckOf(db, unitId)) return null;
  // Only before anything of the unit has been studied: afterwards the next unit's check asks, as it always did.
  const unitLessons = db.select().from(lessons).where(eq(lessons.unitId, unitId)).all().filter((l) => l.purpose === 'new');
  if (unitLessons.length === 0 || unitLessons.some((l) => l.status === 'started' || l.status === 'done')) return null;
  const assumed = unitAssumed(db, skillId, unitId, unitFacts(db, skillId, unitId).open, PRETEST_CAP);
  return assumed.length > 0 ? { unitId, plan: { targets: assumed.map((a) => a.id), assumed: assumed.map(asAssumedJson) } } : null;
}

/**
 * True when the check beside a course's first lessons has nothing left to stand beside: every
 * lesson of the unit the course started in has been taken. A check nobody began is then no longer
 * offered, and one that was begun ends on what was answered.
 */
export function startCheckIsOver(db: DbLike, check: Pick<UnitCheckRow, 'skillId' | 'unitId' | 'targets'>): boolean {
  if (!standsBeside(db, check)) return false;
  return !db.select({ status: lessons.status, purpose: lessons.purpose }).from(lessons).where(eq(lessons.unitId, check.unitId)).all().some((l) => l.purpose === 'new' && l.status !== 'done');
}

/** Starts a unit's check: its questions are still to be written. `assumed` are the statements about earlier levels among `targets`, if any. */
export function createUnitCheck(tx: Tx, lesson: Pick<LessonRow, 'skillId' | 'unitId'>, profileId: string, targets: string[], now: number, assumed: UnitCheckAssumedJson[] = []): UnitCheckRow {
  const meta = stamp(now);
  tx.insert(unitChecks)
    .values({ ...meta, profileId, skillId: lesson.skillId, unitId: lesson.unitId, status: 'preparing', targets, assumed: assumed.length > 0 ? assumed : null, answers: [], pending: null, result: null, endedAt: null })
    .run();
  return getUnitCheck(tx, meta.id);
}

/**
 * True while this lesson must not be written: its unit's check has not been taken, passed over or given up on.
 * The check beside a course's first lesson never holds anything (`standsBeside`).
 */
export function heldForCheck(db: DbLike, lesson: Pick<LessonRow, 'unitId' | 'purpose'>): boolean {
  if (lesson.purpose !== 'new') return false;
  const check = unitCheckOf(db, lesson.unitId);
  return !!check && CHECK_HOLDS.includes(check.status) && !standsBeside(db, check);
}

/**
 * Ends a check without asking (or without finishing) it: the questions were not ready in time or
 * could not be written (`not_ready`), or the learner passed it over. The unit's lessons stay exactly
 * as they were planned. Returns false when the check had already ended.
 */
export function closeUnitCheck(tx: Tx, checkId: string, status: 'not_ready' | 'passed_over', now: number): boolean {
  const res = tx
    .update(unitChecks)
    .set({ status, pending: null, endedAt: now, updatedAt: now })
    .where(and(eq(unitChecks.id, checkId), inArray(unitChecks.status, [...CHECK_HOLDS])))
    .run();
  return res.changes > 0;
}

/** The review question a concept's card asks when a check finds it already known: the concept's own question from the course map. */
export function pretestReviewItem(node: Pick<NodeRow, 'nodeKey' | 'probe' | 'rubric' | 'practice'>): ReviewItem {
  // A method with a template is reviewed with a fresh generated problem, which code checks.
  if (node.practice?.variant_template) return { id: pretestReviewId(node.nodeKey), node_id: node.nodeKey, source: 'variant_template', prompt_md: null, rubric: [] };
  return {
    id: pretestReviewId(node.nodeKey),
    node_id: node.nodeKey,
    source: 'prompt',
    prompt_md: node.probe,
    // The map's rubric says which criterion is the core one; a review item also says what each is worth.
    rubric: node.rubric.slice(0, 6).map((r) => ({ id: r.id, criterion: r.criterion, points: r.core ? 2 : 1, core: r.core })),
  };
}

export interface CheckApplied {
  /** Lessons whose contents changed or that are new: anything being written for them is out of date. */
  changedLessonIds: string[];
  removedLessonIds: string[];
  /** Statements about earlier levels that were missed: something is gone over before the unit. */
  gaps: string[];
}

/** Drafts written for a lesson as it was are no longer its content. */
function dropDrafts(tx: Tx, lessonId: string, now: number): void {
  tx.update(contentVersions).set({ status: 'superseded', updatedAt: now }).where(eq(contentVersions.ownerId, lessonId)).run();
}

const nextLessonKey = (tx: Tx, skillId: string): number =>
  Math.max(0, ...tx.select({ key: lessons.lessonKey }).from(lessons).where(eq(lessons.skillId, skillId)).all().map((l) => Number(l.key.replace(/^les/, '')) || 0)) + 1;

function shiftLessons(tx: Tx, levelId: string, order: number, by: number): void {
  for (const l of tx.select().from(lessons).where(and(eq(lessons.levelId, levelId), gte(lessons.order, order))).all()) {
    tx.update(lessons).set({ order: l.order + by }).where(eq(lessons.id, l.id)).run();
  }
}

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Finishes a check and acts on its answers:
 *   - a concept answered fully right leaves the unit's lessons and gets a review card;
 *   - everything else that was planned for the unit is grouped into lessons again, with what was
 *     missed first (as far as what it builds on allows) and a missed method's ladder at its lowest rung;
 *   - a concept that was not asked, or whose answer could not be read, is taught as it was planned.
 * With no answer that counts, the lessons are not touched at all.
 */
export function applyUnitCheck(tx: Tx, checkId: string, now: number, stoppedEarly: boolean): CheckApplied {
  const applied: CheckApplied = { changedLessonIds: [], removedLessonIds: [], gaps: [] };
  const check = getUnitCheck(tx, checkId);
  if (!CHECK_HOLDS.includes(check.status)) return applied;
  const facts = unitFacts(tx, check.skillId, check.unitId);
  const byKey = new Map(facts.nodes.map((n) => [n.nodeKey, n]));
  const pool = [...new Set(facts.holders.flatMap((l) => l.nodeKeys))].map((k) => byKey.get(k)).filter((n): n is NodeRow => n !== undefined);
  const inPool = new Set(pool.map((n) => n.nodeKey));
  const published = pretestItems(tx, check.id);
  // A right answer takes a concept out of the lessons only if its review can be booked: the review is what proves it.
  // Without a reviewed question to ask, or a rating to start from, the answer says nothing and the concept is taught.
  const reviewable = (a: UnitCheckAnswerJson): boolean => {
    // A right answer about an earlier level changes nothing, so it needs no review to stand on.
    if (a.outcome !== 'known' || isAssumedId(a.nodeKey)) return true;
    if (tx.select({ id: reviewCards.id }).from(reviewCards).where(and(eq(reviewCards.skillId, check.skillId), eq(reviewCards.nodeKey, a.nodeKey))).get()) return true;
    const receipt = a.receiptId ? tx.select({ rating: receipts.rating }).from(receipts).where(eq(receipts.id, a.receiptId)).get() : undefined;
    return !!published?.body.review_items.some((r) => r.node_id === a.nodeKey) && !!receipt?.rating;
  };
  const answers: UnitCheckAnswerJson[] = check.answers.map((a) => (reviewable(a) ? a : { ...a, outcome: 'ungradable' }));
  // Only an answer on a concept that is still planned for the unit can change anything.
  const outcomes = new Map(answers.filter((a) => inPool.has(a.nodeKey)).map((a) => [a.nodeKey, a.outcome]));
  const settled = settleCheck(
    pool.map((n) => ({ key: n.nodeKey, order: n.order, requires: n.edges.requires, row: n })),
    outcomes,
  );
  const counted = [...outcomes.values()].some((o) => o === 'known' || o === 'missed' || o === 'idk');
  // What the answers about earlier levels mean. A gap whose level is already mapped gets its lessons here, at no call.
  const below = recordAssumedAnswers(tx, check, answers, now);
  if (below.gaps.length > 0) planGapLessons(tx, check.skillId, now);
  applied.gaps = below.gaps;
  const result: UnitCheckResultJson = {
    known: settled.known.map((n) => n.key),
    teach: settled.teach.map((n) => n.key),
    stoppedEarly,
    ...(check.assumed?.length ? { below: { known: below.known, gaps: below.gaps } } : {}),
  };

  if (counted && facts.holders.length > 0) {
    const first = facts.holders[0]!;
    const planned = new Map(facts.holders.flatMap((l) => l.teachingPlan.map((p) => [p.node_id, p] as const)));
    // The lessons are split by the usual rule. A check only takes concepts out or moves them, so that can never need
    // more lessons than the unit had, unless its lessons were larger than the rule allows: replanning joins lessons for
    // a learner who is doing well. Then the lessons stay as they are, less the known concepts, each in the new order.
    const usual = groupIntoLessons(settled.teach.map((n) => n.row), Math.max(MIN_TARGET_MINUTES, first.targetMinutes));
    const place = new Map(settled.teach.map((n, i) => [n.key, i]));
    const kept = facts.holders
      .map((l) => l.nodeKeys.filter((k) => place.has(k)).sort((x, y) => place.get(x)! - place.get(y)!).map((k) => byKey.get(k)!))
      .filter((group) => group.length > 0);
    const groups = usual.length <= facts.holders.length ? usual : kept;
    groups.forEach((group, i) => {
      const keys = group.map((n) => n.nodeKey);
      const plan = group.map((n) => planAfterCheck(n, outcomes.get(n.nodeKey), planned.get(n.nodeKey)));
      // There is always a row: the groups are never more than the lessons the unit had.
      const lesson = facts.holders[i]!;
      if (sameList(lesson.nodeKeys, keys) && sameList(lesson.teachingPlan, plan)) return;
      dropDrafts(tx, lesson.id, now);
      tx.update(lessons)
        .set({ nodeKeys: keys, teachingPlan: plan, status: 'queued', title: null, currentVersionId: null, estMinutes: null, failure: null, revision: lesson.revision + 1, updatedAt: now })
        .where(eq(lessons.id, lesson.id))
        .run();
      applied.changedLessonIds.push(lesson.id);
    });
    for (const lesson of facts.holders.slice(groups.length)) {
      // Anything written for a lesson that leaves the course goes with it: content with no lesson behind it would make
      // the profile's export one that cannot be read back in. Nobody started the lesson, so nothing else points at it.
      tx.delete(contentVersions).where(and(eq(contentVersions.ownerId, lesson.id), eq(contentVersions.kind, 'lesson'))).run();
      tx.delete(lessons).where(eq(lessons.id, lesson.id)).run();
      applied.removedLessonIds.push(lesson.id);
    }
    for (const n of settled.known) startLightCard(tx, { ...check, answers }, n.row, published, now);
  }

  tx.update(unitChecks).set({ status: 'done', answers, pending: null, result, endedAt: now, updatedAt: now }).where(eq(unitChecks.id, check.id)).run();
  return applied;
}

/**
 * The review card of a concept a check found already known. It starts from the check answer, as a
 * card starts from a lesson's check, and its first review is due within 3 days. Nothing is booked if
 * the concept already has a card, or the check's content holds no reviewed question for it.
 */
function startLightCard(tx: Tx, check: UnitCheckRow, node: NodeRow, published: ReturnType<typeof pretestItems>, now: number): void {
  if (tx.select({ id: reviewCards.id }).from(reviewCards).where(and(eq(reviewCards.skillId, check.skillId), eq(reviewCards.nodeKey, node.nodeKey))).get()) return;
  const item = published?.body.review_items.find((r) => r.node_id === node.nodeKey);
  const answer = check.answers.find((a) => a.nodeKey === node.nodeKey && a.outcome === 'known');
  const receipt = answer?.receiptId ? tx.select().from(receipts).where(eq(receipts.id, answer.receiptId)).get() : undefined;
  if (!published || !item || !receipt?.rating) return;
  const scheduled = firstSchedule(receipt.createdAt, receipt.rating, DEFAULT_RETENTION, scheduleParams(tx, check.profileId));
  tx.insert(reviewCards)
    .values({ ...stamp(now), profileId: check.profileId, skillId: check.skillId, nodeKey: node.nodeKey, contentVersionId: published.versionId, reviewItemId: item.id, source: item.source, fsrs: scheduled.card, dueAt: scheduled.dueAt, scheduler: SCHEDULER_ID })
    .run();
}

/** True for a card that a check started: its concept has not had a lesson, and its question comes from the check's content. */
export function isCheckCard(db: DbLike, card: Pick<CardRow, 'contentVersionId'>): boolean {
  return db.select({ kind: contentVersions.kind }).from(contentVersions).where(eq(contentVersions.id, card.contentVersionId)).get()?.kind === 'pretest';
}

/**
 * A review of a concept that a check had found already known did not go fully right. The check's
 * answer did not hold up, so the concept is taught after all. The bar is the one the check itself
 * used: only a fully right answer counts as knowing it, so a part-right review sends it back as a
 * miss does. An answer that could not be read says nothing.
 *
 * Call inside the transaction that wrote the receipt. Does nothing for a card that did not come
 * from a check, and nothing the second time. Returns the new lesson's id, or null.
 */
export function teachAfterAll(tx: Tx, receipt: Pick<ReceiptRow, 'kind' | 'grade' | 'skillId' | 'nodeKey' | 'createdAt'>): string | null {
  if (receipt.kind !== 'review' || (receipt.grade !== 'lapsed' && receipt.grade !== 'partial')) return null;
  return teachCheckConcept(tx, receipt.skillId, receipt.nodeKey, receipt.createdAt);
}

/**
 * Puts a concept that a check had passed over back into the lessons: as the next one to teach in
 * its level (after anything it builds on that is still to be taught), with a method's ladder at its
 * lowest rung. Its card stays, so a sitting under way goes on as usual; the lesson's own check gives
 * it a new card later (`reviews/cards.ts`).
 *
 * Used when its review does not hold up (`teachAfterAll`), and when the learner reports a problem
 * with its review question: that card is set aside, so nothing else would ever check the concept.
 * Does nothing for a concept whose card did not come from a check, or that is already back in a lesson.
 */
export function teachCheckConcept(tx: Tx, skillId: string, nodeKey: string, now: number): string | null {
  const receipt = { skillId, nodeKey };
  const card = tx.select().from(reviewCards).where(and(eq(reviewCards.skillId, receipt.skillId), eq(reviewCards.nodeKey, receipt.nodeKey))).get();
  if (!card || !isCheckCard(tx, card)) return null;
  const node = tx.select().from(nodes).where(and(eq(nodes.skillId, receipt.skillId), eq(nodes.nodeKey, receipt.nodeKey))).get();
  if (!node || node.state === 'retired') return null;
  const levelLessons = tx.select().from(lessons).where(eq(lessons.levelId, node.levelId)).orderBy(asc(lessons.order)).all();
  const everywhere = tx.select({ nodeKeys: lessons.nodeKeys }).from(lessons).where(eq(lessons.skillId, receipt.skillId)).all();
  // Already back in a lesson: a second missed review changes nothing more.
  if (everywhere.some((l) => l.nodeKeys.includes(node.nodeKey))) return null;

  // The check's answer no longer stands.
  for (const check of tx.select().from(unitChecks).where(eq(unitChecks.skillId, receipt.skillId)).all()) {
    if (!check.answers.some((a) => a.nodeKey === node.nodeKey && a.outcome === 'known')) continue;
    const answers: UnitCheckAnswerJson[] = check.answers.map((a) => (a.nodeKey === node.nodeKey && a.outcome === 'known' ? { ...a, outcome: 'overturned' } : a));
    const result = check.result ? { ...check.result, known: check.result.known.filter((k) => k !== node.nodeKey), teach: [...check.result.teach, node.nodeKey] } : check.result;
    tx.update(unitChecks).set({ answers, result, updatedAt: now }).where(eq(unitChecks.id, check.id)).run();
  }

  const waiting = levelLessons.filter((l) => UNSTARTED_LESSON.includes(l.status));
  // After the last waiting lesson that teaches something it builds on; otherwise ahead of everything that is waiting.
  const behind = waiting.filter((l) => l.nodeKeys.some((k) => node.edges.requires.includes(k))).at(-1);
  const order = behind ? behind.order + 1 : (waiting[0]?.order ?? Math.max(-1, ...levelLessons.map((l) => l.order)) + 1);
  shiftLessons(tx, node.levelId, order, 1);
  const like = levelLessons.find((l) => l.unitId === node.unitId) ?? levelLessons[0];
  const minutes = like?.targetMinutes ?? Math.max(MIN_TARGET_MINUTES, tx.select({ m: skills.dailyMinutes }).from(skills).where(eq(skills.id, receipt.skillId)).get()?.m ?? MIN_TARGET_MINUTES);
  const meta = stamp(now);
  tx.insert(lessons)
    .values({
      ...meta,
      skillId: receipt.skillId,
      levelId: node.levelId,
      unitId: node.unitId,
      lessonKey: `les${nextLessonKey(tx, receipt.skillId)}`,
      order,
      purpose: 'new',
      nodeKeys: [node.nodeKey],
      targetMinutes: minutes,
      teachingPlan: [planAfterCheck(node, 'overturned')],
      status: 'queued',
    })
    .run();
  return meta.id;
}

/** Lessons that exist only because a review overturned a check's answer, and that nobody is writing yet. */
export function lessonsTaughtAfterAll(db: DbLike, skillId: string): LessonRow[] {
  const overturned = new Set([...checkOutcomes(db, skillId).entries()].filter(([, o]) => o === 'overturned').map(([k]) => k));
  if (overturned.size === 0) return [];
  return db
    .select()
    .from(lessons)
    .where(and(eq(lessons.skillId, skillId), eq(lessons.status, 'queued')))
    .orderBy(asc(lessons.order))
    .all()
    .filter((l) => l.purpose === 'new' && l.nodeKeys.length === 1 && overturned.has(l.nodeKeys[0]!));
}

/** A unit's title and its level's name, for telling the learner which unit a check belongs to. */
export function unitNames(db: DbLike, unitId: string): { unitTitle: string; levelName: string } {
  const unit = db.select().from(units).where(eq(units.id, unitId)).get();
  const level = unit ? db.select({ name: levels.name }).from(levels).where(eq(levels.id, unit.levelId)).get() : undefined;
  return { unitTitle: unit?.title ?? '', levelName: level?.name ?? '' };
}
