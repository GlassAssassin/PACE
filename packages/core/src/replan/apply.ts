// Carrying out a change the learner accepted (spec/09 §9.11). Each one is small surgery on the
// lessons that have not been started; a lesson that is under way or finished is never touched.
import { and, asc, contentVersions, eq, gte, inArray, lessons, nodes, skills, stamp, units, type Tx } from '@pace/db';
import { MASTERY_POLICIES } from '../catalog';
import { defaultTeachingPlan, teachingOrder } from '../lessons/plan';
import { checkOutcomes, planAfterCheck } from '../placement/pretestStore';
import { UNSTARTED } from './plan';
import type { ReplanAction, ReplanActionOf } from './schema';

type LessonRow = typeof lessons.$inferSelect;
type NodeRow = typeof nodes.$inferSelect;

export interface Applied {
  /** Lessons whose contents changed or that are new: anything being written for them is out of date. */
  changedLessonIds: string[];
  removedLessonIds: string[];
}

const unstarted = (tx: Tx, skillId: string): LessonRow[] =>
  tx.select().from(lessons).where(and(eq(lessons.skillId, skillId), inArray(lessons.status, [...UNSTARTED]))).orderBy(asc(lessons.order)).all();
const nodeRows = (tx: Tx, skillId: string, keys: string[]): NodeRow[] => (keys.length ? tx.select().from(nodes).where(and(eq(nodes.skillId, skillId), inArray(nodes.nodeKey, keys))).all() : []);
const nextLessonKey = (tx: Tx, skillId: string): number =>
  Math.max(0, ...tx.select({ key: lessons.lessonKey }).from(lessons).where(eq(lessons.skillId, skillId)).all().map((l) => Number(l.key.replace(/^les/, '')) || 0)) + 1;

/** Drafts written for a lesson as it was are no longer its content. */
function dropDrafts(tx: Tx, lessonId: string, now: number): void {
  tx.update(contentVersions).set({ status: 'superseded', updatedAt: now }).where(eq(contentVersions.ownerId, lessonId)).run();
}

/** Gives an unstarted lesson a new set of concepts and sends it back to be written. */
function resetLesson(tx: Tx, skillId: string, lesson: LessonRow, keys: string[], now: number, out: Applied, strong = false): void {
  if (keys.length === 0) {
    // Anything written for a lesson that leaves the course goes with it: content with no lesson behind it would make
    // the profile's export a file that cannot be read back in. Nobody started the lesson, so nothing else points at it.
    tx.delete(contentVersions).where(and(eq(contentVersions.ownerId, lesson.id), eq(contentVersions.kind, 'lesson'))).run();
    tx.delete(lessons).where(eq(lessons.id, lesson.id)).run();
    out.removedLessonIds.push(lesson.id);
    return;
  }
  const byKey = new Map(nodeRows(tx, skillId, keys).map((n) => [n.nodeKey, n]));
  const found = checkOutcomes(tx, skillId);
  dropDrafts(tx, lesson.id, now);
  tx.update(lessons)
    .set({
      nodeKeys: keys,
      // A learner who is doing well starts a procedure further up the ladder, with fewer worked examples.
      teachingPlan: keys.map((k) => planFor(byKey.get(k)!, strong, found)),
      status: 'queued',
      title: null,
      currentVersionId: null,
      estMinutes: null,
      failure: null,
      revision: lesson.revision + 1,
      updatedAt: now,
    })
    .where(eq(lessons.id, lesson.id))
    .run();
  out.changedLessonIds.push(lesson.id);
}

/**
 * A concept's teaching plan in a lesson that replanning writes again. A learner who is doing well starts a
 * method further up the ladder. What a unit's quick check found comes last, so replanning never undoes it:
 * a method the learner missed there still starts at the lowest rung.
 */
function planFor(node: NodeRow, strong: boolean, found: ReturnType<typeof checkOutcomes>) {
  const plan = { ...defaultTeachingPlan(node), ...(strong && node.kind === 'procedure' ? { ladder_start: 'L3' as const } : {}) };
  return planAfterCheck(node, found.get(node.nodeKey), plan);
}

/** Makes room at `order` in a level by moving every lesson from there on back by `by`. */
function shiftLessons(tx: Tx, levelId: string, order: number, by: number): void {
  for (const l of tx.select().from(lessons).where(and(eq(lessons.levelId, levelId), gte(lessons.order, order))).all()) {
    tx.update(lessons).set({ order: l.order + by }).where(eq(lessons.id, l.id)).run();
  }
}

function newLesson(tx: Tx, skillId: string, like: LessonRow, order: number, group: NodeRow[], purpose: 'new' | 'remediation', now: number, out: Applied, strong = false): void {
  const meta = stamp(now);
  tx.insert(lessons)
    .values({
      ...meta,
      skillId,
      levelId: group[0]!.levelId,
      unitId: group[0]!.unitId,
      lessonKey: `les${nextLessonKey(tx, skillId)}`,
      order,
      purpose,
      nodeKeys: group.map((n) => n.nodeKey),
      targetMinutes: like.targetMinutes,
      teachingPlan: group.map((n) => planFor(n, strong, checkOutcomes(tx, skillId))),
      status: 'queued',
    })
    .run();
  out.changedLessonIds.push(meta.id);
}

/** Takes concepts out of every unstarted lesson that holds them. Returns those lessons as they were. */
function removeFromLessons(tx: Tx, skillId: string, keys: string[], now: number, out: Applied): LessonRow[] {
  const holding = unstarted(tx, skillId).filter((l) => l.nodeKeys.some((k) => keys.includes(k)));
  for (const l of holding) resetLesson(tx, skillId, l, l.nodeKeys.filter((k) => !keys.includes(k)), now, out);
  return holding;
}

/** The skip itself, once its proof questions were passed: the concepts leave the plan. */
function skip(tx: Tx, skillId: string, a: ReplanActionOf<'skip_with_proof'>, now: number, out: Applied): void {
  tx.update(nodes)
    .set({ state: 'retired', retired: { reason: 'skipped_with_proof', at: now }, updatedAt: now })
    .where(and(eq(nodes.skillId, skillId), inArray(nodes.nodeKey, a.node_ids)))
    .run();
  removeFromLessons(tx, skillId, a.node_ids, now, out);
}

function compress(tx: Tx, skillId: string, a: ReplanActionOf<'compress'>, now: number, out: Applied): void {
  const holding = removeFromLessons(tx, skillId, a.node_ids, now, out);
  const first = holding[0];
  const ordered = teachingOrder(nodeRows(tx, skillId, a.node_ids));
  if (!first || ordered.length === 0) return;
  const count = Math.min(a.target_lessons, ordered.length);
  const size = Math.ceil(ordered.length / count);
  shiftLessons(tx, first.levelId, first.order, count);
  for (let i = 0; i < count; i++) {
    const group = ordered.slice(i * size, (i + 1) * size);
    if (group.length > 0) newLesson(tx, skillId, first, first.order + i, group, 'new', now, out, true);
  }
}

function remediate(tx: Tx, skillId: string, a: ReplanActionOf<'insert_remediation'>, now: number, out: Applied): void {
  const before = tx.select().from(nodes).where(and(eq(nodes.skillId, skillId), eq(nodes.nodeKey, a.before_node_id))).get();
  const lesson = unstarted(tx, skillId).find((l) => l.nodeKeys.includes(a.before_node_id));
  if (!before || !lesson) throw new Error('The lesson this was meant to come before has already been started.');
  // The replanner's own IDs (rn1) become the course's next free ones (n42).
  const taken = tx.select({ key: nodes.nodeKey }).from(nodes).where(eq(nodes.skillId, skillId)).all();
  let next = Math.max(0, ...taken.map((n) => Number(n.key.replace(/^n/, '')) || 0)) + 1;
  const rename = new Map(a.new_nodes.map((n) => [n.id, `n${next++}`]));
  const real = (ids: string[]): string[] => ids.map((id) => rename.get(id) ?? id);
  // Room in the unit's order, just ahead of the concept the new ones lead up to.
  for (const n of tx.select().from(nodes).where(and(eq(nodes.levelId, before.levelId), gte(nodes.order, before.order))).all()) {
    tx.update(nodes).set({ order: n.order + a.new_nodes.length }).where(eq(nodes.id, n.id)).run();
  }
  a.new_nodes.forEach((n, i) => {
    tx.insert(nodes)
      .values({
        ...stamp(now),
        skillId,
        levelId: before.levelId,
        unitId: before.unitId,
        nodeKey: rename.get(n.id)!,
        order: before.order + i,
        title: n.title,
        kind: n.kind,
        claim: n.claim,
        probe: n.probe,
        rubric: n.rubric,
        transferProbe: n.transfer_probe,
        edges: { requires: real(n.edges.requires), contrasts_with: real(n.edges.contrasts_with), analogous_to: real(n.edges.analogous_to) },
        threshold: n.threshold,
        strand: before.strand,
        viz: null,
        contrast: n.contrast,
        practice: null,
        masteryPolicy: MASTERY_POLICIES[n.mastery_policy]!,
        estMinutes: Math.round(n.est_minutes),
        exerciseTypes: n.exercise_types,
        toolsRequired: n.tools_required,
        misconceptionsAddressed: [...new Set([...n.misconceptions_addressed, ...a.misconception_tags])].slice(0, 10),
        state: 'untouched',
      })
      .run();
  });
  shiftLessons(tx, lesson.levelId, lesson.order, 1);
  newLesson(tx, skillId, lesson, lesson.order, nodeRows(tx, skillId, [...rename.values()]).sort((x, y) => x.order - y.order), 'remediation', now, out);
}

function reorder(tx: Tx, skillId: string, a: ReplanActionOf<'reorder'>, now: number, out: Applied): void {
  const unit = tx.select().from(units).where(and(eq(units.skillId, skillId), eq(units.unitKey, a.unit_id))).get();
  if (!unit) return;
  const rows = nodeRows(tx, skillId, a.node_order);
  // The concepts trade places among the positions they already hold.
  const slots = rows.map((n) => n.order).sort((x, y) => x - y);
  a.node_order.forEach((key, i) => tx.update(nodes).set({ order: slots[i]!, updatedAt: now }).where(and(eq(nodes.skillId, skillId), eq(nodes.nodeKey, key))).run());
  let at = 0;
  for (const l of unstarted(tx, skillId).filter((x) => x.unitId === unit.id)) {
    const mine = l.nodeKeys.filter((k) => a.node_order.includes(k));
    const fill = a.node_order.slice(at, at + mine.length);
    at += mine.length;
    const keys = [...l.nodeKeys.filter((k) => !a.node_order.includes(k)), ...fill];
    if (keys.join() !== l.nodeKeys.join()) resetLesson(tx, skillId, l, keys, now, out);
  }
}

/** Applies one accepted change. A skip is applied only by `applyAction` after its proof was passed. */
export function applyAction(tx: Tx, skillId: string, action: ReplanAction, now: number): Applied {
  const out: Applied = { changedLessonIds: [], removedLessonIds: [] };
  switch (action.action) {
    case 'skip_with_proof':
      skip(tx, skillId, action, now, out);
      break;
    case 'compress':
      compress(tx, skillId, action, now, out);
      break;
    case 'insert_remediation':
      remediate(tx, skillId, action, now, out);
      break;
    case 'reorder':
      reorder(tx, skillId, action, now, out);
      break;
    case 'adjust_pacing':
      // The plan counts study days; a lesson a day is the most it can ask for.
      tx.update(skills).set({ daysPerWeek: Math.max(1, Math.min(7, action.lessons_per_week)), updatedAt: now }).where(eq(skills.id, skillId)).run();
      break;
  }
  return out;
}
