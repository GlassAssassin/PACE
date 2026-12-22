import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import * as random from '../random';
import {
  assignArm, evaluate, EXPERIMENT_RULES, EXPERIMENTS, readoutLine, settle, usableForVerdict,
  type ExperimentId, type ExperimentReadout, type Observation,
} from './experiments';

const experimentIds = Object.keys(EXPERIMENTS) as ExperimentId[];
function evidence(first: number[], second: number[], experiment: ExperimentId = 'sequencing'): Observation[] {
  const arms = EXPERIMENTS[experiment].arms;
  return Array.from({ length: Math.max(first.length, second.length) }, (_, i) => [
    ...(first[i] === undefined ? [] : [{ nodeId: `a${i}`, stratum: 'concept:visual:math', arm: arms[0], outcome: first[i]! }]),
    ...(second[i] === undefined ? [] : [{ nodeId: `b${i}`, stratum: 'concept:visual:math', arm: arms[1], outcome: second[i]! }]),
  ]).flat();
}
const constant = (n: number, value: number): number[] => Array<number>(n).fill(value);
function tested(readout: ExperimentReadout) {
  if (readout.status === 'collecting') throw new Error('Expected a tested readout.');
  return readout;
}

describe('experiment assignment', () => {
  it('property: balances every complete block within every stratum', () => {
    fc.assert(fc.property(fc.string(), fc.array(fc.string(), { minLength: 1, maxLength: 5 }), (seed, strata) => {
      for (const experiment of experimentIds) {
        const arms = EXPERIMENTS[experiment].arms;
        for (const stratum of strata) {
          const counts = new Map<string, number>(arms.map((arm) => [arm, 0]));
          for (let block = 0; block < 12; block++) {
            const dealt = arms.map((_, i) => assignArm(experiment, seed, stratum, block * arms.length + i));
            expect([...dealt].sort()).toEqual([...arms].sort());
            for (const arm of dealt) counts.set(arm, counts.get(arm)! + 1);
            expect([...counts.values()]).toEqual(arms.map(() => block + 1));
          }
        }
      }
    }), { seed: 20261112, numRuns: 60 });
  });

  it('is pure across reordered and interleaved calls and uses every input', () => {
    const sequence = (seed: string, stratum = 'fact:none:history', experiment: ExperimentId = 'sequencing') =>
      Array.from({ length: 64 }, (_, i) => assignArm(experiment, seed, stratum, i));
    const expected = sequence('repeat');
    const actual: string[] = [];
    for (let i = 63; i >= 0; i--) {
      assignArm('feedback', 'unrelated', 'another stratum', i);
      actual[i] = assignArm('sequencing', 'repeat', 'fact:none:history', i);
    }
    expect(actual).toEqual(expected);
    expect(sequence('other seed')).not.toEqual(expected);
    expect(sequence('repeat', 'concept:visual:math')).not.toEqual(expected);
    expect(sequence('repeat', 'fact:none:history', 'format').every((arm) => ['text', 'visual'].includes(arm))).toBe(true);
    expect(sequence('a|b', 'c')).not.toEqual(sequence('a', 'b|c'));
  });

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid assignment index %s', (index) => {
    expect(() => assignArm('sequencing', 'seed', 'stratum', index)).toThrow(RangeError);
  });
});

describe('first-verdict evidence', () => {
  it('keeps the faster arm surplus at the stopping moment and excludes every later review', () => {
    const observations: Observation[] = [
      ...constant(5, 1).map((outcome, i) => ({ nodeId: `fast-${i}`, stratum: 's', arm: 'text', outcome })),
      { nodeId: 'pending', stratum: 's', arm: 'visual', outcome: null },
      ...constant(3, 0.5).map((outcome, i) => ({ nodeId: `slow-${i}`, stratum: 's', arm: 'visual', outcome })),
      { nodeId: 'late-a', stratum: 's', arm: 'text', outcome: 0 },
      { nodeId: 'late-b', stratum: 's', arm: 'visual', outcome: 1 },
    ];
    expect(usableForVerdict(observations, 3).map((o) => o.nodeId)).toEqual([
      'fast-0', 'fast-1', 'fast-2', 'fast-3', 'fast-4', 'slow-0', 'slow-1', 'slow-2',
    ]);
    expect(usableForVerdict(observations.slice(0, 8), 3)).toEqual([]);
    expect(usableForVerdict(observations.slice(0, 5), 3)).toEqual([]);
    expect(usableForVerdict([], 3)).toEqual([]);
  });

  it('uses the same first verdict even if called with later evidence appended', () => {
    const first = evidence(constant(15, 1), constant(15, 0));
    const later = evidence(constant(40, 0), constant(40, 1)).map((o) => ({ ...o, nodeId: `late-${o.nodeId}` }));
    expect(evaluate('sequencing', [...first, ...later], 'frozen')).toEqual(evaluate('sequencing', first, 'frozen'));
  });
});

describe('experiment verdicts', () => {
  it('does not test or expose means below the floor, including pending first reviews', () => {
    const pending = evidence(constant(15, 1), constant(15, 0));
    pending[29]!.outcome = null;
    const rng = vi.spyOn(random, 'createRng');
    try {
      const result = evaluate('sequencing', pending, 'do-not-peek');
      expect(result).toEqual({
        experiment: 'sequencing', trait: 'sequencing', status: 'collecting',
        arms: [{ arm: 'example_first', count: 15, needed: 0 }, { arm: 'rule_first', count: 14, needed: 1 }],
      });
      expect(result).not.toHaveProperty('pValue');
      expect(result).not.toHaveProperty('difference');
      expect(result.arms[0]).not.toHaveProperty('mean');
      expect(rng).not.toHaveBeenCalled();
    } finally {
      rng.mockRestore();
    }
    expect(evaluate('format', [], 'empty').arms).toEqual([
      { arm: 'text', count: 0, needed: 15 }, { arm: 'visual', count: 0, needed: 15 },
    ]);
    expect(evaluate('sequencing', evidence(constant(14, 1), constant(14, 0)), 'short').status).toBe('collecting');
    expect(evaluate('sequencing', pending.map((o) => ({ ...o, outcome: null })), 'pending').arms.map((a) => a.count)).toEqual([0, 0]);
  });

  it.each(experimentIds)('finds a planted large effect for %s with production rules', (experiment) => {
    const observations = evidence(constant(15, 1), constant(15, 0), experiment);
    const before = structuredClone(observations);
    const result = tested(evaluate(experiment, observations, 'large-effect'));
    expect(result.status).toBe('suggestive_difference');
    if (result.status !== 'suggestive_difference') throw new Error('Expected an effect.');
    expect(result.betterArm).toBe(EXPERIMENTS[experiment].arms[0]);
    expect(result.trait).toBe(EXPERIMENTS[experiment].trait);
    expect(result.arms.map((a) => [a.count, a.mean])).toEqual([[15, 1], [15, 0]]);
    expect(result.difference).toBe(1);
    expect(result.pValue).toBeLessThan(EXPERIMENT_RULES.alpha);
    expect(result.pValue).toBeGreaterThanOrEqual(1 / (EXPERIMENT_RULES.shuffles + 1));
    expect(observations).toEqual(before);
  });

  it('finds either arm, including fractional recall scores', () => {
    const result = tested(evaluate('feedback', evidence(constant(15, 0.5), constant(15, 1), 'feedback'), 'second-wins'));
    expect(result.status).toBe('suggestive_difference');
    expect(settle(result)).toEqual({ settled: true, value: 'worked_solution' });
    expect(result.difference).toBe(0.5);
  });

  it('identical arm distributions cannot tell for every one of 30 seeds', () => {
    const outcomes = Array.from({ length: 15 }, (_, i) => [0, 0.5, 1][i % 3]!);
    for (let seed = 0; seed < 30; seed++) {
      const result = tested(evaluate('sequencing', evidence(outcomes, outcomes), `identical-${seed}`, { shuffles: 1000 }));
      expect(result.status).toBe('cannot_tell');
      expect(result.pValue).toBe(1);
      expect(result.difference).toBe(0);
    }
  });

  it('reproduces the exact p-value for the same seed', () => {
    const observations = evidence(
      [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0.5, 0, 0, 0],
      [1, 1, 1, 1, 1, 1, 1, 1, 0.5, 0, 0, 0, 0, 0, 0],
    );
    const first = tested(evaluate('sequencing', observations, 'same-p'));
    expect(first.pValue).toBeGreaterThan(0.05);
    expect(first.pValue).toBeLessThan(1);
    expect(evaluate('sequencing', observations, 'same-p')).toEqual(first);
    expect(tested(evaluate('sequencing', observations, 'another-p')).pValue).not.toBe(first.pValue);
  });

  it('does not mistake uneven stratum difficulty for an arm effect', () => {
    // Each arm gets 15 reviews, but one gets 14 easy concepts and the other 14 hard ones.
    const observations = evidence([0, ...constant(14, 1)], [1, ...constant(14, 0)])
      .map((o) => ({ ...o, stratum: o.outcome === 1 ? 'easy' : 'hard' }));
    const result = tested(evaluate('sequencing', observations, 'confounded'));
    expect(result.difference).toBeCloseTo(13 / 15);
    expect(result.status).toBe('cannot_tell');
    expect(result.pValue).toBe(1);
    // Removing the strata would wrongly treat this as strong evidence.
    expect(evaluate('sequencing', observations.map((o) => ({ ...o, stratum: 'pooled' })), 'confounded').status).toBe('suggestive_difference');
  });

  it('handles strata containing only one arm', () => {
    const observations = evidence(constant(15, 1), constant(15, 0)).map((o) => ({ ...o, stratum: o.arm }));
    expect(tested(evaluate('sequencing', observations, 'no-overlap')).pValue).toBe(1);
  });

  it('property: p is strictly positive and at most one', () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 5, maxLength: 12 }), fc.string(), (scores, seed) => {
      const outcomes = scores.map((n) => n / 2);
      const result = tested(evaluate('sequencing', evidence(outcomes, [...outcomes].reverse()), seed, { minPerArm: 5, shuffles: 127 }));
      expect(result.pValue).toBeGreaterThan(0);
      expect(result.pValue).toBeLessThanOrEqual(1);
    }), { seed: 19023, numRuns: 80 });
  });

  it('maps only tested readouts to settled trait values', () => {
    expect(settle(evaluate('sequencing', [], 's'))).toEqual({ settled: false, value: null });
    expect(settle(evaluate('sequencing', evidence(constant(15, 1), constant(15, 0)), 's'))).toEqual({ settled: true, value: 'example_first' });
    expect(settle(evaluate('sequencing', evidence(constant(15, 0.5), constant(15, 0.5)), 's'))).toEqual({ settled: true, value: 'no_difference' });
  });

  it('rejects malformed evidence and invalid configurable rules', () => {
    const observation = evidence([1], [0])[0]!;
    for (const outcome of [-0.01, 1.01, NaN, Infinity]) {
      expect(() => evaluate('sequencing', [{ ...observation, outcome }], 'invalid')).toThrow(RangeError);
    }
    expect(() => evaluate('sequencing', [{ ...observation, arm: 'text' }], 'invalid')).toThrow('Unknown arm');
    expect(() => evaluate('sequencing', [observation, observation], 'invalid')).toThrow('one first review');
    expect(() => usableForVerdict([observation, { ...observation, nodeId: 'two', arm: 'x' }, { ...observation, nodeId: 'three', arm: 'y' }], 1)).toThrow('two arms');
    for (const minPerArm of [0, -1, 0.5, NaN]) expect(() => usableForVerdict([], minPerArm)).toThrow(RangeError);
    for (const overrides of [{ shuffles: 0 }, { shuffles: 1.5 }, { alpha: 0 }, { alpha: 1 }, { alpha: NaN }]) {
      expect(() => evaluate('sequencing', [], 'invalid', overrides)).toThrow(RangeError);
    }
  });
});

describe('learner readout lines', () => {
  it('shows counts and the minimum further reviews needed without promising a deadline', () => {
    const line = readoutLine(evaluate('sequencing', evidence(constant(8, 1), constant(5, 0)), 's'));
    expect(line).toBe('So far, 13 ideas have had a first review. At least 17 more ideas need a first review before the app can tell.');
    expect(line).not.toMatch(/%|p-value|underpowered/);
    expect(readoutLine(evaluate('sequencing', evidence([1], []), 's'))).toContain('1 idea has');
    expect(readoutLine(evaluate('sequencing', evidence(constant(15, 1), constant(14, 1)), 's'))).toContain('1 more idea needs');
  });

  it.each(experimentIds)('explains no clear difference and the safe default for %s', (experiment) => {
    const result = evaluate(experiment, evidence(constant(15, 0.5), constant(15, 0.5), experiment), 's');
    const line = readoutLine(result);
    expect(line).toContain('Over 30 ideas (15 and 15 taught each way), there was no clear difference');
    expect(line).not.toMatch(/p-value|significan|no_difference/);
    const expected = { sequencing: 'starting with an example', format: 'a mix of ways', feedback: 'hints one step at a time' };
    expect(line).toContain(expected[experiment]);
  });

  it.each(experimentIds)('names both methods, sample sizes and recall percentages for %s', (experiment) => {
    const line = readoutLine(evaluate(experiment, evidence(constant(15, 0), constant(15, 1), experiment), 's'));
    expect(line).toContain('Over 30 ideas');
    expect(line).toContain('100% across 15 ideas against 0% across 15');
    expect(line).not.toMatch(/p-value|significan|_/);
    expect(line.split('.').filter(Boolean)).toHaveLength(1);
  });
});
