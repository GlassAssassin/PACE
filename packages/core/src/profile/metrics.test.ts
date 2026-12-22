import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { buildPart2, buildPart3 } from './plan';
import { computeMetrics, MEASURE_NAMES, METRIC_BOUNDS, recommendedChunkSize, SPAN_OFFSETS, spansAgree } from './metrics';
import type { MetricsInput } from './metrics';
import type { PairAnswer, Part2Responses, Part3Responses, TaskFlags } from './score';
import { nextSpanTrial } from './spans';
import type { SpanAttempt, SpanMode } from './spans';

const p2 = buildPart2('metrics'), p3 = buildPart3('metrics', p2.words);
const flags: TaskFlags = { pauses: 0, tabSwitches: 0, timeouts: 0, accommodations: [] };
function part2(): Part2Responses { return { wordTrials: [], forward: [], backward: [], spatial: 'not_measured', flags }; }
function part3(): Part3Responses { return { pairCycles: [], delayed: null, reflection: null, flags }; }
function spans(table: Record<number, number[][]>, ceiling: number, mode: SpanMode = 'forward'): SpanAttempt[] {
  const attempts: SpanAttempt[] = [];
  while (true) {
    const next = nextSpanTrial(table, attempts, mode);
    if (!next) return attempts;
    attempts.push({ ...next, response: next.length > ceiling ? [] : mode === 'backward' ? [...next.sequence].reverse() : next.sequence,
      ms: 1000, timedOut: false });
  }
}
function answers(correct: boolean, confidence: PairAnswer['confidence'] = 90): PairAnswer[] {
  return p3.pairs.map((pair, i) => ({ pair: i, typed: correct ? pair.word : 'wrong', confidence, ms: 1000 }));
}
function input2(responses: Part2Responses): MetricsInput { return { part2: { plan: p2, responses } }; }
function input3(responses: Part3Responses): MetricsInput { return { part3: { plan: p3, responses } }; }

describe('assessment metrics', () => {
  it('keeps missing, skipped and unfinished-without-attempts unmeasured', () => {
    const empty = computeMetrics({});
    for (const name of MEASURE_NAMES) expect(empty[name]).toEqual({ value: null, n: 0, affected_by: [] });
    expect(recommendedChunkSize(empty)).toBe(4);
    expect(spansAgree(empty)).toBe(false);
    expect(empty.coverage.working_memory).toMatchObject({ observations: 0, not_taken: ['wordlist_trial1', 'span_forward', 'span_backward', 'span_spatial', 'span_agreement'] });
    const skipped = computeMetrics(input2(part2()));
    expect(skipped.span_spatial.value).toBeNull();
    expect(skipped.span_forward.value).toBeNull();
    expect(skipped.span_agreement.value).toBeNull();
    expect(recommendedChunkSize(skipped)).toBe(4);
    expect(computeMetrics(input3(part3())).engagement_energy.value).toBeNull();
  });

  it.each([0, 12])('normalizes %i recalled words and leaves absent trial 3 null', (count) => {
    const r = { ...part2(), wordTrials: [{ recalled: p2.words.slice(0, count), ms: 1000 }] };
    const m = computeMetrics(input2(r));
    expect(m.wordlist_trial1).toMatchObject({ value: count / 12, n: 12 });
    expect(m.wordlist_trial3.value).toBeNull();
    expect(m.wordlist_learning.value).toBeNull();
    expect(m.coverage.working_memory.observations).toBe(12);
  });

  it.each([[0, 12, 1], [12, 0, 0], [12, 12, 0.5]])('maps learning from %i to %i to %f', (first, last, expected) => {
    const r = { ...part2(), wordTrials: [first, first, last].map((n) => ({ recalled: p2.words.slice(0, n), ms: 1000 })) };
    const m = computeMetrics(input2(r));
    expect(m.wordlist_learning.value).toBe(expected);
    expect(m.wordlist_trial3.value).toBe(last / 12);
    expect(m.early_late_accuracy.value).toBe(expected);
    expect(m.rt_variability.value).toBe(0);
  });

  it.each([false, true])('normalizes all span floors and ceilings (ceiling=%s)', (ceiling) => {
    const r = { ...part2(),
      forward: spans(p2.digitsForward, ceiling ? 9 : 0), backward: spans(p2.digitsBackward, ceiling ? 8 : 0, 'backward'),
      spatial: spans(p2.spatial, ceiling ? 8 : 0) };
    const m = computeMetrics(input2(r));
    for (const name of ['span_forward', 'span_backward', 'span_spatial'] as const) expect(m[name].value).toBe(Number(ceiling));
    expect(m.raw.span_forward).toBe(ceiling ? 9 : 2);
    expect(m.raw.span_backward).toBe(ceiling ? 8 : 1);
    expect(m.raw.span_spatial).toBe(ceiling ? 8 : 1);
    expect(m.span_agreement.value).toBe(1);
    expect(spansAgree(m)).toBe(true);
    expect(recommendedChunkSize(m)).toBe(ceiling ? 7 : 2);
  });

  it('aligns raw spans, tolerates spread 1, declines with spread and supports two measured spans', () => {
    expect(SPAN_OFFSETS).toEqual({ forward: 0, backward: 1, spatial: 1 });
    const r = { ...part2(), forward: spans(p2.digitsForward, 6), backward: spans(p2.digitsBackward, 5, 'backward') };
    expect(computeMetrics(input2(r)).span_agreement.value).toBe(1);
    r.backward = spans(p2.digitsBackward, 4, 'backward');
    expect(computeMetrics(input2(r)).span_agreement.value).toBe(1);
    r.backward = spans(p2.digitsBackward, 3, 'backward');
    expect(computeMetrics(input2(r)).span_agreement.value).toBeCloseTo(5 / 6);
    r.forward = spans(p2.digitsForward, 9); r.backward = spans(p2.digitsBackward, 0, 'backward');
    expect(computeMetrics(input2(r)).span_agreement.value).toBe(0);
    r.backward = [];
    expect(computeMetrics(input2(r)).span_agreement.value).toBeNull();
  });

  it.each([false, true])('scores acquisition and both delayed sessions at accuracy extremes (%s)', (correct) => {
    const r = { ...part3(), pairCycles: [{ answers: answers(correct) }, { answers: answers(correct) }], delayed: {
      words: correct ? [...p2.words] : [], pairs: answers(correct).map(({ pair, typed }) => ({ pair, typed })), wordDelayMs: 600000, pairDelayMs: 120000,
    } };
    const later = { ...r, pairCycles: [], delayed: { ...r.delayed, wordDelayMs: 172800000, pairDelayMs: 172680000 } };
    const m = computeMetrics({ ...input3(r), delayedLater: { plan: p3, responses: later } });
    for (const key of ['pairs_cycle1', 'pairs_cycle2', 'pairs_delayed', 'wordlist_delayed', 'wordlist_delayed_later', 'pairs_delayed_later'] as const) {
      expect(m[key].value).toBe(Number(correct));
    }
    expect(m.raw.wordlist_delay_minutes).toBe(10);
    expect(m.wordlist_delay_minutes.value).toBe(10 / 1440);
    expect(m.raw.wordlist_delayed_later_delay_minutes).toBe(2880);
    expect(m.wordlist_delayed_later_delay_minutes.value).toBe(1);
    // The symbols have a delay of their own, shorter than the word list's.
    expect(m.raw.pairs_delay_minutes).toBe(2);
    expect(m.pairs_delay_minutes.value).toBe(2 / 1440);
    expect(m.raw.pairs_delayed_later_delay_minutes).toBe(2878);
    expect(m.coverage.retention_hint.observations).toBe(40);
  });

  it('retains earlier delayed metrics when later recall exists and preserves missing delayed pairs', () => {
    const now = { ...part3(), delayed: { words: [], pairs: [], wordDelayMs: 0, pairDelayMs: null } };
    const later = { ...part3(), delayed: { words: p2.words, pairs: [], wordDelayMs: 60000, pairDelayMs: null } };
    const m = computeMetrics({ ...input3(now), delayedLater: { plan: p3, responses: later } });
    expect(m.wordlist_delayed.value).toBe(0);
    expect(m.wordlist_delayed_later.value).toBe(1);
    expect(m.wordlist_delay_minutes.value).toBe(0);
    expect(m.pairs_delayed.value).toBeNull();
    // A delay that was not measured stays unknown; it is never read as zero.
    expect(m.pairs_delay_minutes.value).toBeNull();
    expect(m.raw.pairs_delay_minutes).toBeNull();
    const invalid = computeMetrics(input3({ ...now, delayed: { ...now.delayed, wordDelayMs: NaN } }));
    expect(invalid.wordlist_delay_minutes.value).toBeNull();
    expect(invalid.raw.wordlist_delay_minutes).toBeNull();
  });

  it('does not turn unsubmitted pair answers into failures or duplicate confidence evidence', () => {
    const one = answers(true)[0]!;
    const r = { ...part3(), pairCycles: [{ answers: [one, one, { ...one, pair: 99 }] }] };
    const m = computeMetrics(input3(r));
    expect(m.pairs_cycle1).toMatchObject({ value: 1, n: 1 });
    expect(m.pairs_cycle2.value).toBeNull();
    expect(m.calibration_brier).toMatchObject({ value: null, n: 1 });
    expect(m.coverage.calibration).toEqual({ observations: 1, not_taken: ['calibration_brier', 'calibration_bias'] });
  });

  it('requires five confidence picks, and computes Brier and signed bias', () => {
    const four = { ...part3(), pairCycles: [{ answers: answers(true).slice(0, 4) }] };
    expect(computeMetrics(input3(four)).calibration_brier.value).toBeNull();
    const five = { ...four, pairCycles: [{ answers: answers(true).slice(0, 5) }] };
    const m = computeMetrics(input3(five));
    expect(m.calibration_brier.value).toBeCloseTo(0.01);
    expect(m.calibration_bias.value).toBeCloseTo(0.45);
    const high = computeMetrics(input3({ ...part3(), pairCycles: [{ answers: answers(false) }] }));
    expect(high.calibration_brier.value).toBeCloseTo(0.81);
    expect(high.calibration_bias.value).toBeCloseTo(0.95);
    const low = computeMetrics(input3({ ...part3(), pairCycles: [{ answers: answers(true, 25) }] }));
    expect(low.calibration_bias.value).toBeCloseTo(0.125);
    const unbiased = answers(false, 50).map((a, i) => ({ ...a, typed: i < 4 ? p3.pairs[i]!.word : 'wrong' }));
    expect(computeMetrics(input3({ ...part3(), pairCycles: [{ answers: unbiased }] })).calibration_bias.value).toBe(0.5);
    expect(computeMetrics(input3({ ...part3(), pairCycles: [{ answers: answers(true, null) }] })).calibration_brier.n).toBe(0);
  });

  it.each([1, 5] as const)('maps energy %i to its bound', (energy) => {
    expect(computeMetrics(input3({ ...part3(), reflection: { energy, easy: '', fun: '' } })).engagement_energy.value).toBe((energy - 1) / 4);
  });

  it.each([false, true])('computes first/last thirds in recorded task order (improves=%s)', (improves) => {
    const ordered = answers(false).map((a, i) => ({ ...a, typed: (i >= 6) === improves ? p3.pairs[i]!.word : 'wrong' }));
    const m = computeMetrics(input3({ ...part3(), pairCycles: [{ answers: ordered }] }));
    expect(m.early_late_accuracy.value).toBe(Number(improves));
    expect(m.early_late_accuracy.n).toBe(4);
  });

  it('maps within-task RT variability from constant through the capped extreme and ignores invalid times', () => {
    expect(computeMetrics(input3({ ...part3(), pairCycles: [{ answers: answers(true) }] })).rt_variability.value).toBe(0);
    const varied = answers(true).map((a, i) => ({ ...a, ms: i === 7 ? 1e9 : 1 }));
    expect(computeMetrics(input3({ ...part3(), pairCycles: [{ answers: varied }] })).rt_variability.value).toBe(1);
    const invalid = answers(true).map((a, i) => ({ ...a, ms: i % 2 ? 0 : NaN }));
    expect(computeMetrics(input3({ ...part3(), pairCycles: [{ answers: invalid }] })).rt_variability.value).toBeNull();
    const huge = answers(true).map((a) => ({ ...a, ms: Number.MAX_VALUE }));
    expect(computeMetrics(input3({ ...part3(), pairCycles: [{ answers: huge }] })).rt_variability.value).toBe(0);
    expect(METRIC_BOUNDS.rtCoefficientOfVariation).toEqual([0, 2]);
  });

  it('propagates interruptions and accommodations while localizing span timeouts', () => {
    const taskFlags = { pauses: 1, tabSwitches: 2, timeouts: 3, accommodations: ['extended_time', 'read_aloud', 'larger_targets'] };
    const forward = spans(p2.digitsForward, 9);
    forward[0]!.timedOut = true;
    const r2 = { ...part2(), flags: taskFlags, wordTrials: [0, 1, 2].map(() => ({ recalled: p2.words, ms: 1000 })),
      forward, backward: spans(p2.digitsBackward, 8, 'backward') };
    const r3 = { ...part3(), flags: taskFlags, pairCycles: [{ answers: answers(true) }], delayed: { words: p2.words, pairs: [], wordDelayMs: 60000, pairDelayMs: null } };
    const m = computeMetrics({ ...input2(r2), ...input3(r3) });
    for (const name of ['wordlist_trial1', 'pairs_cycle1', 'calibration_brier', 'wordlist_delayed', 'span_forward'] as const) {
      expect(m[name].affected_by).toEqual(['larger_targets', 'pause', 'read_aloud', 'tab_switch', 'timeout']);
      expect(m[name].affected_by).not.toContain('extended_time');
    }
    expect(m.span_backward.affected_by).not.toContain('timeout');
    expect(m.wordlist_delay_minutes.affected_by).toContain('extended_time');
    expect(m.rt_variability.affected_by).toContain('extended_time');
    const noOtherFlags = computeMetrics(input2({ ...part2(), forward, backward: spans(p2.digitsBackward, 8, 'backward') }));
    expect(noOtherFlags.span_forward.affected_by).toEqual(['timeout']);
    expect(noOtherFlags.span_backward.affected_by).toEqual([]);
    expect(noOtherFlags.span_agreement.affected_by).toContain('timeout');
  });

  it('documents bounds for every normalized measure and stays finite under generated responses', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 12 }), fc.integer({ min: 0, max: 12 }),
      fc.integer({ min: 0, max: 9 }), fc.integer({ min: 0, max: 8 }), fc.boolean(), (first, third, forward, backward, correct) => {
        const r2 = { ...part2(), wordTrials: [first, 6, third].map((count) => ({ recalled: p2.words.slice(0, count), ms: 1000 })),
          forward: spans(p2.digitsForward, forward), backward: spans(p2.digitsBackward, backward, 'backward') };
        const r3 = { ...part3(), pairCycles: [{ answers: answers(correct) }] };
        const m = computeMetrics({ ...input2(r2), ...input3(r3) });
        for (const name of MEASURE_NAMES) {
          expect(Number.isInteger(m[name].n) && m[name].n >= 0).toBe(true);
          if (m[name].value !== null) {
            expect(Number.isFinite(m[name].value)).toBe(true);
            expect(m[name].value).toBeGreaterThanOrEqual(0);
            expect(m[name].value).toBeLessThanOrEqual(1);
          }
        }
        expect(recommendedChunkSize(m)).toBeGreaterThanOrEqual(2);
        expect(recommendedChunkSize(m)).toBeLessThanOrEqual(7);
      }), { seed: 912, numRuns: 100 });
  });

  it('maps chunk recommendations across 2..7 and never raises them with timeout-affected evidence', () => {
    const seen = new Set<number>();
    for (let n = 0; n <= 12; n++) {
      const m = computeMetrics(input2({ ...part2(), wordTrials: [{ recalled: p2.words.slice(0, n), ms: 1000 }] }));
      expect(recommendedChunkSize(m)).toBe(Math.round(2 + 5 * n / 12));
      seen.add(recommendedChunkSize(m));
      m.span_forward = { value: 1, n: 14, affected_by: ['timeout'] };
      expect(recommendedChunkSize(m)).toBe(Math.round(2 + 5 * n / 12));
      m.wordlist_trial1.affected_by = ['timeout'];
      expect(recommendedChunkSize(m)).toBe(4);
    }
    expect([...seen]).toEqual([2, 3, 4, 5, 6, 7]);
  });
});
