import type { Rng } from '../random';

export interface Glyph { id: string; svg: string }
type Edge = readonly [number, number];

const EDGES: Edge[] = Array.from({ length: 9 }, (_, a) =>
  Array.from({ length: 8 - a }, (_, i): Edge => [a, a + i + 1])).flat();

function transform(point: number, rotation: number, mirror: boolean): number {
  let x = point % 3;
  let y = Math.floor(point / 3);
  if (mirror) x = 2 - x;
  for (let i = 0; i < rotation; i++) [x, y] = [2 - y, x];
  return y * 3 + x;
}

function variants(edges: Edge[]): string[][] {
  return [false, true].flatMap((mirror) => Array.from({ length: 4 }, (_, rotation) =>
    edges.map(([a, b]) => [transform(a, rotation, mirror), transform(b, rotation, mirror)]
      .sort((x, y) => x - y).join('-')).sort()));
}

function overlaps([a, b]: Edge, [c, d]: Edge): boolean {
  const ax = a % 3, ay = Math.floor(a / 3), bx = b % 3, by = Math.floor(b / 3);
  const cross = (p: number) => (bx - ax) * (Math.floor(p / 3) - ay) - (by - ay) * (p % 3 - ax);
  if (cross(c) !== 0 || cross(d) !== 0) return false;
  const coordinate = (p: number) => ax === bx ? Math.floor(p / 3) : p % 3;
  const [lo1, hi1] = [coordinate(a), coordinate(b)].sort((x, y) => x - y);
  const [lo2, hi2] = [coordinate(c), coordinate(d)].sort((x, y) => x - y);
  return Math.max(lo1!, lo2!) < Math.min(hi1!, hi2!);
}

/** Abstract asymmetric line constellations, with no fonts or script-derived templates. */
export function makeGlyphs(rng: Rng, count: number): Glyph[] {
  // The assessment needs eight; bound public calls so rejection sampling always has a budget.
  if (!Number.isSafeInteger(count) || count < 0 || count > 32) throw new RangeError('Glyph count must be 0..32.');
  const accepted: string[][] = [];
  const result: Glyph[] = [];
  for (let tries = 0; result.length < count && tries < 20000; tries++) {
    const strokes = rng.int(4, 5);
    const chosen = new Set<number>();
    // A finite shuffle also terminates for a caller-supplied degenerate RNG.
    const available = EDGES.map((_, i) => i);
    for (let i = 0; i < strokes; i++) {
      const j = rng.int(i, available.length - 1);
      [available[i], available[j]] = [available[j]!, available[i]!];
      chosen.add(available[i]!);
    }
    const edges = [...chosen].map((i) => EDGES[i]!);
    if (edges.some((edge, i) => edges.slice(i + 1).some((other) => overlaps(edge, other)))) continue;
    // Require diagonal, horizontal and vertical strokes, avoiding simple letter-like outlines.
    if (!edges.some(([a, b]) => a % 3 === b % 3) ||
        !edges.some(([a, b]) => Math.floor(a / 3) === Math.floor(b / 3)) ||
        !edges.some(([a, b]) => a % 3 !== b % 3 && Math.floor(a / 3) !== Math.floor(b / 3))) continue;
    const orbit = variants(edges);
    if (new Set(orbit.map((v) => v.join(','))).size !== 8) continue;
    // At least two stroke edits apart, even after any rotation or reflection.
    if (accepted.some((other) => orbit.some((v) =>
      v.filter((s) => !other.includes(s)).length + other.filter((s) => !v.includes(s)).length < 4))) continue;
    const canonical = orbit.map((v) => v.join(',')).sort()[0]!;
    accepted.push(orbit[0]!);
    const lines = edges.map(([a, b]) => `<line x1="${8 + a % 3 * 16}" y1="${8 + Math.floor(a / 3) * 16}" x2="${8 + b % 3 * 16}" y2="${8 + Math.floor(b / 3) * 16}"/>`).join('');
    result.push({
      id: `glyph-v1:${canonical}`,
      svg: `<svg viewBox="0 0 48 48" stroke="currentColor" stroke-width="3" stroke-linecap="round" fill="none">${lines}</svg>`,
    });
  }
  if (result.length !== count) throw new RangeError('Unable to construct a separated glyph set.');
  return result;
}
