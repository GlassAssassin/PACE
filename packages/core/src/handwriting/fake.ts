// A stand-in hand for tests and scripted learners: what a learner who knows a character would draw
// for it. Node only (it reads the installed stroke data). Nothing in the app itself uses this.
import type { Stroke, StrokePoint } from '../media/strokes';
import { PAD, pathLength, resample, type Point, type StrokeChar } from './data';
import { strokeCharsOf, type StrokeExercise, type StrokeResponse } from './schema';
import { loadStrokeChar } from './store';

const clamp = (n: number): number => Math.round(Math.min(PAD, Math.max(0, n)) * 10) / 10;

/** A drawn stroke that follows a line: a point every 25 units or so, 12 milliseconds apart, starting at `at`. */
export function strokeAlong(line: readonly Point[], at = 0, device: Stroke['device'] = 'mouse'): Stroke {
  const count = Math.max(2, Math.round(pathLength(line) / 25) + 1);
  return { device, points: resample(line, count).map(([x, y], i): StrokePoint => [clamp(x), clamp(y), at + i * 12, 0.5]) };
}

/** A character written as its data says: every stroke along its center line, in order. `backwards` draws that stroke the wrong way around. */
export function writeChar(c: StrokeChar, opts: { backwards?: number; order?: number[] } = {}): Stroke[] {
  const order = opts.order ?? c.strokes.map((_, i) => i);
  return order.map((index, n) => {
    const median = c.strokes[index]!.median;
    return strokeAlong(index === opts.backwards ? [...median].reverse() : median, n * 900);
  });
}

/**
 * What a learner who knows the characters gives a stroke-order exercise. With `wrong`, the first
 * stroke of the first character that is long enough to have a direction is drawn backwards (once,
 * as a miss before the right one in practice).
 */
export function fakeStrokeResponse(e: StrokeExercise, opts: { wrong?: boolean } = {}): StrokeResponse {
  const chars = strokeCharsOf(e).map((ch) => loadStrokeChar(e.script, ch));
  if (chars.some((c) => c === null)) return { type: 'handwriting_stroke', characters: [], skipped: true };
  return {
    type: 'handwriting_stroke',
    characters: (chars as StrokeChar[]).map((c, i) => {
      const strokes = writeChar(c);
      if (opts.wrong && i === 0) {
        const long = c.strokes.findIndex((s) => pathLength(s.median) >= 200);
        if (long >= 0) strokes[long] = strokeAlong([...c.strokes[long]!.median].reverse(), long * 900);
      }
      return { strokes };
    }),
  };
}
