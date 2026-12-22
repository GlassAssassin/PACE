// The picture add-on's pure parts: capturing strokes, the drawing's history, marking decided by
// code, the two exercise types and their checks, and what an uploaded file is by its content.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { currentCapabilities } from '../catalog';
import { lessonExerciseSchema, lessonResponseSchema } from '../code/schema';
import { exerciseSchema } from '../content/exercise';
import { MARK_EXAMPLE, mediaCatalog, PARABOLA_SVG, SKETCH_EXAMPLE, UPLOAD_EXAMPLE } from './catalog';
import { backgroundProblem, checkMediaExercise, safeBackground } from './checks';
import { MAX_IMAGE_PIXELS, MAX_UPLOAD_BYTES, sniffImage } from './image';
import { mediaGradedItem, mediaProduction } from './item';
import { judgeMarks, MARK_TOLERANCE, markPoint, marksTarget, regionGap, regionsCollide } from './marks';
import { strokePath, strokesSvg } from './outline';
import { mediaAnswerMode, mediaResponseProblem, mediaReveal, publicMedia, type DrawExercise, type MarkTarget } from './schema';
import { mediaFile, readMediaFile } from './store';
import {
  CANVAS_WIDTH,
  drawingFull,
  drawingReducer,
  emptyDrawing,
  MAX_POINTS,
  MAX_POINTS_PER_STROKE,
  MAX_STROKES,
  normalPressure,
  pointsLeft,
  readStrokes,
  StrokeRecorder,
  strokeBounds,
  strokesAt,
  strokesSchema,
  type Stroke,
} from './strokes';

const tap = (x: number, y: number, t = 0): Stroke => ({ device: 'mouse', points: [[x, y, t, 0.5]] });
const line = (points: [number, number][], device: Stroke['device'] = 'mouse'): Stroke => ({ device, points: points.map(([x, y], i) => [x, y, i * 16, 0.5]) });
/** A ring of points around a center: what circling something looks like. */
const ring = (cx: number, cy: number, r: number): Stroke => line(Array.from({ length: 25 }, (_, i) => [cx + r * Math.cos((i / 24) * 2 * Math.PI), cy + r * Math.sin((i / 24) * 2 * Math.PI)] as [number, number]));

describe('capturing a stroke', () => {
  it('keeps x, y, time and pressure for every point, timed from the first point of the drawing', () => {
    const rec = new StrokeRecorder(600);
    rec.begin('pen', { x: 100, y: 100, time: 5000, pressure: 0.31 });
    rec.add({ x: 110.26, y: 104.94, time: 5016, pressure: 0.4 });
    rec.add({ x: 130, y: 120, time: 5033.4, pressure: 0.77 });
    const stroke = rec.end({ x: 150, y: 140, time: 5050, pressure: 0.2 })!;
    expect(stroke).toEqual({
      device: 'pen',
      points: [
        [100, 100, 0, 0.31],
        [110.3, 104.9, 16, 0.4],
        [130, 120, 33, 0.77],
        [150, 140, 50, 0.2],
      ],
    });
    expect(strokesSchema.safeParse([stroke]).success).toBe(true);
    // A second stroke is timed from the same start, so the pauses between strokes are kept too.
    rec.begin('pen', { x: 300, y: 300, time: 7000, pressure: 0.5 });
    expect(rec.end()!.points[0]).toEqual([300, 300, 2000, 0.5]);
  });

  it('records a real pressure only from a pen: a mouse and a finger are 0.5, and nothing is ever 0', () => {
    expect(normalPressure('mouse', 0.5)).toBe(0.5);
    expect(normalPressure('mouse', 0)).toBe(0.5);
    expect(normalPressure('touch', 1)).toBe(0.5);
    expect(normalPressure('touch', 0)).toBe(0.5);
    expect(normalPressure('keyboard', undefined)).toBe(0.5);
    expect(normalPressure('pen', 0.123)).toBe(0.12);
    expect(normalPressure('pen', 0)).toBe(0.5);
    expect(normalPressure('pen', Number.NaN)).toBe(0.5);
    expect(normalPressure('pen', 7)).toBe(1);
  });

  it('keeps every point inside the surface', () => {
    const rec = new StrokeRecorder(600);
    rec.begin('mouse', { x: -40, y: -5, time: 0 });
    rec.add({ x: 2000, y: 9999, time: 10 });
    const stroke = rec.end({ x: Number.NaN, y: 300, time: 20 })!;
    expect(stroke.points.map((p) => [p[0], p[1]])).toEqual([
      [0, 0],
      [CANVAS_WIDTH, 600],
      [0, 300],
    ]);
  });

  it('drops a point that adds nothing, but ends where the pen lifted', () => {
    const rec = new StrokeRecorder(600);
    rec.begin('mouse', { x: 100, y: 100, time: 0 });
    rec.add({ x: 100.4, y: 100.3, time: 8 });
    rec.add({ x: 100.6, y: 100.2, time: 16 });
    expect(rec.add({ x: 105, y: 100, time: 24 })!.points).toHaveLength(2);
    // The lift is half a unit from the last point kept: nearer than the gap, and still recorded.
    expect(rec.end({ x: 105.5, y: 100, time: 32 })!.points.at(-1)).toEqual([105.5, 100, 32, 0.5]);
  });

  it('never lets time run backwards inside a stroke, and takes no point with no stroke open', () => {
    const rec = new StrokeRecorder(600);
    expect(rec.add({ x: 1, y: 1, time: 0 })).toBeNull();
    expect(rec.end()).toBeNull();
    rec.begin('touch', { x: 0, y: 0, time: 1000 });
    rec.add({ x: 50, y: 0, time: 1100 });
    const stroke = rec.add({ x: 100, y: 0, time: 1040 })!;
    expect(stroke.points.map((p) => p[2])).toEqual([0, 100, 100]);
    rec.cancel();
    expect(rec.drawing).toBe(false);
  });

  it('stops a stroke at its limit instead of growing without end', () => {
    const rec = new StrokeRecorder(1000);
    rec.begin('mouse', { x: 0, y: 0, time: 0 });
    for (let i = 1; i < MAX_POINTS_PER_STROKE + 500; i++) rec.add({ x: (i * 3) % CANVAS_WIDTH, y: (i * 7) % 1000, time: i });
    const stroke = rec.end({ x: 5, y: 5, time: 99_999 })!;
    expect(stroke.points).toHaveLength(MAX_POINTS_PER_STROKE);
    expect(strokesSchema.safeParse([stroke]).success).toBe(true);
  });

  it('stops a stroke where the drawing runs out of room, so a stroke is never drawn in full and then lost', () => {
    // A drawing with room for three more points: the stroke stops growing there and is kept.
    const rec = new StrokeRecorder(600);
    rec.begin('mouse', { x: 0, y: 0, time: 0 }, 3);
    expect(rec.atLimit).toBe(false);
    for (let i = 1; i <= 10; i++) rec.add({ x: i * 20, y: 0, time: i });
    expect(rec.atLimit).toBe(true);
    const stroke = rec.end({ x: 900, y: 0, time: 99 })!;
    expect(stroke.points.map((p) => p[0])).toEqual([0, 20, 40]);
    // The page asks how much room is left before each stroke.
    const nearlyFull: Stroke[] = Array.from({ length: 10 }, () => ({ device: 'mouse', points: Array.from({ length: 1900 }, (_, i) => [i % 1000, 5, i, 0.5] as [number, number, number, number]) }));
    expect(pointsLeft(nearlyFull)).toBe(MAX_POINTS - 19_000);
    const state = drawingReducer(emptyDrawing(nearlyFull), { type: 'add', stroke: { device: 'mouse', points: Array.from({ length: pointsLeft(nearlyFull) }, (_, i) => [i % 1000, 9, i, 0.5] as [number, number, number, number]) } });
    expect(state.strokes).toHaveLength(11);
    expect(drawingFull(state.strokes)).toBe(true);
    expect(pointsLeft(state.strokes)).toBe(0);
    expect(pointsLeft([])).toBe(MAX_POINTS);
  });

  it('carries on from a drawing that already has strokes, without going back to time zero', () => {
    // The page gives the recorder a start such that new points come after the old ones.
    const rec = new StrokeRecorder(600, 10_000 - 3000 - 500);
    expect(rec.begin('mouse', { x: 1, y: 1, time: 10_000 }).points[0]![2]).toBe(3500);
  });
});

describe('a drawing and its history', () => {
  const [a, b, c] = [tap(100, 100), line([[200, 200], [400, 200]]), tap(700, 500)];
  const drawn = [a, b, c].reduce((s, stroke) => drawingReducer(s, { type: 'add', stroke }), emptyDrawing());

  it('undoes and redoes one step at a time', () => {
    expect(drawn.strokes).toEqual([a, b, c]);
    const back = drawingReducer(drawingReducer(drawn, { type: 'undo' }), { type: 'undo' });
    expect(back.strokes).toEqual([a]);
    expect(drawingReducer(back, { type: 'redo' }).strokes).toEqual([a, b]);
    // A new stroke after an undo ends the chance to redo.
    const forked = drawingReducer(back, { type: 'add', stroke: c });
    expect(forked.strokes).toEqual([a, c]);
    expect(drawingReducer(forked, { type: 'redo' })).toBe(forked);
    expect(drawingReducer(emptyDrawing(), { type: 'undo' }).strokes).toEqual([]);
  });

  it('clears everything, and a clear can be undone', () => {
    const cleared = drawingReducer(drawn, { type: 'clear' });
    expect(cleared.strokes).toEqual([]);
    expect(drawingReducer(cleared, { type: 'undo' }).strokes).toEqual([a, b, c]);
    expect(drawingReducer(cleared, { type: 'clear' })).toBe(cleared);
  });

  it('the eraser removes whole strokes it touches, anywhere along their line, and can be undone', () => {
    // The middle of the line, far from both of its recorded points.
    expect(strokesAt(drawn.strokes, 300, 204, 16)).toEqual([1]);
    expect(strokesAt(drawn.strokes, 300, 260, 16)).toEqual([]);
    const erased = drawingReducer(drawn, { type: 'erase_at', x: 300, y: 204, radius: 16 });
    expect(erased.strokes).toEqual([a, c]);
    expect(drawingReducer(erased, { type: 'undo' }).strokes).toEqual([a, b, c]);
    expect(drawingReducer(drawn, { type: 'erase_at', x: 900, y: 50, radius: 16 })).toBe(drawn);
    expect(drawingReducer(drawn, { type: 'erase', indexes: [0, 2, 9] }).strokes).toEqual([b]);
  });

  it('takes no more strokes once it is full, and says so', () => {
    let state = emptyDrawing();
    for (let i = 0; i < MAX_STROKES + 5; i++) state = drawingReducer(state, { type: 'add', stroke: tap(i % CANVAS_WIDTH, 10, i) });
    expect(state.strokes).toHaveLength(MAX_STROKES);
    expect(drawingFull(state.strokes)).toBe(true);
    expect(strokesSchema.safeParse(state.strokes).success).toBe(true);
  });

  it('refuses stored strokes that are not strokes or do not fit the surface', () => {
    expect(readStrokes([a, b], 600)).toEqual([a, b]);
    expect(readStrokes([tap(10, 700)], 600)).toBeNull();
    expect(readStrokes([{ device: 'mouse', points: [] }], 600)).toBeNull();
    expect(readStrokes([{ device: 'laser', points: [[1, 1, 0, 0.5]] }], 600)).toBeNull();
    expect(readStrokes([{ device: 'mouse', points: [[1, 1, 0]] }], 600)).toBeNull();
    expect(readStrokes('M0 0 L10 10', 600)).toBeNull();
    expect(strokeBounds(b)).toEqual({ minX: 200, minY: 200, maxX: 400, maxY: 200 });
  });

  it('draws each stroke as one closed outline, and the picture of a drawing holds paths and nothing else', () => {
    expect(strokePath(b)).toMatch(/^M[\d. -]+Q[\d. -]+Z$/);
    expect(strokePath(a)).toMatch(/Z$/);
    const svg = strokesSvg([a, b, c], 600);
    expect(svg.match(/<path /g)).toHaveLength(3);
    expect(svg).toContain(`viewBox="0 0 ${CANVAS_WIDTH} 600"`);
    // Numbers only: there is nowhere for text from a learner or a model to be.
    expect(svg.replace(/<svg [^>]*>|<\/svg>|<path d="[MQZ\d. -]+" fill="#111111"\/>/g, '')).toBe('');
  });
});

describe('marking decided by code', () => {
  const vertex: MarkTarget = { id: 't1', label: 'the vertex', shape: { kind: 'circle', cx: 500, cy: 450, r: 45 } };
  const box: MarkTarget = { id: 't2', label: 'the legend', shape: { kind: 'rect', x: 780, y: 40, w: 160, h: 90 } };

  it('a tap on the spot is right, and one off it is not', () => {
    expect(judgeMarks([vertex], [tap(505, 446)])).toMatchObject({ grade: 'recalled', score: 1, hit: ['t1'], missed: [], stray: 0 });
    expect(judgeMarks([vertex], [tap(300, 200)])).toMatchObject({ grade: 'lapsed', score: 0, hit: [], missed: ['t1'], stray: 1 });
  });

  it('allows for a finger: a mark just outside the region still counts, one further out does not', () => {
    expect(marksTarget(tap(500 + 45 + MARK_TOLERANCE - 1, 450), vertex)).toBe(true);
    expect(marksTarget(tap(500 + 45 + MARK_TOLERANCE + 2, 450), vertex)).toBe(false);
    expect(marksTarget(tap(775, 135), box)).toBe(true);
    expect(marksTarget(tap(760, 150), box)).toBe(false);
  });

  it('a ring drawn around the spot counts, and so does a cross of two strokes', () => {
    expect(markPoint(ring(500, 450, 60))).toMatchObject({ x: 500, y: 450 });
    expect(judgeMarks([vertex], [ring(500, 450, 60)]).grade).toBe('recalled');
    const cross = [line([[470, 420], [530, 480]]), line([[530, 420], [470, 480]])];
    expect(judgeMarks([vertex], cross)).toMatchObject({ grade: 'recalled', stray: 0 });
  });

  it('shading the whole picture marks nothing: a stroke far bigger than its target is not a mark', () => {
    const scribble = line([[20, 20], [980, 880], [20, 880], [980, 20]]);
    expect(markPoint(scribble)).toMatchObject({ x: 500, y: 450 });
    expect(judgeMarks([vertex], [scribble])).toMatchObject({ grade: 'lapsed', hit: [], stray: 1 });
  });

  it('marking the right spot and a wrong one earns nothing: a wrong mark cancels a right one', () => {
    const hedged = judgeMarks([vertex], [tap(500, 450), tap(200, 100)]);
    expect(hedged).toMatchObject({ grade: 'lapsed', score: 0, hit: ['t1'], stray: 1 });
    expect(hedged.line).toContain('another that is not');
  });

  it('with several things to mark, some of them is partly there', () => {
    expect(judgeMarks([vertex, box], [tap(500, 450)])).toMatchObject({ grade: 'partial', score: 0.5, hit: ['t1'], missed: ['t2'] });
    expect(judgeMarks([vertex, box], [tap(500, 450), tap(860, 85)])).toMatchObject({ grade: 'recalled', score: 1 });
    expect(judgeMarks([vertex, box], [tap(500, 450), tap(860, 85), tap(100, 800)])).toMatchObject({ grade: 'partial', score: 0.5, stray: 1 });
    expect(judgeMarks([vertex, box], [tap(500, 450), tap(100, 800)])).toMatchObject({ grade: 'lapsed', score: 0 });
  });

  it('one mark never counts for two regions, even if two regions were ever close enough for it to fall in both', () => {
    // Two circles whose edges are 40 apart... and two that overlap. A tap between the overlapping pair is inside both.
    const left: MarkTarget = { id: 'a', label: 'a', shape: { kind: 'circle', cx: 100, cy: 150, r: 50 } };
    const right: MarkTarget = { id: 'b', label: 'b', shape: { kind: 'circle', cx: 190, cy: 150, r: 50 } };
    expect(marksTarget(tap(145, 150), left) && marksTarget(tap(145, 150), right)).toBe(true);
    const one = judgeMarks([left, right], [tap(140, 150)]);
    expect(one).toMatchObject({ grade: 'partial', hit: ['a'], missed: ['b'], stray: 0 });
    // It takes a mark on each to be right.
    expect(judgeMarks([left, right], [tap(90, 150), tap(200, 150)]).grade).toBe('recalled');
  });

  it('measures how far apart two regions are, whatever their shapes', () => {
    const circle = (cx: number, cy: number, r: number) => ({ kind: 'circle' as const, cx, cy, r });
    const rect = (x: number, y: number, w: number, h: number) => ({ kind: 'rect' as const, x, y, w, h });
    expect(regionGap(circle(100, 100, 50), circle(250, 100, 50))).toBe(50);
    expect(regionGap(circle(100, 100, 50), circle(190, 100, 50))).toBe(0);
    expect(regionGap(rect(0, 0, 100, 100), rect(130, 0, 50, 50))).toBe(30);
    expect(regionGap(rect(0, 0, 100, 100), rect(130, 140, 50, 50))).toBe(50);
    expect(regionGap(rect(0, 0, 100, 100), rect(50, 50, 100, 100))).toBe(0);
    expect(regionGap(circle(200, 50, 40), rect(0, 0, 100, 100))).toBe(60);
    expect(regionGap(rect(0, 0, 100, 100), circle(200, 50, 40))).toBe(60);
    expect(regionGap(circle(50, 50, 10), rect(0, 0, 100, 100))).toBe(0);
    // Each region takes a mark a little outside it, so "apart" means more than twice that.
    expect(regionsCollide(circle(100, 100, 50), circle(100 + 100 + MARK_TOLERANCE * 2, 100, 50))).toBe(true);
    expect(regionsCollide(circle(100, 100, 50), circle(100 + 100 + MARK_TOLERANCE * 2 + 1, 100, 50))).toBe(false);
  });

  it('nothing marked is a miss, and no line it gives says where the answer is', () => {
    expect(judgeMarks([vertex], [])).toMatchObject({ grade: 'lapsed', score: 0, line: 'Nothing was marked.' });
    for (const strokes of [[], [tap(1, 1)], [tap(500, 450)], [tap(500, 450), tap(1, 1)]]) {
      for (const targets of [[vertex], [vertex, box]]) expect(judgeMarks(targets, strokes).line).not.toMatch(/\d{3}|vertex|legend|left|right of|above|below|middle/);
    }
  });
});

describe('the two exercise types', () => {
  it('the catalog examples are real exercises that pass every code check', () => {
    for (const example of [MARK_EXAMPLE, SKETCH_EXAMPLE, UPLOAD_EXAMPLE]) {
      expect(lessonExerciseSchema.safeParse(example).success, example.id).toBe(true);
      const issues: string[] = [];
      checkMediaExercise(`exercises.${example.id}`, example, issues);
      expect(issues, example.id).toEqual([]);
    }
    expect(backgroundProblem(PARABOLA_SVG, 600)).toBeNull();
    // The example's region really is on the curve's lowest point: the control point of the curve gives (500, 450).
    expect(judgeMarks(MARK_EXAMPLE.answer.kind === 'mark' ? MARK_EXAMPLE.answer.targets : [], [tap(500, 450)]).grade).toBe('recalled');
  });

  it('the lesson builder is told about them only when this build can run them', () => {
    const types = currentCapabilities().exercise_types;
    expect(types).toEqual(expect.arrayContaining(['draw_canvas', 'upload_critique']));
    expect(mediaCatalog(types).map((e) => e.type)).toEqual(['draw_canvas', 'upload_critique']);
    expect(mediaCatalog(['free_recall', 'upload_critique']).map((e) => e.type)).toEqual(['upload_critique']);
    expect(mediaCatalog(['free_recall'])).toEqual([]);
  });

  it('only a lesson may hold one: the plain exercise schema of exams and placement refuses both', () => {
    expect(exerciseSchema.safeParse(SKETCH_EXAMPLE).success).toBe(false);
    expect(exerciseSchema.safeParse(UPLOAD_EXAMPLE).success).toBe(false);
  });

  it('the browser is given the surface and what to do, never the regions, the model answer or the rubric', () => {
    const sent = JSON.stringify(publicMedia(MARK_EXAMPLE));
    expect(publicMedia(MARK_EXAMPLE)).toMatchObject({ kind: 'draw', mode: 'mark', height: 600, marks_wanted: 1, alternative_md: MARK_EXAMPLE.alternative!.prompt_md });
    for (const secret of ['targets', '"cx"', '450', 'model_answer', 'bottom of the U', 'rubric']) expect(sent).not.toContain(secret);
    expect(JSON.stringify(publicMedia(UPLOAD_EXAMPLE))).not.toContain('proportion');
    expect(mediaReveal(MARK_EXAMPLE)).toEqual({ targets: MARK_EXAMPLE.answer.kind === 'mark' ? MARK_EXAMPLE.answer.targets : [] });
    expect(mediaReveal(SKETCH_EXAMPLE)).toBeNull();
    expect(mediaReveal(UPLOAD_EXAMPLE)).toBeNull();
  });

  it('reads how an answer was given: marks, a picture, words, a skip, or nothing', () => {
    const drawn = { type: 'draw_canvas' as const, strokes: [tap(5, 5)] };
    expect(mediaAnswerMode(MARK_EXAMPLE, drawn)).toBe('marks');
    expect(mediaAnswerMode(SKETCH_EXAMPLE, drawn)).toBe('picture');
    expect(mediaAnswerMode(UPLOAD_EXAMPLE, { type: 'upload_critique', image_id: '01JD8QZX7M3N5P6R7S8T9V0WXY' })).toBe('picture');
    expect(mediaAnswerMode(UPLOAD_EXAMPLE, { type: 'upload_critique', image_id: null, text: ' three bars ' })).toBe('words');
    expect(mediaAnswerMode(SKETCH_EXAMPLE, { type: 'draw_canvas', strokes: [], skipped: true })).toBe('skipped');
    expect(mediaAnswerMode(SKETCH_EXAMPLE, { type: 'draw_canvas', strokes: [], text: '   ' })).toBe('blank');
    // A skip wins over anything else that came with it; a drawing wins over words.
    expect(mediaAnswerMode(SKETCH_EXAMPLE, { ...drawn, skipped: true })).toBe('skipped');
    expect(mediaAnswerMode(SKETCH_EXAMPLE, { ...drawn, text: 'a triangle' })).toBe('picture');
  });

  it('an answer must fit its exercise', () => {
    const noWords: DrawExercise = { ...SKETCH_EXAMPLE, alternative: null };
    expect(mediaResponseProblem(SKETCH_EXAMPLE, { type: 'draw_canvas', strokes: [], text: 'in words' })).toBeNull();
    expect(mediaResponseProblem(noWords, { type: 'draw_canvas', strokes: [], text: 'in words' })).toMatch(/can’t be answered in words/);
    expect(mediaResponseProblem(noWords, { type: 'draw_canvas', strokes: [], skipped: true })).toBeNull();
    expect(mediaResponseProblem(SKETCH_EXAMPLE, { type: 'draw_canvas', strokes: [tap(10, 900)] })).toMatch(/does not fit/);
    expect(mediaResponseProblem(SKETCH_EXAMPLE, { type: 'upload_critique', image_id: null })).toMatch(/does not fit/);
    expect(lessonResponseSchema.safeParse({ type: 'upload_critique', image_id: '../../secret' }).success).toBe(false);
    expect(lessonResponseSchema.safeParse({ type: 'upload_critique', image_id: 'C:\\Users\\me\\photo.png' }).success).toBe(false);
  });

  it('a grader is given the question, the rubric and what a right answer shows; words given instead are read as an open answer', () => {
    const picture = mediaGradedItem(UPLOAD_EXAMPLE, { type: 'upload_critique', image_id: '01JD8QZX7M3N5P6R7S8T9V0WXY' });
    expect(picture).toMatchObject({ type: 'upload_critique', rubric: UPLOAD_EXAMPLE.rubric, answer_key: { model_answer_md: UPLOAD_EXAMPLE.answer.model_answer_md } });
    expect(picture.prompt_md).toContain(UPLOAD_EXAMPLE.deliverable);
    const words = mediaGradedItem(SKETCH_EXAMPLE, { type: 'draw_canvas', strokes: [], text: 'two sides meet at a square corner' });
    expect(words.type).toBe('free_response');
    expect(words.prompt_md).toContain(SKETCH_EXAMPLE.alternative!.prompt_md);
    expect(mediaGradedItem(MARK_EXAMPLE, { type: 'draw_canvas', strokes: [tap(1, 1)] }).prompt_md).toContain('U-shaped curve');
    expect(mediaProduction({ type: 'draw_canvas', strokes: [tap(1, 1), tap(2, 2)] })).toBe('[A drawing: 2 strokes.]');
    expect(mediaProduction({ type: 'upload_critique', image_id: '01JD8QZX7M3N5P6R7S8T9V0WXY' })).toBe('[An uploaded picture.]');
    expect(mediaProduction({ type: 'upload_critique', image_id: null, text: ' my words ' })).toBe('my words');
    expect(mediaProduction({ type: 'draw_canvas', strokes: [tap(1, 1)], skipped: true })).toBe('');
  });
});

describe('the code checks for a picture exercise', () => {
  const problems = (e: Parameters<typeof checkMediaExercise>[1]): string[] => {
    const issues: string[] = [];
    checkMediaExercise('exercises.e1', e, issues);
    return issues;
  };
  const mark = (targets: MarkTarget[], over: Partial<DrawExercise> = {}): DrawExercise => ({ ...MARK_EXAMPLE, ...over, answer: { kind: 'mark', targets, model_answer_md: 'x' } });
  const circle = (id: string, cx: number, cy: number, r = 40): MarkTarget => ({ id, label: id, shape: { kind: 'circle', cx, cy, r } });

  it('a picture to draw on holds shapes and text only, and lines up with the surface', () => {
    const svg = (inner: string, box = '0 0 1000 600') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${inner}</svg>`;
    expect(backgroundProblem(svg('<rect width="10" height="10"/><text x="1" y="9">A</text>'), 600)).toBeNull();
    expect(backgroundProblem(svg('<script>alert(1)</script>'), 600)).toMatch(/remove <script>/);
    expect(backgroundProblem(svg('<image href="file:///C:/Users/me/secret.png"/>'), 600)).toMatch(/remove <image>/);
    expect(backgroundProblem(svg('<foreignObject><div>x</div></foreignObject>'), 600)).toMatch(/remove <foreignobject>/);
    expect(backgroundProblem(svg('<rect onclick="x()" width="1" height="1"/>'), 600)).toMatch(/shapes and text only/);
    expect(backgroundProblem(svg('<rect fill="url(http://example.com/a.svg#p)" width="1" height="1"/>'), 600)).toMatch(/shapes and text only/);
    expect(backgroundProblem(svg('<rect fill="url(#grad)" width="1" height="1"/>'), 600)).toBeNull();
    expect(backgroundProblem(svg('<use href="#a"/>'), 600)).toMatch(/remove <use>/);
    expect(backgroundProblem(`<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>${svg('<text>&x;</text>')}`, 600)).toMatch(/must start with <svg/);
    expect(backgroundProblem(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 600"><!DOCTYPE x [<!ENTITY y SYSTEM "file:///c:/boot.ini">]><text>&y;</text></svg>`, 600)).toMatch(/declarations/);
    expect(backgroundProblem(svg('<rect width="1" height="1"/>', '0 0 800 600'), 600)).toMatch(/viewBox="0 0 1000 600"/);
    expect(backgroundProblem(svg('<rect width="1" height="1"/>'), 750)).toMatch(/viewBox="0 0 1000 750"/);
    expect(backgroundProblem('<p>not svg</p>', 600)).toMatch(/must start with <svg/);
    // A size of its own on the picture could make it enormous when it is drawn for a grader: the viewBox sets the size.
    expect(backgroundProblem('<svg xmlns="http://www.w3.org/2000/svg" width="10000" height="3000" viewBox="0 0 1000 600"><rect width="1" height="1"/></svg>', 600)).toMatch(/leave width off the <svg> element/);
    expect(backgroundProblem('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 600" height="99999"><rect width="1" height="1"/></svg>', 600)).toMatch(/leave height off/);
    expect(backgroundProblem('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="600" viewBox="0 0 1000 600"><rect width="20" height="1"/></svg>', 600)).toBeNull();
    expect(backgroundProblem('<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 1000 600"><rect width="20" height="1"/></svg>', 600)).toBeNull();
    // A comment is harmless and allowed.
    expect(backgroundProblem(svg('<!-- axes --><line x1="0" y1="0" x2="5" y2="5"/>'), 600)).toBeNull();
    // What is not safe is never drawn, whatever the lesson's own checks said earlier.
    expect(safeBackground({ canvas: { height: 600, background_svg: svg('<script/>'), background_alt: 'x' } })).toBeNull();
    expect(safeBackground(MARK_EXAMPLE)).toBe(PARABOLA_SVG);
  });

  it('needs the rubric its grading will use, and no other', () => {
    expect(problems({ ...SKETCH_EXAMPLE, rubric: [] })).toEqual(['exercises.e1.rubric: a picture judged by a grader needs a rubric']);
    expect(problems({ ...UPLOAD_EXAMPLE, rubric: UPLOAD_EXAMPLE.rubric.map((r) => ({ ...r, core: true })) })[0]).toMatch(/exactly one criterion must be core, found 2/);
    expect(problems({ ...MARK_EXAMPLE, alternative: null })[0]).toMatch(/marks are checked by code; leave the rubric empty/);
    expect(problems({ ...MARK_EXAMPLE, alternative: null, rubric: [] })).toEqual([]);
    expect(problems({ ...MARK_EXAMPLE, rubric: [] })[0]).toMatch(/needs a rubric/);
  });

  it('a picture to draw on needs its description, and a mark needs a picture to mark', () => {
    expect(problems({ ...MARK_EXAMPLE, canvas: { ...MARK_EXAMPLE.canvas, background_alt: ' ' } })[0]).toMatch(/needs its description in words/);
    expect(problems({ ...MARK_EXAMPLE, canvas: { height: 600, background_svg: null, background_alt: null } })[0]).toMatch(/needs a picture to mark/);
  });

  it('regions lie inside the surface, apart from each other, and do not cover most of it', () => {
    expect(problems(mark([circle('a', 980, 300)]))[0]).toMatch(/must lie inside the drawing surface \(1000 by 600\)/);
    expect(problems(mark([{ id: 'a', label: 'a', shape: { kind: 'rect', x: 900, y: 500, w: 200, h: 50 } }]))[0]).toMatch(/must lie inside/);
    expect(problems(mark([circle('a', 300, 300), circle('b', 320, 310)]))[0]).toMatch(/"a" and "b" overlap or nearly touch/);
    // Overlapping at the edges only, with neither center inside the other: one tap between them would be inside both.
    expect(problems(mark([circle('a', 100, 150, 50), circle('b', 190, 150, 50)]))[0]).toMatch(/"a" and "b" overlap or nearly touch/);
    // Not touching, but nearer than a finger's tolerance on each side.
    expect(problems(mark([circle('a', 100, 150, 50), circle('b', 220, 150, 50)]))[0]).toMatch(/"a" and "b" overlap or nearly touch/);
    expect(problems(mark([circle('a', 100, 150, 50), circle('b', 230, 150, 50)]))).toEqual([]);
    expect(problems(mark([circle('a', 300, 300), { id: 'b', label: 'b', shape: { kind: 'rect', x: 345, y: 250, w: 100, h: 100 } }]))[0]).toMatch(/overlap or nearly touch/);
    expect(problems(mark([circle('a', 300, 300), circle('a', 700, 300)]))[0]).toMatch(/the id "a" is used twice/);
    expect(problems(mark([{ id: 'a', label: 'a', shape: { kind: 'rect', x: 0, y: 0, w: 1000, h: 400 } }]))[0]).toMatch(/cover more than half/);
    expect(problems(mark([circle('a', 300, 300), circle('b', 700, 300)]))).toEqual([]);
  });
});

describe('what an uploaded file is, by its content', () => {
  const bytes = (...parts: (number[] | string | Uint8Array)[]): Uint8Array => {
    const flat = parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : [...p]));
    return Uint8Array.from(flat);
  };
  const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const u16 = (n: number): number[] => [(n >>> 8) & 255, n & 255];
  const u24le = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
  const png = (w: number, h: number) => bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a], u32(13), 'IHDR', u32(w), u32(h), [8, 6, 0, 0, 0], u32(0));
  const jpeg = (w: number, h: number) => bytes([0xff, 0xd8, 0xff, 0xe0], u16(16), 'JFIF', [0, 1, 1, 0, 0, 1, 0, 1, 0, 0], [0xff, 0xc2], u16(17), [8], u16(h), u16(w), [3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const webp = (w: number, h: number) => bytes('RIFF', [0x40, 0, 0, 0], 'WEBP', 'VP8X', [10, 0, 0, 0], [0, 0, 0, 0], u24le(w - 1), u24le(h - 1), new Uint8Array(8));

  it('knows the three kinds it takes from their first bytes, and reads the size from the header', () => {
    expect(sniffImage(png(640, 480))).toEqual({ ok: true, type: 'png', width: 640, height: 480 });
    expect(sniffImage(jpeg(4032, 3024))).toEqual({ ok: true, type: 'jpeg', width: 4032, height: 3024 });
    expect(sniffImage(webp(1200, 800))).toEqual({ ok: true, type: 'webp', width: 1200, height: 800 });
  });

  it('refuses everything else, whatever it is called', () => {
    const refusal = (b: Uint8Array) => {
      const r = sniffImage(b);
      return r.ok ? 'accepted' : r.refusal;
    };
    expect(refusal(bytes('GIF89a', new Uint8Array(40)))).toBe('not_an_image');
    expect(refusal(bytes('BM', new Uint8Array(60)))).toBe('not_an_image');
    expect(refusal(bytes('%PDF-1.7\n', new Uint8Array(40)))).toBe('not_an_image');
    expect(refusal(bytes([0, 0, 0, 0x18], 'ftypheic', new Uint8Array(40)))).toBe('not_an_image');
    expect(refusal(bytes('MZ', new Uint8Array(100)))).toBe('not_an_image');
    expect(refusal(bytes('This is a text file that somebody renamed to photo.png'))).toBe('not_an_image');
    expect(refusal(bytes('<html><body><img src=x onerror=alert(1)></body></html>'))).toBe('not_an_image');
    expect(refusal(new Uint8Array(0))).toBe('empty');
  });

  it('refuses SVG, and says so, however it is written', () => {
    const refusal = (b: Uint8Array) => (sniffImage(b) as { refusal?: string }).refusal;
    expect(refusal(bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBe('svg');
    expect(refusal(bytes('<?xml version="1.0" encoding="UTF-8"?>\n<!-- made by a drawing app -->\n<svg width="10" height="10"/>'))).toBe('svg');
    expect(refusal(bytes([0xef, 0xbb, 0xbf], '  <SVG viewBox="0 0 1 1"></SVG>'))).toBe('svg');
    // UTF-16, with a byte-order mark: every other byte is zero.
    expect(refusal(bytes([0xff, 0xfe], [...'<svg onload="x()">'].flatMap((c) => [c.charCodeAt(0), 0])))).toBe('svg');
  });

  it('a file over 15 MB is refused before anything in it is read', () => {
    const big = new Uint8Array(MAX_UPLOAD_BYTES + 1);
    big.set(png(10, 10));
    expect(sniffImage(big)).toEqual({ ok: false, refusal: 'too_large' });
    const justFits = new Uint8Array(MAX_UPLOAD_BYTES);
    justFits.set(png(10, 10));
    expect(sniffImage(justFits).ok).toBe(true);
  });

  it('a small file that would unpack into an enormous picture is refused from its header alone', () => {
    // 30,000 by 30,000 is 900 megapixels; as a compressed PNG of one color it can be a few kilobytes.
    expect(sniffImage(png(30_000, 30_000))).toEqual({ ok: false, refusal: 'too_many_pixels' });
    expect(sniffImage(jpeg(65_535, 65_535))).toEqual({ ok: false, refusal: 'too_many_pixels' });
    expect(sniffImage(webp(16_384, 16_384))).toEqual({ ok: false, refusal: 'too_many_pixels' });
    expect(sniffImage(png(25_000, 100))).toEqual({ ok: false, refusal: 'too_many_pixels' });
    const side = Math.floor(Math.sqrt(MAX_IMAGE_PIXELS));
    expect(sniffImage(png(side, side)).ok).toBe(true);
    expect(sniffImage(png(side + 1, side + 1))).toEqual({ ok: false, refusal: 'too_many_pixels' });
  });

  it('a file that starts like a picture and has no readable header is damaged, not accepted', () => {
    expect(sniffImage(bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a], 'garbage here, no header chunk'))).toEqual({ ok: false, refusal: 'damaged' });
    expect(sniffImage(bytes([0xff, 0xd8, 0xff, 0xe0], u16(16), new Uint8Array(14), [0xff, 0xd9]))).toEqual({ ok: false, refusal: 'damaged' });
    expect(sniffImage(bytes('RIFF', [4, 0, 0, 0], 'WEBP', 'ABCD', new Uint8Array(20)))).toEqual({ ok: false, refusal: 'damaged' });
    expect(sniffImage(png(0, 50))).toEqual({ ok: false, refusal: 'damaged' });
  });

  it('a stored picture is found from its own row and nothing else, and is checked again when read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pace-media-'));
    const row = { id: '01JD8QZX7M3N5P6R7S8T9V0WXY', profileId: '01JD8QZX7M3N5P6R7S8T9V0AAA', mime: 'image/png' };
    expect(mediaFile(dir, row)).toBe(join(dir, row.profileId, `${row.id}.png`));
    // An id, a profile or a type that is not one the app writes leads nowhere.
    expect(mediaFile(dir, { ...row, id: '..\\..\\pace' })).toBeNull();
    expect(mediaFile(dir, { ...row, id: '../../../etc/passwd' })).toBeNull();
    expect(mediaFile(dir, { ...row, profileId: '..' })).toBeNull();
    expect(mediaFile(dir, { ...row, mime: 'image/svg+xml' })).toBeNull();
    expect(mediaFile(dir, { ...row, mime: 'text/html' })).toBeNull();
    expect(readMediaFile(dir, row)).toBeNull();
    const file = mediaFile(dir, row)!;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'not a picture at all');
    expect(readMediaFile(dir, row)).toBeNull();
    writeFileSync(file, jpeg(20, 20));
    // The file is a JPEG and the row says PNG: not served, not sent.
    expect(readMediaFile(dir, row)).toBeNull();
    writeFileSync(file, png(20, 20));
    expect(readMediaFile(dir, row)).toMatchObject({ type: 'png', mime: 'image/png' });
  });
});
