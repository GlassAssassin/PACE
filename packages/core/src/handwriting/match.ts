// Checking handwriting stroke by stroke (spec/10 §10.7). Code decides, from what was drawn and the
// stroke data: is this the stroke that comes next, drawn the right way, roughly where it belongs?
// Pure, so the browser can answer at once while the learner practices, and the server can work the
// same answer out again from the stored strokes: it never takes the browser's word for a verdict.
//
// A drawn stroke and a stroke's center line are each walked in 24 even steps. Four things are measured:
//
//   place      the mean distance between the two walks, step for step
//   ends       how far the drawn stroke's two ends are from the center line's two ends
//   shape      the same mean distance once the two are laid over each other, center on center
//   length     the drawn stroke's length against the center line's
//
// A stroke fits when all four are inside `STROKE_TOLERANCES`. The walks are compared in both
// directions; a stroke that fits better backwards was drawn backwards. Only a dot (a stroke under
// 60 units) and a tap (a mark under 25 units, standing for a short stroke) have no direction. The tolerances are wide on
// purpose: a beginner's or a child's wobbly stroke, a little too high or too short, must pass.
// What must not pass is a stroke drawn the wrong way around, or one that belongs later.
import { PAD, pathLength, resample, type Point, type StrokeChar } from './data';

export const STROKE_TOLERANCES = {
  /** Steps in a walk along a stroke. */
  samples: 24,
  /** Place: the walks may be this far apart on average: 17% of the square's side. */
  place: 170,
  /** Ends: each end may be this far from where it belongs: 25% of the side. */
  ends: 250,
  /** Shape: laid center on center, the walks may differ by this share of the stroke's length (about a 35° tilt)… */
  shape: 0.15,
  /** …and never by less than this many units, so that a dot may be a tap. */
  shapeFloor: 60,
  /** Length: between about a third and two and a half times the stroke's own, after this many units of grace. */
  shortest: 0.35,
  longest: 2.6,
  lengthGrace: 60,
  /** A stroke this long has a direction. A shorter one is a dot: it may be drawn either way around. */
  directionMin: 60,
  /** A mark shorter than this is a tap: it has no direction of its own… */
  tap: 25,
  /** …and can stand only for a stroke shorter than this. A long stroke needs a line that goes the right way. */
  tapStroke: 120,
  /** Another stroke is taken to be the one meant only when it fits this much better: under 60% of the distance, and by 40 units at least. */
  betterBy: 0.6,
  betterMargin: 40,
  /** A whole character written from memory may be this much smaller or larger than the square expects, and off center: it is fitted first. */
  fitMin: 0.4,
  fitMax: 2.5,
} as const;

const T = STROKE_TOLERANCES;

/** How a drawn stroke sits against one stroke of the character. `distance` is the place measure in the direction that fits better. */
export interface StrokeFit {
  fits: boolean;
  backwards: boolean;
  distance: number;
}

interface Walk {
  points: Point[];
  reversed: Point[];
  length: number;
  centre: Point;
}

const centreOf = (points: readonly Point[]): Point => [points.reduce((s, p) => s + p[0], 0) / points.length, points.reduce((s, p) => s + p[1], 0) / points.length];

function walk(points: readonly Point[]): Walk {
  const sampled = resample(points, T.samples);
  return { points: sampled, reversed: [...sampled].reverse(), length: pathLength(points), centre: centreOf(sampled) };
}

const walks = new WeakMap<StrokeChar, Walk[]>();
function charWalks(c: StrokeChar): Walk[] {
  let made = walks.get(c);
  if (!made) {
    made = c.strokes.map((s) => walk(s.median));
    walks.set(c, made);
  }
  return made;
}

const NO_FIT: StrokeFit = { fits: false, backwards: false, distance: Infinity };

function compare(drawn: Walk, target: Walk): StrokeFit {
  const measure = (line: readonly Point[]) => {
    let place = 0;
    let shape = 0;
    for (let i = 0; i < T.samples; i++) {
      const a = drawn.points[i]!;
      const b = line[i]!;
      place += Math.hypot(a[0] - b[0], a[1] - b[1]);
      shape += Math.hypot(a[0] - drawn.centre[0] - (b[0] - target.centre[0]), a[1] - drawn.centre[1] - (b[1] - target.centre[1]));
    }
    const first = Math.hypot(drawn.points[0]![0] - line[0]![0], drawn.points[0]![1] - line[0]![1]);
    const last = Math.hypot(drawn.points.at(-1)![0] - line.at(-1)![0], drawn.points.at(-1)![1] - line.at(-1)![1]);
    return { place: place / T.samples, shape: shape / T.samples, ends: Math.max(first, last) };
  };
  const ratio = (drawn.length + T.lengthGrace) / (target.length + T.lengthGrace);
  if (ratio < T.shortest || ratio > T.longest) return NO_FIT;
  const shapeAllowed = Math.max(T.shapeFloor, target.length * T.shape);
  const within = (m: { place: number; shape: number; ends: number }): boolean => m.place <= T.place && m.ends <= T.ends && m.shape <= shapeAllowed;
  const forward = measure(target.points);
  const back = measure(target.reversed);
  const tapped = drawn.length < T.tap;
  // A tap is no answer to a long stroke.
  if (tapped && target.length >= T.tapStroke) return NO_FIT;
  // A dot has no direction, and a tap shows none: such a stroke fits if it fits either way around, and is never called backwards.
  // Anything longer that is drawn where a stroke with a direction is due must go the right way, however short it is:
  // a short line drawn backwards is still backwards.
  const hasDirection = !tapped && target.length >= T.directionMin;
  if (!hasDirection) return within(forward) || within(back) ? { fits: true, backwards: false, distance: Math.min(forward.place, back.place) } : NO_FIT;
  if (forward.place <= back.place) return within(forward) ? { fits: true, backwards: false, distance: forward.place } : NO_FIT;
  return within(back) ? { fits: true, backwards: true, distance: back.place } : NO_FIT;
}

/** How one drawn stroke sits against stroke `index` of a character. */
export const strokeFit = (c: StrokeChar, index: number, drawn: readonly Point[]): StrokeFit => {
  const target = charWalks(c)[index];
  return target && drawn.length > 0 ? compare(walk(drawn), target) : NO_FIT;
};

/** True when `other` fits so much better than `own` that it must be the stroke that was meant. */
const clearlyBetter = (other: StrokeFit, own: StrokeFit): boolean => other.fits && other.distance < own.distance * T.betterBy && own.distance - other.distance > T.betterMargin;

/**
 * What was wrong with a stroke:
 *   backwards  the right stroke, drawn the wrong way around
 *   order      a stroke of the character that comes later
 *   done       a stroke that is already written
 *   place      not where the stroke belongs, or not its shape
 *   extra      (a whole character only) a stroke the character does not have
 */
export type StrokeMiss = 'backwards' | 'order' | 'done' | 'place' | 'extra';

export interface StrokeVerdict {
  ok: boolean;
  /** The stroke that was due, from 0. */
  expected: number;
  /** The stroke of the character that was drawn, from 0, when code can tell; otherwise null. */
  drew: number | null;
  miss: StrokeMiss | null;
}

/** While practicing: is this the stroke that comes next? */
export function judgeNextStroke(c: StrokeChar, expected: number, drawn: readonly Point[]): StrokeVerdict {
  const targets = charWalks(c);
  if (expected >= targets.length) return { ok: false, expected, drew: null, miss: 'extra' };
  const mine = walk(drawn);
  const fits = targets.map((t) => compare(mine, t));
  const own = fits[expected]!;
  // The best of the other strokes, whichever way around it was drawn.
  let other = -1;
  fits.forEach((f, j) => {
    if (j !== expected && f.fits && (other < 0 || f.distance < fits[other]!.distance)) other = j;
  });
  const elsewhere = (j: number): StrokeVerdict => ({ ok: false, expected, drew: j, miss: j > expected ? 'order' : 'done' });
  if (own.fits) {
    // The benefit of the doubt goes to the stroke that was due: another one must fit clearly better to take its place.
    if (other >= 0 && clearlyBetter(fits[other]!, own)) return elsewhere(other);
    return own.backwards ? { ok: false, expected, drew: expected, miss: 'backwards' } : { ok: true, expected, drew: expected, miss: null };
  }
  return other >= 0 ? elsewhere(other) : { ok: false, expected, drew: null, miss: 'place' };
}

export interface GuidedJudged {
  /** How many strokes the character has. */
  strokes: number;
  /** How many of them were written, in order. */
  written: number;
  complete: boolean;
  /** One verdict for each stroke drawn, in the order drawn: the tries that missed are here too. */
  tries: StrokeVerdict[];
  misses: number;
}

/** A practice run played again from what was drawn: each stroke is tried against the one then due. */
export function replayGuided(c: StrokeChar, drawn: readonly (readonly Point[])[]): GuidedJudged {
  let expected = 0;
  const tries = drawn.map((stroke) => {
    const verdict = judgeNextStroke(c, expected, stroke);
    if (verdict.ok) expected++;
    return verdict;
  });
  return { strokes: c.strokes.length, written: expected, complete: expected === c.strokes.length, tries, misses: tries.filter((t) => !t.ok).length };
}

/** One stroke of a whole character written from memory, as code found it. */
export interface StrokeFinding {
  /** Its place among the strokes drawn, from 0. */
  drawn: number;
  /** The stroke of the character it is, from 0, or null when it is none of them. */
  is: number | null;
  /** `right`: the right stroke, in turn, the right way around. */
  result: 'right' | 'backwards' | 'order' | 'order_backwards' | 'extra';
}

export interface CharJudged {
  strokes: number;
  drawn: number;
  /** Strokes that are right: in turn and the right way around. */
  right: number;
  findings: StrokeFinding[];
  /** Strokes of the character that were not drawn at all, from 0. */
  missing: number[];
  /** True when every stroke is there, in order, the right way around, and nothing else. */
  perfect: boolean;
}

/** The longest run of entries whose stroke numbers rise: the strokes that were drawn in turn. Returns their positions. */
function inTurn(ids: readonly (number | null)[]): Set<number> {
  const best: number[] = ids.map(() => 1);
  const from: number[] = ids.map(() => -1);
  let end = -1;
  ids.forEach((id, i) => {
    if (id === null) {
      best[i] = 0;
      return;
    }
    for (let k = 0; k < i; k++) {
      const before = ids[k];
      if (before !== null && before !== undefined && before < id && best[k]! + 1 > best[i]!) {
        best[i] = best[k]! + 1;
        from[i] = k;
      }
    }
    if (end < 0 || best[i]! > best[end]!) end = i;
  });
  const kept = new Set<number>();
  for (let i = end; i >= 0; i = from[i]!) kept.add(i);
  return kept;
}

/** Findings for a character from which stroke each drawn one is, and whether it was drawn backwards. */
export function findingsFor(strokes: number, drew: readonly { is: number | null; backwards: boolean }[]): CharJudged {
  const turn = inTurn(drew.map((d) => d.is));
  const findings = drew.map((d, i): StrokeFinding => {
    if (d.is === null) return { drawn: i, is: null, result: 'extra' };
    const ordered = turn.has(i);
    return { drawn: i, is: d.is, result: ordered ? (d.backwards ? 'backwards' : 'right') : d.backwards ? 'order_backwards' : 'order' };
  });
  const seen = new Set(drew.map((d) => d.is).filter((x): x is number => x !== null));
  const missing = Array.from({ length: strokes }, (_, j) => j).filter((j) => !seen.has(j));
  const right = findings.filter((f) => f.result === 'right').length;
  return { strokes, drawn: drew.length, right, findings, missing, perfect: right === strokes && drew.length === strokes };
}

/** Pairs each drawn stroke with at most one stroke of the character so that the total distance is least (the Hungarian method). */
function assign(cost: number[][], rows: number, cols: number): (number | null)[] {
  const n = Math.max(rows, cols);
  const BIG = 1e7;
  const at = (i: number, j: number): number => (i < rows && j < cols ? cost[i]![j]! : BIG);
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const p = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(n + 1).fill(Infinity);
    const used = new Array<boolean>(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = at(i0 - 1, j - 1) - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]!]! += delta;
          v[j]! -= delta;
        } else minv[j]! -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0 !== 0);
  }
  const out: (number | null)[] = new Array<number | null>(rows).fill(null);
  for (let j = 1; j <= n; j++) {
    const i = p[j]! - 1;
    if (i >= 0 && i < rows && j - 1 < cols && cost[i]![j - 1]! < BIG) out[i] = j - 1;
  }
  return out;
}

function judgeWalks(c: StrokeChar, drawn: readonly Walk[]): CharJudged {
  const targets = charWalks(c);
  const fits = drawn.map((d) => targets.map((t) => compare(d, t)));
  // First, the plain reading: stroke for stroke, in the order drawn. It stands unless some stroke clearly belongs elsewhere.
  if (drawn.length === targets.length && fits.every((row, i) => row[i]!.fits && !row.some((f, j) => j !== i && clearlyBetter(f, row[i]!)))) {
    return findingsFor(targets.length, fits.map((row, i) => ({ is: i, backwards: row[i]!.backwards })));
  }
  const BIG = 1e7;
  const paired = assign(fits.map((row) => row.map((f) => (f.fits ? f.distance : BIG))), drawn.length, targets.length);
  return findingsFor(targets.length, paired.map((j, i) => ({ is: j, backwards: j === null ? false : fits[i]![j]!.backwards })));
}

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
function boxOf(lines: readonly (readonly Point[])[]): Box | null {
  const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const line of lines) {
    for (const [x, y] of line) {
      box.minX = Math.min(box.minX, x);
      box.minY = Math.min(box.minY, y);
      box.maxX = Math.max(box.maxX, x);
      box.maxY = Math.max(box.maxY, y);
    }
  }
  return Number.isFinite(box.minX) ? box : null;
}

/**
 * A whole character written from memory, with nothing on the square to guide the hand. It is
 * judged as drawn, and again moved and resized as a whole so that it covers the same part of the
 * square as the character does; the reading that finds more strokes right is kept. Writing small,
 * large or off center is not a mistake in stroke order.
 */
export function judgeCharacter(c: StrokeChar, drawn: readonly (readonly Point[])[]): CharJudged {
  const lines = drawn.filter((d) => d.length > 0);
  const plain = judgeWalks(c, lines.map(walk));
  if (plain.perfect || lines.length === 0) return plain;
  const mine = boxOf(lines);
  const theirs = boxOf(c.strokes.map((s) => s.median));
  if (!mine || !theirs) return plain;
  const size = (b: Box): number => Math.max(b.maxX - b.minX, b.maxY - b.minY);
  if (size(mine) < PAD * 0.02) return plain;
  const scale = Math.min(T.fitMax, Math.max(T.fitMin, size(theirs) / size(mine)));
  const [cx, cy] = [(mine.minX + mine.maxX) / 2, (mine.minY + mine.maxY) / 2];
  const [tx, ty] = [(theirs.minX + theirs.maxX) / 2, (theirs.minY + theirs.maxY) / 2];
  const fitted = judgeWalks(c, lines.map((line) => walk(line.map(([x, y]): Point => [(x - cx) * scale + tx, (y - cy) * scale + ty]))));
  return fitted.right > plain.right ? fitted : plain;
}
