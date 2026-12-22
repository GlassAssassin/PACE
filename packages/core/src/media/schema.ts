// The two picture exercise types (DECISIONS §2.12: `draw_canvas`, `upload_critique`), in the shared
// exercise shape (§2.16; spec/10 §10.7 and §10.8).
//
//   draw_canvas      "Sketch, label or mark it up." Where the exercise defines the spot or region to
//                    mark, code decides. Otherwise the drawing is judged against the rubric as an image.
//   upload_critique  "Do this and upload the result." Judged against the rubric as an image.
//
// Both carry what a learner who cannot draw or upload is offered instead: the same question answered
// in words, when the exercise gives one, and always the choice to skip it. A skip is recorded as not
// measured and never counts against the learner (spec/10 §10.0, §10.9).
//
// Only lessons may hold these types, like the code types: exams, placement, proof and transfer items
// keep the plain `exerciseSchema`.
import { z } from 'zod';
import { itemKey, sharedExerciseFields } from '../content/exercise';
import { CANVAS_MAX_HEIGHT, CANVAS_MIN_HEIGHT, CANVAS_WIDTH, strokesSchema, type Stroke } from './strokes';

const line = (max: number) => z.string().min(1).max(max);
const text = (max: number) => z.string().max(max);

export const MEDIA_TYPES = ['draw_canvas', 'upload_critique'] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

const coordinate = (max: number) => z.number().min(0).max(max);
export const markShapeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('circle'), cx: coordinate(CANVAS_WIDTH), cy: coordinate(CANVAS_MAX_HEIGHT), r: z.number().min(15).max(400) }),
  z.object({ kind: z.literal('rect'), x: coordinate(CANVAS_WIDTH), y: coordinate(CANVAS_MAX_HEIGHT), w: z.number().min(20).max(CANVAS_WIDTH), h: z.number().min(20).max(CANVAS_MAX_HEIGHT) }),
]);
export type MarkShape = z.infer<typeof markShapeSchema>;

/** A spot or region a right answer marks. `label` says what it is, for the reveal: "the vertex". */
export const markTargetSchema = z.object({ id: itemKey, label: line(120), shape: markShapeSchema });
export type MarkTarget = z.infer<typeof markTargetSchema>;

/** The same question for a learner who cannot draw or upload: answered in words, judged by the same rubric. */
const alternativeSchema = z.object({ prompt_md: line(2000) }).nullable();

export const drawExerciseSchema = z.object({
  ...sharedExerciseFields,
  type: z.literal('draw_canvas'),
  canvas: z.object({
    /** The surface is 1000 units wide and this many tall. */
    height: z.number().int().min(CANVAS_MIN_HEIGHT).max(CANVAS_MAX_HEIGHT),
    /** A picture to draw on: axes, a diagram to label, a figure to mark. Shapes and text only. */
    background_svg: text(20_000).nullable(),
    /** What the picture shows, in words. Required with a picture. */
    background_alt: text(800).nullable(),
  }),
  answer: z.discriminatedUnion('kind', [
    /** Code decides: every target must be marked, and nothing else. */
    z.object({ kind: z.literal('mark'), targets: z.array(markTargetSchema).min(1).max(8), model_answer_md: line(6000) }),
    /** Judged against the rubric from the drawing as an image. */
    z.object({ kind: z.literal('sketch'), model_answer_md: line(6000) }),
  ]),
  alternative: alternativeSchema,
});
export type DrawExercise = z.infer<typeof drawExerciseSchema>;

export const uploadExerciseSchema = z.object({
  ...sharedExerciseFields,
  type: z.literal('upload_critique'),
  /** What to upload, in a few words: "A screenshot of your finished layout". */
  deliverable: line(300),
  /** What a good result shows, for the grader and for the reveal. */
  answer: z.object({ model_answer_md: line(6000) }),
  alternative: alternativeSchema,
});
export type UploadExercise = z.infer<typeof uploadExerciseSchema>;

export type MediaExercise = DrawExercise | UploadExercise;
export const isMediaExercise = (e: { type: string }): e is MediaExercise => e.type === 'draw_canvas' || e.type === 'upload_critique';

/** A media asset's ID: a ULID. Checked before it is ever used to find a row or a file. */
export const mediaId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

/**
 * What the learner sends back. One of: a drawing or a picture; the same answer in words (`text`);
 * or `skipped`. Empty of all three on a check from memory means "I don't know".
 */
const instead = { text: text(8000).optional(), skipped: z.boolean().optional() };
export const drawResponseSchema = z.object({ type: z.literal('draw_canvas'), strokes: strokesSchema, ...instead });
export const uploadResponseSchema = z.object({ type: z.literal('upload_critique'), image_id: mediaId.nullable(), ...instead });
export type DrawResponse = z.infer<typeof drawResponseSchema>;
export type UploadResponse = z.infer<typeof uploadResponseSchema>;
export type MediaResponse = DrawResponse | UploadResponse;
export const isMediaResponse = (r: unknown): r is MediaResponse =>
  typeof r === 'object' && r !== null && ((r as { type?: unknown }).type === 'draw_canvas' || (r as { type?: unknown }).type === 'upload_critique');

/** How an answer was given, which decides who grades it. */
export type MediaAnswerMode = 'skipped' | 'words' | 'marks' | 'picture' | 'blank';

export function mediaAnswerMode(e: MediaExercise, r: MediaResponse): MediaAnswerMode {
  if (r.skipped) return 'skipped';
  const given = r.type === 'draw_canvas' ? r.strokes.length > 0 : r.image_id !== null;
  if (given) return e.type === 'draw_canvas' && e.answer.kind === 'mark' ? 'marks' : 'picture';
  return r.text?.trim() ? 'words' : 'blank';
}

/** Why an answer does not fit its exercise, in words for the learner, or null when it does. */
export function mediaResponseProblem(e: MediaExercise, r: MediaResponse): string | null {
  if (r.type !== e.type) return 'That answer does not fit this question.';
  if (r.type === 'draw_canvas' && e.type === 'draw_canvas' && r.strokes.some((s) => s.points.some((p) => p[1] > e.canvas.height))) return 'That drawing does not fit this question. Draw it again.';
  if (mediaAnswerMode(e, r) === 'words' && !e.alternative) return 'This question can’t be answered in words. Answer it with a picture, or skip it.';
  return null;
}

/** The strokes of a stored drawing answer, or none. */
export const strokesOf = (r: unknown): Stroke[] => (isMediaResponse(r) && r.type === 'draw_canvas' ? r.strokes : []);

// ---- What the browser is given ----

/** The part of a picture exercise a learner's browser gets before it is answered: never the targets, the model answer or the rubric. */
export type MediaPublic =
  | {
      kind: 'draw';
      mode: 'mark' | 'sketch';
      height: number;
      background_svg: string | null;
      background_alt: string | null;
      /** How many spots or regions to mark. Told to the learner, like the number of blanks in a cloze. */
      marks_wanted: number | null;
      alternative_md: string | null;
    }
  | { kind: 'upload'; deliverable: string; alternative_md: string | null };

export function publicMedia(e: MediaExercise): MediaPublic {
  if (e.type === 'upload_critique') return { kind: 'upload', deliverable: e.deliverable, alternative_md: e.alternative?.prompt_md ?? null };
  return {
    kind: 'draw',
    mode: e.answer.kind,
    height: e.canvas.height,
    background_svg: e.canvas.background_svg,
    background_alt: e.canvas.background_alt,
    marks_wanted: e.answer.kind === 'mark' ? e.answer.targets.length : null,
    alternative_md: e.alternative?.prompt_md ?? null,
  };
}

/** Shown once the reveal rules allow it: where the right marks go. */
export interface MediaReveal {
  targets: MarkTarget[];
}
export const mediaReveal = (e: MediaExercise): MediaReveal | null => (e.type === 'draw_canvas' && e.answer.kind === 'mark' ? { targets: e.answer.targets } : null);

/** The key in words. */
export const mediaAnswerText = (e: MediaExercise): string => e.answer.model_answer_md;

// ---- What a learner is told when something is not measured ----

export const SKIPPED_MEDIA = 'You skipped this one, so it was not measured. It does not count against you.';
