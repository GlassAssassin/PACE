// Marking decided by code (spec/10 §10.7; the first of the app's rules: code decides what code can).
// The exercise defines the spots or regions a right answer marks. A mark is one stroke: a tap, a dot,
// a cross or a small ring. Where it counts is the middle of the stroke, and a stroke much bigger than
// the thing it is meant to mark is not a mark at all, so shading the whole picture marks nothing.
import type { Grade } from '@pace/db';
import type { MarkShape, MarkTarget } from './schema';
import { strokeBounds, type Stroke } from './strokes';

/** A finger is not a needle: a mark this far outside a target still counts. */
export const MARK_TOLERANCE = 12;
/** A mark may be at most this many times as wide as its target, and never has to be smaller than `MARK_MIN_SPAN`. */
const MARK_SPAN_FACTOR = 3;
const MARK_MIN_SPAN = 160;

/** Where a stroke counts as a mark: the middle of the box around it. */
export function markPoint(stroke: Stroke): { x: number; y: number; span: number } {
  const b = strokeBounds(stroke);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, span: Math.hypot(b.maxX - b.minX, b.maxY - b.minY) };
}

const spanOf = (shape: MarkShape): number => (shape.kind === 'circle' ? shape.r * 2 : Math.hypot(shape.w, shape.h));

export function insideShape(shape: MarkShape, x: number, y: number, tolerance = MARK_TOLERANCE): boolean {
  if (shape.kind === 'circle') return Math.hypot(x - shape.cx, y - shape.cy) <= shape.r + tolerance;
  return x >= shape.x - tolerance && x <= shape.x + shape.w + tolerance && y >= shape.y - tolerance && y <= shape.y + shape.h + tolerance;
}

/** Does this stroke mark this target? Its middle is inside, and it is not far bigger than the target. */
export function marksTarget(stroke: Stroke, target: MarkTarget): boolean {
  const m = markPoint(stroke);
  return insideShape(target.shape, m.x, m.y) && m.span <= Math.max(MARK_MIN_SPAN, spanOf(target.shape) * MARK_SPAN_FACTOR);
}

const centreOf = (shape: MarkShape): { x: number; y: number } => (shape.kind === 'circle' ? { x: shape.cx, y: shape.cy } : { x: shape.x + shape.w / 2, y: shape.y + shape.h / 2 });

/** How far apart two regions are at their nearest: 0 when they touch or overlap. */
export function regionGap(a: MarkShape, b: MarkShape): number {
  if (a.kind === 'circle' && b.kind === 'circle') return Math.max(0, Math.hypot(a.cx - b.cx, a.cy - b.cy) - a.r - b.r);
  if (a.kind === 'rect' && b.kind === 'rect') {
    const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w));
    const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
    return Math.hypot(dx, dy);
  }
  const [circle, rect] = a.kind === 'circle' ? [a, b as Extract<MarkShape, { kind: 'rect' }>] : [b as Extract<MarkShape, { kind: 'circle' }>, a as Extract<MarkShape, { kind: 'rect' }>];
  const dx = Math.max(0, rect.x - circle.cx, circle.cx - (rect.x + rect.w));
  const dy = Math.max(0, rect.y - circle.cy, circle.cy - (rect.y + rect.h));
  return Math.max(0, Math.hypot(dx, dy) - circle.r);
}

/**
 * Do two regions come so close that one mark could count for both? Each takes a mark up to
 * `MARK_TOLERANCE` outside it, so they must be more than twice that apart.
 */
export const regionsCollide = (a: MarkShape, b: MarkShape): boolean => regionGap(a, b) <= MARK_TOLERANCE * 2;

export interface MarksJudged {
  grade: Exclude<Grade, 'ungradable'>;
  score: number;
  /** Targets that were marked, by id. */
  hit: string[];
  missed: string[];
  /** Strokes that mark nothing. */
  stray: number;
  /** A line that is safe before the answer is shown: it says how many, never where. */
  line: string;
  notes: string;
}

/**
 * Judges a marked-up drawing. Every target marked and nothing else is right. Otherwise each mark in
 * the wrong place cancels one in the right place, so marking everything in sight earns nothing:
 * at least half of the targets left standing is `partial`, less is `lapsed`.
 */
export function judgeMarks(targets: readonly MarkTarget[], strokes: readonly Stroke[]): MarksJudged {
  const hit = new Set<string>();
  let stray = 0;
  for (const stroke of strokes) {
    const marked = targets.filter((t) => marksTarget(stroke, t));
    if (marked.length === 0) {
      stray++;
      continue;
    }
    // One mark is one answer. The lesson checks keep regions apart; if two were ever close enough for a mark to
    // fall in both, it counts for the nearer one only, so a single tap can never answer a "mark both" question.
    const m = markPoint(stroke);
    const distance = (t: MarkTarget) => Math.hypot(centreOf(t.shape).x - m.x, centreOf(t.shape).y - m.y);
    hit.add(marked.reduce((best, t) => (distance(t) < distance(best) ? t : best)).id);
  }
  const total = targets.length;
  const missed = targets.filter((t) => !hit.has(t.id)).map((t) => t.id);
  const right = missed.length === 0 && stray === 0;
  const score = right ? 1 : Math.round((Math.max(0, hit.size - stray) / total) * 1000) / 1000;
  const grade = right ? 'recalled' : score >= 0.5 ? 'partial' : 'lapsed';
  const spots = (count: number) => (count === 1 ? '1 mark' : `${count} marks`);
  const line =
    strokes.length === 0
      ? 'Nothing was marked.'
      : right
        ? total === 1
          ? 'Your mark is in the right place.'
          : `All ${total} are marked, and nothing else.`
        : total === 1
          ? hit.size === 1
            ? 'One of your marks is in the right place, but there is another that is not. Mark only the spot asked for.'
            : 'That mark is not in the right place.'
          : `${hit.size} of ${total} are marked${stray > 0 ? `, and ${spots(stray)} ${stray === 1 ? 'is' : 'are'} somewhere else` : ''}.`;
  return {
    grade,
    score,
    hit: [...hit],
    missed,
    stray,
    line,
    notes: `Checked by code against the regions the exercise defines: ${hit.size} of ${total} marked, ${stray} stray.`,
  };
}
