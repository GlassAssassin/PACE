// A measuring tool, not part of the app: how the stroke check (`match.ts`) treats a simulated hand
// on the real stroke data. Run it after changing `STROKE_TOLERANCES`:
//
//   pnpm exec tsx packages/core/src/handwriting/simulate.ts
//
// For each script it writes about 500 characters twice at three levels of unsteadiness and prints,
// for each level: how many right strokes pass; how many whole characters pass with no miss; and how
// often a stroke drawn backwards, two neighboring strokes exchanged, a missing stroke and an extra
// stroke are caught. The hand is a center line with a slow wobble and a bodily offset, from a fixed
// seed, so two runs print the same figures. It says nothing about a real hand.
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { pathLength, resample, scriptAllows, STROKE_SCRIPTS, type Point, type StrokeChar } from './data';
import { judgeCharacter, judgeNextStroke, replayGuided } from './match';
import { installedStrokeScripts, loadStrokeChar, STROKE_DATA_SETS } from './store';

let seed = 12345;
const random = (): number => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const gauss = (): number => Math.sqrt(-2 * Math.log(random() + 1e-9)) * Math.cos(2 * Math.PI * random());

/** A hand's version of a stroke: `wobble` units of slow wobble and a little jitter, moved bodily by about `offset` units. */
function hand(median: readonly Point[], wobble: number, offset: number): Point[] {
  const n = Math.max(6, Math.round(pathLength(median) / 25));
  const [ox, oy, p1, p2, f1, f2] = [gauss() * offset, gauss() * offset, random() * 6.28, random() * 6.28, 0.5 + random() * 1.5, 0.5 + random() * 1.5];
  return resample(median, n).map(([x, y], i): Point => {
    const t = i / (n - 1);
    return [x + ox + wobble * Math.sin(p1 + t * 6.28 * f1) + gauss() * wobble * 0.15, y + oy + wobble * Math.sin(p2 + t * 6.28 * f2) + gauss() * wobble * 0.15];
  });
}

const percent = (part: number, whole: number): string => `${((part / Math.max(1, whole)) * 100).toFixed(1)}%`;
const require = createRequire(import.meta.url);

for (const script of STROKE_SCRIPTS.filter((s) => installedStrokeScripts().includes(s))) {
  const dir = dirname(require.resolve(`${STROKE_DATA_SETS[script].package}/package.json`));
  const all = readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== 'package.json')
    .map((f) => f.slice(0, -5))
    .filter((ch) => scriptAllows(script, ch));
  // Every kana, and one character in twenty of the rest.
  const picked = [...all.filter((ch) => ch.codePointAt(0)! < 0x3100), ...all.filter((_, i) => i % 20 === 0)];
  const chars = [...new Set(picked)].map((ch) => loadStrokeChar(script, ch)).filter((c): c is StrokeChar => c !== null);
  console.log(`\n${script}: ${chars.length} characters, each written twice`);
  for (const [wobble, offset] of [[15, 20], [30, 35], [45, 50]] as const) {
    const count = { strokes: 0, strokesRight: 0, chars: 0, practice: 0, memory: 0, small: 0, back: 0, backStroke: 0, backWhole: 0, pairs: 0, swapPractice: 0, swapMemory: 0, missing: 0, extra: 0 };
    for (const c of chars) {
      for (let round = 0; round < 2; round++) {
        count.chars++;
        const strokes = c.strokes.map((s) => hand(s.median, wobble, offset));
        strokes.forEach((s, i) => {
          count.strokes++;
          if (judgeNextStroke(c, i, s).ok) count.strokesRight++;
        });
        const practice = replayGuided(c, strokes);
        if (practice.complete && practice.misses === 0) count.practice++;
        if (judgeCharacter(c, strokes).perfect) count.memory++;
        if (judgeCharacter(c, strokes.map((s) => s.map(([x, y]): Point => [x * 0.55 + 60, y * 0.55 + 380]))).perfect) count.small++;
        // One stroke drawn backwards: any stroke long enough to have a direction.
        const directed = c.strokes.map((s, i) => ({ i, length: pathLength(s.median) })).filter((x) => x.length >= 60);
        if (directed.length > 0) {
          count.back++;
          const k = directed[Math.floor(random() * directed.length)]!.i;
          const back = strokes.map((s, i) => (i === k ? [...s].reverse() : s));
          if (!judgeNextStroke(c, k, back[k]!).ok) count.backStroke++;
          if (!judgeCharacter(c, back).perfect) count.backWhole++;
        }
        if (c.strokes.length >= 2) {
          count.pairs++;
          const k = Math.floor(random() * (c.strokes.length - 1));
          const swapped = [...strokes];
          [swapped[k], swapped[k + 1]] = [swapped[k + 1]!, swapped[k]!];
          const tries = replayGuided(c, swapped).tries;
          if (tries[k] && !tries[k].ok) count.swapPractice++;
          if (!judgeCharacter(c, swapped).perfect) count.swapMemory++;
          if (!judgeCharacter(c, strokes.filter((_, i) => i !== k)).perfect) count.missing++;
          if (!judgeCharacter(c, [...strokes, hand(c.strokes[k]!.median, wobble, offset)]).perfect) count.extra++;
        }
      }
    }
    console.log(
      [
        `  wobble ${wobble}, offset ${offset} (of a square 1000 units a side):`,
        `    right strokes that pass: ${percent(count.strokesRight, count.strokes)} of ${count.strokes}`,
        `    whole characters with no miss: in practice ${percent(count.practice, count.chars)}, from memory ${percent(count.memory, count.chars)}, from memory written small ${percent(count.small, count.chars)}`,
        `    a stroke drawn backwards is caught: as a stroke ${percent(count.backStroke, count.back)}, in a whole character ${percent(count.backWhole, count.back)}`,
        `    two neighbors exchanged are caught: in practice ${percent(count.swapPractice, count.pairs)}, from memory ${percent(count.swapMemory, count.pairs)}`,
        `    a missing stroke is caught: ${percent(count.missing, count.pairs)}; an extra stroke: ${percent(count.extra, count.pairs)}`,
      ].join('\n'),
    );
  }
}
