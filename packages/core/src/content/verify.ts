// Independent verification (prompt 11; spec/04 §4.7): a blind solve call, a comparison of its
// answers with the keys in code, then a review call that may return ID-keyed patches.
import { z } from 'zod';
import type { VerifierPatchJson } from '@pace/db';
import { matchText } from '../grading/normalize';
import type { LessonOutput } from '../lessons/schema';
import { lessonOutput } from '../lessons/schema';
import { numbersMatch, parseNumericAnswer } from '../math/evaluator';
import { isAudioExercise } from '../audio/schema';
import { isRunnable } from '../code/schema';
import { isMediaExercise } from '../media/schema';
import { isStrokeExercise } from '../handwriting/schema';
import { compareMusicKey, isMusicExercise, musicSolveNote } from '../music/exercise';
import { compareErroneous, erroneousSolveFields, isErroneous } from '../procedures/erroneous';
import { itemKey, type Asset, type Exercise } from './exercise';

const line = (max: number) => z.string().min(1).max(max);
const text = (max: number) => z.string().max(max);

export const ISSUE_TYPES = [
  'wrong_answer_key',
  'factual_error',
  'language_error',
  'code_error',
  'test_inadequate',
  'prereq_violation',
  'chunk_overload',
  'attempt_first_missing',
  'plan_not_followed',
  'alt_not_different',
  'hint_leak',
  'probe_gap',
  'ambiguity',
  'difficulty_mismatch',
  'widget_problem',
  'out_of_scope',
  'missing_safety',
  'age_inappropriate',
  'hallucinated_reference',
  'schema',
  'other',
] as const;
export const PATCH_TARGETS = ['node', 'level', 'segment', 'exercise', 'review_item', 'widget', 'variant_template', 'component', 'rubric_criterion'] as const;

/** One shape for both modes; the per-mode rules are in `checkSolveOutput` and `checkReviewOutput`. */
export const verifyOutput = z.object({
  verdict: z.enum(['pass', 'fix', 'regenerate']).nullable(),
  mode: z.enum(['solve', 'review']),
  resolutions: z.array(z.object({ item_id: itemKey, my_answer_md: text(8000), confidence: z.enum(['low', 'medium', 'high']) })).max(80),
  issues: z
    .array(
      z.object({
        id: itemKey,
        target: z.enum(PATCH_TARGETS),
        target_id: line(60),
        severity: z.enum(['critical', 'major', 'minor']),
        type: z.enum(ISSUE_TYPES),
        explanation: line(3000),
        suggested_fix: text(3000),
      }),
    )
    .max(60),
  patches: z.array(z.object({ issue_id: itemKey, target: z.enum(PATCH_TARGETS), id: line(60), field: line(60), value_json: line(40000) })).max(40),
  regenerate_reason: text(3000).nullable(),
  checked_summary: text(4000),
  warnings: z.array(line(800)).max(20),
});
export type VerifyOutput = z.infer<typeof verifyOutput>;

/** One item as the blind solver sees it: the question and what a learner would see, nothing else. */
export interface SolveItem {
  item_id: string;
  type: Exercise['type'] | 'erroneous_example';
  prompt_md: string;
  /** For an erroneous example: the worked solution as shown, one of whose steps is wrong. Which one is not sent. */
  steps?: { id: string; text_md: string }[];
  options?: { id: string; text_md: string }[];
  items?: { id: string; text_md: string }[];
  left?: { id: string; text_md: string }[];
  right?: { id: string; text_md: string }[];
  assets: Asset[];
  /** For a music question: the notation a learner sees, or the sound they hear, put into words. */
  music_md?: string;
  /** How to write the answer so code can compare it with the key. */
  answer_format: string;
}

const ANSWER_FORMAT: Record<Exercise['type'], string> = {
  mcq: 'Reply with the id of the one correct option only, for example: b',
  multi_select: 'Reply with the ids of every correct option, separated by commas, and nothing else.',
  ordering: 'Reply with the item ids in the correct order, separated by commas, and nothing else.',
  matching: 'Reply with one pair per line as left_id=right_id, and nothing else.',
  cloze: 'Reply with one line per blank as blank_id=answer, and nothing else.',
  short_answer: 'Reply with the short answer only.',
  worked_problem: 'Put the final answer alone on the first line, then your working below it.',
  free_recall: 'Answer in a few sentences, as a strong learner would.',
  free_response: 'Answer in a few sentences, as a strong learner would.',
  // Replaced per item by `musicSolveNote`, which says how that kind of answer is written.
  music_theory: 'Reply with the answer alone on the first line.',
  notation_read: 'Reply with the answer alone on the first line.',
  ear_training: 'Reply with the answer alone on the first line.',
};

/** Sorted by their text, so the order shown says nothing about the key. */
const byText = <T extends { text_md: string }>(items: T[]): T[] => [...items].sort((a, b) => a.text_md.localeCompare(b.text_md, 'en'));

/**
 * The whitelist for the solve call. It is built field by field, so nothing else can slip through:
 * no keys, rubrics, hints, explanations, claims or teaching text (spec/04 §4.7).
 */
export function lessonSolveItems(lesson: LessonOutput): SolveItem[] {
  // A code item is not solved blind: its check is its own solution, run against its tests in the sandbox.
  // An erroneous example is solved blind too: the solver must find the wrong step from the steps alone.
  const erroneous = lesson.exercises.filter(isErroneous).map((e): SolveItem => ({ item_id: e.id, type: e.type, prompt_md: e.prompt_md, assets: e.assets, ...erroneousSolveFields(e) }));
  // Nor is a drawing or an upload: a solver that answers in text has no picture to give.
  const fromExercises = lesson.exercises.filter((e): e is Exercise => !isRunnable(e) && !isErroneous(e) && !isAudioExercise(e) && !isMediaExercise(e) && !isStrokeExercise(e)).map((e): SolveItem => {
    const item: SolveItem = { item_id: e.id, type: e.type, prompt_md: e.prompt_md, assets: e.assets, answer_format: ANSWER_FORMAT[e.type] };
    if (e.type === 'mcq' || e.type === 'multi_select') item.options = e.options;
    if (e.type === 'ordering') item.items = byText(e.items);
    if (e.type === 'matching') {
      item.left = e.left;
      item.right = byText(e.right);
    }
    if (e.type === 'cloze') item.answer_format = `${ANSWER_FORMAT.cloze} The blanks are: ${e.answer.blanks.map((b) => b.id).join(', ')}.`;
    if (isMusicExercise(e)) {
      // The solver can't see a staff or hear a sound, so it gets both in words: the same words a learner can ask for.
      try {
        const note = musicSolveNote(e);
        item.answer_format = note.answer_format;
        if (note.shown) item.music_md = note.shown;
      } catch {
        /* A call that can't be read was already refused by the lesson's code checks. */
      }
    }
    return item;
  });
  const fromReviews = lesson.review_items
    .filter((r) => r.source === 'prompt' && r.prompt_md)
    .map((r): SolveItem => ({ item_id: r.id, type: 'free_recall', prompt_md: r.prompt_md!, assets: [], answer_format: ANSWER_FORMAT.free_recall }));
  return [...fromExercises, ...erroneous, ...fromReviews];
}

export type Agreement = 'match' | 'mismatch' | 'needs_judgment';
export interface KeyComparison {
  item_id: string;
  agreement: Agreement;
}

const idList = (answer: string): string[] =>
  answer
    .split(/[\s,;]+/)
    .map((x) => x.replace(/^[`'"([]+|[`'")\].:]+$/g, ''))
    .filter(Boolean);

/** Reads "a=b" pairs from lines or comma-separated text. */
function pairList(answer: string): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const part of answer.split(/[\n;]+|,(?=\s*[A-Za-z][A-Za-z0-9_-]*\s*[=:→])/)) {
    const m = /^\s*[-*]?\s*`?([A-Za-z][A-Za-z0-9_-]*)`?\s*(?:=|:|→|->)\s*(.+?)\s*$/.exec(part);
    if (m && !pairs.has(m[1]!)) pairs.set(m[1]!, m[2]!.replace(/^[`'"]+|[`'"]+$/g, ''));
  }
  return pairs;
}

/**
 * A line of an answer as plain text: math delimiters and Markdown marks dropped, and a LaTeX fraction
 * of two plain numbers written as a/b. A real key is often `$\frac{2}{3}$` where the solver writes 2/3.
 */
function plainMath(line: string): string {
  // An escaped dollar is money, not a math delimiter; a lone dollar is money too.
  let s = line.replace(/\\\$/g, '\u0001');
  if ((s.match(/\$/g)?.length ?? 0) % 2 === 0) s = s.replace(/\$/g, '');
  return s
    .replace(/\u0001/g, '$')
    .replace(/\\[()[\]]/g, '')
    .replace(/\\(?:left|right)\b|\\[,;! ]/g, '')
    .replace(/\\[dt]?frac\s*\{\s*([-−]?\d+(?:\.\d+)?)\s*\}\s*\{\s*([-−]?\d+(?:\.\d+)?)\s*\}/g, '$1/$2')
    .replace(/[*_`\\]/g, '')
    .trim();
}

/**
 * The one number the first non-empty line states, or null when that line is not a single number.
 * Markdown, math delimiters, a lead-in ("Answer:", "x =", "The slope is") and a trailing unit word
 * or full stop are dropped; anything else left over ("3 or 5", "2, y = 3") means no single number.
 */
function leadingNumber(answer: string): number | null {
  const first = answer.split('\n').find((l) => l.trim()) ?? '';
  const cleaned = plainMath(first)
    // The lead-in holds no digit, sign or decimal point of its own; a hyphen inside a word is allowed.
    .replace(/^(?:[^\d$€£¥.−-]|(?<=[A-Za-z])-(?=[A-Za-z]))*(?:=|:|\b(?:is|are|equals)\s)\s*/, '')
    .replace(/(?<=\d)\.$/, '')
    .trim();
  return parseNumericAnswer(cleaned) ?? parseNumericAnswer(cleaned.replace(/\s*[A-Za-z%°]+\.?$/, (unit) => (unit.trim() === '%' ? '%' : '')));
}

function compareOne(e: Exercise, answer: string): Agreement {
  const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('\u0000') === [...b].sort().join('\u0000');
  switch (e.type) {
    case 'mcq':
    case 'multi_select': {
      const known = new Set(e.options.map((o) => o.id));
      const picked = [...new Set(idList(answer))];
      if (picked.length === 0 || picked.some((id) => !known.has(id))) return 'needs_judgment';
      return sameSet(picked, e.answer.option_ids) ? 'match' : 'mismatch';
    }
    case 'ordering': {
      const order = idList(answer);
      if (!sameSet(order, e.answer.order)) return 'needs_judgment';
      return order.join(',') === e.answer.order.join(',') ? 'match' : 'mismatch';
    }
    case 'matching': {
      const pairs = pairList(answer);
      if (e.answer.pairs.some((p) => !pairs.has(p.left))) return 'needs_judgment';
      return e.answer.pairs.every((p) => pairs.get(p.left) === p.right) ? 'match' : 'mismatch';
    }
    case 'cloze': {
      const pairs = pairList(answer);
      let worst: Agreement = 'match';
      for (const blank of e.answer.blanks) {
        const given = pairs.get(blank.id);
        if (given === undefined) return 'needs_judgment';
        const m = matchText(given, blank.accept);
        if (m === 'none') return 'mismatch';
        if (m !== 'exact') worst = 'needs_judgment';
      }
      return worst;
    }
    case 'short_answer': {
      const m = matchText(answer.split('\n').find((l) => l.trim()) ?? '', [e.answer.canonical, ...e.accept]);
      return m === 'exact' ? 'match' : m === 'none' ? 'mismatch' : 'needs_judgment';
    }
    case 'worked_problem': {
      const [mine, key] = [leadingNumber(answer), leadingNumber(e.answer.final_answer_md)];
      if (mine === null || key === null) return 'needs_judgment';
      return numbersMatch(mine, key) ? 'match' : 'mismatch';
    }
    case 'music_theory':
    case 'notation_read':
    case 'ear_training':
      // Compared with the key code computes, by the same rule a learner's answer is graded by.
      return compareMusicKey(e, answer);
    default:
      return 'needs_judgment';
  }
}

/** Code's comparison of the solver's answers with the keys. Free text always needs judgment. */
export function compareKeys(lesson: LessonOutput, resolutions: { item_id: string; my_answer_md: string }[]): KeyComparison[] {
  const exercises = new Map(lesson.exercises.map((e) => [e.id, e]));
  return resolutions.map((r) => {
    const e = exercises.get(r.item_id);
    // A different wrong step from the blind solver is a key mismatch like any other.
    if (e && isErroneous(e)) return { item_id: r.item_id, agreement: compareErroneous(e, r.my_answer_md) };
    return { item_id: r.item_id, agreement: e && !isRunnable(e) && !isAudioExercise(e) && !isMediaExercise(e) && !isStrokeExercise(e) ? compareOne(e, r.my_answer_md) : 'needs_judgment' };
  });
}

export function checkSolveOutput(out: VerifyOutput, items: SolveItem[]): string[] {
  const issues: string[] = [];
  if (out.mode !== 'solve') issues.push('mode: expected "solve"');
  const answered = new Set(out.resolutions.map((r) => r.item_id));
  const missing = items.filter((i) => !answered.has(i.item_id)).map((i) => i.item_id);
  if (missing.length > 0) issues.push(`resolutions: no answer for ${missing.slice(0, 10).join(', ')}`);
  const repeated = out.resolutions.map((r) => r.item_id).filter((id, i, all) => all.indexOf(id) !== i);
  if (repeated.length > 0) issues.push(`resolutions: ${[...new Set(repeated)].slice(0, 5).join(', ')} answered more than once`);
  const known = new Set(items.map((i) => i.item_id));
  const unknown = out.resolutions.filter((r) => !known.has(r.item_id)).map((r) => r.item_id);
  if (unknown.length > 0) issues.push(`resolutions: ${unknown.slice(0, 5).join(', ')} are not items that were sent`);
  return issues;
}

const FIXED_FIELDS = new Set(['id', 'node_id', 'kind']);

/**
 * Applies the reviewer's patches to a copy of the lesson. A patch names an entity by ID and replaces
 * one whole top-level field. The result is re-validated against the lesson schema; the caller then
 * re-runs the code checks, so a patch can never publish something that would not have been stored.
 */
export function applyLessonPatches(lesson: LessonOutput, patches: VerifierPatchJson[]): { lesson: LessonOutput | null; problems: string[] } {
  const draft = structuredClone(lesson) as LessonOutput & Record<string, unknown>;
  const problems: string[] = [];
  for (const [i, p] of patches.entries()) {
    const at = `patches.${i}`;
    let entity: Record<string, unknown> | undefined;
    if (p.target === 'segment') entity = draft.segments.find((s) => s.id === p.id);
    else if (p.target === 'exercise') entity = draft.exercises.find((e) => e.id === p.id);
    else if (p.target === 'review_item') entity = draft.review_items.find((r) => r.id === p.id);
    else if (p.target === 'variant_template') entity = draft.variant_templates.find((t) => t.node_id === p.id);
    else {
      problems.push(`${at}.target: "${p.target}" can't be patched in a lesson; patch a whole field of a segment, exercise, review_item or variant_template`);
      continue;
    }
    if (!entity) {
      problems.push(`${at}.id: there is no ${p.target} "${p.id}"`);
      continue;
    }
    if (FIXED_FIELDS.has(p.field) || !Object.hasOwn(entity, p.field)) {
      problems.push(`${at}.field: "${p.field}" is not a field of ${p.target} ${p.id} that can be replaced`);
      continue;
    }
    try {
      entity[p.field] = JSON.parse(p.value_json);
    } catch {
      problems.push(`${at}.value_json: not valid JSON`);
    }
  }
  if (problems.length > 0) return { lesson: null, problems };
  const parsed = lessonOutput.safeParse(draft);
  if (!parsed.success) {
    return { lesson: null, problems: parsed.error.issues.slice(0, 8).map((x) => `after patches, ${x.path.join('.')}: ${x.message}`) };
  }
  return { lesson: parsed.data, problems: [] };
}

/**
 * The rules for a review result. `recheck` runs the lesson's code checks on a patched lesson, so a
 * bad patch goes back to the reviewer instead of being stored.
 */
export function checkReviewOutput(out: VerifyOutput, lesson: LessonOutput, recheck: (patched: LessonOutput) => string[]): string[] {
  const issues: string[] = [];
  if (out.mode !== 'review') issues.push('mode: expected "review"');
  if (!out.verdict) return [...issues, 'verdict: a review needs pass, fix or regenerate'];
  const blocking = out.issues.filter((i) => i.severity !== 'minor');
  const issueIds = new Set(out.issues.map((i) => i.id));
  if (issueIds.size !== out.issues.length) issues.push('issues: every issue needs its own id');

  if (out.verdict === 'pass' && blocking.length > 0) {
    issues.push(`verdict: "pass" means no critical or major issues, but ${blocking.map((i) => i.id).join(', ')} are; use "fix" with patches, or "regenerate"`);
  }
  if (out.verdict === 'regenerate' && !out.regenerate_reason?.trim()) issues.push('regenerate_reason: say why the content must be regenerated');
  if (out.verdict === 'fix') {
    if (out.patches.length === 0) issues.push('patches: a "fix" verdict needs patches');
    for (const p of out.patches) if (!issueIds.has(p.issue_id)) issues.push(`patches: issue_id "${p.issue_id}" is not one of the issues`);
    const patched = new Set(out.patches.map((p) => p.issue_id));
    const unfixed = blocking.filter((i) => !patched.has(i.id)).map((i) => i.id);
    if (unfixed.length > 0) issues.push(`patches: "fix" must patch every critical and major issue; nothing patches ${unfixed.join(', ')}`);
    const result = applyLessonPatches(lesson, out.patches);
    issues.push(...result.problems);
    if (result.lesson) issues.push(...recheck(result.lesson).map((x) => `after patches, ${x}`));
  }
  return issues.slice(0, 25);
}
