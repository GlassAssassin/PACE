import type { Part2Plan, Part3Plan } from './plan';
import { scorePart2, scorePart3 } from './score';
import type { Part2Responses, Part3Responses, TaskFlags } from './score';
import { scoreSpan } from './spans';
import type { ScoredSpanAttempt } from './spans';

// Explicit raw bounds. Fractions/Brier: 0..1; differences/bias: -1..1;
// forward: 3..9; backward/spatial: 2..8; energy: 1..5;
// delay: 0..1440 minutes (raw preserves longer delays); RT coefficient of variation: 0..2.
export const METRIC_BOUNDS = {
  accuracy: [0, 1], difference: [-1, 1], brier: [0, 1],
  forward: [3, 9], backward: [2, 8], spatial: [2, 8],
  energy: [1, 5], delayMinutes: [0, 1440], rtCoefficientOfVariation: [0, 2],
  agreementSpread: [1, 7],
} as const;
// Backward and spatial start one lower in this protocol; align each by +1.
// These are teaching heuristics, not population norms or diagnostic thresholds.
export const SPAN_OFFSETS = { forward: 0, backward: 1, spatial: 1 } as const;

export interface Measure { value: number | null; n: number; affected_by: string[] }
export const MEASURE_NAMES = [
  'wordlist_trial1', 'wordlist_trial3', 'wordlist_learning', 'wordlist_delayed', 'wordlist_delay_minutes',
  'span_forward', 'span_backward', 'span_spatial', 'span_agreement',
  'pairs_cycle1', 'pairs_cycle2', 'pairs_delayed', 'calibration_brier', 'calibration_bias',
  'engagement_energy', 'early_late_accuracy', 'rt_variability',
  'wordlist_delayed_later', 'pairs_delayed_later', 'wordlist_delayed_later_delay_minutes',
  'pairs_delay_minutes', 'pairs_delayed_later_delay_minutes',
] as const;
export type MeasureName = typeof MEASURE_NAMES[number];
export interface Coverage { observations: number; not_taken: MeasureName[] }
export type AssessmentMetrics = Record<MeasureName, Measure> & {
  raw: {
    wordlist_delay_minutes: number | null;
    wordlist_delayed_later_delay_minutes: number | null;
    pairs_delay_minutes: number | null;
    pairs_delayed_later_delay_minutes: number | null;
    span_forward: number | null;
    span_backward: number | null;
    span_spatial: number | null;
  };
  coverage: Record<'working_memory' | 'calibration' | 'retention_hint', Coverage>;
};
export interface MetricsInput {
  part2?: { plan: Part2Plan; responses: Part2Responses };
  part3?: { plan: Part3Plan; responses: Part3Responses };
  // Same saved targets and delayed response shape, independently recorded flags.
  delayedLater?: { plan: Part3Plan; responses: Part3Responses };
}

function clamp(value: number): number { return Math.max(0, Math.min(1, value)); }
function normalize(value: number, bounds: readonly [number, number]): number {
  return clamp((value - bounds[0]) / (bounds[1] - bounds[0]));
}
function union(...flags: string[][]): string[] { return [...new Set(flags.flat())].sort(); }
function flags(task: TaskFlags, timing = false, timeout = task.timeouts > 0): string[] {
  // Interruptions are only localized to the part by the response contract.
  return union([
    ...(task.pauses > 0 ? ['pause'] : []), ...(task.tabSwitches > 0 ? ['tab_switch'] : []),
    ...(timeout ? ['timeout'] : []),
    ...task.accommodations.filter((flag) => timing || flag !== 'extended_time'),
  ]);
}
function measure(value: number | null, n = 0, affected: string[] = []): Measure {
  return { value: value === null ? null : clamp(value), n, affected_by: union(affected) };
}
type Observation = { accuracy: number; ms: number };
type Task = { observations: Observation[]; accuracyFlags: string[]; timingFlags: string[] };

export function computeMetrics(input: MetricsInput): AssessmentMetrics {
  const values = Object.fromEntries(MEASURE_NAMES.map((name) => [name, measure(null)])) as Record<MeasureName, Measure>;
  const raw: AssessmentMetrics['raw'] = {
    wordlist_delay_minutes: null, wordlist_delayed_later_delay_minutes: null,
    pairs_delay_minutes: null, pairs_delayed_later_delay_minutes: null,
    span_forward: null, span_backward: null, span_spatial: null,
  };
  const tasks: Task[] = [];
  const spanValues: { value: number; metric: Measure }[] = [];
  const addTask = (observations: Observation[], accuracyFlags: string[], timingFlags: string[]) => {
    tasks.push({ observations, accuracyFlags, timingFlags });
  };
  if (input.part2) {
    const { plan, responses } = input.part2;
    const scored = scorePart2(plan, responses);
    const accuracyFlags = flags(responses.flags);
    const timingFlags = flags(responses.flags, true);
    const first = scored.wordTrials[0];
    const third = scored.wordTrials[2];
    if (first) values.wordlist_trial1 = measure(first.correct / first.total, first.total, accuracyFlags);
    if (third) values.wordlist_trial3 = measure(third.correct / third.total, third.total, accuracyFlags);
    if (first && third) values.wordlist_learning = measure(normalize(third.correct / third.total - first.correct / first.total, METRIC_BOUNDS.difference), first.total + third.total, accuracyFlags);
    addTask(scored.wordTrials.map((t) => ({ accuracy: t.correct / t.total, ms: t.ms })), accuracyFlags, timingFlags);
    const spans: ['forward' | 'backward' | 'spatial', ScoredSpanAttempt[], number][] = [
      ['forward', scoreSpan(plan.digitsForward, responses.forward, 'forward').attempts, scored.forward.span],
      ['backward', scoreSpan(plan.digitsBackward, responses.backward, 'backward').attempts, scored.backward.span],
      ['spatial', responses.spatial === 'not_measured' ? [] : scoreSpan(plan.spatial, responses.spatial, 'forward').attempts, scored.spatial?.span ?? 1],
    ];
    for (const [kind, attempts, span] of spans) {
      if (attempts.length === 0) continue;
      const spanFlags = flags(responses.flags, false, attempts.some((a) => a.timedOut));
      const key = `span_${kind}` as const;
      raw[key] = span;
      values[key] = measure(normalize(span, METRIC_BOUNDS[kind]), attempts.length, spanFlags);
      spanValues.push({ value: span + SPAN_OFFSETS[kind], metric: values[key] });
      addTask(attempts.map((a) => ({ accuracy: Number(a.correct), ms: a.ms })), spanFlags,
        flags(responses.flags, true, attempts.some((a) => a.timedOut)));
    }
  }
  if (spanValues.length >= 2) {
    const spread = Math.max(...spanValues.map((s) => s.value)) - Math.min(...spanValues.map((s) => s.value));
    // Spread <=1 agrees; decline linearly to zero at spread 7 (the protocol's widest range).
    values.span_agreement = measure(1 - normalize(spread, METRIC_BOUNDS.agreementSpread),
      spanValues.reduce((n, s) => n + s.metric.n, 0), union(...spanValues.map((s) => s.metric.affected_by)));
  }
  if (input.part3) {
    const { plan, responses } = input.part3;
    const scored = scorePart3(plan, responses);
    const af = flags(responses.flags), tf = flags(responses.flags, true);
    for (const [index, cycle] of scored.pairCycles.entries()) {
      if (cycle.total > 0) values[index === 0 ? 'pairs_cycle1' : 'pairs_cycle2'] = measure(cycle.correct / cycle.total, cycle.total, af);
      addTask(cycle.answers.map((a) => ({ accuracy: Number(a.correct), ms: a.ms })), af, tf);
    }
    const rated = scored.pairCycles.flatMap((cycle) => cycle.answers).filter((a) => a.confidence !== null);
    const brier = rated.reduce((sum, a) => sum + (a.confidence! / 100 - Number(a.correct)) ** 2, 0) / rated.length;
    const bias = rated.reduce((sum, a) => sum + a.confidence! / 100 - Number(a.correct), 0) / rated.length;
    values.calibration_brier = measure(rated.length >= 5 ? normalize(brier, METRIC_BOUNDS.brier) : null, rated.length, af);
    values.calibration_bias = measure(rated.length >= 5 ? normalize(bias, METRIC_BOUNDS.difference) : null, rated.length, af);
    const energy = responses.reflection?.energy;
    if (energy != null) values.engagement_energy = measure(normalize(energy, METRIC_BOUNDS.energy), 1, af);
  }
  for (const [source, later] of [[input.part3, false], [input.delayedLater, true]] as const) {
    if (!source) continue;
    const delayed = scorePart3(source.plan, source.responses).delayed;
    if (!delayed) continue;
    const af = flags(source.responses.flags), tf = flags(source.responses.flags, true);
    const wordKey = later ? 'wordlist_delayed_later' : 'wordlist_delayed';
    const pairKey = later ? 'pairs_delayed_later' : 'pairs_delayed';
    if (delayed.words.total > 0) values[wordKey] = measure(delayed.words.correct / delayed.words.total, delayed.words.total, af);
    if (delayed.pairs.total > 0) values[pairKey] = measure(delayed.pairs.correct / delayed.pairs.total, delayed.pairs.total, af);
    // Each delay is its own: the word list and the symbols were learned at different times.
    const delays = [
      [later ? 'wordlist_delayed_later_delay_minutes' : 'wordlist_delay_minutes', delayed.wordDelayMs],
      [later ? 'pairs_delayed_later_delay_minutes' : 'pairs_delay_minutes', delayed.pairDelayMs],
    ] as const;
    for (const [delayKey, delayMs] of delays) {
      if (delayMs === null || !Number.isFinite(delayMs) || delayMs < 0) continue;
      raw[delayKey] = delayMs / 60000;
      values[delayKey] = measure(normalize(raw[delayKey]!, METRIC_BOUNDS.delayMinutes), 1, tf);
    }
    // Delayed answers have no reaction time in the response contract.
    addTask(delayed.pairs.answers.map((a) => ({ accuracy: Number(a.correct), ms: 0 })), af, tf);
  }
  let changeSum = 0, changeN = 0, cvSum = 0, rtN = 0;
  const changeFlags: string[][] = [], rtFlags: string[][] = [];
  for (const task of tasks) {
    const third = Math.floor(task.observations.length / 3);
    if (third > 0) {
      const first = task.observations.slice(0, third), last = task.observations.slice(-third);
      changeSum += last.reduce((s, o) => s + o.accuracy, 0) - first.reduce((s, o) => s + o.accuracy, 0);
      changeN += third;
      changeFlags.push(task.accuracyFlags);
    }
    // Compare durations within tasks, so a whole recall trial is not mixed with a single pair.
    const times = task.observations.map((o) => o.ms).filter((ms) => Number.isFinite(ms) && ms > 0);
    if (times.length >= 3) {
      // CV is scale invariant; scale first so even very large finite durations cannot overflow.
      const largest = Math.max(...times);
      const scaled = times.map((ms) => ms / largest);
      const mean = scaled.reduce((sum, ms) => sum + ms, 0) / scaled.length;
      const cv = Math.sqrt(scaled.reduce((sum, ms) => sum + (ms - mean) ** 2, 0) / scaled.length) / mean;
      cvSum += cv * times.length;
      rtN += times.length;
      rtFlags.push(task.timingFlags);
    }
  }
  if (changeN > 0) values.early_late_accuracy = measure(normalize(changeSum / changeN, METRIC_BOUNDS.difference), changeN * 2, union(...changeFlags));
  if (rtN > 0) values.rt_variability = measure(normalize(cvSum / rtN, METRIC_BOUNDS.rtCoefficientOfVariation), rtN, union(...rtFlags));
  const coverage = (names: MeasureName[], observations: number): Coverage => ({
    observations, not_taken: names.filter((name) => values[name].value === null),
  });
  return { ...values, raw, coverage: {
    working_memory: coverage(['wordlist_trial1', 'span_forward', 'span_backward', 'span_spatial', 'span_agreement'],
      values.wordlist_trial1.n + spanValues.reduce((n, s) => n + s.metric.n, 0)),
    calibration: coverage(['calibration_brier', 'calibration_bias'], values.calibration_brier.n),
    retention_hint: coverage(['wordlist_delayed', 'pairs_delayed', 'wordlist_delayed_later', 'pairs_delayed_later'],
      values.wordlist_delayed.n + values.pairs_delayed.n + values.wordlist_delayed_later.n + values.pairs_delayed_later.n),
  } };
}

/** Equal-weight mean of available normalized spans and trial 1, mapped to round(2+5*mean).
 * Timeout-affected inputs are omitted; no usable observations keeps the safe default of 4. */
export function recommendedChunkSize(metrics: AssessmentMetrics): number {
  const usable = [metrics.span_forward, metrics.span_backward, metrics.span_spatial, metrics.wordlist_trial1]
    .filter((m) => m.value !== null && !m.affected_by.includes('timeout'));
  if (usable.length === 0) return 4;
  return Math.round(2 + 5 * usable.reduce((sum, m) => sum + clamp(m.value!), 0) / usable.length);
}

export function spansAgree(metrics: AssessmentMetrics): boolean { return metrics.span_agreement.value === 1; }
