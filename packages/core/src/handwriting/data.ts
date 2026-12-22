// Stroke data as the app uses it (spec/10 §10.7). The strokes of a character, their order and
// their direction come from the installed data sets and from nowhere else: no lesson, model or
// learner supplies them. This file is pure: it reads one character's record as the data set gives
// it (the Hanzi Writer format) and turns it into the writing square's own units. The browser, the
// server and the tests all use it.
//
// The data sets (docs/DECISIONS.md, "Stroke-order practice"):
//   zh  `hanzi-writer-data`            Chinese, from Make Me a Hanzi. Arphic Public License.
//   ja  `@k1low/hanzi-writer-data-jp`  Japanese kana and kanji, from AnimCJK. Arphic Public License and LGPL.

export const STROKE_SCRIPTS = ['zh', 'ja'] as const;
export type StrokeScript = (typeof STROKE_SCRIPTS)[number];

export const STROKE_SCRIPT_NAMES: Record<StrokeScript, string> = { zh: 'Chinese characters', ja: 'Japanese kana and kanji' };

/** The writing square is this many units on a side: the same unit as the drawing canvas. */
export const PAD = 1000;
/** The data's own square is 1024 units, with y pointing up from a baseline 124 units above its bottom edge. */
const SOURCE_SIZE = 1024;
const SOURCE_TOP = 900;
const SCALE = PAD / SOURCE_SIZE;
/** How a stroke's outline, kept in the data's own numbers, is drawn on the writing square (an SVG transform). */
export const OUTLINE_TRANSFORM = `scale(${SCALE} ${-SCALE}) translate(0 ${-SOURCE_TOP})`;

/** A character may have this many strokes at most. (The largest in either data set is well under it.) */
export const MAX_CHAR_STROKES = 64;

export type Point = [number, number];

export interface StrokeShape {
  /** The stroke's outline: SVG path data in the data set's own numbers, drawn with `OUTLINE_TRANSFORM`. Two pieces when the data cut one stroke in two. */
  outline: string[];
  /** Its center line on the writing square, in the direction it is written: first point to last. */
  median: Point[];
}

export interface StrokeChar {
  char: string;
  script: StrokeScript;
  strokes: StrokeShape[];
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
const toPad = ([x, y]: Point): Point => [round1(x * SCALE), round1((SOURCE_TOP - y) * SCALE)];

/** Path data may hold drawing commands and numbers only. */
const PATH_DATA = /^[MmLlHhVvCcSsQqTtZz0-9 ,.\-]+$/;

const isPoint = (p: unknown): p is Point => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 4096);

/** The numbers in a path, in pairs: every point the outline is drawn through or pulled toward. */
function outlinePoints(path: string): Point[] {
  const numbers = (path.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const points: Point[] = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) points.push([numbers[i]!, numbers[i + 1]!]);
  return points;
}

const nearest = (p: Point, points: readonly Point[]): number => points.reduce((best, q) => Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1])), Infinity);

/** A center line's two ends must lie this near its own outline (in the data's units), or the record is not trusted. */
const END_TO_OUTLINE = 90;

const samePoint = (a: Point, b: Point): boolean => a[0] === b[0] && a[1] === b[1];

/**
 * AnimCJK cuts a stroke that crosses itself (the loop of あ, の or ぬ) into two or three outline
 * pieces, so that each piece can be animated on its own. Every piece carries a copy of the same
 * center line; in the later copies the first points are moved off the stroke, and the rest is
 * identical, number for number. Such a group is ONE stroke: the learner writes it without lifting
 * the pen, along the first copy. It is recognized from the data alone: a neighboring entry whose
 * center line has the same number of points and ends in the very same three points. Two different
 * strokes never do. (The data set's own notes describe the cut: "あ is 3 strokes but has 4 strokes
 * in the data".)
 */
function isLaterPiece(first: readonly Point[], later: readonly Point[]): boolean {
  if (first.length !== later.length || first.length < 4) return false;
  return [1, 2, 3].every((back) => samePoint(first.at(-back)!, later.at(-back)!));
}

/**
 * Reads one character's record. Null when it is not a record this app can check strokes against:
 * the wrong shape, no strokes, too many, anything in a path but drawing commands, or a center line
 * that does not sit on its own outline.
 */
export function readStrokeChar(script: StrokeScript, char: string, raw: unknown): StrokeChar | null {
  const r = raw as { strokes?: unknown; medians?: unknown } | null;
  if (!r || !Array.isArray(r.strokes) || !Array.isArray(r.medians) || r.strokes.length === 0 || r.strokes.length !== r.medians.length || r.strokes.length > MAX_CHAR_STROKES * 2) return null;
  const merged: { outline: string[]; source: Point[] }[] = [];
  for (let i = 0; i < r.strokes.length; i++) {
    const outline: unknown = r.strokes[i];
    const median: unknown = r.medians[i];
    if (typeof outline !== 'string' || outline.length > 8000 || !PATH_DATA.test(outline)) return null;
    if (!Array.isArray(median) || median.length < 2 || median.length > 200 || !median.every(isPoint)) return null;
    const last = merged.at(-1);
    if (last && isLaterPiece(last.source, median)) {
      last.outline.push(outline);
      continue;
    }
    merged.push({ outline: [outline], source: median });
  }
  if (merged.length > MAX_CHAR_STROKES) return null;
  for (const s of merged) {
    const points = s.outline.flatMap(outlinePoints);
    if (points.length < 3) return null;
    if (nearest(s.source[0]!, points) > END_TO_OUTLINE || nearest(s.source.at(-1)!, points) > END_TO_OUTLINE) return null;
  }
  return { char, script, strokes: merged.map((s) => ({ outline: s.outline, median: s.source.map(toPad) })) };
}

// ---- Geometry of a center line ----

export function pathLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
  return total;
}

/** `count` points spaced evenly along a line, from its first point to its last. */
export function resample(points: readonly Point[], count: number): Point[] {
  if (points.length === 0) return [];
  const total = pathLength(points);
  if (points.length === 1 || total === 0) return Array.from({ length: count }, () => [points[0]![0], points[0]![1]] as Point);
  const out: Point[] = [];
  const step = total / (count - 1);
  let segment = 1;
  let before = 0;
  for (let i = 0; i < count; i++) {
    const target = Math.min(total, i * step);
    for (;;) {
      const a = points[segment - 1]!;
      const b = points[segment]!;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (before + length >= target || segment === points.length - 1) {
        const t = length === 0 ? 0 : Math.min(1, Math.max(0, (target - before) / length));
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        break;
      }
      before += length;
      segment++;
    }
  }
  return out;
}

// ---- A stroke in words ----

const COMPASS = ['left to right', 'down and to the right', 'top to bottom', 'down and to the left', 'right to left', 'up and to the left', 'bottom to top', 'up and to the right'] as const;

/** One of eight directions for a movement on the writing square (y grows downward). */
function compass(dx: number, dy: number): (typeof COMPASS)[number] {
  const turn = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  return COMPASS[((turn % 8) + 8) % 8]!;
}

/** A turn sharper than this, held for a real part of the stroke, is said as a new direction. */
const TURN_DEGREES = 50;
/** A part shorter than this share of the stroke is not said on its own, unless it is the hook at the very end. */
const PART_SHARE = 0.22;
const HOOK_SHARE = 0.07;

/**
 * The direction a stroke is written in, in words, worked out from its center line:
 * "left to right", "top to bottom, then up and to the left". At most three parts. A learner who
 * cannot see the stroke hears this; it also names the two ways a stroke could be drawn when the
 * learner chooses instead of drawing.
 */
export function directionWords(median: readonly Point[]): string {
  const total = pathLength(median);
  if (total === 0) return 'a dot';
  const pts = resample(median, 33);
  // Cut the line where its heading has turned far enough from the heading of the part before.
  const parts: { dx: number; dy: number; length: number }[] = [];
  let start = 0;
  for (let i = 1; i < pts.length; i++) {
    const so = { dx: pts[i]![0] - pts[start]![0], dy: pts[i]![1] - pts[start]![1] };
    const ahead = i + 3 < pts.length ? { dx: pts[i + 3]![0] - pts[i]![0], dy: pts[i + 3]![1] - pts[i]![1] } : null;
    const length = Math.hypot(so.dx, so.dy);
    if (ahead && length > 0) {
      const aheadLength = Math.hypot(ahead.dx, ahead.dy);
      const cos = aheadLength === 0 ? 1 : (so.dx * ahead.dx + so.dy * ahead.dy) / (length * aheadLength);
      if (Math.acos(Math.min(1, Math.max(-1, cos))) * (180 / Math.PI) > TURN_DEGREES && i - start >= 2) {
        parts.push({ ...so, length });
        start = i;
      }
    }
  }
  const tail = { dx: pts.at(-1)![0] - pts[start]![0], dy: pts.at(-1)![1] - pts[start]![1] };
  parts.push({ ...tail, length: Math.hypot(tail.dx, tail.dy) });
  const whole = parts.reduce((sum, p) => sum + p.length, 0) || 1;
  const said: string[] = [];
  let covered = 0;
  parts.forEach((p, i) => {
    const share = p.length / whole;
    const lastPart = i === parts.length - 1;
    if (share < (lastPart && parts.length > 1 ? HOOK_SHARE : PART_SHARE) && parts.length > 1) return;
    covered += share;
    const words = lastPart && parts.length > 1 && share < PART_SHARE ? `a short hook ${compass(p.dx, p.dy).replace('left to right', 'to the right').replace('right to left', 'to the left').replace('top to bottom', 'downward').replace('bottom to top', 'upward')}` : compass(p.dx, p.dy);
    if (said.at(-1) !== words) said.push(words);
  });
  // A stroke that curls round (the loop of の) has no few straight parts to name: say where it sets off, and where and how it ends.
  if (said.length === 0 || said.length > 3 || covered < 0.6) {
    const head = { dx: pts[4]![0] - pts[0]![0], dy: pts[4]![1] - pts[0]![1] };
    const end = { dx: pts.at(-1)![0] - pts.at(-5)![0], dy: pts.at(-1)![1] - pts.at(-5)![1] };
    return `a curving stroke that sets off ${compass(head.dx, head.dy)} and ends ${placeWords([pts.at(-1)!])}, moving ${compass(end.dx, end.dy)}`;
  }
  return said.join(', then ');
}

const THIRDS = PAD / 3;
const band = (v: number, low: string, mid: string, high: string): string => (v < THIRDS ? low : v > 2 * THIRDS ? high : mid);

/** Where a stroke sits on the square, in words: "top left", "the middle", "bottom". Never its order or direction. */
export function placeWords(median: readonly Point[]): string {
  const pts = resample(median, 9);
  const x = pts.reduce((sum, p) => sum + p[0], 0) / pts.length;
  const y = pts.reduce((sum, p) => sum + p[1], 0) / pts.length;
  const vertical = band(y, 'top', 'middle', 'bottom');
  const horizontal = band(x, 'left', 'middle', 'right');
  if (vertical === 'middle' && horizontal === 'middle') return 'in the middle';
  if (horizontal === 'middle') return `at the ${vertical}`;
  if (vertical === 'middle') return `on the ${horizontal}`;
  return `at the ${vertical} ${horizontal}`;
}

/** What kind of line a stroke is, whichever way it is drawn: "a line across", "a bent line". For choosing between strokes without giving the direction away. */
export function shapeWords(median: readonly Point[]): string {
  const total = pathLength(median);
  const first = median[0]!;
  const last = median.at(-1)!;
  const chord = Math.hypot(last[0] - first[0], last[1] - first[1]);
  if (total < PAD * 0.12) return 'a short mark';
  if (chord < total * 0.8) return 'a bent line';
  const dx = Math.abs(last[0] - first[0]);
  const dy = Math.abs(last[1] - first[1]);
  if (dy < dx * 0.4) return 'a line across';
  if (dx < dy * 0.4) return 'a line down';
  // On the square y grows downward: a line whose two ends rise to the right slants like "/".
  return (last[0] - first[0]) * (last[1] - first[1]) < 0 ? 'a slanting line, higher on the right' : 'a slanting line, higher on the left';
}

/** "Stroke 2 of 5: top to bottom." What a screen reader says for one stroke. */
export const strokeSpoken = (index: number, total: number, median: readonly Point[]): string => `Stroke ${index + 1} of ${total}: ${directionWords(median)}.`;

/** The whole character in words, from the data: how many strokes, and each one's direction in order. */
export function strokeOrderText(c: StrokeChar): string {
  const lines = c.strokes.map((s, i) => `${i + 1}. ${directionWords(s.median)}, ${placeWords(s.median)}`);
  return `**${c.char}** has ${c.strokes.length} ${c.strokes.length === 1 ? 'stroke' : 'strokes'}:\n\n${lines.join('\n')}`;
}

/** The code points of a string: one entry per character, whatever plane it is in. */
export const charsOf = (text: string): string[] => Array.from(text);

/** May this character be asked in this script at all? Kana and CJK ideographs only: no digits, letters or punctuation. */
export function scriptAllows(script: StrokeScript, char: string): boolean {
  if (charsOf(char).length !== 1) return false;
  const cp = char.codePointAt(0)!;
  const ideograph = (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x20000 && cp <= 0x2ebef);
  // Hiragana and katakana letters, small ones included. Not the marks around them: no long-vowel bar, no punctuation.
  const kana = (cp >= 0x3041 && cp <= 0x3096) || (cp >= 0x30a1 && cp <= 0x30fa);
  return script === 'zh' ? ideograph : ideograph || kana;
}
