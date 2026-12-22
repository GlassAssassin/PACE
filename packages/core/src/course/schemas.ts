// Output shapes for `course.map` (prompt 05): the outline, then one level at a time (DECISIONS §2.6).
import { z } from 'zod';
import { EXERCISE_TYPES, KNOWLEDGE_KINDS, MASTERY_POLICIES, UNIT_TYPES, WIDGETS } from '../catalog';
import { transferFormSchema } from '../transfer/form';
import { variantTemplateSchema } from '../variants/template';

const line = (max: number) => z.string().min(1).max(max);
const optionalLine = (max: number) => z.string().max(max);
/** A short ID the model writes: L1, U2, grammar. */
const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,23}$/);
/** Node IDs are numbered across the whole course: n1, n2, … */
export const nodeKey = z.string().regex(/^n[1-9]\d{0,3}$/);
const notes = z.array(line(800)).max(30);

export const outlineOutput = z.object({
  mode: z.literal('outline'),
  title: line(200),
  framework: z.object({ name: line(200), is_official: z.boolean(), notes: optionalLine(1500) }),
  strands: z.array(z.object({ id: key, label: line(120), description: optionalLine(800) })).min(1).max(10),
  levels: z
    .array(
      z.object({
        id: key,
        name: line(200),
        framework_equivalent: optionalLine(200),
        can_do: z.array(line(500)).min(1).max(12),
        est_hours: z.number().positive().max(5000),
        hours_basis: optionalLine(800),
        in_scope_note: optionalLine(800),
        units: z
          .array(
            z.object({
              id: key,
              title: line(200),
              summary: optionalLine(800),
              type: z.enum(UNIT_TYPES),
              strands: z.array(key).max(10),
              /** Only in a course planned from the learner's own material: whether the unit rests on it or was added from general knowledge. */
              basis: z.enum(['material', 'general_knowledge']).optional(),
            }),
          )
          .min(1)
          .max(20),
      }),
    )
    .min(1)
    .max(12),
  start_level_id: key,
  out_of_scope_guidance: z.array(z.object({ at_level: key, item: line(500), suggestion: optionalLine(800) })).max(20),
  scoped_target: z.string().max(800).nullable(),
  personalization_notes: z.array(line(800)).max(15),
  uncertain_items: notes,
  warnings: notes,
});
export type OutlineOutput = z.infer<typeof outlineOutput>;

const pointsRow = z.object({ criterion: line(300), points: z.number().int().min(1).max(100), description: optionalLine(800) });

const policyIds = Object.keys(MASTERY_POLICIES) as [string, ...string[]];

export const nodeOutput = z.object({
  id: nodeKey,
  title: line(200),
  kind: z.enum(KNOWLEDGE_KINDS),
  claim: line(1500),
  probe: line(1500),
  rubric: z.array(z.object({ id: key, criterion: line(800), core: z.boolean() })).min(2).max(4),
  transfer_probe: z.string().max(1500).nullable(),
  /**
   * The same transfer question as a sound-input or a picture question, for a node that is taught
   * that way (`transfer/form.ts`). Null or left out for every other node, and on older maps.
   */
  transfer_item: transferFormSchema.nullable().optional(),
  edges: z.object({
    requires: z.array(nodeKey).max(12),
    contrasts_with: z.array(nodeKey).max(8),
    analogous_to: z.array(nodeKey).max(8),
  }),
  threshold: z.boolean(),
  strand: key,
  level_id: key,
  unit_id: key,
  est_minutes: z.number().min(1).max(600),
  exercise_types: z.array(z.enum(EXERCISE_TYPES)).min(1).max(EXERCISE_TYPES.length),
  tools_required: z.array(line(200)).max(10),
  misconceptions_addressed: z.array(line(120)).max(10),
  /** Only in a course planned from the learner's own material: the passages this node was written from, or `model_knowledge`. */
  sources: z.array(line(60)).max(8).optional(),
  mastery_policy: z.enum(policyIds),
  viz: z.object({ affordance: z.enum(['high', 'some']), widget: z.enum(WIDGETS), hook: line(500) }).nullable(),
  contrast: z.object({ deep_feature: line(500), cases: z.array(line(800)).min(2).max(5), invite: line(500) }).nullable(),
  practice: z
    .object({
      variant_template: variantTemplateSchema.nullable(),
      discriminates_from: z.array(nodeKey).max(8),
      error_bank: z.array(z.object({ error: line(500), misconception: line(500) })).max(6),
    })
    .nullable(),
});
export type NodeOutput = z.infer<typeof nodeOutput>;

export const levelOutput = z.object({
  mode: z.literal('level'),
  level_id: key,
  assumed_prerequisites: z.array(z.object({ level_id: key, strand: key, description_md: line(1500) })).max(20),
  /**
   * Only for a level mapped after the levels above it: for each statement those levels take for
   * granted about this one (`assumed_here` in the input), the nodes that teach it. Left out, or
   * empty, for every other level.
   */
  covers_assumed: z.array(z.object({ id: line(80), node_ids: z.array(nodeKey).min(1).max(6) })).max(40).optional(),
  nodes: z.array(nodeOutput).min(1).max(80),
  exam: z.object({
    format: line(1000),
    components: z
      .array(
        z.object({
          id: key,
          strand: key,
          task: line(2000),
          node_ids: z.array(nodeKey).min(1).max(80),
          weight_points: z.number().int().min(1).max(100),
          rubric: z.array(pointsRow).min(1).max(8),
        }),
      )
      .min(1)
      .max(12),
    pass_policy: z.object({ min_overall: z.number().min(0).max(1), min_component: z.number().min(0).max(1) }),
  }),
  capstone: z.object({
    title: line(200),
    brief_md: line(4000),
    deliverable: line(1000),
    node_ids: z.array(nodeKey).max(80),
    rubric: z.array(pointsRow).min(1).max(8),
  }),
  uncertain_items: notes,
  warnings: notes,
});
export type LevelOutput = z.infer<typeof levelOutput>;

/** The exam pass marks code never goes below (prompt 05, rule 13). */
export const EXAM_MIN_OVERALL = 0.8;
export const EXAM_MIN_COMPONENT = 0.65;
