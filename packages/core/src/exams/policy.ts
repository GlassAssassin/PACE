// The structured rule a level exam is judged by (spec/09 §9.7), and when an exam is offered.
// Everything here is plain arithmetic on receipts' grades and scores: no model decides a pass.
import type { ExamComponentScoreJson, ExamPolicyJson, ExamResultJson, Grade, LevelExamJson, NodeState } from '@pace/db';
import { EXAM_MIN_COMPONENT, EXAM_MIN_OVERALL } from '../course/schemas';

/** A level's exam is offered once every idea in it has been taught and this share of them is mastered. */
export const EXAM_READY_SHARE = 0.75;
/** How long the builder may plan for, when the level's own hours don't say otherwise. */
export const EXAM_MAX_MINUTES = 45;
/**
 * A timed sitting may be paused this many times, for this many minutes in all. A pause is for an
 * interruption (the door, a phone call), not for a rest that turns one exam into two: the longest
 * exam is 45 minutes. A pause that reaches the limit ends by itself and the clock starts again.
 */
export const EXAM_MAX_PAUSES = 2;
export const EXAM_PAUSE_MINUTES = 10;
/** The capstone passes at this share of its rubric points, and never with its core criterion missed. */
export const CAPSTONE_MIN_SCORE = 0.8;

/** Guards a comparison against floating-point noise, so a score that is exactly on the line counts as on it. */
const EPSILON = 1e-9;
const reaches = (value: number, minimum: number): boolean => value + EPSILON >= minimum;
/**
 * A score as it is stored and shown: cut to three decimals, never rounded up. The pass rule is
 * applied to the exact value, so a stored figure can never look like a pass that wasn't one.
 */
const shown = (n: number): number => Math.floor(n * 1000 + EPSILON) / 1000;

/** A minimum as whole points out of 100, rounded up: the screen can then show exactly the figure the rule uses. */
const wholePoints = (share: number): number => Math.min(1, Math.ceil(share * 100 - EPSILON) / 100);

/** The policy a sitting is judged by, built from the course map's exam plan. The map can tighten the minimums, never loosen them. */
export function examPolicy(exam: LevelExamJson): ExamPolicyJson {
  return {
    id: 'level_exam_v1',
    min_overall: wholePoints(Math.max(EXAM_MIN_OVERALL, exam.pass_policy.min_overall)),
    min_component: wholePoints(Math.max(EXAM_MIN_COMPONENT, exam.pass_policy.min_component)),
    required_components: exam.components.map((c) => c.id),
    min_items_per_component: 1,
    max_total_minutes: EXAM_MAX_MINUTES,
    max_pauses: EXAM_MAX_PAUSES,
    max_pause_minutes: EXAM_PAUSE_MINUTES,
    one_sitting: true,
    on_fail: 'review_then_retake',
    retake: 'new_items',
    capstone_min_score: CAPSTONE_MIN_SCORE,
  };
}

export interface ExamReadiness {
  /** Ideas of the level that still count (not skipped or retired). */
  total: number;
  /** Of those, the ones a lesson has taught. */
  taught: number;
  mastered: number;
  /** How many must be mastered before the exam is offered. */
  needed: number;
  ready: boolean;
}

/** Whether a level's exam is on offer: every live idea taught, and most of them mastered. */
export function examReadiness(states: readonly NodeState[]): ExamReadiness {
  const live = states.filter((s) => s !== 'retired');
  const taught = live.filter((s) => s === 'learning' || s === 'mastered' || s === 'decaying').length;
  const mastered = live.filter((s) => s === 'mastered').length;
  const needed = Math.ceil(live.length * EXAM_READY_SHARE);
  return { total: live.length, taught, mastered, needed, ready: live.length > 0 && taught === live.length && mastered >= needed };
}

/** One exam item with what its receipt said. `grade` is null when no receipt exists (it was never graded). */
export interface ScoredItem {
  itemId: string;
  nodeKey: string;
  componentId: string;
  grade: Grade | null;
  score: number | null;
  /**
   * The time ran out before this question had an answer. It comes with `grade: 'lapsed'` and
   * `score: 0`: an unanswered question earns nothing, as in any timed exam. It has no receipt, so
   * it says nothing about the idea, and it is left out of the list of what to go back over.
   */
  unanswered?: true;
}

export interface ExamScoring {
  components: ExamComponentScoreJson[];
  result: ExamResultJson;
  /** True or false for a clear result; null when it is deferred. */
  passed: boolean | null;
}

/**
 * Applies the policy to a graded sitting.
 * - A component's score is the mean score of its answers that could be graded.
 * - The overall score is the mean of the component scores, weighted by the course map's points.
 * - Passed: every answer was graded, every required component reaches its minimum and the overall
 *   score reaches its own.
 * - Failed: it falls short even if every answer that could not be graded is counted as fully right.
 *   An answer nobody could grade never counts against the learner.
 * - Deferred: anything else. Some answer could not be graded (or a required component has none),
 *   so the evidence is not there to say "passed", and it is not there to say "failed" either.
 * `nodeOrder` lists the level's ideas in course order, for the list of what to go back over.
 */
/**
 * The names an exam's parts are shown under. A part is named after its strand, and a level may have two parts on one
 * strand (a written one and one done by drawing, say). Two rows with the same name cannot be told apart in a result,
 * so those are numbered: "Slope, part 1" and "Slope, part 2". A name used once is left as it is. (Seen in the first
 * exam the real engine wrote that was sat, 21 Nov 2026.)
 */
export function partLabels(labels: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return labels.map((label) => {
    if (labels.filter((x) => x === label).length < 2) return label;
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return `${label}, part ${n}`;
  });
}

export function scoreExam(policy: ExamPolicyJson, components: readonly { id: string; strand: string; weight_points: number }[], items: readonly ScoredItem[], nodeOrder: readonly string[]): ExamScoring {
  const totalWeight = components.reduce((sum, c) => sum + c.weight_points, 0);
  // Exact means first; every comparison with the policy uses these, never a rounded figure.
  const exact = components.map((c) => {
    const own = items.filter((i) => i.componentId === c.id);
    const graded = own.filter((i) => i.grade !== null && i.grade !== 'ungradable' && i.score !== null);
    return { c, own, graded, mean: graded.length > 0 ? graded.reduce((sum, i) => sum + i.score!, 0) / graded.length : null };
  });
  const scored: ExamComponentScoreJson[] = exact.map(({ c, own, graded, mean }) => ({
    id: c.id,
    strand: c.strand,
    weight: totalWeight > 0 ? Math.round((c.weight_points / totalWeight) * 1000) / 1000 : 0,
    score: mean === null ? null : shown(mean),
    items: own.length,
    graded: graded.length,
    recalled: graded.filter((i) => i.grade === 'recalled').length,
    met: mean === null ? null : reaches(mean, policy.min_component),
  }));

  const withScore = exact.filter((x) => x.mean !== null);
  const weightSeen = withScore.reduce((sum, x) => sum + x.c.weight_points, 0);
  const overallExact = weightSeen > 0 ? withScore.reduce((sum, x) => sum + x.mean! * x.c.weight_points, 0) / weightSeen : null;
  const overall = overallExact === null ? null : shown(overallExact);

  const isRequired = (id: string): boolean => policy.required_components.includes(id);
  // The best case: each score as it would be had every answer that could not be graded been fully right.
  const best = exact.filter((x) => x.own.length > 0).map((x) => ({ c: x.c, mean: (x.graded.reduce((sum, i) => sum + i.score!, 0) + (x.own.length - x.graded.length)) / x.own.length }));
  const bestWeight = best.reduce((sum, x) => sum + x.c.weight_points, 0);
  const bestOverall = bestWeight > 0 ? best.reduce((sum, x) => sum + x.mean * x.c.weight_points, 0) / bestWeight : null;
  const cannotPass = best.some((x) => isRequired(x.c.id) && !reaches(x.mean, policy.min_component)) || (bestOverall !== null && !reaches(bestOverall, policy.min_overall));

  const ungraded = items.length - exact.reduce((sum, x) => sum + x.graded.length, 0);
  // Every answer graded, and every required component has at least one.
  const complete = ungraded === 0 && policy.required_components.every((id) => exact.some((x) => x.c.id === id && x.graded.length > 0));
  const meets =
    overallExact !== null && reaches(overallExact, policy.min_overall) && policy.required_components.every((id) => exact.some((x) => x.c.id === id && x.mean !== null && reaches(x.mean, policy.min_component)));

  let outcome: ExamResultJson['outcome'];
  let deferredReason: string | null = null;
  if (cannotPass) outcome = 'failed';
  else if (complete && meets) outcome = 'passed';
  else {
    outcome = 'deferred';
    deferredReason =
      ungraded > 0
        ? `${ungraded} of your ${items.length} answers could not be graded, so there is not enough to say you passed. Nothing counts against you.`
        : 'One part of the exam had no questions that could be graded, so there is not enough to go on. Nothing counts against you.';
  }

  // What to go back over: every idea with an answer that was graded and was not a full recall.
  // A question the clock cut off was never answered, so it points at no idea.
  const weak = new Set(items.filter((i) => !i.unanswered && (i.grade === 'partial' || i.grade === 'lapsed')).map((i) => i.nodeKey));
  const revisit = [...nodeOrder.filter((key) => weak.has(key)), ...[...weak].filter((key) => !nodeOrder.includes(key))];

  return {
    components: scored,
    result: { outcome, overall, deferredReason, revisit, items: items.map((i) => ({ itemId: i.itemId, nodeKey: i.nodeKey, componentId: i.componentId, grade: i.grade, score: i.score, ...(i.unanswered ? { unanswered: true as const } : {}) })) },
    passed: outcome === 'deferred' ? null : outcome === 'passed',
  };
}

/** The capstone's rule: enough of its rubric points, and its core criterion not missed (a missed core is graded `lapsed`). */
export function capstonePassed(policy: Pick<ExamPolicyJson, 'capstone_min_score'>, grade: Grade, score: number): boolean | null {
  if (grade === 'ungradable') return null;
  return grade !== 'lapsed' && reaches(score, policy.capstone_min_score);
}

/** A level is achieved when its exam is passed and its capstone is passed (spec/09 §9.7). */
export const levelAchieved = (examPassed: boolean, capstonePassedToo: boolean): boolean => examPassed && capstonePassedToo;
