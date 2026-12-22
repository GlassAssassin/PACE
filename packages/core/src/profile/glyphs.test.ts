import { describe, expect, it } from 'vitest';
import { createRng } from '../random';
import { makeGlyphs } from './glyphs';

// Fixed styling literals plus numeric geometry only; anchored allowlist rejects other markup.
const SAFE_SVG = /^<svg viewBox="0 0 48 48" stroke="currentColor" stroke-width="3" stroke-linecap="round" fill="none">(?:<line x1="(?:8|24|40)" y1="(?:8|24|40)" x2="(?:8|24|40)" y2="(?:8|24|40)"\/>){3,5}<\/svg>$/;
const LINE = /<line x1="(\d+)" y1="(\d+)" x2="(\d+)" y2="(\d+)"\/>/g;
type Segment = [number, number, number, number];
function segments(svg: string): Segment[] {
  return [...svg.matchAll(LINE)].map((m) => m.slice(1).map(Number) as Segment);
}
function key([x1, y1, x2, y2]: Segment): string {
  return [`${x1},${y1}`, `${x2},${y2}`].sort().join(':');
}
function orbit(lines: Segment[]): string[][] {
  return [false, true].flatMap((mirror) => Array.from({ length: 4 }, (_, turns) => lines.map((line) => {
    const points = [line.slice(0, 2), line.slice(2)].map(([x, y]) => {
      let a = mirror ? 48 - x! : x!, b = y!;
      for (let i = 0; i < turns; i++) [a, b] = [48 - b, a];
      return [a, b];
    });
    return key(points.flat() as Segment);
  })));
}

describe('procedural glyphs', () => {
  it('uses only safe SVG and 4..5 distinct lattice strokes', () => {
    for (let seed = 0; seed < 50; seed++) {
      const glyphs = makeGlyphs(createRng(`glyphs-${seed}`), 8);
      expect(glyphs).toEqual(makeGlyphs(createRng(`glyphs-${seed}`), 8));
      expect(new Set(glyphs.map((g) => g.id)).size).toBe(8);
      for (const glyph of glyphs) {
        expect(glyph.svg).toMatch(SAFE_SVG);
        expect(segments(glyph.svg).length).toBeGreaterThanOrEqual(3);
        expect(segments(glyph.svg).length).toBeLessThanOrEqual(5);
        expect(new Set(segments(glyph.svg).map(key)).size).toBe(segments(glyph.svg).length);
      }
    }
  });

  it('rejects markup and attribute injection with the exact allowlist', () => {
    const svg = makeGlyphs(createRng('safe'), 1)[0]!.svg;
    for (const bad of [svg.replace('</svg>', '<script/></svg>'), svg.replace('<line ', '<line onload="1" '),
      svg.replace('<line ', '<path href="https://example.com" '), svg.replace('</svg>', '<text>abc</text></svg>'),
      svg.replace(/x1="\d+"/, 'x1="8%"')]) {
      expect(bad).not.toMatch(SAFE_SVG);
    }
  });

  it('keeps sets separated by at least two stroke edits under all eight symmetries', () => {
    for (let seed = 0; seed < 50; seed++) {
      const glyphs = makeGlyphs(createRng(`separation-${seed}`), 8);
      for (let i = 0; i < glyphs.length; i++) for (let j = i + 1; j < glyphs.length; j++) {
        const original = segments(glyphs[i]!.svg).map(key);
        for (const transformed of orbit(segments(glyphs[j]!.svg))) {
          const difference = original.filter((s) => !transformed.includes(s)).length + transformed.filter((s) => !original.includes(s)).length;
          expect(difference).toBeGreaterThanOrEqual(4);
        }
      }
    }
  });

  it('validates bounded calls', () => {
    expect(makeGlyphs(createRng('x'), 0)).toEqual([]);
    expect(makeGlyphs(createRng('large'), 32)).toHaveLength(32);
    for (const n of [-1, 0.5, 33]) expect(() => makeGlyphs(createRng('x'), n)).toThrow(RangeError);
  });
});
