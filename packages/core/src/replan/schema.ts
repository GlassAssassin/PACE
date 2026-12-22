// Output shape for `course.replan` (prompt 10; spec/09 §9.11): a short list of typed changes.
import { z } from 'zod';
import { exerciseSchema } from '../content/exercise';
import { nodeKey, nodeOutput } from '../course/schemas';

const line = (max: number) => z.string().min(1).max(max);
const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,23}$/);
/** A node the replanner invents is numbered rn1, rn2, …; the app gives it a real ID when it is added. */
export const newNodeKey = z.string().regex(/^rn[1-9]\d{0,1}$/);
const anyNodeKey = z.union([nodeKey, newNodeKey]);
const why = { reason: line(800), evidence: z.array(line(500)).min(1).max(8) };

export const remediationNode = nodeOutput.extend({
  id: newNodeKey,
  edges: z.object({ requires: z.array(anyNodeKey).min(1).max(12), contrasts_with: z.array(anyNodeKey).max(8), analogous_to: z.array(anyNodeKey).max(8) }),
});
export type RemediationNode = z.infer<typeof remediationNode>;

export const replanAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('skip_with_proof'), node_ids: z.array(nodeKey).min(1).max(8), proof_items: z.array(exerciseSchema).min(2).max(4), ...why }),
  z.object({ action: z.literal('compress'), node_ids: z.array(nodeKey).min(2).max(12), target_lessons: z.number().int().min(1).max(6), ...why }),
  z.object({
    action: z.literal('insert_remediation'),
    before_node_id: nodeKey,
    new_nodes: z.array(remediationNode).min(1).max(2),
    misconception_tags: z.array(line(120)).max(6),
    ...why,
  }),
  z.object({ action: z.literal('reorder'), unit_id: key, node_order: z.array(nodeKey).min(2).max(40), ...why }),
  // A lesson a day is the most the plan can hold, so an offer never promises more than can be applied.
  z.object({ action: z.literal('adjust_pacing'), lessons_per_week: z.number().int().min(1).max(7), ...why }),
]);
export type ReplanAction = z.infer<typeof replanAction>;
export type ReplanActionOf<K extends ReplanAction['action']> = Extract<ReplanAction, { action: K }>;

export const replanOutput = z.object({
  actions: z.array(replanAction).max(4),
  no_change_reasons: z.array(line(800)).max(6),
  learner_message_md: z.string().max(1200),
  warnings: z.array(line(800)).max(10),
});
export type ReplanOutput = z.infer<typeof replanOutput>;
