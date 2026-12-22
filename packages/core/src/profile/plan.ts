import { createRng, PRNG_ID } from '../random';
import type { Rng } from '../random';
import { makeGlyphs } from './glyphs';
import { pickWords } from './wordBank';

export const ASSESSMENT_PRNG: string = PRNG_ID;

export interface Part2Plan {
  seed: string;
  prng: string;
  words: string[];
  studyOrders: number[][];
  digitsForward: Record<number, number[][]>;
  digitsBackward: Record<number, number[][]>;
  spatial: Record<number, number[][]>;
}

export interface Part3Plan {
  seed: string;
  prng: string;
  // Keep delayed recall independently scoreable after a pause or reload.
  part2Words: string[];
  pairs: { glyph: { id: string; svg: string }; word: string }[];
  studyOrders: number[][];
  testOrders: number[][];
  delayedPairOrder: number[];
}

function order(rng: Rng, length: number): number[] {
  const values = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [values[i], values[j]] = [values[j]!, values[i]!];
  }
  return values;
}

// A tap sequence never returns to a cell: on a 3 by 3 grid a repeat reads as a slip, not as part of the pattern.
function sequences(rng: Rng, minimum: number, maximum: number, spatial: boolean, used: Set<string>): Record<number, number[][]> {
  const result: Record<number, number[][]> = {};
  for (let length = minimum; length <= maximum; length++) {
    result[length] = [];
    while (result[length]!.length < 2) {
      const sequence: number[] = [];
      for (let i = 0; i < length; i++) {
        const last = sequence[i - 1];
        const before = sequence[i - 2];
        const choices = Array.from({ length: spatial ? 9 : 10 }, (_, digit) => digit).filter((digit) =>
          digit !== last && !(spatial && sequence.includes(digit)) && (spatial || before === undefined || last === undefined ||
            !((last - before === 1 && digit - last === 1) || (last - before === -1 && digit - last === -1))));
        sequence.push(rng.pick(choices));
      }
      const key = sequence.join(',');
      if (used.has(key)) continue;
      used.add(key);
      result[length]!.push(sequence);
    }
  }
  return result;
}

export function buildPart2(seed: string): Part2Plan {
  const rng = createRng(`assessment-v1:part2:${seed}`);
  const usedDigits = new Set<string>();
  return {
    seed, prng: ASSESSMENT_PRNG,
    words: pickWords(rng, 12),
    studyOrders: Array.from({ length: 3 }, () => order(rng, 12)),
    digitsForward: sequences(rng, 3, 9, false, usedDigits),
    digitsBackward: sequences(rng, 2, 8, false, usedDigits),
    spatial: sequences(rng, 2, 8, true, usedDigits),
  };
}

export function buildPart3(seed: string, part2Words: string[]): Part3Plan {
  const rng = createRng(`assessment-v1:part3:${seed}`);
  const words = pickWords(rng, 8, part2Words);
  return {
    seed, prng: ASSESSMENT_PRNG,
    part2Words: [...part2Words],
    pairs: makeGlyphs(rng, 8).map((glyph, i) => ({ glyph, word: words[i]! })),
    studyOrders: Array.from({ length: 2 }, () => order(rng, 8)),
    testOrders: Array.from({ length: 2 }, () => order(rng, 8)),
    delayedPairOrder: order(rng, 8),
  };
}
