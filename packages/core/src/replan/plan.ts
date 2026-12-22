// What the replanner is told, and the rules its answer must meet (spec/09 §9.11). Code works out
// every number and decides what may be touched: only concepts whose lessons have not been started.
import { and, asc, desc, eq, inArray, lessons, levels, nodes, receipts, skills, units, type NodeState } from '@pace/db';
import { currentCapabilities } from '../catalog';
import { currentMap } from '../course/tasks';
import { checkKey, checkRubric } from '../lessons/checks';
import { teachingDefaults } from '../profile/traits';
import type { DbLike } from '../tasks/types';
import type { ReplanAction, ReplanOutput } from './schema';

type NodeRow = typeof nodes.$inferSelect;
type LessonRow = typeof lessons.$inferSelect;

/** A lesson in one of these states has not been started: its concepts may still be moved, merged or skipped. */
export const UNSTARTED = ['queued', 'generating', 'ready'] as const;
const isUnstarted = (l: Pick<LessonRow, 'status'>): boolean => (UNSTARTED as readonly string[]).includes(l.status);
const DAY = 86_400_000;

const statusOf = (state: NodeState): string => (state === 'untouched' || state === 'frontier' ? 'not_started' : state === 'retired' ? 'skipped' : state);

export interface CourseShape {
  nodes: NodeRow[];
  lessons: LessonRow[];
  unitRows: (typeof units.$inferSelect)[];
  levelRows: (typeof levels.$inferSelect)[];
  /** Keys of concepts whose lessons have not been started. */
  eligible: Set<string>;
  /** Keys of concepts the learner has met in a lesson. A topic skipped by proof was never taught here, so it is not one. */
  taught: Set<string>;
}

/** The mapped part of a skill's course, as rows. */
export function courseShape(db: DbLike, skillId: string): CourseShape {
  const map = currentMap(db, skillId);
  const levelRows = map ? db.select().from(levels).where(eq(levels.mapId, map.id)).orderBy(asc(levels.order)).all() : [];
  const levelIds = levelRows.map((l) => l.id);
  // Everything is put in the order the learner meets it: level by level, then by position within the level.
  const levelAt = new Map(levelIds.map((id, i) => [id, i]));
  const inCourseOrder = <T extends { levelId: string; order: number }>(rows: T[]): T[] => rows.sort((a, b) => levelAt.get(a.levelId)! - levelAt.get(b.levelId)! || a.order - b.order);
  const unitRows = levelIds.length ? inCourseOrder(db.select().from(units).where(inArray(units.levelId, levelIds)).all()) : [];
  const nodeRows = levelIds.length ? inCourseOrder(db.select().from(nodes).where(inArray(nodes.levelId, levelIds)).all()) : [];
  const lessonRows = levelIds.length ? inCourseOrder(db.select().from(lessons).where(inArray(lessons.levelId, levelIds)).all()) : [];
  const live = new Set(nodeRows.filter((n) => n.state !== 'retired').map((n) => n.nodeKey));
  const eligible = new Set(lessonRows.filter(isUnstarted).flatMap((l) => l.nodeKeys).filter((k) => live.has(k)));
  const taught = new Set(lessonRows.filter((l) => l.status === 'started' || l.status === 'done').flatMap((l) => l.nodeKeys).filter((k) => live.has(k)));
  return { nodes: nodeRows, lessons: lessonRows, unitRows, levelRows, eligible, taught };
}

interface Tally {
  recalled: number;
  partial: number;
  lapsed: number;
}

export interface NodePerformance {
  node_id: string;
  first_attempts: Tally;
  reviews: Tally;
  /** Misses among the node's four latest reviews. */
  lapses_in_last_4_reviews: number;
  /** Misses the learner was sure about (70 or more). */
  confident_misses: number;
  told: number;
  misconceptions: { tag: string; times: number }[];
}

/** How the learner has done on each concept they have met, counted from receipts. */
export function recentPerformance(db: DbLike, skillId: string, now: number): NodePerformance[] {
  const rows = db
    .select()
    .from(receipts)
    .where(and(eq(receipts.skillId, skillId), inArray(receipts.kind, ['encode', 'review'])))
    .orderBy(desc(receipts.createdAt), desc(receipts.id))
    .all()
    // A question the learner added through the tutor is filed under a key of its own, not a concept's: it says nothing about the plan.
    .filter((r) => r.grade !== 'ungradable' && now - r.createdAt <= 90 * DAY && !r.nodeKey.startsWith('added:'));
  const byNode = new Map<string, typeof rows>();
  for (const r of rows) byNode.set(r.nodeKey, [...(byNode.get(r.nodeKey) ?? []), r]);
  const tally = (list: typeof rows): Tally => ({
    recalled: list.filter((r) => r.grade === 'recalled').length,
    partial: list.filter((r) => r.grade === 'partial').length,
    lapsed: list.filter((r) => r.grade === 'lapsed').length,
  });
  return [...byNode.entries()].slice(0, 40).map(([nodeKey, list]) => {
    const reviews = list.filter((r) => r.kind === 'review');
    const tags = new Map<string, number>();
    for (const r of list) for (const tag of r.misconceptions) tags.set(tag, (tags.get(tag) ?? 0) + 1);
    return {
      node_id: nodeKey,
      first_attempts: tally(list.filter((r) => r.kind === 'encode')),
      reviews: tally(reviews),
      lapses_in_last_4_reviews: reviews.slice(0, 4).filter((r) => r.grade === 'lapsed').length,
      confident_misses: list.filter((r) => r.grade === 'lapsed' && (r.confidence ?? 0) >= 70).length,
      told: list.filter((r) => r.told).length,
      misconceptions: [...tags.entries()].map(([tag, times]) => ({ tag, times })),
    };
  });
}

/** Signs, read from receipts alone, that the plan should be looked at (prompt 10, "Runs"). */
export function replanSignals(db: DbLike, skillId: string, now: number): { struggling: string[] } {
  return {
    struggling: recentPerformance(db, skillId, now)
      .filter((p) => p.lapses_in_last_4_reviews >= 2 || p.misconceptions.some((m) => m.times >= 3))
      .map((p) => p.node_id),
  };
}

export interface ReplanInput {
  course: {
    levels: {
      id: string;
      title: string;
      units: { id: string; title: string; nodes: { id: string; title: string; kind: string; status: string; strand: string; requires: string[]; claim: string }[] }[];
    }[];
  };
  eligible_node_ids: string[];
  recent_performance: NodePerformance[];
  pacing: { planned_lessons_per_week: number; actual_lessons_per_week: number; lessons_not_started: number; deadline_status: 'on_track' | 'behind' | 'ahead' | 'no_deadline' };
  learner_request: string | null;
  learner: { chunk_size: number; target_success: number; session_minutes: number; goal: string };
  node_schema_example: unknown;
}

const NODE_EXAMPLE = {
  id: 'rn1',
  title: 'A short, plain title',
  kind: 'concept',
  claim: 'The one idea, stated precisely, set against the wrong idea it replaces.',
  probe: 'A question that can only be answered by someone who holds the idea.',
  rubric: [
    { id: 'c1', criterion: 'States the idea', core: true },
    { id: 'c2', criterion: 'Says why the wrong idea fails', core: false },
  ],
  transfer_probe: null,
  edges: { requires: ['n3'], contrasts_with: [], analogous_to: [] },
  threshold: false,
  strand: 'the strand of the concept it follows',
  level_id: 'the level of before_node_id',
  unit_id: 'the unit of before_node_id',
  est_minutes: 12,
  exercise_types: ['free_recall'],
  tools_required: [],
  misconceptions_addressed: ['the_tag'],
  mastery_policy: 'default_concept',
  viz: null,
  contrast: null,
  practice: null,
};

export function replanInput(db: DbLike, skillId: string, learnerRequest: string | null, now: number): ReplanInput {
  const skill = db.select().from(skills).where(eq(skills.id, skillId)).get();
  if (!skill) throw new Error('That skill no longer exists.');
  const shape = courseShape(db, skillId);
  const mapped = shape.levelRows.filter((l) => shape.nodes.some((n) => n.levelId === l.id));
  const done = shape.lessons.filter((l) => l.status === 'done' && now - l.updatedAt <= 14 * DAY).length;
  const waiting = shape.lessons.filter(isUnstarted).length;
  let deadline: ReplanInput['pacing']['deadline_status'] = 'no_deadline';
  const due = skill.deadline ? Date.parse(skill.deadline) : NaN;
  if (Number.isFinite(due)) {
    const needed = waiting / Math.max(0.1, (due - now) / (7 * DAY));
    deadline = needed > skill.daysPerWeek * 1.15 ? 'behind' : needed < skill.daysPerWeek * 0.6 ? 'ahead' : 'on_track';
  }
  return {
    course: {
      levels: mapped.map((level) => ({
        id: level.levelKey,
        title: level.name,
        units: shape.unitRows
          .filter((u) => u.levelId === level.id)
          .map((u) => ({
            id: u.unitKey,
            title: u.title,
            nodes: shape.nodes
              .filter((n) => n.unitId === u.id)
              .map((n) => ({ id: n.nodeKey, title: n.title, kind: n.kind, status: statusOf(n.state), strand: n.strand, requires: n.edges.requires, claim: n.claim.slice(0, 400) })),
          })),
      })),
    },
    eligible_node_ids: [...shape.eligible],
    recent_performance: recentPerformance(db, skillId, now),
    pacing: { planned_lessons_per_week: skill.daysPerWeek, actual_lessons_per_week: Math.round((done / 2) * 10) / 10, lessons_not_started: waiting, deadline_status: deadline },
    learner_request: learnerRequest,
    learner: { chunk_size: teachingDefaults(db, skill.profileId).chunk_size, target_success: teachingDefaults(db, skill.profileId).target_success_rate, session_minutes: skill.dailyMinutes, goal: skill.goal },
    node_schema_example: NODE_EXAMPLE,
  };
}

const duplicates = (ids: string[]): string[] => [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];

/** Every node an action would change, for telling two actions on the same node apart. */
function touched(a: ReplanAction): string[] {
  switch (a.action) {
    case 'skip_with_proof':
    case 'compress':
      return a.node_ids;
    case 'reorder':
      return a.node_order;
    default:
      return [];
  }
}

/** The rules a replanner's answer must meet before the learner is shown it. Problems go back for a repair. */
export function checkReplan(out: ReplanOutput, shape: CourseShape): string[] {
  const issues: string[] = [];
  const byKey = new Map(shape.nodes.map((n) => [n.nodeKey, n]));
  const unitKey = new Map(shape.unitRows.map((u) => [u.id, u.unitKey]));
  const levelKey = new Map(shape.levelRows.map((l) => [l.id, l.levelKey]));
  const capabilities = currentCapabilities();
  const eligible = (at: string, ids: string[]): void => {
    for (const id of ids) if (!shape.eligible.has(id)) issues.push(`${at}: "${id}" is not in eligible_node_ids`);
    for (const d of duplicates(ids)) issues.push(`${at}: "${d}" is listed twice`);
  };

  if (out.actions.length === 0) {
    if (out.no_change_reasons.length === 0) issues.push('no_change_reasons: say why nothing should change');
    if (out.learner_message_md.trim()) issues.push('learner_message_md: leave it empty when nothing changes');
  } else if (!out.learner_message_md.trim()) {
    issues.push('learner_message_md: say in 1 to 3 sentences what changes and why');
  }
  for (const d of duplicates(out.actions.flatMap(touched))) issues.push(`actions: "${d}" is changed by more than one action`);
  if (out.actions.filter((a) => a.action === 'adjust_pacing').length > 1) issues.push('actions: propose at most one adjust_pacing');

  out.actions.forEach((a, i) => {
    const at = `actions[${i}]`;
    if (a.action === 'skip_with_proof') {
      eligible(`${at}.node_ids`, a.node_ids);
      for (const d of duplicates(a.proof_items.map((p) => p.id))) issues.push(`${at}.proof_items: the id "${d}" is used twice`);
      for (const p of a.proof_items) {
        const where = `${at}.proof_items.${p.id}`;
        if (p.type !== 'free_recall' && p.type !== 'worked_problem') issues.push(`${where}.type: a proof item is free_recall or worked_problem`);
        if (!p.node_id || !a.node_ids.includes(p.node_id)) issues.push(`${where}.node_id: must be one of this action's node_ids`);
        if (p.hints.length > 0) issues.push(`${where}.hints: a proof item has no hints`);
        checkRubric(where, p.rubric, issues);
        checkKey(where, p, issues);
      }
      for (const id of a.node_ids) if (!a.proof_items.some((p) => p.node_id === id)) issues.push(`${at}.proof_items: no item tests "${id}"`);
    } else if (a.action === 'compress') {
      eligible(`${at}.node_ids`, a.node_ids);
      const rows = a.node_ids.map((id) => byKey.get(id)).filter((n) => n !== undefined);
      if (new Set(rows.map((n) => n.unitId)).size > 1) issues.push(`${at}.node_ids: compress nodes of one unit at a time`);
      const holding = shape.lessons.filter((l) => isUnstarted(l) && l.nodeKeys.some((k) => a.node_ids.includes(k)));
      if (holding.length > 0 && a.target_lessons >= holding.length) issues.push(`${at}.target_lessons: these nodes are already planned as ${holding.length} lessons; propose fewer or drop the action`);
      // Whole lessons that follow one another are merged. Anything else could put a topic ahead of one it depends on.
      for (const l of holding) {
        const left = l.nodeKeys.filter((k) => !a.node_ids.includes(k));
        if (left.length > 0) issues.push(`${at}.node_ids: ${left.map((k) => `"${k}"`).join(', ')} shares a planned lesson with these nodes; include it, or leave that lesson out`);
      }
      const places = holding.map((l) => shape.lessons.indexOf(l));
      if (places.length > 1 && places.at(-1)! - places[0]! !== places.length - 1) issues.push(`${at}.node_ids: these nodes are not planned one after another; compress a run of neighboring lessons`);
    } else if (a.action === 'insert_remediation') {
      const before = byKey.get(a.before_node_id);
      if (!before || !shape.eligible.has(a.before_node_id)) issues.push(`${at}.before_node_id: "${a.before_node_id}" is not in eligible_node_ids`);
      const own = new Set(a.new_nodes.map((n) => n.id));
      for (const d of duplicates(a.new_nodes.map((n) => n.id))) issues.push(`${at}.new_nodes: the id "${d}" is used twice`);
      for (const n of a.new_nodes) {
        const where = `${at}.new_nodes.${n.id}`;
        if (before && n.level_id !== levelKey.get(before.levelId)) issues.push(`${where}.level_id: expected "${levelKey.get(before.levelId)}", the level of before_node_id`);
        if (before && n.unit_id !== unitKey.get(before.unitId)) issues.push(`${where}.unit_id: expected "${unitKey.get(before.unitId)}", the unit of before_node_id`);
        if (n.kind === 'procedure' || n.practice) issues.push(`${where}: a remediation node is a concept or a fact with practice: null`);
        if (n.viz) issues.push(`${where}.viz: must be null`);
        if (n.rubric.filter((r) => r.core).length !== 1) issues.push(`${where}.rubric: exactly one criterion must be core`);
        for (const d of duplicates(n.rubric.map((r) => r.id))) issues.push(`${where}.rubric: the id "${d}" is used twice`);
        for (const t of n.exercise_types) if (!capabilities.exercise_types.includes(t)) issues.push(`${where}.exercise_types: "${t}" is not available on this device`);
        for (const field of ['requires', 'contrasts_with', 'analogous_to'] as const) {
          for (const ref of n.edges[field]) {
            if (ref === n.id) issues.push(`${where}.edges.${field}: a node can't refer to itself`);
            else if (!own.has(ref) && !byKey.has(ref)) issues.push(`${where}.edges.${field}: "${ref}" is not a node of this course`);
            else if (field !== 'requires') continue;
            // A new node may build on one listed before it, never on a later one: no loops, no prerequisite after its dependant.
            else if (own.has(ref) && a.new_nodes.findIndex((x) => x.id === ref) > a.new_nodes.indexOf(n)) issues.push(`${where}.edges.requires: "${ref}" comes after this node; list it first`);
            else if (byKey.has(ref) && !shape.taught.has(ref)) issues.push(`${where}.edges.requires: "${ref}" has not been taught yet; require the node the learner struggled with`);
          }
        }
        if (!n.edges.requires.some((ref) => shape.taught.has(ref))) issues.push(`${where}.edges.requires: must include the existing node the learner struggled with`);
      }
    } else if (a.action === 'reorder') {
      const unit = shape.unitRows.find((u) => u.unitKey === a.unit_id);
      if (!unit) {
        issues.push(`${at}.unit_id: "${a.unit_id}" is not a unit of this course`);
        return;
      }
      const movable = shape.nodes.filter((n) => n.unitId === unit.id && shape.eligible.has(n.nodeKey)).map((n) => n.nodeKey);
      const given = new Set(a.node_order);
      if (given.size !== a.node_order.length || given.size !== movable.length || movable.some((k) => !given.has(k))) {
        issues.push(`${at}.node_order: list every eligible node of ${a.unit_id} exactly once (${movable.join(', ')})`);
        return;
      }
      a.node_order.forEach((id, pos) => {
        for (const ref of byKey.get(id)?.edges.requires ?? []) {
          if (a.node_order.indexOf(ref) > pos) issues.push(`${at}.node_order: "${id}" requires "${ref}", which would now come after it`);
        }
      });
    }
  });
  return issues.slice(0, 20);
}

/** What a proposed change is, in plain words, for the learner. */
export function actionTitle(a: ReplanAction, shape: CourseShape): string {
  const title = (id: string): string => shape.nodes.find((n) => n.nodeKey === id)?.title ?? id;
  const list = (ids: string[]): string => {
    const names = ids.map((id) => `“${title(id)}”`);
    return names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
  };
  switch (a.action) {
    case 'skip_with_proof':
      return `Skip ${list(a.node_ids)} if you can answer ${a.proof_items.length} questions on ${a.node_ids.length === 1 ? 'it' : 'them'}`;
    case 'compress':
      return `Cover ${list(a.node_ids)} in ${a.target_lessons === 1 ? 'one lesson' : `${a.target_lessons} lessons`}`;
    case 'insert_remediation':
      return `Add a short lesson: ${a.new_nodes.map((n) => `“${n.title}”`).join(' and ')}`;
    case 'reorder':
      return `Change the order of what comes next in “${shape.unitRows.find((u) => u.unitKey === a.unit_id)?.title ?? a.unit_id}”`;
    case 'adjust_pacing':
      return `Plan for ${a.lessons_per_week === 1 ? 'one lesson' : `${a.lessons_per_week} lessons`} a week`;
  }
}
