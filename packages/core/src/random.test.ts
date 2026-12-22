import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createRng, PRNG_ID } from './random';

// These values are a storage compatibility contract, not snapshots to regenerate.
describe('createRng', () => {
  it.each([
    ['pace', [0.1418274436146021, 0.9376406529918313, 0.5273511514533311, 0.1690097996033728, 0.34993957774713635]],
    ['', [0.9757088038604707, 0.6221915907226503, 0.6578594758175313, 0.23277555429376662, 0.09539095987565815]],
  ] as const)('pins the first values for seed %j', (seed, expected) => {
    const rng = createRng(seed);
    expect(PRNG_ID).toBe('mulberry32-v1');
    expect(expected.map(() => rng.next())).toEqual(expected);
  });

  it('property: is deterministic and returns floats in [0, 1)', () => {
    fc.assert(fc.property(fc.string(), (seed) => {
      const first = createRng(seed);
      const second = createRng(seed);
      for (let i = 0; i < 100; i++) {
        const value = first.next();
        expect(value).toBe(second.next());
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThan(1);
      }
    }));
  });

  it('property: int stays inside inclusive bounds and pick selects an item', () => {
    fc.assert(fc.property(fc.string(), fc.integer(), fc.integer(), (seed, a, b) => {
      const min = Math.min(a, b);
      const max = Math.max(a, b);
      const rng = createRng(seed);
      for (let i = 0; i < 20; i++) {
        const value = rng.int(min, max);
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(min);
        expect(value).toBeLessThanOrEqual(max);
        expect(['a', 'b', 'c']).toContain(rng.pick(['a', 'b', 'c']));
      }
    }));
  });

  it('includes both endpoints, handles a singleton and rejects invalid input', () => {
    const rng = createRng('endpoints');
    expect(new Set(Array.from({ length: 100 }, () => rng.int(-1, 1)))).toEqual(new Set([-1, 0, 1]));
    expect(rng.int(7, 7)).toBe(7);
    expect(rng.pick(['only'])).toBe('only');
    expect(() => rng.pick([])).toThrow('empty');
    for (const [min, max] of [[2, 1], [0.5, 1], [0, Infinity], [NaN, 3], [0, Number.MAX_VALUE]]) {
      expect(() => rng.int(min!, max!)).toThrow(RangeError);
    }
  });

  it('has a roughly uniform distribution', () => {
    const rng = createRng('uniformity');
    const buckets = Array<number>(10).fill(0);
    for (let i = 0; i < 100_000; i++) {
      const index = rng.int(0, 9);
      buckets[index] = buckets[index]! + 1;
    }
    for (const count of buckets) expect(count).toBeGreaterThan(9500);
    for (const count of buckets) expect(count).toBeLessThan(10_500);
  });
});
