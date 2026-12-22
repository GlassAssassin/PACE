// The `checked` stage for an exam or a capstone brief (spec/04 §4.7): everything code can verify
// without judgment. A result that fails any of these goes back to the builder with the problems listed.
import type { ExamPolicyJson, VerifierPatchJson } from '@pace/db';
import { AUDIO_CHECKS_SUMMARY, checkAudioExercise } from '../audio/exercise';
import { isAudioExercise } from '../audio/schema';
import { isOpenType } from '../content/exercise';
import { checkStrokeExercise, checkStrokeUnseen, STROKE_ELSEWHERE_SUMMARY } from '../handwriting/checks';
import { isStrokeExercise, STROKE_TYPE } from '../handwriting/schema';
import { disallowedLinks, LINK_ALLOWLIST } from '../content/links';
import type { VerifyOutput } from '../content/verify';
import { checkAssets, checkKey, checkRubric } from '../lessons/checks';
import { checkMediaExercise, MEDIA_CHECKS_SUMMARY } from '../media/checks';
import { isMediaExercise } from '../media/schema';
import { checkDeliverable, deliverableReview, projectLanguages } from './deliverables';
import type { DeliverableKindAvailable, ProjectLanguage } from './handin';
import { EXAM_CAPABILITY, EXAM_PERFORMANCE_SUMMARY, examStandIns, isPerformanceItem, NOT_IN_EXAMS, type ExamPerformanceOption } from './performance';
import { EXAM_TYPES, examBodyOf, examBuildOutput, examOutputOf, FULL_CREDIT_MAX, fullCreditText, type CapstoneOutput, type ExamBuildOutput, type ExamContentBody, type ProjectTables } from './schema';

const MAX_ISSUES = 25;
const duplicates = (items: string[]): string[] => [...new Set(items.filter((x, i) => items.indexOf(x) !== i))];

export interface ExamCheckContext {
  mode: 'level_exam' | 'capstone';
  levelKey: string;
  /** The level's ideas that still count, in course order. */
  nodeKeys: string[];
  canDoIds: string[];
  /** The exam plan from the course map: the components to build, and the ideas each one tests. */
  components: { id: string; strand: string; node_ids: string[] }[];
  policy: ExamPolicyJson;
  /** Questions the learner has already met, normalized: practice, review and earlier exams. */
  seenPrompts: string[];
  /** Capabilities a performance item could need: the ones `performance` names. */
  capabilities: string[];
  /**
   * The sound-input and picture questions this exam may hold, each with the ideas the course map
   * teaches that way. Left out or empty, the exam is written questions only.
   */
  performance?: ExamPerformanceOption[];
  /**
   * For a capstone: the ways this level's project may be handed in (`exams/deliverables.ts`). Left
   * out, a project is something written, as it always was.
   */
  deliverables?: DeliverableKindAvailable[];
  /** For a capstone handed in as a program: the languages this level's lessons use. Left out, any the code runner has. */
  projectLanguages?: ProjectLanguage[];
  /** For a capstone handed in as SQL: the sets of tables its queries may run against, from this level's lessons. */
  projectTables?: ProjectTables[];
  linkAllowlist?: readonly string[];
}

/** A question's wording with case, spacing and punctuation taken out, so "the same question again" is caught. */
export function normalizePrompt(text: string): string {
  return text
    .toLowerCase()
    .replace(/[*_`~#>]/g, '')
    .replace(/[^\p{L}\p{N}%]+/gu, ' ')
    .trim();
}

function checkLevelExam(out: ExamBuildOutput, c: ExamCheckContext, issues: string[]): void {
  const exam = out.level_exam;
  if (!exam) {
    issues.push('level_exam: must be present when mode is "level_exam"');
    return;
  }
  if (out.capstone !== null) issues.push('capstone: must be null when mode is "level_exam"');
  const items = new Map(exam.items.map((e) => [e.id, e]));
  for (const d of duplicates(exam.items.map((e) => e.id))) issues.push(`level_exam.items: the id "${d}" is used twice`);
  for (const d of duplicates(exam.components.map((x) => x.id))) issues.push(`level_exam.components: the id "${d}" is used twice`);
  // A sound-input item's written stand-in is asked only in that item's place, so it sits in no component.
  const standIns = examStandIns(exam.items);
  const allowed = c.performance ?? [];

  // One component per entry of the course map's exam plan, with the same id and strand.
  for (const planned of c.components) {
    const built = exam.components.find((x) => x.id === planned.id);
    if (!built) issues.push(`level_exam.components: the exam plan's component "${planned.id}" is missing`);
    else if (built.strand !== planned.strand) issues.push(`level_exam.components.${planned.id}.strand: the exam plan says "${planned.strand}"`);
  }
  const inComponent = new Map<string, string>();
  for (const comp of exam.components) {
    const at = `level_exam.components.${comp.id}`;
    const planned = c.components.find((x) => x.id === comp.id);
    if (!planned) issues.push(`${at}: not a component of the exam plan (${c.components.map((x) => x.id).join(', ')})`);
    if (comp.item_ids.length < c.policy.min_items_per_component) issues.push(`${at}.item_ids: needs at least ${c.policy.min_items_per_component} item(s)`);
    if (comp.requires_capability !== null && !c.capabilities.includes(comp.requires_capability)) {
      issues.push(`${at}.requires_capability: "${comp.requires_capability}" is not available on this device; use null and a written item`);
    }
    // The capability a component names is one its own performance items need, and null when it has none.
    const needs = [...new Set(comp.item_ids.map((id) => items.get(id)).filter((e) => !!e && isPerformanceItem(e)).map((e) => EXAM_CAPABILITY[e!.type as keyof typeof EXAM_CAPABILITY]))];
    if (needs.length === 0 && comp.requires_capability !== null && c.capabilities.includes(comp.requires_capability)) issues.push(`${at}.requires_capability: this component has no sound-input or picture item, so it needs nothing; use null`);
    if (needs.length > 0 && !needs.includes(comp.requires_capability ?? '')) issues.push(`${at}.requires_capability: its performance items need ${needs.join(' or ')}; name one of them`);
    for (const id of comp.item_ids) {
      const item = items.get(id);
      if (!item) issues.push(`${at}.item_ids: there is no item "${id}"`);
      else if (standIns.has(id)) issues.push(`${at}.item_ids: "${id}" is the written stand-in of "${standIns.get(id)}"; it is asked only in that item's place, so leave it out of every component`);
      else if (inComponent.has(id)) issues.push(`${at}.item_ids: "${id}" is already in component ${inComponent.get(id)}`);
      else {
        inComponent.set(id, comp.id);
        const allowed = planned?.node_ids.filter((k) => c.nodeKeys.includes(k)) ?? [];
        if (item.node_id && allowed.length > 0 && !allowed.includes(item.node_id)) issues.push(`level_exam.items.${id}.node_id: component ${comp.id} tests ${allowed.join(', ')}`);
      }
    }
  }

  for (const e of exam.items) {
    const at = `level_exam.items.${e.id}`;
    if (!inComponent.has(e.id) && !standIns.has(e.id)) issues.push(`${at}: no component uses this item`);
    if (!e.node_id || !c.nodeKeys.includes(e.node_id)) issues.push(`${at}.node_id: must be one of this level's nodes (${c.nodeKeys.join(', ')})`);
    if (isPerformanceItem(e)) {
      // A sound-input or picture question: only for an idea the course map teaches that way, and never the only way through.
      const option = allowed.find((o) => o.type === e.type);
      // A dictation's words would have to be sent to the browser to be spoken, before the answer is graded.
      if (e.type === NOT_IN_EXAMS) issues.push(`${at}.type: a dictation can't be asked in an exam: its words are sent to the browser to be spoken, and an exam's answers stay on the server until it is graded; use speak_phrase or a written item`);
      else if (!option) issues.push(`${at}.type: "${e.type}" can't be asked in this exam; use one of ${[...EXAM_TYPES, ...allowed.map((o) => o.type)].join(', ')}`);
      else if (e.node_id && !option.node_ids.includes(e.node_id)) issues.push(`${at}.type: ${e.node_id} is not taught by ${e.type} (only ${option.node_ids.join(', ')}); use a written item`);
    } else if (!(EXAM_TYPES as readonly string[]).includes(e.type)) issues.push(`${at}.type: use one of ${EXAM_TYPES.join(', ')}; an exam asks for an answer, never offers a menu`);
    if (e.hints.length > 0) issues.push(`${at}.hints: must be empty; an exam has no hints`);
    if (!e.explanation_md.trim()) issues.push(`${at}.explanation_md: write the explanation the learner sees after the exam`);
    if (isAudioExercise(e)) {
      // The lesson's own checks for a protected sound question: well formed, not read from the page, and with a stand-in that needs no sensor.
      checkAudioExercise(at, e, items, true, issues);
      const alt = e.alternative_id === null ? undefined : items.get(e.alternative_id);
      if (alt && !(EXAM_TYPES as readonly string[]).includes(alt.type)) issues.push(`${at}.alternative_id: "${alt.id}" is a ${alt.type} item; the stand-in must be one of ${EXAM_TYPES.join(', ')}`);
      if (alt && standIns.get(alt.id) !== e.id) issues.push(`${at}.alternative_id: "${alt.id}" already stands in for "${standIns.get(alt.id)}"; a stand-in belongs to one item only`);
    } else if (isMediaExercise(e)) {
      checkMediaExercise(at, e, issues);
      if (!e.alternative) issues.push(`${at}.alternative: an exam's picture item must carry the same question in words, so that nobody is stopped by a device`);
    } else if (isStrokeExercise(e)) {
      // A check from memory, held to what a lesson's is: only characters the installed stroke data has, an empty square, no
      // rubric and no key. Its way through for a learner who cannot draw is choosing each stroke, which code provides.
      checkStrokeExercise(at, e, true, issues);
      // Nothing of the character reaches the browser before the exam is graded: not in the question's own words either,
      // and not in the exam's introduction, which every learner reads first.
      checkStrokeUnseen(at, e, issues, { at: 'level_exam.learner_intro_md', prompt_md: exam.learner_intro_md, what: 'the introduction' });
    } else {
      if (isOpenType(e.type)) checkRubric(at, e.rubric, issues);
      checkKey(at, e, issues);
    }
    checkAssets(at, e.assets, issues);
    if (c.seenPrompts.includes(normalizePrompt(e.prompt_md))) issues.push(`${at}.prompt_md: the learner has already met this exact question; write a new one in a new setting`);
  }
  for (const d of duplicates(exam.items.map((e) => normalizePrompt(e.prompt_md)))) issues.push(`level_exam.items: the same question appears twice ("${d.slice(0, 60)}")`);

  // Every can-do statement is tested by at least one item.
  for (const id of c.canDoIds) {
    const row = exam.coverage.find((x) => x.can_do_id === id);
    if (!row) issues.push(`level_exam.coverage: can-do "${id}" is not covered by any item`);
  }
  for (const row of exam.coverage) {
    if (!c.canDoIds.includes(row.can_do_id)) issues.push(`level_exam.coverage: "${row.can_do_id}" is not a can-do statement of this level`);
    for (const id of row.item_ids) if (!items.has(id)) issues.push(`level_exam.coverage.${row.can_do_id}: there is no item "${id}"`);
  }
  // Code adds up the minutes; the builder only estimates each item.
  // A stand-in is answered in place of its item, never as well as it, so its minutes are not added.
  const minutes = exam.items.filter((e) => !standIns.has(e.id)).reduce((sum, e) => sum + e.est_minutes, 0);
  if (minutes > c.policy.max_total_minutes) issues.push(`level_exam.items: the items add up to ${Math.round(minutes)} minutes; stay under ${c.policy.max_total_minutes}`);
}

function checkCapstone(out: ExamBuildOutput, c: ExamCheckContext, issues: string[]): void {
  const cap = out.capstone;
  if (!cap) {
    issues.push('capstone: must be present when mode is "capstone"');
    return;
  }
  if (out.level_exam !== null) issues.push('level_exam: must be null when mode is "capstone"');
  // The way it is handed in is one this level may use, is filled in for its kind, and its rubric can be judged from it.
  checkDeliverable(cap, c.deliverables ?? ['text'], c.projectLanguages ?? projectLanguages([]), issues, c.projectTables ?? []);
  if (cap.requires_capability !== null && !c.capabilities.includes(cap.requires_capability)) issues.push(`capstone.requires_capability: "${cap.requires_capability}" is not available; use null`);
  const cores = cap.rubric.filter((r) => r.core).length;
  if (cores !== 1) issues.push(`capstone.rubric: exactly one criterion must be core, found ${cores}`);
  // The graders read the criteria and their descriptions as one text. One that is too long would be cut, and the last
  // criteria would be graded without their description of full credit.
  const fullCredit = fullCreditText(cap.rubric).length;
  if (fullCredit > FULL_CREDIT_MAX) issues.push(`capstone.rubric: the criteria and their descriptions are ${fullCredit} characters together; keep them under ${FULL_CREDIT_MAX}, so that the grader reads every one in full`);
  for (const d of duplicates(cap.rubric.map((r) => r.id))) issues.push(`capstone.rubric: the id "${d}" is used twice`);
  for (const d of duplicates(cap.milestones.map((m) => m.id))) issues.push(`capstone.milestones: the id "${d}" is used twice`);
  for (const r of cap.rubric) for (const k of r.node_ids) if (!c.nodeKeys.includes(k)) issues.push(`capstone.rubric.${r.id}.node_ids: "${k}" is not a node of this level`);
}

/** Code's checks on an `exam.build` result. */
export function checkExamBuild(out: ExamBuildOutput, c: ExamCheckContext): string[] {
  const issues: string[] = [];
  if (out.mode !== c.mode) issues.push(`mode: expected "${c.mode}"`);
  if (out.level_id !== c.levelKey) issues.push(`level_id: expected "${c.levelKey}"`);
  if (c.mode === 'level_exam') checkLevelExam(out, c, issues);
  else checkCapstone(out, c, issues);
  const links = disallowedLinks(out, c.linkAllowlist ?? LINK_ALLOWLIST);
  if (links.length > 0) issues.push(`links: only allowlisted sites may be linked; remove ${links.slice(0, 3).join(', ')}`);
  return issues.slice(0, MAX_ISSUES);
}

/**
 * What the reviewer is told code has already checked (prompt 11, `tool_results`). For a capstone,
 * `deliverable` is the way the brief under review is handed in: a project in pictures or as a
 * program is told what that means for the grading; a written one is told what it always was.
 */
export function examToolResults(c: ExamCheckContext, deliverable?: CapstoneOutput['deliverable']) {
  const handIn = c.mode === 'capstone' && deliverable ? deliverableReview(deliverable) : null;
  if (handIn) {
    return {
      schema: 'valid',
      rubric: 'three to six criteria, exactly one core, each naming nodes of this level',
      deliverable: handIn.deliverable,
      hand_in: handIn.hand_in,
      rubric_fit: handIn.rubric_fit,
      link_allowlist: 'no links outside the allowlist',
      not_checked_by_code: ['whether the brief is realistic and tied to the goal', 'rubric fairness', 'scope and safety', ...handIn.not_checked_by_code],
    };
  }
  return c.mode === 'level_exam'
    ? {
        schema: 'valid',
        components: 'one per component of the exam plan, each with its own items; every item belongs to exactly one',
        references: "every item tests a node of this level that its component covers",
        coverage: 'every can-do statement has at least one item',
        answer_keys: 'present and consistent for the items code marks itself',
        protected_items: 'no item has hints; every item asks for a produced answer',
        not_seen_before: "no item repeats, word for word, a question the learner has already met",
        minutes: `the items add up to no more than ${c.policy.max_total_minutes} minutes`,
        link_allowlist: 'no links outside the allowlist',
        // Only for an exam that may hold a sound-input or a picture question; every other exam's review is told what it always was.
        ...((c.performance ?? []).length > 0 ? { performance_items: EXAM_PERFORMANCE_SUMMARY, sound_input: AUDIO_CHECKS_SUMMARY, picture_exercises: MEDIA_CHECKS_SUMMARY } : {}),
        // Only for an exam that may ask for a character to be written.
        ...((c.performance ?? []).some((o) => o.type === STROKE_TYPE) ? { stroke_order: STROKE_ELSEWHERE_SUMMARY } : {}),
        not_checked_by_code: ['facts and language', 'whether an item really is a new setting', 'rubric fairness', 'difficulty'],
      }
    : {
        schema: 'valid',
        rubric: 'three to six criteria, exactly one core, each naming nodes of this level',
        deliverable: 'something written, which the app can grade',
        link_allowlist: 'no links outside the allowlist',
        not_checked_by_code: ['whether the brief is realistic and tied to the goal', 'rubric fairness', 'scope and safety'],
      };
}

// A patch may reword an item. It may not turn it into another item, move it, or re-point its stand-in.
const FIXED_FIELDS = new Set(['id', 'node_id', 'type', 'kind', 'alternative_id']);

/**
 * Applies the reviewer's patches to a copy of an exam or capstone body. A patch names an item (or a
 * capstone rubric criterion, or the capstone itself as component "capstone") and replaces one whole
 * field. The result is validated again; the caller re-runs the code checks.
 */
export function applyExamPatches(body: ExamContentBody, patches: VerifierPatchJson[]): { body: ExamContentBody | null; problems: string[] } {
  const draft = structuredClone(examOutputOf(body)) as ExamBuildOutput & Record<string, unknown>;
  const problems: string[] = [];
  for (const [i, p] of patches.entries()) {
    const at = `patches.${i}`;
    let entity: Record<string, unknown> | undefined;
    if (p.target === 'exercise' && draft.level_exam) entity = draft.level_exam.items.find((e) => e.id === p.id);
    else if (p.target === 'rubric_criterion' && draft.capstone) entity = draft.capstone.rubric.find((r) => r.id === p.id);
    else if (p.target === 'component' && draft.capstone && p.id === 'capstone') entity = draft.capstone;
    else if (p.target === 'component' && draft.level_exam && p.id === 'exam') entity = draft.level_exam;
    else {
      problems.push(`${at}.target: "${p.target}" "${p.id}" can't be patched here; patch a whole field of an exercise${draft.capstone ? ', a rubric_criterion, or the component "capstone"' : ''}`);
      continue;
    }
    if (!entity) {
      problems.push(`${at}.id: there is no ${p.target} "${p.id}"`);
      continue;
    }
    // The exam's structure (which items, which components) is code's to keep; a patch changes wording and keys.
    if (FIXED_FIELDS.has(p.field) || !Object.hasOwn(entity, p.field) || (p.target === 'component' && ['items', 'components', 'coverage', 'rubric'].includes(p.field))) {
      problems.push(`${at}.field: "${p.field}" is not a field of ${p.target} ${p.id} that can be replaced`);
      continue;
    }
    try {
      entity[p.field] = JSON.parse(p.value_json);
    } catch {
      problems.push(`${at}.value_json: not valid JSON`);
    }
  }
  if (problems.length > 0) return { body: null, problems };
  const parsed = examBuildOutput.safeParse(draft);
  if (!parsed.success) return { body: null, problems: parsed.error.issues.slice(0, 8).map((x) => `after patches, ${x.path.join('.')}: ${x.message}`) };
  return { body: examBodyOf(parsed.data), problems: [] };
}

/** The rules for a review result on an exam or capstone: the same ones a lesson's review must meet. */
export function checkExamReviewOutput(out: VerifyOutput, body: ExamContentBody, recheck: (patched: ExamContentBody) => string[]): string[] {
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
    const result = applyExamPatches(body, out.patches);
    issues.push(...result.problems);
    if (result.body) issues.push(...recheck(result.body).map((x) => `after patches, ${x}`));
  }
  return issues.slice(0, MAX_ISSUES);
}
