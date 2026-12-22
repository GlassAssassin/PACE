// The quick check at the start of a unit (spec/09 §9.4, stage B): which concepts it asks about, in
// what order, and what its answers mean for the unit's lessons. Everything here is pure: code
// decides all of it, and no model is asked. The database side is in `pretestStore.ts`.
//
// Which concepts are asked about. The spec's rule is "the unit's nodes whose `requires` have no
// receipts yet, deepest first". Here that reads:
//
//   - a concept is asked about only if nothing it builds on was new to the learner in this course.
//     A concept is "new to the learner here" when a lesson of this course taught it (or will, before
//     this unit) and no check showed they knew it already. Someone who has only just learned an idea
//     cannot already know what is built on it, so asking would only collect "I don't know";
//   - the rule follows `requires` all the way back, not one step: if B builds on A and A was new to
//     the learner, C that builds on B is not asked about either;
//   - a concept the learner showed they know (a right answer in an earlier check, or a skip with
//     proof) never stands in the way of asking about what builds on it;
//   - a concept with nothing behind it in the map is always open to being asked about;
//   - a concept on a strand that stage A of placement showed at this level or above is open to
//     being asked about whatever it builds on, and never stands in the way of what builds on it.
//     The learner answered a question on that strand at that level correctly, so its concepts are
//     exactly "what they may already know". Without this, a course whose every concept leads back
//     to its first one (which is how a real model writes a map) never has a check at all, also for
//     a learner whom placement put above a level on some strand.
//
// The deepest are asked first (the ones with the longest chain of this unit's concepts behind
// them), and at most five.

/** The most questions one unit's check may hold (spec/09 §9.4, item 6). */
export const PRETEST_CAP = 5;

/** A concept as the picking rule needs it. */
export interface PretestNode {
  key: string;
  /** Its place in the course map. Ties are broken by it. */
  order: number;
  requires: readonly string[];
}

export interface PickInput {
  /** Every live concept of the course that is mapped so far. A `requires` entry that names none of them says nothing. */
  nodes: readonly PretestNode[];
  /**
   * This unit's concepts that are still open: planned in a lesson that has not been started, and
   * never answered for. Only these can be asked about.
   */
  open: ReadonlySet<string>;
  /** Concepts a lesson of this course has taught, is teaching, or will teach before this unit. */
  taughtHere: ReadonlySet<string>;
  /** Concepts the learner showed they already know: a right answer in a check that no review has overturned, or a skip with proof. */
  known: ReadonlySet<string>;
  /** Concepts on a strand that placement showed at their level or above. Absent means none. */
  shown?: ReadonlySet<string>;
  cap?: number;
}

/**
 * True for each concept that builds, at any distance, on something that was new to the learner in
 * this course. Such a concept is not asked about.
 */
export function blockedConcepts(input: Pick<PickInput, 'nodes' | 'taughtHere' | 'known' | 'shown'>): Set<string> {
  const byKey = new Map(input.nodes.map((n) => [n.key, n]));
  const memo = new Map<string, boolean>();
  const visiting = new Set<string>();
  const blocked = (key: string): boolean => {
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    // The map check forbids cycles. If one slipped through, it must not hang the walk or block anything by itself.
    if (visiting.has(key)) return false;
    visiting.add(key);
    const node = byKey.get(key);
    const result = !!node && node.requires.some((p) => byKey.has(p) && !input.known.has(p) && !input.shown?.has(p) && (input.taughtHere.has(p) || blocked(p)));
    visiting.delete(key);
    memo.set(key, result);
    return result;
  };
  return new Set(input.nodes.filter((n) => blocked(n.key)).map((n) => n.key));
}

/** The concepts a unit's check asks about, in the order they are asked: deepest first, at most `cap`. Empty means the unit has no check. */
export function pickTargets(input: PickInput): string[] {
  const blocked = blockedConcepts(input);
  const askable = input.nodes.filter((n) => input.open.has(n.key) && (!blocked.has(n.key) || !!input.shown?.has(n.key)));
  const inSet = new Set(askable.map((n) => n.key));
  const byKey = new Map(askable.map((n) => [n.key, n]));
  const depths = new Map<string, number>();
  const walking = new Set<string>();
  // How many of the concepts being asked about lie behind this one, along its longest chain.
  const depth = (key: string): number => {
    const cached = depths.get(key);
    if (cached !== undefined) return cached;
    if (walking.has(key)) return 0;
    walking.add(key);
    const behind = byKey.get(key)!.requires.filter((p) => inSet.has(p)).map(depth);
    walking.delete(key);
    const d = 1 + Math.max(0, ...behind);
    depths.set(key, d);
    return d;
  };
  return [...askable]
    .sort((a, b) => depth(b.key) - depth(a.key) || a.order - b.order || (a.key < b.key ? -1 : 1))
    .slice(0, Math.max(0, input.cap ?? PRETEST_CAP))
    .map((n) => n.key);
}

/** What an answer in a check says about its concept. */
export type CheckOutcome = 'known' | 'missed' | 'idk' | 'ungradable' | 'overturned';

/** A concept as the grouping rule needs it. `requires` are concept keys. */
export interface PlannedNode {
  key: string;
  order: number;
  requires: readonly string[];
}

export interface SettledCheck<N> {
  /** Shown to be known: no lesson of their own. */
  known: N[];
  /** Everything else, in the order it is taught: what was missed comes first, as far as what it builds on allows. */
  teach: N[];
}

/**
 * What a check's answers mean for the concepts that were planned for the unit (`pool`).
 *
 * Only a fully right answer takes a concept out of the lessons. A miss, "I don't know", an answer
 * nobody could read, and a concept that was never asked all leave it to be taught. So every
 * concept of the pool ends up in exactly one of the two lists: none is left both untaught and
 * unchecked, whatever the answers were.
 *
 * The order of teaching keeps every concept after the ones it builds on. Where that leaves a
 * choice, a concept the learner missed (or did not know) comes before one that was not asked.
 */
export function settleCheck<N extends PlannedNode>(pool: readonly N[], outcomes: ReadonlyMap<string, CheckOutcome>): SettledCheck<N> {
  const known = pool.filter((n) => outcomes.get(n.key) === 'known');
  const isKnown = new Set(known.map((n) => n.key));
  const remaining = pool.filter((n) => !isKnown.has(n.key));
  const toTeach = new Set(remaining.map((n) => n.key));
  const missed = (n: N): boolean => outcomes.get(n.key) === 'missed' || outcomes.get(n.key) === 'idk';
  const waiting = [...remaining].sort((a, b) => Number(missed(b)) - Number(missed(a)) || a.order - b.order || (a.key < b.key ? -1 : 1));
  const placed = new Set<string>();
  const teach: N[] = [];
  while (waiting.length > 0) {
    // The first concept, in that preference, whose own prerequisites among those to teach are all placed.
    const i = waiting.findIndex((n) => n.requires.every((p) => !toTeach.has(p) || placed.has(p)));
    const [next] = waiting.splice(i === -1 ? 0 : i, 1);
    teach.push(next!);
    placed.add(next!.key);
  }
  return { known, teach };
}
