// The shared exercise shape (DECISIONS §2.16). Every generator emits it and every grader reads it.
// This file depends on nothing but Zod, so graders and checks can use it anywhere.
import { z } from 'zod';
import { musicAnswerSchema, notationSchema } from '../music/schema';

const line = (max: number) => z.string().min(1).max(max);
const text = (max: number) => z.string().max(max);
/** A short ID the model writes: e3, c1, b2, optA. */
export const itemKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,23}$/);
export const nodeKeyRef = z.string().regex(/^n[1-9]\d{0,3}$/);

export const HINT_RUNGS = ['H1', 'H2', 'H3', 'H4'] as const;
export const hintSchema = z.object({ rung: z.enum(HINT_RUNGS), text_md: line(2000) });
export type Hint = z.infer<typeof hintSchema>;

/**
 * Asset kinds this build can render. A `notation` asset's `content` is a notation spec as JSON text
 * (`music/schema.ts`): code draws it, puts it into words and lets the learner play it.
 */
export const ASSET_KINDS = ['mermaid', 'svg', 'katex', 'code', 'notation'] as const;
export const assetSchema = z.object({
  kind: z.enum(ASSET_KINDS),
  content: line(20000),
  /** Required for `mermaid` and `svg`; null otherwise. */
  alt_text: text(800).nullable(),
  /** Required for `code`; null otherwise. */
  language: text(40).nullable(),
});
export type Asset = z.infer<typeof assetSchema>;

export const rubricRowSchema = z.object({ id: itemKey, criterion: line(800), points: z.number().positive().max(100), core: z.boolean() });
export type RubricRow = z.infer<typeof rubricRowSchema>;

const choice = z.object({ id: itemKey, text_md: line(1000) });

/** The fields every exercise type carries. Exported so an add-on can define its own types on top (the code add-on does). */
export const sharedExerciseFields = {
  id: itemKey,
  /** Null only for placement items that target an outline cell rather than a node. */
  node_id: nodeKeyRef.nullable(),
  difficulty: z.number().int().min(1).max(10),
  prompt_md: line(4000),
  assets: z.array(assetSchema).max(6),
  /** Extra accepted answers for `short_answer`. Empty for other types. */
  // Left out by the real model on types that have no extra answers, so empty is assumed rather than spending a repair call.
  accept: z.array(line(300)).max(30).default([]),
  rubric: z.array(rubricRowSchema).max(6),
  /** Exactly four rungs on practice items; empty on protected items (verify, review, placement, exam). */
  hints: z.array(hintSchema).max(4),
  explanation_md: text(6000),
  distractor_feedback: z.array(z.object({ option_id: itemKey, feedback_md: line(1500), misconception_tag: text(120) })).max(12),
  misconception_tags: z.array(line(120)).max(10),
  solicit_explanation: z.boolean(),
  sources: z.array(line(200)).max(10),
  est_minutes: z.number().min(0).max(120),
};

export const exerciseSchema = z.discriminatedUnion('type', [
  z.object({ ...sharedExerciseFields, type: z.literal('free_recall'), answer: z.object({ model_answer_md: line(6000) }) }),
  z.object({ ...sharedExerciseFields, type: z.literal('free_response'), answer: z.object({ model_answer_md: line(6000) }) }),
  z.object({ ...sharedExerciseFields, type: z.literal('short_answer'), answer: z.object({ canonical: line(300) }) }),
  z.object({ ...sharedExerciseFields, type: z.literal('mcq'), options: z.array(choice).min(2).max(8), answer: z.object({ option_ids: z.array(itemKey).length(1) }) }),
  z.object({
    ...sharedExerciseFields,
    type: z.literal('multi_select'),
    options: z.array(choice).min(2).max(10),
    answer: z.object({ option_ids: z.array(itemKey).min(1).max(10) }),
  }),
  z.object({
    ...sharedExerciseFields,
    type: z.literal('cloze'),
    /** The prompt marks each blank as {{id}}. */
    answer: z.object({ blanks: z.array(z.object({ id: itemKey, accept: z.array(line(300)).min(1).max(20) })).min(1).max(12) }),
  }),
  z.object({ ...sharedExerciseFields, type: z.literal('ordering'), items: z.array(choice).min(2).max(10), answer: z.object({ order: z.array(itemKey).min(2).max(10) }) }),
  z.object({
    ...sharedExerciseFields,
    type: z.literal('matching'),
    left: z.array(choice).min(2).max(10),
    right: z.array(choice).min(2).max(12),
    answer: z.object({ pairs: z.array(z.object({ left: itemKey, right: itemKey })).min(2).max(10) }),
  }),
  z.object({ ...sharedExerciseFields, type: z.literal('worked_problem'), answer: z.object({ final_answer_md: line(2000), check_md: text(2000) }) }),
  // Music (Phase 4). The key of each is a whitelisted call that code works out (`music/theory.ts`).
  z.object({ ...sharedExerciseFields, type: z.literal('music_theory'), answer: musicAnswerSchema }),
  /** A question about notation that is shown. The call may read its notes as e1, e2, …. */
  z.object({ ...sharedExerciseFields, type: z.literal('notation_read'), notation: notationSchema, answer: musicAnswerSchema }),
  /** A question about something heard. `sound` is played and never drawn before the answer is graded. */
  z.object({ ...sharedExerciseFields, type: z.literal('ear_training'), sound: notationSchema, choices: z.array(line(60)).max(13), answer: musicAnswerSchema }),
]);
export type Exercise = z.infer<typeof exerciseSchema>;
export type ExerciseOfType<T extends Exercise['type']> = Extract<Exercise, { type: T }>;

/** Types graded by a rubric and an independent AI call; they need a rubric with exactly one core criterion. */
export const OPEN_TYPES = ['free_recall', 'free_response', 'worked_problem'] as const;
/** Types graded by code alone. */
export const CLOSED_TYPES = ['short_answer', 'mcq', 'multi_select', 'cloze', 'ordering', 'matching', 'music_theory', 'notation_read', 'ear_training'] as const;
export const isOpenType = (type: Exercise['type']): boolean => (OPEN_TYPES as readonly string[]).includes(type);

/** What the learner sends back for each type. The player builds it; graders read it. */
export const responseSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('free_recall'), text: text(8000) }),
  z.object({ type: z.literal('free_response'), text: text(8000) }),
  // The working and the final answer are entered separately, so code can check the number itself.
  z.object({ type: z.literal('worked_problem'), text: text(8000), final: text(200).nullable().optional() }),
  z.object({ type: z.literal('short_answer'), text: text(600) }),
  z.object({ type: z.literal('mcq'), option_ids: z.array(itemKey).max(1) }),
  z.object({ type: z.literal('multi_select'), option_ids: z.array(itemKey).max(10) }),
  z.object({ type: z.literal('cloze'), blanks: z.array(z.object({ id: itemKey, text: text(600) })).max(12) }),
  z.object({ type: z.literal('ordering'), order: z.array(itemKey).max(10) }),
  z.object({ type: z.literal('matching'), pairs: z.array(z.object({ left: itemKey, right: itemKey })).max(10) }),
  z.object({ type: z.literal('music_theory'), text: text(300) }),
  z.object({ type: z.literal('notation_read'), text: text(300) }),
  // `skipped`: the learner chose not to use sound. It is recorded as not measured, never as a miss.
  z.object({ type: z.literal('ear_training'), text: text(300), skipped: z.boolean().optional(), plays: z.number().int().min(0).max(999).optional() }),
]);
export type ExerciseResponse = z.infer<typeof responseSchema>;
export type ResponseOfType<T extends ExerciseResponse['type']> = Extract<ExerciseResponse, { type: T }>;
