// A gap below the level (spec/09 §9.3, item 3; §9.4, stage B). A level's map lists what it takes for
// granted from the levels beneath it (`assumed_prerequisites`). A unit's quick check can ask about
// such a statement, and a miss has the earlier level mapped and the missing part gone over first.
// Everything here is pure: code decides what is asked and what a miss leads to, and no model is
// asked. The database side is in `gapStore.ts`.
//
// The choices, in short (the reasons are in docs/DECISIONS.md, 19 Nov 2026, "a gap below the level"):
//   - a statement is asked once in a course, at the first unit of its level that has a check and
//     has a concept of the statement's strand still to teach (or, when no unit to come has one, at
//     the level's first check);
//   - it is not asked when the learner has already shown it: stage A of placement showed that
//     strand at that level or above, or the concepts that teach it have been taught here;
//   - at most two of a check's five questions are of this kind, and the unit's own concepts always
//     keep at least three places;
//   - a miss means: the concepts of the earlier level that teach the statement, and what each of
//     those builds on directly, are taught before the unit. Nothing else of that level is.

/** The most questions about earlier levels that one check may hold. */
export const ASSUMED_CAP = 2;
/** The places in a check that the unit's own concepts always keep, when it has that many to ask about. */
export const OWN_PLACES = 3;

const PREFIX = 'below:';

/** The id of a statement a level takes for granted: the level whose map holds it, and its place there. */
export const assumedId = (levelKey: string, index: number): string => `${PREFIX}${levelKey}:${index}`;

/** True for the id of such a statement, as against a concept's key. */
export const isAssumedId = (id: string): boolean => id.startsWith(PREFIX);

/** A statement a level takes for granted, as the rules need it. */
export interface AssumedEntry {
  id: string;
  /** The level whose map holds it. */
  levelKey: string;
  index: number;
  /** The earlier level it is about. */
  belowLevelKey: string;
  strand: string;
  statement: string;
}

/** One answered cell of stage A. */
export interface ShownAnswer {
  levelKey: string;
  strand: string;
  outcome: string;
}

/**
 * What stage A of placement showed, strand by strand: the index of the highest level the learner
 * handled. A miss outranks a right answer at or above it, as in the walk itself. A strand with
 * nothing shown is not in the result.
 */
export function shownLevels(levelKeys: readonly string[], answers: readonly ShownAnswer[]): Map<string, number> {
  const shown = new Map<string, number>();
  const missed = new Map<string, number>();
  for (const a of answers) {
    const at = levelKeys.indexOf(a.levelKey);
    if (at === -1) continue;
    if (a.outcome === 'shown') shown.set(a.strand, Math.max(shown.get(a.strand) ?? -1, at));
    else if (a.outcome === 'not_shown' || a.outcome === 'idk') missed.set(a.strand, Math.min(missed.get(a.strand) ?? Infinity, at));
  }
  const out = new Map<string, number>();
  for (const [strand, level] of shown) {
    const top = Math.min(level, (missed.get(strand) ?? Infinity) - 1);
    if (top >= 0) out.set(strand, top);
  }
  return out;
}

export interface AssumedPickInput {
  /** Every statement the unit's level takes for granted, in the map's order. */
  entries: readonly AssumedEntry[];
  /** The course's level keys, lowest first. */
  levelKeys: readonly string[];
  /** The level the course started at. Only a level beneath it can hold a gap: the learner took every level from there on. */
  startLevelKey: string;
  /** The strands of the unit's concepts that are still to be taught. */
  unitStrands: ReadonlySet<string>;
  /**
   * The strands of every concept of the level that is still to be taught, in this unit or a later one.
   * A statement whose strand is not among them will not be needed by any unit to come, so no later
   * check would ask it: it is asked now. Absent means only `unitStrands` decides.
   */
  strandsAhead?: ReadonlySet<string>;
  /** Statements a check has already asked about in this course, whatever the answer. */
  asked: ReadonlySet<string>;
  /** What stage A showed (`shownLevels`). */
  shown: ReadonlyMap<string, number>;
  /** Statements whose concepts have been taught in this course since. */
  taught: ReadonlySet<string>;
  cap?: number;
}

/**
 * The statements about earlier levels that a unit's check asks about: those the learner has shown
 * nothing about yet, and that this unit needs. The lowest level first, then the map's order; at
 * most `cap`. A statement that names no level beneath the start is never asked: there is nothing
 * below to go back to.
 */
export function pickAssumed(input: AssumedPickInput): AssumedEntry[] {
  const start = input.levelKeys.indexOf(input.startLevelKey);
  const usable = input.entries.filter((e) => {
    const below = input.levelKeys.indexOf(e.belowLevelKey);
    const own = input.levelKeys.indexOf(e.levelKey);
    if (below === -1 || own === -1 || below >= own || below >= start) return false;
    if (input.asked.has(e.id) || input.taught.has(e.id)) return false;
    if ((input.shown.get(e.strand) ?? -1) >= below) return false;
    // This unit needs it; or no unit to come does, and this is the first check that can ask (the unit a course
    // starts in has none, so a statement only that unit needed would otherwise never be asked).
    return input.unitStrands.has(e.strand) || (!!input.strandsAhead && !input.strandsAhead.has(e.strand));
  });
  return [...usable]
    .sort((a, b) => input.levelKeys.indexOf(a.belowLevelKey) - input.levelKeys.indexOf(b.belowLevelKey) || a.index - b.index)
    .slice(0, Math.max(0, input.cap ?? ASSUMED_CAP));
}

/**
 * How a check's places are shared. Questions about earlier levels come first, because what lies
 * beneath is asked before what is built on it. They take at most `ASSUMED_CAP` places, and never
 * so many that the unit's own concepts are left with fewer than `OWN_PLACES` (or fewer than it has).
 * `own` is already in asking order, deepest first.
 */
export function shareCheck(own: readonly string[], assumed: readonly AssumedEntry[], cap: number): { assumed: AssumedEntry[]; own: string[] } {
  const ownKept = Math.min(own.length, OWN_PLACES);
  const forAssumed = Math.max(0, Math.min(ASSUMED_CAP, assumed.length, cap - ownKept));
  return { assumed: assumed.slice(0, forAssumed), own: own.slice(0, Math.max(0, cap - forAssumed)) };
}

/** A concept of a level beneath the start, as the covering rule needs it. */
export interface BelowNode {
  key: string;
  levelKey: string;
  strand: string;
  requires: readonly string[];
}

/**
 * The concepts that are gone over for one missed statement.
 *
 *   - the concepts the map says teach it (`cover`), as far as they are concepts of that level;
 *   - with none named, every concept of that level on the statement's strand;
 *   - and what each of those builds on directly, among the concepts beneath the start.
 *
 * One step back, not the whole chain: a real map joins nearly every concept of a level to its
 * first, so the whole chain would be most of the level, for a learner who was placed above it and
 * missed one thing. Empty when the level holds nothing for the statement.
 */
export function gapConcepts(nodes: readonly BelowNode[], gap: { belowLevelKey: string; strand: string }, cover: readonly string[] | undefined): string[] {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const ofLevel = nodes.filter((n) => n.levelKey === gap.belowLevelKey);
  const named = (cover ?? []).filter((k) => byKey.get(k)?.levelKey === gap.belowLevelKey);
  const core = named.length > 0 ? named : ofLevel.filter((n) => n.strand === gap.strand).map((n) => n.key);
  const out = new Set(core);
  for (const key of core) for (const p of byKey.get(key)!.requires) if (byKey.has(p)) out.add(p);
  return nodes.filter((n) => out.has(n.key)).map((n) => n.key);
}
