// Stroke-order practice, checked on the real stroke data that is installed with the app. Nothing
// here states how a character is written: every expectation is either read from the data itself
// (its own order is "right"; any other order, or a stroke turned round, is "wrong") or is a fact
// the data set documents about itself.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { currentCapabilities } from '../catalog';
import type { Stroke } from '../media/strokes';
import { checkStrokeExercise, STROKE_CHECK_EXAMPLE, STROKE_PRACTICE_EXAMPLE, strokeCatalog } from './checks';
import { charsOf, directionWords, PAD, pathLength, placeWords, readStrokeChar, resample, scriptAllows, shapeWords, type Point, type StrokeChar, type StrokeScript } from './data';
import { fakeStrokeResponse, strokeAlong, writeChar } from './fake';
import { judgeStrokeAnswer, SKIPPED_STROKES, strokeReveal, UNGRADABLE_STROKES } from './judge';
import { judgeCharacter, judgeNextStroke, replayGuided, STROKE_TOLERANCES, strokeFit } from './match';
import { publicStroke, strokeAnswerText, strokeCandidates, strokeDataKey, strokeExerciseSchema, strokeLine, strokeProduction, strokeResponseSchema, type StrokeData, type StrokeExercise, type StrokePick, type StrokeResponse } from './schema';
import { installedStrokeScripts, loadStrokeChar, STROKE_DATA_SETS, strokeScriptCapabilities, useStrokeDataRoots } from './store';
import { missWords } from './words';

afterEach(() => useStrokeDataRoots(null));

const ZH = ['人', '大', '口', '木', '山', '日', '永', '水', '学', '我'];
const JA = ['ア', 'あ', 'の', 'カ', '学'];
const load = (script: StrokeScript, ch: string): StrokeChar => {
  const c = loadStrokeChar(script, ch);
  if (!c) throw new Error(`The installed stroke data has no "${ch}" (${script}).`);
  return c;
};
const SAMPLE: StrokeChar[] = [...ZH.map((ch) => load('zh', ch)), ...JA.map((ch) => load('ja', ch))];
const lines = (strokes: Stroke[]): Point[][] => strokes.map(strokeLine);
/** A stroke long enough to have a direction, from 0. */
const longStroke = (c: StrokeChar): number => c.strokes.findIndex((s) => pathLength(s.median) >= 200);

/** A small seeded generator, so every run draws the same wobbles. */
function seeded(seed: number): { next: () => number; gauss: () => number } {
  let s = seed >>> 0;
  const next = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  return { next, gauss: () => Math.sqrt(-2 * Math.log(next() + 1e-9)) * Math.cos(2 * Math.PI * next()) };
}
/** A beginner's hand: the stroke with a slow wobble of `wobble` units, moved bodily by about `offset` units. */
function wobbly(median: readonly Point[], rng: ReturnType<typeof seeded>, wobble: number, offset: number): Point[] {
  const n = Math.max(6, Math.round(pathLength(median) / 25));
  const [ox, oy, p1, p2] = [rng.gauss() * offset, rng.gauss() * offset, rng.next() * 6.28, rng.next() * 6.28];
  const [f1, f2] = [0.5 + rng.next() * 1.5, 0.5 + rng.next() * 1.5];
  return resample(median, n).map(([x, y], i): Point => {
    const t = i / (n - 1);
    return [x + ox + wobble * Math.sin(p1 + t * 6.28 * f1), y + oy + wobble * Math.sin(p2 + t * 6.28 * f2)];
  });
}

describe('the stroke data, as the app reads it', () => {
  it('finds both data sets installed, pinned and with their license files beside them', () => {
    expect(installedStrokeScripts()).toEqual(['zh', 'ja']);
    const require = createRequire(import.meta.url);
    for (const set of Object.values(STROKE_DATA_SETS)) {
      const manifest = require.resolve(`${set.package}/package.json`);
      expect(JSON.parse(readFileSync(manifest, 'utf8')).version).toBe(set.version);
      // The license travels with the data: it is a file inside the same package folder.
      expect(readFileSync(join(dirname(manifest), set.licenseFile), 'utf8').length).toBeGreaterThan(500);
    }
    expect(readFileSync(join(dirname(require.resolve('hanzi-writer-data/package.json')), 'ARPHICPL.TXT'), 'utf8')).toContain('ARPHIC PUBLIC LICENSE');
    expect(strokeScriptCapabilities().map((s) => s.script)).toEqual(['zh', 'ja']);
  });

  it('reads a character into the writing square: every center line inside it, first point to last', () => {
    for (const c of SAMPLE) {
      expect(c.strokes.length).toBeGreaterThan(0);
      for (const s of c.strokes) {
        expect(s.outline.length).toBeGreaterThan(0);
        expect(s.median.length).toBeGreaterThanOrEqual(2);
        for (const [x, y] of s.median) {
          expect(x).toBeGreaterThanOrEqual(-60);
          expect(x).toBeLessThanOrEqual(PAD + 60);
          expect(y).toBeGreaterThanOrEqual(-60);
          expect(y).toBeLessThanOrEqual(PAD + 60);
        }
      }
    }
  });

  it('keeps the stroke count the data gives for a character with no cut strokes', () => {
    const require = createRequire(import.meta.url);
    const dir = dirname(require.resolve('hanzi-writer-data/package.json'));
    for (const ch of ZH) {
      const raw = JSON.parse(readFileSync(join(dir, `${ch}.json`), 'utf8')) as { strokes: string[] };
      expect(load('zh', ch).strokes.length).toBe(raw.strokes.length);
    }
  });

  it('joins a stroke the Japanese data cut in two for its animation: あ is three strokes, as that data set says of itself', () => {
    const require = createRequire(import.meta.url);
    const dir = dirname(require.resolve('@k1low/hanzi-writer-data-jp/package.json'));
    const raw = JSON.parse(readFileSync(join(dir, 'あ.json'), 'utf8')) as { strokes: string[]; medians: Point[][] };
    // The data set's own README: "「あ」 is 3 strokes but has 4 strokes in the data."
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toContain('「あ」 is 3 strokes but has 4 strokes in the data');
    expect(raw.strokes.length).toBe(4);
    const a = load('ja', 'あ');
    expect(a.strokes.length).toBe(3);
    // The joined stroke keeps both outline pieces and the first copy of the center line.
    expect(a.strokes[2]!.outline.length).toBe(2);
    expect(a.strokes[2]!.median.length).toBe(raw.medians[2]!.length);
    // の is cut the same way, into two copies of one line.
    expect(load('ja', 'の').strokes.length).toBe(1);
  });

  it('refuses a record it cannot trust', () => {
    const good = { strokes: ['M 100 100 L 300 100 L 300 140 L 100 140 Z'], medians: [[[100, 120], [300, 120]]] };
    expect(readStrokeChar('zh', '一', good)?.strokes.length).toBe(1);
    expect(readStrokeChar('zh', '一', null)).toBeNull();
    expect(readStrokeChar('zh', '一', { strokes: [], medians: [] })).toBeNull();
    expect(readStrokeChar('zh', '一', { strokes: good.strokes, medians: [] })).toBeNull();
    // Anything in a path but drawing commands and numbers.
    expect(readStrokeChar('zh', '一', { ...good, strokes: ['M 0 0 <script>'] })).toBeNull();
    expect(readStrokeChar('zh', '一', { ...good, strokes: ['M 100 100 url(x)'] })).toBeNull();
    // A center line that does not sit on its own outline.
    expect(readStrokeChar('zh', '一', { ...good, medians: [[[700, 800], [900, 800]]] })).toBeNull();
    expect(readStrokeChar('zh', '一', { ...good, medians: [[[100, 120]]] })).toBeNull();
  });

  it('looks up a single kana or ideograph only, so a file name can never be made from what is asked', () => {
    expect(scriptAllows('zh', '人')).toBe(true);
    expect(scriptAllows('zh', 'あ')).toBe(false);
    expect(scriptAllows('ja', 'あ')).toBe(true);
    for (const bad of ['a', '1', '.', '..', '/', '人人', '', 'package', 'ー', '。', '０']) {
      expect(scriptAllows('ja', bad)).toBe(false);
      expect(loadStrokeChar('ja', bad)).toBeNull();
      expect(loadStrokeChar('zh', bad)).toBeNull();
    }
  });

  it('says a stroke in words, worked out from its center line', () => {
    expect(directionWords([[100, 500], [900, 500]])).toBe('left to right');
    expect(directionWords([[900, 500], [100, 500]])).toBe('right to left');
    expect(directionWords([[500, 100], [500, 900]])).toBe('top to bottom');
    expect(directionWords([[800, 100], [200, 800]])).toBe('down and to the left');
    expect(directionWords([[100, 200], [800, 200], [800, 900]])).toBe('left to right, then top to bottom');
    expect(placeWords([[100, 100], [300, 100]])).toBe('at the top left');
    expect(placeWords([[400, 500], [600, 500]])).toBe('in the middle');
    expect(shapeWords([[100, 500], [900, 500]])).toBe('a line across');
    expect(shapeWords([[500, 100], [500, 900]])).toBe('a line down');
    expect(shapeWords([[100, 200], [800, 200], [800, 900]])).toBe('a bent line');
    // Every stroke of every sample character can be said, in both directions, and the two differ.
    for (const c of SAMPLE) {
      for (const s of c.strokes.filter((x) => pathLength(x.median) >= 200)) {
        expect(directionWords(s.median).length).toBeGreaterThan(3);
        expect(directionWords([...s.median].reverse())).not.toBe(directionWords(s.median));
      }
    }
  });
});

describe('checking a stroke', () => {
  it('passes every stroke written in order along the data', () => {
    for (const c of SAMPLE) {
      const drawn = lines(writeChar(c));
      const guided = replayGuided(c, drawn);
      expect(guided, c.char).toMatchObject({ complete: true, misses: 0, written: c.strokes.length });
      expect(judgeCharacter(c, drawn), c.char).toMatchObject({ perfect: true, right: c.strokes.length, missing: [] });
    }
  });

  it('does not pass a stroke drawn out of order, and says which stroke it was', () => {
    for (const c of SAMPLE.filter((x) => x.strokes.length >= 2)) {
      // The second stroke first.
      const verdict = judgeNextStroke(c, 0, c.strokes[1]!.median);
      expect(verdict.ok, c.char).toBe(false);
      expect(verdict, c.char).toMatchObject({ expected: 0, drew: 1, miss: 'order' });
      // A whole character with its first two strokes exchanged.
      const order = c.strokes.map((_, i) => i);
      [order[0], order[1]] = [1, 0];
      const whole = judgeCharacter(c, lines(writeChar(c, { order })));
      expect(whole.perfect, c.char).toBe(false);
      expect(whole.findings.some((f) => f.result === 'order'), c.char).toBe(true);
      expect(whole.right, c.char).toBe(c.strokes.length - 1);
    }
  });

  it('does not pass a stroke drawn backwards', () => {
    for (const c of SAMPLE) {
      const k = longStroke(c);
      if (k < 0) continue;
      const back = [...c.strokes[k]!.median].reverse();
      expect(judgeNextStroke(c, k, back), c.char).toMatchObject({ ok: false, drew: k, miss: 'backwards' });
      expect(strokeFit(c, k, back), c.char).toMatchObject({ fits: true, backwards: true });
      const whole = judgeCharacter(c, lines(writeChar(c, { backwards: k })));
      expect(whole.perfect, c.char).toBe(false);
      expect(whole.findings[k], c.char).toMatchObject({ is: k, result: 'backwards' });
      expect(whole.right, c.char).toBe(c.strokes.length - 1);
    }
  });

  it('does not pass a stroke far from where it belongs', () => {
    const c = load('zh', '人');
    // The first stroke, moved bodily 450 units to the right: its shape is right and its place is not.
    const moved = c.strokes[0]!.median.map(([x, y]): Point => [x + 450, y]);
    expect(judgeNextStroke(c, 0, moved).ok).toBe(false);
    // A scribble across the whole square is no stroke of any sample character.
    const scribble: Point[] = [[50, 50], [950, 100], [80, 300], [950, 500], [60, 700], [950, 950]];
    for (const ch of SAMPLE) expect(judgeNextStroke(ch, 0, scribble).ok, ch.char).toBe(false);
    // A dot where a long stroke is due.
    expect(judgeNextStroke(c, 0, [[500, 500]]).ok).toBe(false);
  });

  it('passes a wobbly but right stroke: a beginner\'s hand, a little off and a little uneven', () => {
    const rng = seeded(20261116);
    let tried = 0;
    let passed = 0;
    for (let round = 0; round < 6; round++) {
      for (const c of SAMPLE) {
        c.strokes.forEach((s, i) => {
          tried++;
          // A wobble of 3% of the square and an offset of about 3.5%: on a phone-sized square, a finger's width.
          if (judgeNextStroke(c, i, wobbly(s.median, rng, 30, 35)).ok) passed++;
        });
      }
    }
    expect(tried).toBeGreaterThan(250);
    // Nearly every stroke passes. (Measured on 479 Chinese characters with these tolerances, by simulate.ts: 99.3%.)
    expect(passed / tried).toBeGreaterThan(0.985);
    // A stroke two thirds as long, a stroke a fifth too long, and one tilted by 15 degrees all pass.
    const c = load('zh', '大');
    const k = longStroke(c);
    const m = resample(c.strokes[k]!.median, 30);
    expect(judgeNextStroke(c, k, m.slice(0, 20)).ok).toBe(true);
    const [cx, cy] = [m.reduce((a, p) => a + p[0], 0) / m.length, m.reduce((a, p) => a + p[1], 0) / m.length];
    const tilt = (deg: number): Point[] => m.map(([x, y]): Point => [cx + (x - cx) * Math.cos((deg * Math.PI) / 180) - (y - cy) * Math.sin((deg * Math.PI) / 180), cy + (x - cx) * Math.sin((deg * Math.PI) / 180) + (y - cy) * Math.cos((deg * Math.PI) / 180)]);
    expect(judgeNextStroke(c, k, tilt(15)).ok).toBe(true);
    // Turned a quarter of the way around, it is no longer that stroke.
    expect(strokeFit(c, k, tilt(90)).fits).toBe(false);
  });

  it('still catches a backwards or swapped stroke when the hand is wobbly', () => {
    const rng = seeded(7);
    let backwards = 0;
    let caught = 0;
    for (let round = 0; round < 4; round++) {
      for (const c of SAMPLE) {
        const k = longStroke(c);
        if (k < 0) continue;
        backwards++;
        if (!judgeNextStroke(c, k, wobbly([...c.strokes[k]!.median].reverse(), rng, 30, 35)).ok) caught++;
      }
    }
    expect(caught).toBe(backwards);
  });

  it('finds too many strokes and too few', () => {
    for (const c of SAMPLE.filter((x) => x.strokes.length >= 3)) {
      const all = lines(writeChar(c));
      const few = judgeCharacter(c, all.slice(0, -1));
      expect(few, c.char).toMatchObject({ perfect: false, drawn: c.strokes.length - 1, missing: [c.strokes.length - 1] });
      expect(few.right, c.char).toBe(c.strokes.length - 1);
      // One stroke made twice.
      const many = judgeCharacter(c, [...all, all[0]!]);
      expect(many.perfect, c.char).toBe(false);
      expect(many.drawn, c.char).toBe(c.strokes.length + 1);
      expect(many.findings.filter((f) => f.result !== 'right').length, c.char).toBeGreaterThanOrEqual(1);
      // In practice, a stroke after the last is not counted as written.
      const guided = replayGuided(c, [...all, all[0]!]);
      expect(guided.complete, c.char).toBe(true);
      expect(guided.tries.at(-1), c.char).toMatchObject({ ok: false, miss: 'extra' });
    }
    expect(judgeCharacter(load('zh', '人'), [])).toMatchObject({ perfect: false, right: 0, drawn: 0, missing: [0, 1] });
  });

  it('does not mind a character written small, large or off center from memory', () => {
    for (const c of SAMPLE) {
      const drawn = lines(writeChar(c));
      const small = drawn.map((l) => l.map(([x, y]): Point => [x * 0.5 + 40, y * 0.5 + 420]));
      expect(judgeCharacter(c, small).perfect, c.char).toBe(true);
      const shifted = drawn.map((l) => l.map(([x, y]): Point => [x * 0.8 + 180, y * 0.8 + 20]));
      expect(judgeCharacter(c, shifted).perfect, c.char).toBe(true);
      // Written small is not a way around the order: the same small character with two strokes exchanged is still wrong.
      if (c.strokes.length >= 2) expect(judgeCharacter(c, [small[1]!, small[0]!, ...small.slice(2)]).perfect, c.char).toBe(false);
    }
  });

  it('gives a stroke too short to have a direction the benefit of the doubt, and nothing longer', () => {
    expect(STROKE_TOLERANCES).toMatchObject({ directionMin: 60, tap: 25, tapStroke: 120 });
    const dot: StrokeChar = { char: '丶', script: 'zh', strokes: [{ outline: ['M 0 0 L 1 1 Z'], median: [[480, 460], [520, 500]] }] };
    // A short mark drawn either way around is the dot; a tap on it too.
    expect(judgeNextStroke(dot, 0, [[520, 500], [480, 460]]).ok).toBe(true);
    expect(judgeNextStroke(dot, 0, [[500, 480]]).ok).toBe(true);
    const line: StrokeChar = { char: '一', script: 'zh', strokes: [{ outline: ['M 0 0 L 1 1 Z'], median: [[200, 500], [800, 500]] }] };
    expect(judgeNextStroke(line, 0, [[800, 500], [200, 500]])).toMatchObject({ ok: false, miss: 'backwards' });
    expect(judgeNextStroke(line, 0, [[500, 500]]).ok).toBe(false);
    // A short line drawn backwards where a stroke with a direction is due is still backwards (found by the independent review).
    const short: StrokeChar = { char: '一', script: 'zh', strokes: [{ outline: ['M 0 0 L 1 1 Z'], median: [[400, 500], [600, 500]] }] };
    expect(judgeNextStroke(short, 0, [[529.5, 500], [470.5, 500]])).toMatchObject({ ok: false, miss: 'backwards' });
    expect(judgeCharacter(short, [[[529.5, 500], [470.5, 500]]]).perfect).toBe(false);
    expect(judgeNextStroke(short, 0, [[470.5, 500], [529.5, 500]]).ok).toBe(true);
    // Any backwards line longer than a tap is caught, down to the shortest that is long enough to count as the stroke at all.
    for (const length of [26, 40, 80, 150]) expect(judgeNextStroke(short, 0, [[500 + length / 2, 500], [500 - length / 2, 500]]).ok, String(length)).toBe(false);
    // A tap is no answer to a stroke of 200 units; it can stand for a stroke of 100.
    expect(judgeNextStroke(short, 0, [[500, 500]]).ok).toBe(false);
    const mark: StrokeChar = { char: '丶', script: 'zh', strokes: [{ outline: ['M 0 0 L 1 1 Z'], median: [[450, 500], [550, 500]] }] };
    expect(judgeNextStroke(mark, 0, [[500, 500]]).ok).toBe(true);
    expect(judgeNextStroke(mark, 0, [[530, 500], [470, 500]])).toMatchObject({ ok: false, miss: 'backwards' });
  });
});

const exercise = (over: Partial<StrokeExercise> = {}): StrokeExercise => ({ ...structuredClone(STROKE_CHECK_EXAMPLE), ...over });
const dataFor = (e: StrokeExercise): StrokeData => Object.fromEntries(charsOf(e.characters).map((ch) => [strokeDataKey(e.script, ch), loadStrokeChar(e.script, ch)]));
const drawnResponse = (strokes: Stroke[][]): StrokeResponse => ({ type: 'handwriting_stroke', characters: strokes.map((s) => ({ strokes: s })) });

describe('judging a whole answer', () => {
  const e = exercise({ characters: '大' });
  const data = dataFor(e);
  const c = load('zh', '大');
  const seed = 'seed-1';

  it('from memory: every stroke in turn and the right way around is recalled', () => {
    const judged = judgeStrokeAnswer(e, data, fakeStrokeResponse(e), { check: 'memory', seed });
    expect(judged).toMatchObject({ mode: 'draw', grade: 'recalled', score: 1, complete: true, detail: [], ungradableReason: null });
    expect(judged.line).toBe('Every stroke is there, in the right order and the right way around.');
    expect(judged.notes).toContain('Checked by code against the stroke data');
  });

  it('from memory: names the stroke that went wrong and says how it goes', () => {
    const k = longStroke(c);
    const judged = judgeStrokeAnswer(e, data, drawnResponse([writeChar(c, { backwards: k })]), { check: 'memory', seed });
    expect(judged.grade).toBe('partial');
    expect(judged.line).toBe(`${c.strokes.length - 1} of ${c.strokes.length} strokes are right: in turn and the right way around.`);
    expect(judged.detail).toEqual([`Stroke ${k + 1} was drawn the wrong way around. It goes ${directionWords(c.strokes[k]!.median)}.`]);
    // The line says how many, never which; only the detail names a stroke.
    expect(judged.line).not.toContain(directionWords(c.strokes[k]!.median));
    // Every stroke in the wrong order is not half right.
    const reversed = judgeStrokeAnswer(e, data, drawnResponse([writeChar(c, { order: c.strokes.map((_, i) => c.strokes.length - 1 - i) })]), { check: 'memory', seed });
    expect(reversed.grade).toBe('lapsed');
    expect(reversed.detail.some((d) => d.includes('out of turn'))).toBe(true);
  });

  it('from memory: nothing written is "I don\'t know", a miss; a skip and missing data are not measured', () => {
    expect(judgeStrokeAnswer(e, data, { type: 'handwriting_stroke', characters: [] }, { check: 'memory', seed })).toMatchObject({ mode: 'blank', grade: 'lapsed', score: 0, line: 'Nothing was written.' });
    expect(judgeStrokeAnswer(e, data, { type: 'handwriting_stroke', characters: [], skipped: true }, { check: 'memory', seed })).toMatchObject({ mode: 'skipped', grade: 'ungradable', ungradableReason: SKIPPED_STROKES });
    expect(judgeStrokeAnswer(e, {}, fakeStrokeResponse(e), { check: 'memory', seed })).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE_STROKES.noData });
    expect(judgeStrokeAnswer(e, undefined, fakeStrokeResponse(e), { check: 'memory', seed }).grade).toBe('ungradable');
    // More characters than were asked for cannot be read as an answer to this question.
    const two = fakeStrokeResponse(e);
    expect(judgeStrokeAnswer(e, data, { ...two, characters: [...two.characters, ...two.characters] }, { check: 'memory', seed }).grade).toBe('ungradable');
  });

  it('extra strokes count against the answer as much as missing ones', () => {
    const all = writeChar(c);
    const padded = judgeStrokeAnswer(e, data, drawnResponse([[...all, ...all, ...all]]), { check: 'memory', seed });
    expect(padded.grade).toBe('lapsed');
    expect(padded.score).toBeLessThan(0.5);
  });

  it('in practice: tries that missed are kept as information, and the character still counts as written', () => {
    const k = longStroke(c);
    const right = writeChar(c);
    // The stroke at k is first drawn backwards, then right.
    const tries = [...right.slice(0, k), strokeAlong([...c.strokes[k]!.median].reverse(), 50_000), ...right.slice(k)];
    const judged = judgeStrokeAnswer(e, data, drawnResponse([tries]), { check: 'practice', seed });
    expect(judged).toMatchObject({ grade: 'partial', complete: true, score: 1 });
    expect(judged.line).toBe(`All ${c.strokes.length} strokes are written. One try missed on the way.`);
    expect(judged.detail).toEqual([`That is stroke ${k + 1}, drawn the wrong way around. It goes ${directionWords(c.strokes[k]!.median)}.`]);
    expect(judgeStrokeAnswer(e, data, fakeStrokeResponse(e), { check: 'practice', seed })).toMatchObject({ grade: 'recalled', complete: true });
    const part = judgeStrokeAnswer(e, data, drawnResponse([right.slice(0, 1)]), { check: 'practice', seed });
    expect(part).toMatchObject({ complete: false, line: `1 of ${c.strokes.length} strokes written so far.` });
  });

  it('judges several characters, each on its own square', () => {
    const two = exercise({ characters: '人口' });
    const d = dataFor(two);
    expect(judgeStrokeAnswer(two, d, fakeStrokeResponse(two), { check: 'memory', seed }).grade).toBe('recalled');
    const first = writeChar(load('zh', '人'));
    const second = writeChar(load('zh', '口'), { order: [1, 0, 2] });
    const judged = judgeStrokeAnswer(two, d, drawnResponse([first, second]), { check: 'memory', seed });
    expect(judged.grade).toBe('partial');
    // With more than one character, each line says which one it is about.
    expect(judged.detail.every((line) => line.startsWith('口: '))).toBe(true);
    // Only the first character written: the second is all missing.
    const half = judgeStrokeAnswer(two, d, drawnResponse([first]), { check: 'memory', seed });
    expect(half.detail.filter((line) => line.startsWith('口: Stroke') && line.includes('is missing')).length).toBe(3);
  });

  it('says a miss in words that name the stroke by its number and its direction', () => {
    const verdict = judgeNextStroke(c, 0, c.strokes[1]!.median);
    expect(missWords(c, verdict)).toBe(`That is stroke 2. Stroke 1 comes first: ${directionWords(c.strokes[0]!.median)}, ${placeWords(c.strokes[0]!.median)}.`);
    expect(missWords(c, judgeNextStroke(c, 0, c.strokes[0]!.median))).toBe(`Stroke 1 of ${c.strokes.length} is right.`);
  });

  it('keeps an answer in words that hold no stroke: what a receipt and a tutor may be given', () => {
    const r = fakeStrokeResponse(e);
    expect(strokeProduction(r)).toBe(`[Handwriting: ${c.strokes.length} strokes drawn.]`);
    expect(strokeProduction({ type: 'handwriting_stroke', characters: [], skipped: true })).toBe('');
    expect(strokeProduction({ type: 'handwriting_stroke', characters: [{ strokes: [], picks: [{ key: 's1', way: 'a' }] }] })).toBe('[Handwriting, answered by choosing each stroke in turn: 1 choice.]');
  });

  it('holds an answer to its limits', () => {
    expect(strokeResponseSchema.safeParse(fakeStrokeResponse(e)).success).toBe(true);
    const point: [number, number, number, number] = [10, 10, 0, 0.5];
    const big: Stroke = { device: 'mouse', points: Array.from({ length: 2000 }, () => point) };
    expect(strokeResponseSchema.safeParse({ type: 'handwriting_stroke', characters: [{ strokes: Array.from({ length: 13 }, () => big) }] }).success).toBe(false);
    expect(strokeResponseSchema.safeParse({ type: 'handwriting_stroke', characters: Array.from({ length: 5 }, () => ({ strokes: [] })) }).success).toBe(false);
    expect(strokeResponseSchema.safeParse({ type: 'handwriting_stroke', characters: [{ strokes: [], picks: [{ key: '../x', way: 'a' }] }] }).success).toBe(false);
    expect(strokeResponseSchema.safeParse({ type: 'handwriting_stroke', characters: [{ strokes: [{ device: 'mouse', points: [[2000, 10, 0, 0.5]] }] }] }).success).toBe(false);
  });
});

describe('choosing each stroke in place of drawing it', () => {
  const e = exercise({ characters: '木' });
  const data = dataFor(e);
  const c = load('zh', '木');
  const seed = 'lesson-seed';
  /** The choices of a learner who knows the order: each stroke in turn, by the key and the way the candidates give it. */
  const rightPicks = (): StrokePick[] => {
    const withKey = strokeCandidates(c, seed, e.id, 0, true);
    return c.strokes.map((_, i) => {
      const cand = withKey.find((x) => x.index === i)!;
      return { key: cand.key, way: cand.forward! };
    });
  };
  const chosen = (picks: StrokePick[]): StrokeResponse => ({ type: 'handwriting_stroke', characters: [{ strokes: [], picks }] });

  it('offers every stroke once, under keys and in an order that say nothing about the real one', () => {
    const memory = strokeCandidates(c, seed, e.id, 0, false);
    expect(memory.map((x) => x.key)).toEqual(c.strokes.map((_, i) => `s${i + 1}`));
    for (const cand of memory) {
      expect(cand).not.toHaveProperty('index');
      expect(cand).not.toHaveProperty('forward');
      expect(cand.ways.a).not.toBe(cand.ways.b);
      expect(cand.label).not.toMatch(/\bto\b.*\bto\b/); // a kind of line and a place, never a direction
    }
    // The same seed gives the same shuffle; some seed gives an order that is not the real one, and a way that is not always "a".
    expect(strokeCandidates(c, seed, e.id, 0, true)).toEqual(strokeCandidates(c, seed, e.id, 0, true));
    const seeds = Array.from({ length: 12 }, (_, i) => `s${i}`);
    expect(seeds.some((s) => strokeCandidates(c, s, e.id, 0, true).some((x, n) => x.index !== n))).toBe(true);
    expect(new Set(seeds.flatMap((s) => strokeCandidates(c, s, e.id, 0, true).map((x) => x.forward))).size).toBe(2);
  });

  it('reads the choices back with the lesson\'s seed: right order and direction is recalled', () => {
    expect(judgeStrokeAnswer(e, data, chosen(rightPicks()), { check: 'memory', seed })).toMatchObject({ mode: 'choose', grade: 'recalled', complete: true });
    expect(judgeStrokeAnswer(e, data, chosen(rightPicks()), { check: 'practice', seed })).toMatchObject({ mode: 'choose', grade: 'recalled', complete: true });
    // Read with another seed, the same keys mean other strokes.
    const other = Array.from({ length: 20 }, (_, i) => `other-${i}`).map((s) => judgeStrokeAnswer(e, data, chosen(rightPicks()), { check: 'memory', seed: s }).grade);
    expect(other.some((g) => g !== 'recalled')).toBe(true);
  });

  it('finds a stroke said to be drawn the other way, a stroke chosen out of turn, and a stroke chosen twice', () => {
    const picks = rightPicks();
    const flipped = picks.map((p, i) => (i === 1 ? { ...p, way: p.way === 'a' ? ('b' as const) : ('a' as const) } : p));
    const back = judgeStrokeAnswer(e, data, chosen(flipped), { check: 'memory', seed });
    expect(back.grade).toBe('partial');
    expect(back.detail).toEqual([`Stroke 2 was drawn the wrong way around. It goes ${directionWords(c.strokes[1]!.median)}.`]);
    const swapped = [picks[1]!, picks[0]!, ...picks.slice(2)];
    expect(judgeStrokeAnswer(e, data, chosen(swapped), { check: 'memory', seed }).grade).toBe('partial');
    const practice = judgeStrokeAnswer(e, data, chosen(swapped), { check: 'practice', seed });
    expect(practice.complete).toBe(false);
    expect(practice.detail[0]).toContain('That is stroke 2. Stroke 1 comes first');
    const twice = judgeStrokeAnswer(e, data, chosen([picks[0]!, picks[0]!, ...picks.slice(1)]), { check: 'memory', seed });
    expect(twice.grade).not.toBe('recalled');
    // In practice a choice that missed is not placed, so the same stroke can be chosen again and put right (found by the independent review).
    const corrected = [{ ...picks[0]!, way: picks[0]!.way === 'a' ? ('b' as const) : ('a' as const) }, ...picks];
    const put = judgeStrokeAnswer(e, data, chosen(corrected), { check: 'practice', seed });
    expect(put).toMatchObject({ complete: true, grade: 'partial' });
    expect(put.detail).toEqual([`That is stroke 1, drawn the wrong way around. It goes ${directionWords(c.strokes[0]!.median)}.`]);
    // A key that is not a candidate counts for nothing.
    expect(judgeStrokeAnswer(e, data, chosen([{ key: 's99', way: 'a' }]), { check: 'memory', seed }).grade).toBe('lapsed');
  });
});

describe('what the browser is given', () => {
  const e = exercise({ characters: '山', guide: 'none' });
  const data = dataFor(e);

  it('a check from memory: no stroke data, and no candidates until the learner asks to choose', () => {
    const view = publicStroke(e, data, { check: 'memory', choosing: false, seed: 'x' });
    expect(view).toMatchObject({ script: 'zh', guide: 'none', count: 1, available: true, check: 'memory', choosing: false });
    expect(view.characters).toEqual([{ data: null, candidates: null }]);
    const text = JSON.stringify(view);
    // Not one number of the character's strokes is in it.
    expect(text).not.toContain(load('zh', '山').strokes[0]!.outline[0]!.slice(0, 20));
    const choosing = publicStroke(e, data, { check: 'memory', choosing: true, seed: 'x' });
    expect(choosing.characters[0]!.data).toBeNull();
    expect(choosing.characters[0]!.candidates).toHaveLength(load('zh', '山').strokes.length);
    expect(JSON.stringify(choosing)).not.toContain('"index"');
    expect(JSON.stringify(choosing)).not.toContain('"forward"');
    expect(JSON.stringify(choosing)).not.toContain('"median"');
  });

  it('practice: the strokes, so each can be checked as it is drawn; and a check never shows an outline', () => {
    const practice = publicStroke({ ...e, guide: 'outline' }, data, { check: 'practice', choosing: false, seed: 'x' });
    expect(practice.guide).toBe('outline');
    expect(practice.characters[0]!.data?.strokes.length).toBe(load('zh', '山').strokes.length);
    expect(publicStroke({ ...e, guide: 'outline' }, data, { check: 'memory', choosing: false, seed: 'x' }).guide).toBe('none');
  });

  it('says so when the stroke data is not there', () => {
    expect(publicStroke(e, {}, { check: 'practice', choosing: false, seed: 'x' })).toMatchObject({ available: false, characters: [{ data: null, candidates: null }] });
  });

  it('the answer in words, and what code found, come only from the data', () => {
    const c = load('zh', '山');
    const text = strokeAnswerText(e, data);
    expect(text).toContain(`**山** has ${c.strokes.length} strokes`);
    c.strokes.forEach((s, i) => expect(text).toContain(`${i + 1}. ${directionWords(s.median)}, ${placeWords(s.median)}`));
    const reveal = strokeReveal(e, data, drawnResponse([writeChar(c, { backwards: 0 })]), 'x')!;
    expect(reveal.characters[0]!.data.char).toBe('山');
    expect(reveal.characters[0]!.findings[0]).toMatchObject({ drawn: 0, is: 0, result: 'backwards' });
    expect(reveal.detail).toHaveLength(1);
    expect(strokeReveal(e, {}, null, 'x')).toBeNull();
  });
});

describe('the lesson checks for a stroke-order exercise', () => {
  const issuesFor = (e: StrokeExercise, verify = false): string[] => {
    const issues: string[] = [];
    checkStrokeExercise('exercises.e1', e, verify, issues);
    return issues;
  };

  it('passes the examples the lesson builder is given', () => {
    for (const example of [STROKE_PRACTICE_EXAMPLE, STROKE_CHECK_EXAMPLE]) expect(strokeExerciseSchema.safeParse(example).success).toBe(true);
    expect(issuesFor(STROKE_PRACTICE_EXAMPLE)).toEqual([]);
    expect(issuesFor(STROKE_CHECK_EXAMPLE, true)).toEqual([]);
    const [entry] = strokeCatalog(currentCapabilities().exercise_types);
    expect(entry?.scripts.map((s) => s.script)).toEqual(['zh', 'ja']);
    expect(entry?.examples).toEqual([STROKE_PRACTICE_EXAMPLE, STROKE_CHECK_EXAMPLE]);
    // The examples have no answer for a model to fill in.
    for (const example of entry!.examples) expect(example).not.toHaveProperty('answer');
  });

  it('refuses a character the installed data does not have', () => {
    // An ideograph in the allowed range that the Chinese data lacks, found by looking: nothing here names one from memory.
    let missing = '';
    for (let cp = 0x9fa5; cp > 0x9f00 && !missing; cp--) if (!loadStrokeChar('zh', String.fromCodePoint(cp))) missing = String.fromCodePoint(cp);
    expect(missing).not.toBe('');
    expect(issuesFor(exercise({ characters: missing }))).toEqual([`exercises.e1.characters: the installed stroke data (hanzi-writer-data) has no usable record for "${missing}"; choose another character or another exercise type`]);
    // A lookup that finds nothing refuses any character.
    const issues: string[] = [];
    checkStrokeExercise('exercises.e1', exercise(), false, issues, () => null);
    expect(issues).toHaveLength(1);
  });

  it('refuses anything that is not a character of the script, too many characters, a rubric, and an outline on a check', () => {
    expect(issuesFor(exercise({ characters: 'ren' }))).toHaveLength(3);
    expect(issuesFor(exercise({ characters: '人 口' }))[0]).toContain('give only the characters to write');
    expect(issuesFor(exercise({ characters: 'あ' }))[0]).toContain('is not a Chinese character');
    expect(issuesFor(exercise({ script: 'ja', characters: 'あ' }))).toEqual([]);
    expect(issuesFor(exercise({ characters: '人大口木山' }))[0]).toContain('at most 4 characters');
    expect(issuesFor(exercise({ rubric: [{ id: 'c1', criterion: 'Neat', points: 1, core: true }] }))[0]).toContain('leave the rubric empty');
    expect(issuesFor(exercise({ guide: 'outline' }), true)).toEqual(['exercises.e1.guide: a verify item is written from memory on an empty square; use "none"']);
    expect(issuesFor(exercise({ guide: 'outline' }), false)).toEqual([]);
  });

  it('is not offered at all when no stroke data is installed', () => {
    expect(currentCapabilities().exercise_types).toContain('handwriting_stroke');
    expect(currentCapabilities().addons_available).toContain('handwriting');
    useStrokeDataRoots({});
    expect(installedStrokeScripts()).toEqual([]);
    const caps = currentCapabilities();
    expect(caps.exercise_types).not.toContain('handwriting_stroke');
    expect(caps.addons_available).not.toContain('handwriting');
    expect(caps.stroke_scripts).toEqual([]);
    expect(strokeCatalog(caps.exercise_types)).toEqual([]);
    expect(loadStrokeChar('zh', '人')).toBeNull();
    expect(issuesFor(exercise())).toEqual(['exercises.e1.script: the stroke data for "zh" (Chinese characters) is not installed on this computer, so this exercise cannot be checked']);
    // Every other type is still there.
    expect(caps.exercise_types).toContain('draw_canvas');
    expect(caps.exercise_types.length).toBe(currentCapabilities().exercise_types.length);
  });

  it('offers only the script whose data is there', () => {
    const require = createRequire(import.meta.url);
    useStrokeDataRoots({ zh: dirname(require.resolve('hanzi-writer-data/package.json')) });
    expect(installedStrokeScripts()).toEqual(['zh']);
    expect(strokeCatalog(currentCapabilities().exercise_types)[0]?.scripts.map((s) => s.script)).toEqual(['zh']);
    expect(issuesFor(exercise({ script: 'ja', characters: 'あ' }))[0]).toContain('is not installed');
    expect(issuesFor(exercise())).toEqual([]);
  });
});
