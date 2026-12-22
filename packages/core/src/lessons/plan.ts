// Code decides which concepts go into which lesson and how each is taught (spec/09 §9.5).
// The builder only writes the lesson; it never chooses its own size, order or method.
import { asc, eq, lessons, nodes, stamp, units, type TeachingPlanEntryJson, type Tx } from '@pace/db';
import type { DbLike } from '../tasks/types';

type NodeRow = typeof nodes.$inferSelect;
export type LessonRow = typeof lessons.$inferSelect;

/** A lesson may run this far over the session length before a concept moves to the next lesson. */
const OVERRUN = 1.15;
const MAX_NODES_PER_LESSON = 4;
const MIN_TARGET_MINUTES = 10;

/** Orders one unit's nodes so every prerequisite comes first, keeping the map's order otherwise. */
export function teachingOrder(unitNodes: NodeRow[]): NodeRow[] {
  const remaining = [...unitNodes].sort((a, b) => a.order - b.order);
  const inUnit = new Set(remaining.map((n) => n.nodeKey));
  const placed = new Set<string>();
  const out: NodeRow[] = [];
  while (remaining.length > 0) {
    const i = remaining.findIndex((n) => n.edges.requires.every((r) => !inUnit.has(r) || placed.has(r)));
    // The map check forbids cycles, so there is always a next node; fall back to map order if not.
    const [next] = remaining.splice(i === -1 ? 0 : i, 1);
    out.push(next!);
    placed.add(next!.nodeKey);
  }
  return out;
}

/** Splits an ordered run of nodes into lessons that fit the session length. */
export function groupIntoLessons(ordered: NodeRow[], targetMinutes: number): NodeRow[][] {
  const groups: NodeRow[][] = [];
  let current: NodeRow[] = [];
  let minutes = 0;
  for (const n of ordered) {
    if (current.length > 0 && (minutes + n.estMinutes > targetMinutes * OVERRUN || current.length >= MAX_NODES_PER_LESSON)) {
      groups.push(current);
      current = [];
      minutes = 0;
    }
    current.push(n);
    minutes += n.estMinutes;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

/**
 * The teaching plan for one node (DECISIONS §2.9). Until the learner profile and personal
 * experiments exist (Phase 2), these are the defaults: examples first, a diagram where the map says
 * the idea has a visual shape, the ladder from its first rung, and the hint ladder after a miss.
 */
export function defaultTeachingPlan(node: Pick<NodeRow, 'nodeKey' | 'kind' | 'viz'>): TeachingPlanEntryJson {
  return {
    node_id: node.nodeKey,
    sequencing: 'example_first',
    primary_format: node.viz ? 'visual' : 'text',
    ladder_start: node.kind === 'procedure' ? 'L1' : null,
    feedback_condition: 'hint_ladder',
  };
}

const lessonNumber = (key: string): number => Number(key.replace(/^les/, '')) || 0;

/**
 * Creates the lesson rows for a level that has just been mapped. Lessons the level had before are
 * replaced; this runs in the same transaction that replaced the level's nodes.
 */
export function planLessons(tx: Tx, skillId: string, levelId: string, targetMinutes: number, now: number): number {
  tx.delete(lessons).where(eq(lessons.levelId, levelId)).run();
  const taken = tx.select({ key: lessons.lessonKey }).from(lessons).where(eq(lessons.skillId, skillId)).all();
  let next = Math.max(0, ...taken.map((l) => lessonNumber(l.key))) + 1;
  const unitRows = tx.select().from(units).where(eq(units.levelId, levelId)).orderBy(asc(units.order)).all();
  const nodeRows = tx.select().from(nodes).where(eq(nodes.levelId, levelId)).all();
  const target = Math.max(MIN_TARGET_MINUTES, targetMinutes);
  let order = 0;
  for (const unit of unitRows) {
    const ordered = teachingOrder(nodeRows.filter((n) => n.unitId === unit.id));
    for (const group of groupIntoLessons(ordered, target)) {
      tx.insert(lessons)
        .values({
          ...stamp(now),
          skillId,
          levelId,
          unitId: unit.id,
          lessonKey: `les${next++}`,
          order: order++,
          purpose: 'new',
          nodeKeys: group.map((n) => n.nodeKey),
          targetMinutes: target,
          teachingPlan: group.map(defaultTeachingPlan),
          status: 'queued',
        })
        .run();
    }
  }
  return order;
}

export function getLesson(db: DbLike, lessonId: string): LessonRow {
  const row = db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
  if (!row) throw new Error('That lesson no longer exists.');
  return row;
}

export function levelLessons(db: DbLike, levelId: string): LessonRow[] {
  return db.select().from(lessons).where(eq(lessons.levelId, levelId)).orderBy(asc(lessons.order)).all();
}
