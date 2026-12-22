// `answer.grade` (prompt 12): the blind assessor, and what code does with its answer (DECISIONS §2.8).
// The model returns a grade and a status per rubric criterion. Code derives its own grade from the
// criteria, keeps the lower of the two, and turns the result into a score and a schedule rating.
import { z } from 'zod';
import type { CriterionResultJson, FsrsRating, Grade, ReceiptKind } from '@pace/db';
import { itemKey, type RubricRow } from '../content/exercise';

const line = (max: number) => z.string().min(1).max(max);
const text = (max: number) => z.string().max(max);

export const gradeResult = z.object({
  sid: line(160),
  grade: z.enum(['recalled', 'partial', 'lapsed', 'ungradable']),
  criteria: z
    .array(z.object({ criterion_id: itemKey, status: z.enum(['met', 'partly', 'missed']), points_awarded: z.number().min(0).max(100), note: text(2000) }))
    .max(8),
  error_class: z.enum(['slip', 'conceptual']).nullable(),
  misconceptions: z.array(line(400)).max(8),
  rubric_notes: text(4000),
  probe_gap: z.array(itemKey).max(8),
  feedback_line: text(1500),
  ungradable_reason: text(1000).nullable(),
  measurement_caveat: text(1000).nullable(),
  unverified_by_execution: z.boolean(),
  appeal_outcome: z.object({ changed: z.boolean(), criterion_ids_now_met: z.array(itemKey).max(8), reason: text(2000) }).nullable(),
  agrees_with_tutor: z.boolean().nullable(),
});
export type GradeResult = z.infer<typeof gradeResult>;

export const gradeOutput = z.object({ results: z.array(gradeResult).min(1).max(10), warnings: z.array(line(800)).max(20) });
export type GradeOutput = z.infer<typeof gradeOutput>;

/** One item as the blind grader sees it: the question, the rubric or key, and the learner's own words. */
export interface GradeItem {
  sid: string;
  kind: ReceiptKind;
  item: {
    type: string;
    node_kind: string;
    claim: string;
    prompt_md: string;
    rubric: RubricRow[];
    answer_key: unknown;
  };
  production: string;
  production_truncated: boolean;
  confidence: number | null;
  tool_results: unknown[];
  measurement_notes: string[];
  appeal: null;
  /**
   * Only for a level's project handed in as a program: what the learner's own browser reported
   * when the learner ran it, or that there was no run. The app ran nothing, so this is never in
   * `tool_results` and never proof (`exams/handin.ts`).
   */
  learner_run?: unknown;
  /**
   * Only for a level's project handed in as several files: the app's own list of them (how many,
   * each one's name and length, the one a run starts in), in the order `production` holds them.
   */
  project_files?: unknown;
}

/** The rules a grader's answer must meet before code will use it. Problems go back for a repair. */
export function checkGradeOutput(out: GradeOutput, items: GradeItem[]): string[] {
  const issues: string[] = [];
  for (const item of items) {
    const results = out.results.filter((r) => r.sid === item.sid);
    if (results.length !== 1) {
      issues.push(`results: expected exactly one result with sid "${item.sid}", found ${results.length}`);
      continue;
    }
    const r = results[0]!;
    const at = `results.${item.sid}`;
    if (r.grade === 'ungradable') {
      // An ungradable result must say why; without a reason it is treated as invalid output (DECISIONS §2.8).
      if (!r.ungradable_reason?.trim()) issues.push(`${at}.ungradable_reason: an ungradable result needs its reason`);
      continue;
    }
    const ids = item.item.rubric.map((c) => c.id);
    const given = r.criteria.map((c) => c.criterion_id);
    for (const id of ids) if (given.filter((g) => g === id).length !== 1) issues.push(`${at}.criteria: needs exactly one entry for "${id}"`);
    for (const id of given) if (!ids.includes(id)) issues.push(`${at}.criteria: "${id}" is not in the rubric`);
    for (const c of r.criteria) {
      const max = item.item.rubric.find((x) => x.id === c.criterion_id)?.points;
      if (max !== undefined && (!Number.isInteger(c.points_awarded) || c.points_awarded > max)) {
        issues.push(`${at}.criteria.${c.criterion_id}.points_awarded: must be a whole number from 0 to ${max}`);
      }
    }
    for (const id of r.probe_gap) if (!ids.includes(id)) issues.push(`${at}.probe_gap: "${id}" is not in the rubric`);
    if (r.error_class && !(item.item.node_kind === 'procedure' && (r.grade === 'partial' || r.grade === 'lapsed'))) {
      issues.push(`${at}.error_class: only for procedure items graded partial or lapsed; use null here`);
    }
  }
  const known = new Set(items.map((i) => i.sid));
  for (const r of out.results) if (!known.has(r.sid)) issues.push(`results: "${r.sid}" is not an sid that was sent`);
  return issues.slice(0, 25);
}

type Standing = Exclude<Grade, 'ungradable'>;
const ORDER: Record<Standing, number> = { lapsed: 0, partial: 1, recalled: 2 };
const STATUS_ORDER = { missed: 0, partly: 1, met: 2 } as const;
type Status = keyof typeof STATUS_ORDER;

/** The lower of two grades. */
export const lowerGrade = (a: Standing, b: Standing): Standing => (ORDER[a] <= ORDER[b] ? a : b);

/**
 * One criterion as code reads it: the points clamped to the rubric, and the status taken as the
 * lower of what the grader said and what its own points say (full points → met, none → missed).
 */
export function readCriteria(rubric: RubricRow[], criteria: CriterionResultJson[]): CriterionResultJson[] {
  return rubric.map((row) => {
    const given = criteria.find((c) => c.criterion_id === row.id);
    const points = Math.max(0, Math.min(row.points, Math.floor(given?.points_awarded ?? 0)));
    const byPoints: Status = points >= row.points ? 'met' : points === 0 ? 'missed' : 'partly';
    const said: Status = given?.status ?? 'missed';
    return { criterion_id: row.id, status: STATUS_ORDER[said] <= STATUS_ORDER[byPoints] ? said : byPoints, points_awarded: points, note: given?.note ?? '' };
  });
}

/** The grade the criteria themselves support: every one met → recalled; core missed → lapsed; otherwise partial. */
export function deriveGrade(rubric: RubricRow[], criteria: CriterionResultJson[]): Standing {
  const read = readCriteria(rubric, criteria);
  if (read.length > 0 && read.every((c) => c.status === 'met')) return 'recalled';
  const core = rubric.find((r) => r.core);
  const coreStatus = read.find((c) => c.criterion_id === core?.id)?.status ?? 'missed';
  return coreStatus === 'missed' ? 'lapsed' : 'partial';
}

export interface Judged {
  grade: Grade;
  modelGrade: Grade;
  score: number;
  criteria: CriterionResultJson[];
  /** Reasons to look at this result again. */
  flags: string[];
}

/** Applies the cross-check to one grader result. `ungradable` is handled first and skips it. */
export function judge(rubric: RubricRow[], result: Pick<GradeResult, 'grade' | 'criteria'>): Judged {
  if (result.grade === 'ungradable') return { grade: 'ungradable', modelGrade: 'ungradable', score: 0, criteria: [], flags: [] };
  const criteria = readCriteria(rubric, result.criteria);
  const derived = deriveGrade(rubric, result.criteria);
  const total = rubric.reduce((sum, r) => sum + r.points, 0);
  const awarded = criteria.reduce((sum, c) => sum + c.points_awarded, 0);
  return {
    grade: lowerGrade(result.grade, derived),
    modelGrade: result.grade,
    score: total > 0 ? Math.round((awarded / total) * 1000) / 1000 : 0,
    criteria,
    flags: derived === result.grade ? [] : [`grade_mismatch: the grader said ${result.grade}, its criteria say ${derived}`],
  };
}

/**
 * Should a second, independent grader look at this? A partial within one rubric point of full
 * marks, or whose core criterion was only partly met, sits on a boundary (spec/09 §9.7).
 */
export function needsSecondGrade(rubric: RubricRow[], judged: Judged): boolean {
  if (judged.grade !== 'partial') return false;
  const total = rubric.reduce((sum, r) => sum + r.points, 0);
  const awarded = judged.criteria.reduce((sum, c) => sum + c.points_awarded, 0);
  const core = rubric.find((r) => r.core);
  return total - awarded <= 1 || judged.criteria.find((c) => c.criterion_id === core?.id)?.status === 'partly';
}

/** Two graders: the lower grade stands, and a disagreement is flagged for audit. */
export function combine(first: Judged, second: Judged): Judged {
  if (first.grade === 'ungradable' || second.grade === 'ungradable') return first.grade === 'ungradable' ? first : second;
  const lower = ORDER[second.grade] < ORDER[first.grade] ? second : first;
  const flags = [...new Set([...first.flags, ...second.flags])];
  if (first.grade !== second.grade) flags.push(`graders_disagree: ${first.grade} and ${second.grade}`);
  return { ...lower, flags };
}

export const CONFIDENCE_BANDS = [90, 70, 50, 25] as const;

/**
 * The schedule rating code gives a grade (DECISIONS §2.8). A learner who was told the answer is
 * rated "hard" at best. An ungradable result changes nothing, so it has no rating.
 *
 * §2.8 gives "easy" to an answer that is "recalled, complete, precise" with confidence of 70 or more.
 * A grade of `recalled` already means complete and precise: `deriveGrade` gives it only when every
 * rubric criterion was fully met, and the grade in effect is never higher than that. So the
 * confidence is the only further thing to check here.
 */
export function ratingFor(grade: Grade, confidence: number | null, told = false): FsrsRating | null {
  if (grade === 'ungradable') return null;
  if (grade === 'lapsed') return 'again';
  if (grade === 'partial' || told) return 'hard';
  return confidence !== null && confidence >= 70 ? 'easy' : 'good';
}
