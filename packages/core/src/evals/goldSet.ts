import { z } from 'zod';
import { itemKey, type RubricRow } from '../content/exercise';
import { capstonePassed } from '../exams/policy';
import { CONFIDENCE_BANDS, judge } from '../grading/grade';
import { AUDIT_GRADES, type GoldRow } from './graderAudit';

const nonempty = z.string().trim().min(1);
const schema = z.object({
  sid: nonempty.max(160), case_type: nonempty, topic: nonempty, node: nonempty,
  claim: z.string(), rubric: z.array(nonempty.max(800)).min(3).max(6), probe: nonempty,
  production: nonempty.max(8000), confidence: z.number().min(0).max(100).nullable(),
  kind: z.enum(['review', 'encode', 'transfer', 'exam']), gold_grade: z.enum(AUDIT_GRADES),
  rationale: nonempty, node_kind: z.literal('procedure').optional(),
  disputed: z.unknown().optional(), alignment: z.string().optional(),
  assessment_kind: z.enum(['transfer', 'exam', 'capstone']).optional(),
  item_type: z.enum(['free_recall', 'free_response']).optional(),
  rubric_details: z.array(z.object({ id: itemKey, points: z.number().int().min(1).max(100), core: z.boolean() }).strict()).min(3).max(6).optional(),
  model_answer_md: nonempty.max(6000).optional(),
  capstone: z.object({ brief_md: nonempty.max(6000), deliverable_md: nonempty.max(2000), descriptions: z.array(nonempty.max(1500)).min(3).max(6), min_score: z.number().min(0).max(1) }).strict().optional(),
  plan: z.array(z.object({ criterion_id: itemKey, status: z.enum(['met', 'partly', 'missed']), points_awarded: z.number().int().min(0).max(100), note: nonempty }).strict()).min(3).max(6).optional(),
  gold_passed: z.boolean().optional(), leniency_trap: z.boolean().optional(),
}).strict();

export function goldRubric(row: GoldRow): RubricRow[] {
  return row.rubric.map((criterion, i) => ({ criterion, ...(row.rubric_details?.[i] ?? { id: `c${i + 1}`, points: 1, core: i === 0 }) }));
}

/** The plan supplies criterion evidence, without a separate model-grade ceiling. */
export function judgeGoldPlan(row: GoldRow) {
  if (!row.plan) throw new Error('A constructed gold row needs a plan.');
  return judge(goldRubric(row), { grade: 'recalled', criteria: row.plan });
}

export function validateGoldRow(value: unknown): GoldRow {
  const row: GoldRow = schema.parse(value);
  const fail = (why: string): never => { throw new Error(`${row.sid}: ${why}`); };
  if (!row.assessment_kind) {
    if (row.rubric.length !== 3 || !['review', 'encode'].includes(row.kind) || row.confidence === null || !row.claim.trim() ||
      [row.item_type, row.rubric_details, row.model_answer_md, row.capstone, row.plan, row.gold_passed, row.leniency_trap].some((v) => v !== undefined)) fail('invalid legacy shape or constructed-only fields');
    return row;
  }
  if (!row.rubric_details || !row.plan || row.leniency_trap === undefined) fail('constructed rows need rubric_details, plan and leniency_trap');
  if (row.confidence !== null && !CONFIDENCE_BANDS.some((band) => band === row.confidence)) fail('constructed confidence must be an app confidence band or null');
  const rubric = goldRubric(row);
  if (row.rubric_details!.length !== row.rubric.length || rubric.filter((r) => r.core).length !== 1 || new Set(rubric.map((r) => r.id)).size !== rubric.length) fail('rubric needs matching details, distinct ids and exactly one core');
  if (row.plan!.length !== rubric.length || new Set(row.plan!.map((p) => p.criterion_id)).size !== rubric.length) fail('plan needs exactly one entry per criterion');
  for (const p of row.plan!) {
    const r = rubric.find((r) => r.id === p.criterion_id);
    if (!r || p.points_awarded > r.points || (p.status === 'met' && p.points_awarded !== r.points) ||
      (p.status === 'missed' && p.points_awarded !== 0) || (p.status === 'partly' && p.points_awarded === 0)) fail('plan status/points must agree with its rubric');
  }
  if (row.leniency_trap && row.gold_grade === 'recalled') fail('a leniency trap must be below recalled');
  if (row.assessment_kind === 'transfer') {
    if (!row.claim.trim() || row.kind !== 'transfer' || row.item_type !== 'free_response' || row.capstone || row.gold_passed !== undefined || row.model_answer_md !== undefined || rubric.some((r) => r.points !== (r.core ? 2 : 1))) fail('transfer must use app weights, kind, type and generated key');
  } else if (row.assessment_kind === 'exam') {
    if (!row.claim.trim() || row.kind !== 'exam' || !row.item_type || !row.model_answer_md || row.capstone || row.gold_passed !== undefined) fail('exam needs its stored type and model answer');
  } else {
    if (row.kind !== 'exam' || row.item_type !== 'free_response' || !row.capstone || row.capstone.descriptions.length !== rubric.length || row.gold_passed === undefined || row.model_answer_md !== undefined || row.claim !== '' || row.confidence !== null || row.node_kind !== undefined || row.probe !== `${row.capstone.brief_md}\n\n**What to hand in:** ${row.capstone.deliverable_md}`) fail('capstone must match its app-built brief, rubric and empty node/confidence');
  }
  const judged = judgeGoldPlan(row);
  if (judged.grade !== row.gold_grade) fail(`plan gives ${judged.grade}, label says ${row.gold_grade}`);
  if (row.capstone && capstonePassed({ capstone_min_score: row.capstone.min_score }, judged.grade, judged.score) !== row.gold_passed) fail('capstone pass label disagrees with app policy');
  return row;
}

export function readGold(text: string): GoldRow[] {
  if (!text.trim()) throw new Error('Gold set is empty.');
  const rows = text.trim().split(/\r?\n/).map((line, i) => {
    try { return validateGoldRow(JSON.parse(line)); }
    catch (error) { throw new Error(`Invalid gold row ${i + 1}: ${error instanceof Error ? error.message : String(error)}`); }
  });
  assertUniqueGoldIds(rows);
  return rows;
}

export function assertUniqueGoldIds(rows: readonly GoldRow[]): void {
  if (new Set(rows.map((r) => r.sid)).size !== rows.length) throw new Error('Gold sids must be unique across all sets.');
}

/** Dataset checks are separate so small stratified samples remain usable. */
export function validateGoldBalance(rows: readonly GoldRow[]): void {
  if (rows.length < 45) throw new Error('A new gold set needs at least 45 items.');
  if (AUDIT_GRADES.some((g) => rows.filter((r) => r.gold_grade === g).length < Math.ceil(rows.length / 4))) throw new Error('Each grade needs at least a quarter of the set.');
  if (new Set(rows.map((r) => r.topic)).size < 4) throw new Error('A new gold set needs at least four subjects.');
  if (rows.filter((r) => r.leniency_trap).length < Math.ceil(rows.length / 3)) throw new Error('At least a third must be leniency traps.');
}
