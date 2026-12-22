import { checkGradeOutput, CONFIDENCE_BANDS, gradeOutput, type GradeItem, type GradeOutput } from '../grading/grade';
import type { GradeInput } from '../grading/receipts';
import { capstoneExercise } from '../exams/schema';
import { transferExercise } from '../transfer/rules';
import type { AiTask, TaskContext } from '../tasks/types';
import type { GoldRow } from './graderAudit';
import { goldRubric } from './goldSet';

/** Reproduce the stored exercise's grader-visible fields, never adjudication metadata. */
export function goldToGradeItem(gold: GoldRow): GradeItem {
  const production = gold.production.trim();
  const bands = [...CONFIDENCE_BANDS].sort((a, b) => a - b);
  const confidence = gold.confidence === null ? null : gold.assessment_kind ? gold.confidence :
    bands.find((band, i) => i === bands.length - 1 || gold.confidence! <= (band + bands[i + 1]!) / 2)!;
  const rubric = goldRubric(gold);
  let type: string = gold.node_kind === 'procedure' ? 'worked_problem' : 'free_recall';
  let prompt = gold.probe;
  let answerKey: unknown = null;
  if (gold.assessment_kind === 'transfer') {
    const e = transferExercise({ nodeKey: 'n1', claim: gold.claim, transferProbe: gold.probe, rubric });
    type = e.type;
    answerKey = e.answer;
  } else if (gold.assessment_kind === 'exam') {
    type = gold.item_type!;
    answerKey = { model_answer_md: gold.model_answer_md! };
  } else if (gold.assessment_kind === 'capstone') {
    const c = gold.capstone!;
    const e = capstoneExercise({
      title: 'Audit project', brief_md: c.brief_md,
      deliverable: { kind: 'text', description_md: c.deliverable_md }, requires_capability: null,
      rubric: rubric.map((r, i) => ({ ...r, description: c.descriptions[i]!, node_ids: ['n1'] })),
      milestones: [], self_check_md: 'Check the rubric.', safety_notes: [], est_minutes: 30,
    });
    type = e.type;
    prompt = e.prompt_md;
    answerKey = e.answer;
  }
  return {
    sid: gold.sid, kind: gold.kind,
    item: { type, node_kind: gold.node_kind ?? 'concept', claim: gold.claim, prompt_md: prompt, rubric, answer_key: answerKey },
    production: production.slice(0, 6000), production_truncated: production.length > 6000, confidence,
    tool_results: [], measurement_notes: [], appeal: null,
  };
}

function itemsFor(ctx: TaskContext): GradeItem[] {
  const items = ctx.params?.items as GradeItem[] | undefined;
  if (!Array.isArray(items) || items.length !== 1) throw new Error('The audit grades one item per call.');
  return items;
}

export const gradeAuditTask: AiTask<GradeInput, GradeOutput> = {
  id: 'answer.grade', promptFile: '12_answer_grader.md', tier: 'standard', schemaVersion: 1,
  getRevision: () => 0,
  buildInput: (_db, ctx) => ({ items: itemsFor(ctx), feedback_tone: 'warm and plain' }),
  outputSchema: gradeOutput,
  postValidate: (_db, ctx, out) => checkGradeOutput(out, itemsFor(ctx)),
  onResult: () => {},
};
