// Output shape for `lesson.build` (prompt 08; DECISIONS §2.9): one lesson per call.
import { z } from 'zod';
import { lessonExerciseSchema } from '../code/schema';
import { assetSchema, hintSchema, itemKey, nodeKeyRef, rubricRowSchema } from '../content/exercise';
import { variantTemplateSchema } from '../variants/template';
import { alternativeWidgetSchema, widgetAssetSchema } from '../widgets/schema';

const line = (max: number) => z.string().min(1).max(max);
const text = (max: number) => z.string().max(max);

/** Explanation formats this build can show. `interactive` is a widget; `audio` arrives with its add-on. */
export const FORMATS = ['text', 'visual', 'interactive'] as const;
export type Format = (typeof FORMATS)[number];
export const LADDER_RUNGS = ['L1', 'L2', 'L3', 'L4'] as const;
export const SEGMENT_KINDS = ['open_gap', 'predict', 'struggle', 'resolve', 'self_explain', 'connect', 'practice', 'verify', 'close'] as const;
export type SegmentKind = (typeof SEGMENT_KINDS)[number];

const base = { id: itemKey, node_id: nodeKeyRef, est_minutes: z.number().min(0).max(120) };

const explanation = {
  format: z.enum(FORMATS),
  content_md: line(12000),
  /** Only for the `audio` format, which this build doesn't offer; always null for now. */
  // The two fields below are often left out by the real model when they are empty, so empty is assumed (a repair call each time otherwise).
  tts_script: text(8000).nullable().default(null),
  assets: z.array(assetSchema).max(4).default([]),
};

export const alternativeExplanationSchema = z.object({
  ...explanation,
  widget: alternativeWidgetSchema.nullable().optional(),
}).superRefine((alt, ctx) => {
  if (alt.format === 'interactive' && !alt.widget) ctx.addIssue({ code: 'custom', path: ['widget'], message: 'An interactive alternative needs a widget.' });
  if (alt.widget && alt.format !== 'interactive') ctx.addIssue({ code: 'custom', path: ['format'], message: 'An alternative with a widget must be interactive.' });
});

export const ladderSchema = z.object({
  start: z.enum(LADDER_RUNGS),
  worked_example: z.object({
    stem_md: line(3000),
    steps: z.array(z.object({ id: itemKey, step_md: line(2000), licensed_by_md: line(1500) })).min(2).max(12),
    final_answer_md: line(1000),
  }),
  /** The step that carries the idea; it is the one left blank on the L3 rung. */
  principle_step_id: itemKey,
  /** Three checked instances, only when no variant template is possible. */
  fallback_instances: z.array(z.object({ stem_md: line(3000), final_answer_md: line(1000), check_md: text(2000) })).max(5),
});
export type Ladder = z.infer<typeof ladderSchema>;

export const segmentSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('open_gap'), content_md: line(2000) }),
  z.object({
    ...base,
    kind: z.literal('predict'),
    prompt_md: line(3000),
    response_kind: z.enum(['free_text', 'numeric', 'choice']),
    choices: z.array(line(400)).max(6),
  }),
  z.object({ ...base, kind: z.literal('struggle'), for_segment_id: itemKey, hints: z.array(hintSchema).length(4) }),
  z.object({
    ...base,
    kind: z.literal('resolve'),
    ...explanation,
    memory_hook_md: text(1500).nullable(),
    /**
     * One interactive widget from the catalog (DECISIONS §2.11), or none. It has a field of its own
     * rather than a place in `assets`, so there is at most one per segment. Alternatives carry
     * optional help widgets of their own, without the graded tasks of this planned widget.
     * Lessons stored before widgets existed have no such field.
     */
    widget: widgetAssetSchema.nullable().optional(),
    alt_explanations: z.array(alternativeExplanationSchema).max(3),
    sources: z.array(line(200)).max(10),
    /**
     * Only in a lesson written from the learner's own material: where a passage it rests on and the engine's own
     * knowledge disagree, what each says. Shown to the learner beside the explanation, never hidden.
     */
    source_note_md: text(800).nullable().optional(),
  }),
  z.object({ ...base, kind: z.literal('self_explain'), prompt_md: line(2000), model_answer_md: line(4000) }),
  z.object({
    ...base,
    kind: z.literal('connect'),
    content_md: line(4000),
    analogy: z.object({ case_a_md: line(2000), case_b_md: line(2000), correspondence_prompt_md: line(1500), principle_md: line(1500) }).nullable(),
  }),
  z.object({ ...base, kind: z.literal('practice'), exercise_ids: z.array(itemKey).max(12), ladder: ladderSchema.nullable() }),
  z.object({ ...base, kind: z.literal('verify'), exercise_ids: z.array(itemKey).min(1).max(3) }),
  z.object({ ...base, kind: z.literal('close'), content_md: line(2000) }),
]);
export type Segment = z.infer<typeof segmentSchema>;
export type SegmentOfKind<K extends SegmentKind> = Extract<Segment, { kind: K }>;

export const REVIEW_SOURCES = ['prompt', 'variant_template', 'exercise'] as const;
export type ReviewSource = (typeof REVIEW_SOURCES)[number];

export const reviewItemSchema = z.object({
  id: itemKey,
  node_id: nodeKeyRef,
  /**
   * `prompt`: a free-recall question with a rubric. `variant_template`: a fresh generated problem.
   * `exercise`: one of this lesson's own check exercises, asked again in the form it was taught:
   * a sound-input or a picture question. It is named by `exercise_id` and written nowhere else.
   */
  source: z.enum(REVIEW_SOURCES),
  prompt_md: text(3000).nullable(),
  rubric: z.array(rubricRowSchema).max(6),
  /** Only with `source: "exercise"`: the exercise this item asks. Lessons stored before it existed have no such field. */
  exercise_id: itemKey.nullable().optional(),
});
export type ReviewItem = z.infer<typeof reviewItemSchema>;

export const lessonOutput = z.object({
  lesson_id: itemKey,
  title: line(200),
  segments: z.array(segmentSchema).min(3).max(80),
  /** The shared exercise types, plus `code` and `sql`, which only a lesson may hold (they are checked in the sandbox first). */
  exercises: z.array(lessonExerciseSchema).min(1).max(40),
  review_items: z.array(reviewItemSchema).min(1).max(20),
  variant_templates: z
    .array(z.object({ node_id: nodeKeyRef, template: variantTemplateSchema.nullable(), null_reason: text(600).nullable() }))
    .max(8),
  search_suggestions: z.array(line(300)).max(8),
  safety_notes: z.array(line(800)).max(10),
  uncertain_items: z.array(z.object({ ref: line(60), note: line(800) })).max(20),
  warnings: z.array(line(800)).max(20),
});
export type LessonOutput = z.infer<typeof lessonOutput>;

/** What code decides for each node before a lesson is written (DECISIONS §2.9). The builder must follow it. */
export interface TeachingPlanEntry {
  node_id: string;
  sequencing: 'example_first' | 'rule_first';
  /** The format the first explanation leads with. A widget is added to an explanation, never planned as its lead. */
  primary_format: 'text' | 'visual';
  ladder_start: (typeof LADDER_RUNGS)[number] | null;
  feedback_condition: 'hint_ladder' | 'worked_solution';
}
