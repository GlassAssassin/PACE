import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createRng } from '../random';
import { pickWords, WORD_BANK } from './wordBank';

// Independent full Damerau table catches neighbors, including swaps accepted by scoring.
function distance(a: string, b: string): number {
  const table = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    table[i]![j] = Math.min(table[i - 1]![j]! + 1, table[i]![j - 1]! + 1,
      table[i - 1]![j - 1]! + Number(a[i - 1] !== b[j - 1]));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
      table[i]![j] = Math.min(table[i]![j]!, table[i - 2]![j - 2]! + 1);
    }
  }
  return table[a.length]![b.length]!;
}

describe('original word bank', () => {
  it('has at least 300 unique lowercase nouns of 3..8 letters and no plural partners', () => {
    expect(WORD_BANK.length).toBeGreaterThanOrEqual(300);
    expect(new Set(WORD_BANK).size).toBe(WORD_BANK.length);
    for (const word of WORD_BANK) {
      expect(word).toMatch(/^[a-z]{3,8}$/);
      expect(WORD_BANK).not.toContain(`${word}s`);
    }
  });

  it('keeps every pair more than one edit apart', () => {
    for (let i = 0; i < WORD_BANK.length; i++) for (let j = i + 1; j < WORD_BANK.length; j++) {
      expect(distance(WORD_BANK[i]!, WORD_BANK[j]!), `${WORD_BANK[i]} / ${WORD_BANK[j]}`).toBeGreaterThan(1);
    }
  });

  it('excludes sensitive vocabulary and names (semantic review documented in CONTENT_SOURCES)', () => {
    // Regression guard for the reviewed categories; meaning cannot be certified by a regex.
    const excluded = `alice london paris nike pepsi google aspirin cannabis cocaine heroin
      cancer fever flu plague corpse coffin funeral prison war bomb gun rifle sword knife axe
      blood bone brain breast calf cheek chin ear elbow eye face finger foot hair hand head heart
      heel hip iris jaw kidney knee leg lip liver lung mouth nail neck nose organ palm rib shoulder
      skin skull sole spine stomach tail teeth thigh throat thumb toe tongue tooth trunk waist wrist
      idiot stupid hate`.split(/\s+/);
    for (const word of excluded) expect(WORD_BANK).not.toContain(word);
  });

  it('picks distinct prefixes, honors exclusions and is seeded', () => {
    fc.assert(fc.property(fc.string(), fc.integer({ min: 0, max: 30 }), (seed, count) => {
      const exclude = WORD_BANK.slice(0, 50);
      const pick = pickWords(createRng(seed), count, exclude);
      expect(pick).toEqual(pickWords(createRng(seed), count, exclude));
      expect(pick).toHaveLength(count);
      expect(new Set(pick.map((w) => w.slice(0, 3))).size).toBe(count);
      expect(pick.every((w) => WORD_BANK.includes(w) && !exclude.includes(w))).toBe(true);
    }), { seed: 312, numRuns: 100 });
    expect(pickWords(createRng('x'), 0)).toEqual([]);
    for (const count of [-1, 1.5, Infinity, 10000]) expect(() => pickWords(createRng('x'), count)).toThrow(RangeError);
    expect(() => pickWords(createRng('x'), 1, WORD_BANK)).toThrow(RangeError);
  });
});
