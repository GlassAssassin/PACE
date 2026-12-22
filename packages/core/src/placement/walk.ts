export type CanDoRating = 'yes' | 'sometimes' | 'not_yet';
/**
 * What one answer means to the walk.
 *
 *   shown        the level is in place: the answer was right, whatever form it was given in
 *   not_shown    a miss, or only partly right
 *   idk          "I don't know": a miss, and never treated as a guess
 *   ungradable   a typed answer the grader could not grade: the strand stops being asked
 *   unmeasured   a question answered by sound or by marking a picture, from which nothing could be
 *                measured (no sensor, a skip, noise, a take the device could not time). It is no
 *                evidence either way. The walk passes over it: the cell stays open, so the same cell
 *                can be asked again as its typed stand-in, and it uses up none of the caps
 */
export type CellOutcome = 'shown' | 'not_shown' | 'idk' | 'ungradable' | 'unmeasured';
export type StrandStatus = 'placed' | 'floor' | 'ceiling' | 'not_enough_evidence' | 'not_tested';
export type Calibration = 'overestimates' | 'accurate' | 'underestimates' | 'insufficient';

export const PER_STRAND_CAP = 4;
export const OVERALL_CAP = 20;

export interface WalkSetup {
  /** Level keys in course order, lowest first. At least one. */
  levels: string[];
  /** Strand ids in course order. */
  strands: string[];
  /** Where every strand starts: an index into levels. */
  guess: number;
  /** The cells that have a question. */
  available: string[];
  perStrandCap?: number;
  overallCap?: number;
}

export interface WalkAnswer {
  cellId: string;
  outcome: CellOutcome;
}

export interface StrandResult {
  strand: string;
  status: StrandStatus;
  /** Null only when the strand is not tested. */
  levelKey: string | null;
  /** True when the level is a lower bound rather than a bracketed result. */
  provisional: boolean;
  /** Counted answers in the order given. An `unmeasured` answer is not among them. */
  asked: WalkAnswer[];
}

export interface WalkResult {
  startLevelKey: string;
  provisional: boolean;
  strands: StrandResult[];
  asked: number;
  /** True exactly when no further cell would be asked. */
  finished: boolean;
}

type QuestionCell = { cellId: string; levelKey: string; strand: string };
type IndexedAnswer = { answer: WalkAnswer; level: number };
type StrandState = { result: StrandResult; level: number | null; next: QuestionCell | null; missedAny: boolean };

/** The same encoding is used for availability, answers and returned cells. */
export function cellId(levelKey: string, strand: string): string {
  return `${levelKey}:${strand}`;
}

/** The first unclaimed level, or the highest level if all are claimed. */
export function startingGuess(
  levels: { key: string; statements: number }[],
  ratings: Record<string, CanDoRating>,
): number {
  for (const [index, level] of levels.entries()) {
    let score = 0;
    for (let i = 0; i < level.statements; i++) {
      const rating = ratings[`${level.key}#${i}`];
      score += rating === 'yes' ? 1 : rating === 'sometimes' ? 0.5 : 0;
    }
    if (level.statements === 0 || score / level.statements < 0.75) return index;
  }
  return Math.max(0, levels.length - 1);
}

function guessIndex(setup: WalkSetup): number {
  return Math.max(0, Math.min(setup.levels.length - 1, Math.trunc(setup.guess) || 0));
}

function strandState(
  setup: WalkSetup,
  strand: string,
  answers: IndexedAnswer[],
  available: ReadonlySet<string>,
  overallStopped: boolean,
): StrandState {
  const highest = setup.levels.length - 1;
  // The evidence is a bracket: the highest level shown, and the lowest level missed. Until a
  // level is shown nothing is known to be in place, so the cautious lower bound is the first level.
  let shown = -1;
  let missed = setup.levels.length;
  let shows = 0;
  let misses = 0;
  let stopped = false;
  for (const entry of answers) {
    const outcome = entry.answer.outcome;
    if (outcome === 'ungradable') {
      stopped = true;
      break;
    }
    if (outcome === 'shown') {
      shown = Math.max(shown, entry.level);
      shows++;
    } else {
      missed = Math.min(missed, entry.level);
      misses++;
    }
  }
  // A miss outranks a show at or above it: the lower result is the safe one.
  if (shown >= missed) shown = missed - 1;

  let status: StrandStatus = answers.length === 0 ? 'not_tested' : 'not_enough_evidence';
  let level = 0;
  const lowerBound = Math.min(shown + 1, highest);
  let nextIndex: number | null = null;
  if (shown >= 0 && misses > 0 && missed === shown + 1) {
    status = 'placed';
    level = missed;
  } else if (shown === highest) {
    status = 'ceiling';
    level = highest;
  } else if (missed === 0) {
    status = 'floor';
  } else if (!stopped) {
    // The walk is coarse (spec/09 §9.4): one level, then two, then straight to the end, so a
    // learner who knows it all reaches the top level, and one who knows none the first, inside
    // the cap. Once a show and a miss bracket the answer, the middle is asked.
    if (shows === 0 && misses === 0) nextIndex = guessIndex(setup);
    else if (misses === 0) nextIndex = shows >= 3 ? highest : Math.min(highest, shown + shows);
    else if (shows === 0) nextIndex = misses >= 3 ? 0 : Math.max(0, missed - misses);
    else nextIndex = Math.floor((shown + missed) / 2);
  }

  // Decisive evidence on the final permitted answer still places the strand.
  if (answers.length >= (setup.perStrandCap ?? PER_STRAND_CAP) || overallStopped) nextIndex = null;
  let next: QuestionCell | null = null;
  if (nextIndex !== null) {
    const levelKey = setup.levels[nextIndex]!;
    const id = cellId(levelKey, strand);
    if (available.has(id) && !answers.some((entry) => entry.answer.cellId === id)) {
      next = { cellId: id, levelKey, strand };
    }
  }
  const definite = status === 'placed' || status === 'floor' || status === 'ceiling';
  const start = definite ? level : lowerBound;
  return {
    result: {
      strand,
      status,
      levelKey: status === 'not_tested' ? null : setup.levels[start]!,
      provisional: !definite,
      asked: answers.map((entry) => entry.answer),
    },
    level: status === 'not_tested' ? null : start,
    next,
    missedAny: misses > 0,
  };
}

function walkState(setup: WalkSetup, answers: readonly WalkAnswer[]) {
  // Match complete IDs rather than splitting them: keys may contain colons.
  const cells = new Map<string, { strand: string; level: number }>();
  const byStrand = new Map<string, IndexedAnswer[]>();
  for (const strand of setup.strands) {
    byStrand.set(strand, []);
    setup.levels.forEach((key, level) => cells.set(cellId(key, strand), { strand, level }));
  }
  const seen = new Set<string>();
  for (const answer of answers) {
    // Nothing was measured, so nothing is known: not a miss, not an answered cell, not a question used up.
    if (answer.outcome === 'unmeasured') continue;
    const cell = cells.get(answer.cellId);
    if (!cell || seen.has(answer.cellId)) continue;
    seen.add(answer.cellId);
    byStrand.get(cell.strand)!.push({ answer: { ...answer }, level: cell.level });
  }

  const overallStopped = seen.size >= (setup.overallCap ?? OVERALL_CAP);
  const available = new Set(setup.available);
  const states = setup.strands.map((strand) => strandState(setup, strand, byStrand.get(strand)!, available, overallStopped));
  let chosen: StrandState | undefined;
  for (const state of states) {
    if (state.next && (!chosen || state.result.asked.length < chosen.result.asked.length)) chosen = state;
  }
  return { states, asked: seen.size, next: chosen?.next ?? null };
}

/** Ask the least-tested eligible strand, breaking ties in course order. */
export function nextCell(setup: WalkSetup, answers: readonly WalkAnswer[]): QuestionCell | null {
  return walkState(setup, answers).next;
}

/**
 * Summarize the evidence so far. The course starts at the lowest level among the strands with a
 * definite result, and never above the lower bound of a strand that missed a level but ran out
 * of questions before it was bracketed. A strand with no miss (cut off on the way up, or an
 * answer that could not be graded) decides only when nothing else does; the checklist's guess
 * only when nothing was tested at all.
 */
export function walkResult(setup: WalkSetup, answers: readonly WalkAnswer[]): WalkResult {
  const state = walkState(setup, answers);
  const tested = state.states.filter((strand) => strand.level !== null);
  const definite = tested.filter((strand) => !strand.result.provisional);
  const binding = tested.filter((strand) => !strand.result.provisional || strand.missedAny);
  const deciding = binding.length ? binding : tested;
  const lowest = deciding.length ? Math.min(...deciding.map((strand) => strand.level!)) : guessIndex(setup);
  return {
    startLevelKey: setup.levels[lowest]!,
    // Provisional when no strand was settled, when an unsettled strand may sit below the start, or
    // when an unsettled strand's lower bound is what set the start. A strand that was never asked
    // has shown nothing, so its lower bound is the first level.
    provisional:
      definite.length === 0 ||
      state.states.some((strand) => strand.result.provisional && ((strand.level ?? 0) < lowest || (strand.missedAny && strand.level === lowest))),
    strands: state.states.map((strand) => strand.result),
    asked: state.asked,
    finished: state.next === null,
  };
}

/** Compare the checklist guess with strands that reached a definite result. */
export function calibrationDirection(setup: WalkSetup, result: WalkResult): Calibration {
  const definite = result.strands.filter((strand) => strand.status === 'placed' || strand.status === 'floor' || strand.status === 'ceiling');
  if (definite.length === 0) return 'insufficient';
  const guess = guessIndex(setup);
  const mean = definite.reduce((sum, strand) => sum + setup.levels.indexOf(strand.levelKey!) - guess, 0) / definite.length;
  if (mean <= -0.5) return 'overestimates';
  if (mean >= 0.5) return 'underestimates';
  return 'accurate';
}
