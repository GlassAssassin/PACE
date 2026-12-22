import { describe, expect, it } from 'vitest';
import { PRNG_ID } from '../random';
import { ASSESSMENT_PRNG, buildPart2, buildPart3 } from './plan';

function permutations(orders: number[][], count: number, length: number) {
  expect(orders).toHaveLength(count);
  for (const order of orders) expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length }, (_, i) => i));
}

describe('assessment plans', () => {
  it('records the PRNG and persists every target and order deterministically', () => {
    const p2 = buildPart2('resume');
    const p3 = buildPart3('resume', p2.words);
    expect(ASSESSMENT_PRNG).toBe(PRNG_ID);
    expect(p2.prng).toBe(ASSESSMENT_PRNG);
    expect(p3.prng).toBe(ASSESSMENT_PRNG);
    expect(p2).toEqual(buildPart2('resume'));
    expect(p3).toEqual(buildPart3('resume', p2.words));
    expect(p3.part2Words).toEqual(p2.words);
    expect(p3.part2Words).not.toBe(p2.words);
    expect(p2.words).toHaveLength(12);
    expect(p3.pairs).toHaveLength(8);
    expect(p3.pairs.every((p) => !p2.words.includes(p.word))).toBe(true);
    permutations(p2.studyOrders, 3, 12);
    permutations(p3.studyOrders, 2, 8);
    permutations(p3.testOrders, 2, 8);
    permutations([p3.delayedPairOrder], 1, 8);
  });

  it('enforces all digit and spatial constraints over 50 retakes', () => {
    for (let seed = 0; seed < 50; seed++) {
      const p = buildPart2(`constraints-${seed}`);
      const seen = new Set<string>();
      for (const [table, min, max, spatial] of [[p.digitsForward, 3, 9, false], [p.digitsBackward, 2, 8, false], [p.spatial, 2, 8, true]] as const) {
        expect(Object.keys(table).map(Number)).toEqual(Array.from({ length: max - min + 1 }, (_, i) => min + i));
        for (const [length, sequences] of Object.entries(table)) {
          expect(sequences).toHaveLength(2);
          for (const sequence of sequences) {
            expect(sequence).toHaveLength(Number(length));
            expect(seen.has(sequence.join(','))).toBe(false);
            seen.add(sequence.join(','));
            sequence.forEach((digit, i) => {
              expect(Number.isInteger(digit) && digit >= 0 && digit <= (spatial ? 8 : 9)).toBe(true);
              if (spatial) expect(sequence.indexOf(digit)).toBe(i);
              expect(digit).not.toBe(sequence[i - 1]);
              if (!spatial && i >= 2) {
                const d1 = digit - sequence[i - 1]!, d2 = sequence[i - 1]! - sequence[i - 2]!;
                expect(d1 === d2 && Math.abs(d1) === 1).toBe(false);
              }
            });
          }
        }
      }
    }
  });

  it('gives different words and glyph sets for 50 pairs of different seeds', () => {
    for (let i = 0; i < 50; i++) {
      const a = buildPart2(`first-${i}`), b = buildPart2(`retake-${i}`);
      expect([...a.words].sort()).not.toEqual([...b.words].sort());
      const pa = buildPart3(`first-${i}`, a.words), pb = buildPart3(`retake-${i}`, b.words);
      expect(pa.pairs.map((p) => p.word).sort()).not.toEqual(pb.pairs.map((p) => p.word).sort());
      expect(pa.pairs.map((p) => p.glyph.id).sort()).not.toEqual(pb.pairs.map((p) => p.glyph.id).sort());
    }
  });
});
