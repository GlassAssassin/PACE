// A drawing is stored as its strokes (spec/10 §10.7): for every point, where it was, when, and how
// hard the pen pressed. This file is pure: the browser uses it to capture a drawing, the server to
// read one back, and the tests to check both. Nothing here touches the DOM.
import { z } from 'zod';

/** Every drawing surface is this wide, in its own units. The exercise sets the height. */
export const CANVAS_WIDTH = 1000;
export const CANVAS_MIN_HEIGHT = 300;
export const CANVAS_MAX_HEIGHT = 1000;

export const MAX_STROKES = 300;
export const MAX_POINTS_PER_STROKE = 2000;
export const MAX_POINTS = 20_000;
/** A new point nearer than this to the last one kept is dropped, unless it is the stroke's last. */
export const MIN_POINT_GAP = 1;

export const STROKE_DEVICES = ['mouse', 'touch', 'pen', 'keyboard'] as const;
export type StrokeDevice = (typeof STROKE_DEVICES)[number];

/** One point: x, y (canvas units), t (milliseconds since the drawing began), pressure (0 to 1). */
export const pointSchema = z.tuple([z.number().min(0).max(CANVAS_WIDTH), z.number().min(0).max(CANVAS_MAX_HEIGHT), z.number().int().min(0).max(86_400_000), z.number().min(0).max(1)]);
export type StrokePoint = z.infer<typeof pointSchema>;

export const strokeSchema = z.object({
  device: z.enum(STROKE_DEVICES),
  points: z.array(pointSchema).min(1).max(MAX_POINTS_PER_STROKE),
});
export type Stroke = z.infer<typeof strokeSchema>;

export const strokesSchema = z
  .array(strokeSchema)
  .max(MAX_STROKES)
  .refine((strokes) => strokes.reduce((n, s) => n + s.points.length, 0) <= MAX_POINTS, { message: `a drawing holds at most ${MAX_POINTS} points` });

const round1 = (n: number): number => Math.round(n * 10) / 10;
const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));

/**
 * The pressure to record. A mouse reports 0.5 while its button is down, and many touch screens
 * report 0 or 1 whatever the finger does; only a pen measures it. Anything that is not a real
 * reading becomes 0.5, so a drawing never has invisible (zero-pressure) points.
 */
export function normalPressure(device: StrokeDevice, raw: number | null | undefined): number {
  if (device !== 'pen' || raw === null || raw === undefined || !Number.isFinite(raw) || raw <= 0) return 0.5;
  return Math.round(clamp(raw, 0, 1) * 100) / 100;
}

export interface PointerSample {
  x: number;
  y: number;
  /** A clock reading in milliseconds; only differences are kept. */
  time: number;
  pressure?: number | null;
}

/**
 * Turns pointer samples into a stroke. The browser feeds it what Pointer Events report (already in
 * canvas units); it clamps to the canvas, times each point from the start of the drawing, drops
 * points that add nothing, and stops at the stroke's limit.
 */
export class StrokeRecorder {
  private current: Stroke | null = null;
  private startedAt: number | null;
  /** How many points the stroke being drawn may hold: the stroke's own limit, or what is left of the drawing's. */
  private room = MAX_POINTS_PER_STROKE;

  constructor(
    private readonly height: number,
    /** The clock reading at the drawing's first point, when strokes already exist. */
    startedAt: number | null = null,
  ) {
    this.startedAt = startedAt;
  }

  get drawing(): boolean {
    return this.current !== null;
  }

  /** The clock reading all times are counted from; null until the first point. */
  get origin(): number | null {
    return this.startedAt;
  }

  private point(device: StrokeDevice, s: PointerSample): StrokePoint {
    this.startedAt ??= s.time;
    return [round1(clamp(s.x, 0, CANVAS_WIDTH)), round1(clamp(s.y, 0, this.height)), Math.round(clamp(s.time - this.startedAt, 0, 86_400_000)), normalPressure(device, s.pressure)];
  }

  /**
   * Starts a stroke. `room` is how many more points the drawing can take; the stroke stops growing
   * there, so a stroke is never drawn in full and then thrown away for being one point too many.
   */
  begin(device: StrokeDevice, sample: PointerSample, room = MAX_POINTS_PER_STROKE): Stroke {
    this.room = Math.max(1, Math.min(MAX_POINTS_PER_STROKE, Math.floor(room)));
    this.current = { device, points: [this.point(device, sample)] };
    return this.current;
  }

  /** True when the stroke being drawn has no room for another point. */
  get atLimit(): boolean {
    return this.current !== null && this.current.points.length >= this.room;
  }

  /** Adds a point if it is far enough from the last one kept. Returns the stroke so far, or null when none is open. */
  add(sample: PointerSample): Stroke | null {
    const stroke = this.current;
    if (!stroke) return null;
    if (stroke.points.length >= this.room) return stroke;
    const p = this.point(stroke.device, sample);
    const last = stroke.points.at(-1)!;
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < MIN_POINT_GAP) return stroke;
    // Time never runs backwards inside a stroke, whatever the event clock says.
    p[2] = Math.max(p[2], last[2]);
    this.current = { device: stroke.device, points: [...stroke.points, p] };
    return this.current;
  }

  /** Ends the stroke. The last sample is kept even when it is close to the one before, so the stroke ends where the pen lifted. */
  end(sample?: PointerSample): Stroke | null {
    const stroke = this.current;
    this.current = null;
    if (!stroke) return null;
    if (!sample || stroke.points.length >= this.room) return stroke;
    const p = this.point(stroke.device, sample);
    const last = stroke.points.at(-1)!;
    if (p[0] === last[0] && p[1] === last[1]) return stroke;
    p[2] = Math.max(p[2], last[2]);
    return { device: stroke.device, points: [...stroke.points, p] };
  }

  cancel(): void {
    this.current = null;
  }
}

// ---- The drawing and its history: add, erase, clear, undo, redo ----

export interface DrawingState {
  strokes: Stroke[];
  /** Earlier states, newest last. */
  undo: Stroke[][];
  /** States undone, newest last. Any new change empties it. */
  redo: Stroke[][];
}

export const emptyDrawing = (strokes: Stroke[] = []): DrawingState => ({ strokes, undo: [], redo: [] });
const HISTORY = 100;

export type DrawingAction =
  | { type: 'add'; stroke: Stroke }
  | { type: 'erase'; indexes: number[] }
  /** The eraser at a point: every stroke it touches goes, as one step. Worked out here, so two quick erasures can't trip over each other. */
  | { type: 'erase_at'; x: number; y: number; radius: number }
  | { type: 'clear' }
  | { type: 'undo' }
  | { type: 'redo' };

export const pointCount = (strokes: readonly Stroke[]): number => strokes.reduce((n, s) => n + s.points.length, 0);

export function drawingReducer(state: DrawingState, action: DrawingAction): DrawingState {
  const change = (strokes: Stroke[]): DrawingState => ({ strokes, undo: [...state.undo, state.strokes].slice(-HISTORY), redo: [] });
  switch (action.type) {
    case 'add':
      // A full drawing takes no more strokes: the learner is told, and nothing is silently cut.
      if (state.strokes.length >= MAX_STROKES || pointCount(state.strokes) + action.stroke.points.length > MAX_POINTS) return state;
      return change([...state.strokes, action.stroke]);
    case 'erase': {
      const gone = new Set(action.indexes.filter((i) => i >= 0 && i < state.strokes.length));
      return gone.size === 0 ? state : change(state.strokes.filter((_, i) => !gone.has(i)));
    }
    case 'erase_at': {
      const gone = new Set(strokesAt(state.strokes, action.x, action.y, action.radius));
      return gone.size === 0 ? state : change(state.strokes.filter((_, i) => !gone.has(i)));
    }
    case 'clear':
      return state.strokes.length === 0 ? state : change([]);
    case 'undo': {
      const previous = state.undo.at(-1);
      return previous ? { strokes: previous, undo: state.undo.slice(0, -1), redo: [...state.redo, state.strokes] } : state;
    }
    case 'redo': {
      const next = state.redo.at(-1);
      return next ? { strokes: next, undo: [...state.undo, state.strokes], redo: state.redo.slice(0, -1) } : state;
    }
  }
}

export const drawingFull = (strokes: readonly Stroke[]): boolean => strokes.length >= MAX_STROKES || pointCount(strokes) >= MAX_POINTS;
/** How many more points a drawing can take. */
export const pointsLeft = (strokes: readonly Stroke[]): number => (strokes.length >= MAX_STROKES ? 0 : Math.max(0, MAX_POINTS - pointCount(strokes)));

// ---- Geometry ----

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function strokeBounds(stroke: Stroke): Bounds {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of stroke.points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const [dx, dy] = [bx - ax, by - ay];
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : clamp(((px - ax) * dx + (py - ay) * dy) / len, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** How near the stroke's line comes to a point. */
export function distanceToStroke(stroke: Stroke, x: number, y: number): number {
  const pts = stroke.points;
  if (pts.length === 1) return Math.hypot(x - pts[0]![0], y - pts[0]![1]);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) best = Math.min(best, distanceToSegment(x, y, pts[i - 1]![0], pts[i - 1]![1], pts[i]![0], pts[i]![1]));
  return best;
}

/** The strokes an eraser of this radius touches at a point, by index. The eraser removes whole strokes. */
export function strokesAt(strokes: readonly Stroke[], x: number, y: number, radius: number): number[] {
  const hit: number[] = [];
  strokes.forEach((s, i) => {
    if (distanceToStroke(s, x, y) <= radius) hit.push(i);
  });
  return hit;
}

/** Strokes that fit this canvas: anything outside it, or not a stroke at all, is refused rather than repaired. */
export function readStrokes(value: unknown, height: number): Stroke[] | null {
  const parsed = strokesSchema.safeParse(value);
  if (!parsed.success) return null;
  return parsed.data.every((s) => s.points.every((p) => p[1] <= height)) ? parsed.data : null;
}
