// The `checked` stage for a lesson (spec/04 §4.7): everything code can verify without judgment.
// A lesson that fails any of these goes back to the builder with the problems listed.
import type { KnowledgeKind } from '@pace/db';
import type { Capabilities } from '../catalog';
import { checkRunnable, CODE_CHECKS_SUMMARY } from '../code/checks';
import { AUDIO_CHECKS_SUMMARY, AUDIO_VERIFY_TYPES, checkAudioExercise, checkPromptKeepsItsAnswer, linkAudioAlternatives } from '../audio/exercise';
import { isAudioExercise } from '../audio/schema';
import { isRunnable, type LessonExercise } from '../code/schema';
import { isOpenType, type Asset, type Exercise, type Hint, type RubricRow } from '../content/exercise';
import { disallowedLinks, LINK_ALLOWLIST } from '../content/links';
import { parseNumericAnswer } from '../math/evaluator';
import { checkMediaExercise, MEDIA_CHECKS_SUMMARY } from '../media/checks';
import { isMediaExercise, MEDIA_TYPES } from '../media/schema';
import { checkStrokeExercise, STROKE_CHECKS_SUMMARY } from '../handwriting/checks';
import { checkGrounding, type GroundingCheck } from '../material/checks';
import { MAX_QUOTE_WORDS } from '../material/limits';
import { isStrokeExercise, STROKE_TYPE } from '../handwriting/schema';
import { checkMusicExercise, isMusicExercise, musicAnswerText, readNotationAsset } from '../music/exercise';
import { MUSIC_TYPES } from '../music/schema';
import { checkErroneous, erroneousAnswerStrings, isErroneous } from '../procedures/erroneous';
import { ANSWER_KINDS, checkTemplate, type AnswerKind } from '../variants/template';
import { checkWidgetAsset } from '../widgets/checks';
import { isSameFormExercise } from './reviewItem';
import type { LessonOutput, Segment, SegmentKind, SegmentOfKind, TeachingPlanEntry } from './schema';

const MAX_ISSUES = 25;
const duplicates = (items: string[]): string[] => [...new Set(items.filter((x, i) => items.indexOf(x) !== i))];

export interface LessonNodeInfo {
  key: string;
  kind: KnowledgeKind;
  /** The course map already gave this procedure a variant template. */
  hasTemplate: boolean;
  /** How many common errors the course map lists for this procedure (`practice.error_bank`). An erroneous example needs one. */
  errorBank?: number;
}

export interface LessonCheckContext {
  lessonKey: string;
  nodes: LessonNodeInfo[];
  plan: TeachingPlanEntry[];
  capabilities: Capabilities;
  linkAllowlist?: readonly string[];
  /** Only for a lesson written from the learner's own material: what its builder was given. Absent for every other lesson, whose checks are then what they always were. */
  grounding?: GroundingCheck;
}

/** Lower-case text with Markdown marks and punctuation removed, for the hint-leak scan. */
function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[*_`~$\\]/g, '')
    .replace(/[^\p{L}\p{N}.,/%=-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Words that announce an answer: "the answer is 7", "= 7", "you get 7". */
const STATES_ANSWER = String.raw`(?:=|\b(?:is|are|equals?|gives?|makes?|get|answer)\b)[^\p{L}\p{N}]{0,4}`;

/**
 * Does a hint give the answer away? A normalized string check: answers of four or more characters
 * must not appear in a hint, and a numeric answer must not appear as a whole number in one.
 * A one-digit answer counts only where the hint announces it ("the answer is 7"), because single
 * digits turn up in honest hints all the time. Short non-numeric answers ("a", "ser") are skipped.
 */
export function hintLeaks(hint: string, answer: string): boolean {
  const [h, a] = [plain(hint), plain(answer)];
  if (!a) return false;
  const numeric = parseNumericAnswer(a.replace(/[^\d.,/%-]/g, '')) !== null && /\d/.test(a);
  if (numeric) {
    const digits = a.replace(/[^\d.,/-]/g, '').replace(/[.,]+$/, '');
    // A minus sign is left as it is: outside a character class it needs no escape, and with the `u` flag `\-` is refused (a negative answer threw here).
    const whole = `(?<![\\d.,])${digits.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![\\d]|[.,]\\d)`;
    return new RegExp(digits.replace(/\D/g, '').length < 2 ? STATES_ANSWER + whole : whole, 'u').test(h);
  }
  return a.length >= 4 && h.includes(a);
}

/** The answers a hint must not contain, for the exercise types where code knows the answer. */
export function answerStrings(e: LessonExercise): string[] {
  switch (e.type) {
    case 'short_answer':
      return [e.answer.canonical, ...e.accept];
    case 'cloze':
      return e.answer.blanks.flatMap((b) => b.accept);
    case 'mcq':
    case 'multi_select':
      return e.options.filter((o) => e.answer.option_ids.includes(o.id)).map((o) => o.text_md);
    case 'worked_problem':
      return [e.answer.final_answer_md];
    case 'erroneous_example':
      return erroneousAnswerStrings(e);
    case 'music_theory':
    case 'notation_read':
    case 'ear_training':
      // The key code computes, in the words a learner would write it in.
      return [musicAnswerText(e)];
    case 'handwriting_stroke':
      // The characters themselves: on a check that asks for one by its meaning, naming it would give its shape away.
      return [e.characters];
    default:
      return [];
  }
}

/**
 * Does a hint name a correct option by its ID? Only explicit wording counts: "option b",
 * "the answer is b.", "pick b." A bare letter after "choose" does not ("choose a strategy").
 */
export function hintNamesOption(hint: string, optionIds: string[]): boolean {
  const h = hint.toLowerCase();
  const open = String.raw`["'(\[]?`;
  // The ID must end the phrase: closing quotes or brackets, then punctuation or the end of the hint.
  const closes = String.raw`["')\]]*\s*(?:[.,;:!?]|$)`;
  return optionIds.some((raw) => {
    const id = raw.toLowerCase().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    return [
      String.raw`\b(?:option|choice)\s+${open}${id}(?![\p{L}\p{N}])`,
      String.raw`\banswer\s*(?:is|=|:)\s*${open}${id}${closes}`,
      String.raw`\b(?:pick|choose|select)\s+${open}${id}${closes}`,
    ].some((pattern) => new RegExp(pattern, 'u').test(h));
  });
}

/** Elements a model-written picture may use: shapes, text, grouping, gradients and filters. */
const SVG_ELEMENTS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs',
  'lineargradient', 'radialgradient', 'stop', 'title', 'desc', 'marker', 'clippath', 'pattern', 'mask', 'filter',
]);

function checkHints(at: string, hints: Hint[], issues: string[]): void {
  if (hints.length !== 4 || hints.some((h, i) => h.rung !== `H${i + 1}`)) issues.push(`${at}.hints: needs exactly four rungs, H1 to H4 in order`);
}

export function checkRubric(at: string, rubric: RubricRow[], issues: string[]): void {
  const cores = rubric.filter((r) => r.core).length;
  if (rubric.length === 0) issues.push(`${at}.rubric: an open item needs a rubric`);
  else if (cores !== 1) issues.push(`${at}.rubric: exactly one criterion must be core, found ${cores}`);
  for (const d of duplicates(rubric.map((r) => r.id))) issues.push(`${at}.rubric: the id "${d}" is used twice`);
}

export function checkAssets(at: string, assets: Asset[], issues: string[]): void {
  assets.forEach((a, i) => {
    const where = `${at}.assets.${i}`;
    if ((a.kind === 'mermaid' || a.kind === 'svg') && !a.alt_text?.trim()) issues.push(`${where}: a ${a.kind} asset needs alt_text`);
    if (a.kind === 'code' && !a.language?.trim()) issues.push(`${where}: a code asset needs a language`);
    if (a.kind === 'notation') {
      const { problem } = readNotationAsset(a.content);
      if (problem) issues.push(`${where}: a notation asset's content is a notation spec as JSON; ${problem}`);
    }
    if (a.kind === 'svg') {
      if (!/^\s*<svg[\s>]/i.test(a.content)) issues.push(`${where}: svg content must start with <svg`);
      // An allowlist of elements, so anything not listed (script, image, use, animate, foreignObject) is refused.
      const tags = [...a.content.matchAll(/<\s*([A-Za-z][\w:-]*)/g)].map((m) => m[1]!.toLowerCase());
      const stray = tags.find((t) => !SVG_ELEMENTS.has(t) && !/^fe[a-z]+$/.test(t));
      if (stray || /\son\w+\s*=|href\s*=|url\(\s*['"]?(?!#)/i.test(a.content)) {
        issues.push(`${where}: svg may contain shapes and text only (no scripts, links, images, animation or external references)${stray ? `; remove <${stray}>` : ''}`);
      }
    }
  });
}

/** Key integrity for the types code grades itself. */
export function checkKey(at: string, e: Exercise, issues: string[]): void {
  const dupIds = (items: { id: string }[], what: string) => {
    for (const d of duplicates(items.map((x) => x.id))) issues.push(`${at}.${what}: the id "${d}" is used twice`);
  };
  switch (e.type) {
    case 'mcq':
    case 'multi_select': {
      dupIds(e.options, 'options');
      const ids = new Set(e.options.map((o) => o.id));
      for (const id of e.answer.option_ids) if (!ids.has(id)) issues.push(`${at}.answer.option_ids: "${id}" is not one of the options`);
      for (const d of duplicates(e.answer.option_ids)) issues.push(`${at}.answer.option_ids: "${d}" is listed twice`);
      if (e.answer.option_ids.length >= e.options.length) issues.push(`${at}.answer: at least one option must be wrong`);
      for (const f of e.distractor_feedback) {
        if (!ids.has(f.option_id)) issues.push(`${at}.distractor_feedback: "${f.option_id}" is not one of the options`);
        else if (e.answer.option_ids.includes(f.option_id)) issues.push(`${at}.distractor_feedback: "${f.option_id}" is a correct option`);
      }
      break;
    }
    case 'cloze': {
      dupIds(e.answer.blanks, 'answer.blanks');
      const marked = [...e.prompt_md.matchAll(/\{\{([A-Za-z][A-Za-z0-9_-]*)\}\}/g)].map((m) => m[1]!);
      const blanks = e.answer.blanks.map((b) => b.id);
      for (const id of blanks) if (!marked.includes(id)) issues.push(`${at}.prompt_md: the blank {{${id}}} is missing from the prompt`);
      for (const id of new Set(marked)) if (!blanks.includes(id)) issues.push(`${at}.answer.blanks: the prompt's {{${id}}} has no answer`);
      break;
    }
    case 'ordering': {
      dupIds(e.items, 'items');
      const ids = e.items.map((i) => i.id).sort().join(',');
      if ([...e.answer.order].sort().join(',') !== ids) issues.push(`${at}.answer.order: must list every item id exactly once`);
      break;
    }
    case 'matching': {
      dupIds(e.left, 'left');
      dupIds(e.right, 'right');
      const [left, right] = [new Set(e.left.map((x) => x.id)), new Set(e.right.map((x) => x.id))];
      for (const p of e.answer.pairs) {
        if (!left.has(p.left)) issues.push(`${at}.answer.pairs: "${p.left}" is not on the left`);
        if (!right.has(p.right)) issues.push(`${at}.answer.pairs: "${p.right}" is not on the right`);
      }
      if (e.answer.pairs.map((p) => p.left).sort().join(',') !== [...left].sort().join(',')) {
        issues.push(`${at}.answer.pairs: every left item must be paired exactly once`);
      }
      break;
    }
    default:
      break;
  }
}

const before = (order: Segment[], a: SegmentKind, b: SegmentKind): boolean => {
  const [i, j] = [order.findIndex((s) => s.kind === a), order.findIndex((s) => s.kind === b)];
  return i !== -1 && j !== -1 && i < j;
};

/** The order of one node's segments (DECISIONS §2.9): attempt first, then teach, then verify. */
function checkOrder(at: string, kind: KnowledgeKind, own: Segment[], issues: string[]): void {
  const kinds = own.map((s) => s.kind);
  const count = (k: SegmentKind) => kinds.filter((x) => x === k).length;
  if (kinds[0] !== 'open_gap' || kinds[1] !== 'predict') {
    issues.push(`${at}: must open with open_gap, then predict; nothing is explained before the learner has tried`);
  }
  if (kinds.at(-1) !== 'close' || kinds.at(-2) !== 'verify') issues.push(`${at}: must end with verify, then close`);
  for (const k of ['open_gap', 'predict', 'verify', 'close'] as const) {
    if (count(k) !== 1) issues.push(`${at}: needs exactly one ${k} segment, found ${count(k)}`);
  }
  if (count('practice') === 0) issues.push(`${at}: needs a practice segment before verify`);

  if (kind === 'procedure') {
    const firstPractice = own.find((s): s is SegmentOfKind<'practice'> => s.kind === 'practice');
    if (firstPractice && !firstPractice.ladder) issues.push(`${at}: a procedure's first practice segment needs a ladder`);
    // Before the first practice a procedure may only ask: no resolve, self_explain or connect, which all explain.
    const upTo = kinds.indexOf('practice') === -1 ? kinds.length : kinds.indexOf('practice');
    const early = kinds.slice(0, upTo).filter((k) => k === 'resolve' || k === 'self_explain' || k === 'connect');
    if (early.length > 0) {
      issues.push(`${at}: a procedure explains nothing before the first practice (found ${[...new Set(early)].join(', ')}); the ladder's L1 rung reveals the method`);
    }
    return;
  }
  if (count('resolve') === 0) issues.push(`${at}: needs a resolve segment`);
  else if (!before(own, 'resolve', 'practice') && count('practice') > 0) issues.push(`${at}: practice comes after the first resolve`);
  if (kind === 'concept') {
    if (kinds[2] !== 'struggle') issues.push(`${at}: a concept needs a struggle segment (the hint ladder) right after predict`);
    if (count('self_explain') === 0) issues.push(`${at}: a concept needs a self_explain segment after resolve`);
    else if (!before(own, 'resolve', 'self_explain')) issues.push(`${at}: self_explain comes after resolve`);
  }
}

export function checkLesson(out: LessonOutput, c: LessonCheckContext): string[] {
  const issues: string[] = [];
  if (out.lesson_id !== c.lessonKey) issues.push(`lesson_id: expected "${c.lessonKey}"`);

  const nodeKeys = c.nodes.map((n) => n.key);
  const exercises = new Map(out.exercises.map((e) => [e.id, e]));
  const supportedKinds = ANSWER_KINDS.filter((k) => c.capabilities.variant_answer_kinds.includes(k)) as AnswerKind[];
  for (const d of duplicates(out.segments.map((s) => s.id))) issues.push(`segments: the id "${d}" is used twice`);
  for (const d of duplicates(out.exercises.map((e) => e.id))) issues.push(`exercises: the id "${d}" is used twice`);
  // A step is named "<segment>.<exercise>" and a procedure's ladder is the step "<segment>.ladder", so an exercise can't take that name or hold a dot.
  for (const e of out.exercises) if (e.id === 'ladder' || e.id.includes('.')) issues.push(`exercises: "${e.id}" can't be an exercise id (no dots, and "ladder" names a procedure's practice ladder)`);
  for (const d of duplicates(out.review_items.map((r) => r.id))) issues.push(`review_items: the id "${d}" is used twice`);
  // Exercises and review items are solved and graded by ID, so one ID can't name two of them.
  const shared = out.review_items.map((r) => r.id).filter((id) => exercises.has(id));
  for (const id of new Set(shared)) issues.push(`review_items: the id "${id}" is also an exercise id; every exercise and review item needs its own`);
  // Nodes are taught one after another, in the order code planned (prerequisites first).
  const blocks = out.segments.map((s) => s.node_id).filter((key, i, all) => nodeKeys.includes(key) && (i === 0 || all[i - 1] !== key));
  if (blocks.join(',') !== nodeKeys.filter((key) => blocks.includes(key)).join(',')) {
    issues.push(`segments: teach the nodes one after another in the planned order (${nodeKeys.join(', ')}), keeping each node's segments together`);
  }
  for (const s of out.segments) {
    if (!nodeKeys.includes(s.node_id)) issues.push(`segments.${s.id}.node_id: "${s.node_id}" is not a node of this lesson (${nodeKeys.join(', ')})`);
  }

  // Templates the lesson supplies for procedures the course map left without one.
  const lessonTemplates = new Map<string, LessonOutput['variant_templates'][number]>();
  for (const t of out.variant_templates) {
    const node = c.nodes.find((n) => n.key === t.node_id);
    if (!node || node.kind !== 'procedure') issues.push(`variant_templates: "${t.node_id}" is not a procedure node of this lesson`);
    else if (lessonTemplates.has(t.node_id)) issues.push(`variant_templates: "${t.node_id}" appears twice`);
    else lessonTemplates.set(t.node_id, t);
    if (t.template) {
      for (const p of checkTemplate(t.template, { supportedKinds }).problems.slice(0, 4)) issues.push(`variant_templates.${t.node_id}: ${p}`);
    } else if (!t.null_reason?.trim()) {
      issues.push(`variant_templates.${t.node_id}: a null template needs a null_reason`);
    }
  }
  const templated = (key: string): boolean => !!c.nodes.find((n) => n.key === key)?.hasTemplate || !!lessonTemplates.get(key)?.template;

  // Each exercise belongs to exactly one practice or verify segment of its own node.
  const usedIn = new Map<string, Segment>();
  for (const s of out.segments) {
    if (s.kind !== 'practice' && s.kind !== 'verify') continue;
    for (const id of s.exercise_ids) {
      const e = exercises.get(id);
      if (!e) issues.push(`segments.${s.id}.exercise_ids: there is no exercise "${id}"`);
      else if (usedIn.has(id)) issues.push(`segments.${s.id}.exercise_ids: "${id}" is already used by segment ${usedIn.get(id)!.id}`);
      else if (e.node_id !== s.node_id) issues.push(`exercises.${id}.node_id: expected "${s.node_id}", the node of segment ${s.id}`);
      if (e && !usedIn.has(id)) usedIn.set(id, s);
    }
  }

  // A widget's recall questions are exercises too: each belongs to that one widget, on its own node.
  for (const s of out.segments) {
    if (s.kind !== 'resolve' || !s.widget) continue;
    for (const id of s.widget.retrieval_prompts) {
      const where = `segments.${s.id}.widget.retrieval_prompts`;
      const e = exercises.get(id);
      if (!e) issues.push(`${where}: there is no exercise "${id}"; each recall question is a free_recall exercise in "exercises"`);
      else if (usedIn.has(id)) issues.push(`${where}: "${id}" is already used by segment ${usedIn.get(id)!.id}`);
      else if (e.node_id !== s.node_id) issues.push(`exercises.${id}.node_id: expected "${s.node_id}", the node of segment ${s.id}`);
      if (e && !usedIn.has(id)) usedIn.set(id, s);
    }
  }

  // The stand-in for a sound-input exercise is used by that exercise's segment (`audio/exercise.ts`).
  linkAudioAlternatives(out.exercises, usedIn, issues);

  for (const e of out.exercises) {
    const at = `exercises.${e.id}`;
    const segment = usedIn.get(e.id);
    if (!segment) issues.push(`${at}: no practice or verify segment uses this exercise, and no widget lists it as a recall question`);
    if (!c.capabilities.exercise_types.includes(e.type)) issues.push(`${at}.type: "${e.type}" is not available on this device`);
    // A code item is checked by its own rules here, and by running it in the sandbox before it is published.
    if (isRunnable(e)) checkRunnable(at, e, issues);
    else if (isErroneous(e)) {
      // Exactly one wrong step, built on the node's error bank, and nothing that points at it. A fix in words needs a rubric.
      const node = c.nodes.find((n) => n.key === e.node_id);
      checkErroneous(at, e, { nodeKind: node?.kind, errorBank: node?.errorBank ?? 0, leaks: hintLeaks }, issues);
      if (e.answer.fix_value === null) checkRubric(at, e.rubric, issues);
      if (segment?.kind === 'practice' && !segment.ladder) issues.push(`${at}: an erroneous example goes in the practice segment that has the ladder`);
      const others = out.exercises.filter((x) => isErroneous(x) && x.node_id === e.node_id);
      if (others.length > 1 && others[0] === e) issues.push(`${at}: at most one erroneous example per procedure, found ${others.length} for ${e.node_id}`);
    }
    // A sound-input item has no key to check in words: its notes, phrase and alternative are checked instead.
    else if (isAudioExercise(e)) {
      checkAudioExercise(at, e, exercises, segment?.kind === 'verify', issues);
      checkPromptKeepsItsAnswer(at, e, issues);
    }
    // A drawing or an upload has its own rules: its rubric, the picture to draw on, the regions to mark.
    else if (isMediaExercise(e)) checkMediaExercise(at, e, issues);
    // Stroke order has no key in the lesson at all: the characters must be in the installed stroke data.
    else if (isStrokeExercise(e)) checkStrokeExercise(at, e, segment?.kind === 'verify', issues);
    else {
      if (isOpenType(e.type)) checkRubric(at, e.rubric, issues);
      checkKey(at, e, issues);
    }
    // A music key is never taken on trust: code works it out with `tonal` and refuses a lesson that states another.
    if (isMusicExercise(e)) checkMusicExercise(at, e, issues);
    checkAssets(at, e.assets, issues);
    const nodeKind = c.nodes.find((n) => n.key === e.node_id)?.kind;
    if (segment?.kind === 'verify') {
      // Verify items are protected: free recall only, and no help before grading. Writing code that passes tests is
      // production from memory too, so a procedure may be checked that way. A music question answered from memory
      // or by ear counts as well: it is typed or named, and code grades it.
      const allowed = nodeKind === 'procedure' ? ['worked_problem', 'free_recall', 'code', 'sql'] : ['free_recall'];
      // Drawing it from memory, or doing the task and uploading the result, is production too. So is writing a character stroke by stroke.
      if (![...allowed, ...MUSIC_TYPES, ...AUDIO_VERIFY_TYPES, ...MEDIA_TYPES, STROKE_TYPE].includes(e.type)) issues.push(`${at}.type: a verify item must be ${allowed.join(' or ')}, never a menu (a music question graded by code is also allowed)`);
      if (e.hints.length > 0) issues.push(`${at}.hints: a verify item has no hints`);
    } else if (segment?.kind === 'resolve') {
      // A widget's recall question is protected like a verify item: answered from memory, graded, no help first.
      if (e.type !== 'free_recall') issues.push(`${at}.type: a widget's recall question must be free_recall, never a menu`);
      if (e.hints.length > 0) issues.push(`${at}.hints: a widget's recall question has no hints`);
    } else if (segment?.kind === 'practice') {
      checkHints(at, e.hints, issues);
      for (const answer of answerStrings(e)) {
        // An answer the question already shows (the 60 in "60% = __/100") can't be given away by a hint.
        // A real run lost a whole rewrite to this before the rule existed.
        if (hintLeaks(e.prompt_md, answer)) continue;
        const leak = e.hints.find((h) => hintLeaks(h.text_md, answer));
        if (leak) {
          issues.push(`${at}.hints.${leak.rung}: the hint contains the answer ("${answer.slice(0, 40)}"); no rung may reveal it`);
          break;
        }
      }
      if (e.type === 'mcq' || e.type === 'multi_select') {
        const named = e.hints.find((h) => hintNamesOption(h.text_md, e.answer.option_ids));
        if (named) issues.push(`${at}.hints.${named.rung}: the hint names a correct option; no rung may reveal it`);
      }
    }
  }

  for (const node of c.nodes) {
    const at = `node ${node.key}`;
    const own = out.segments.filter((s) => s.node_id === node.key);
    if (own.length === 0) {
      issues.push(`${at}: the lesson has no segments for this node`);
      continue;
    }
    checkOrder(at, node.kind, own, issues);
    const plan = c.plan.find((p) => p.node_id === node.key);

    for (const s of own) {
      const where = `segments.${s.id}`;
      if (s.kind === 'struggle') {
        checkHints(where, s.hints, issues);
        const target = own.find((x) => x.id === s.for_segment_id);
        if (target?.kind !== 'predict') issues.push(`${where}.for_segment_id: must name this node's predict segment`);
      }
      if (s.kind === 'predict' && s.response_kind === 'choice' && s.choices.length < 2) issues.push(`${where}.choices: a choice prediction needs at least two choices`);
      if (s.kind === 'practice' && s.exercise_ids.length === 0 && !s.ladder) issues.push(`${where}: a practice segment needs exercises or a ladder`);
      if (s.kind === 'practice' && s.ladder) {
        const stepIds = s.ladder.worked_example.steps.map((x) => x.id);
        for (const d of duplicates(stepIds)) issues.push(`${where}.ladder.worked_example.steps: the id "${d}" is used twice`);
        if (!stepIds.includes(s.ladder.principle_step_id)) issues.push(`${where}.ladder.principle_step_id: "${s.ladder.principle_step_id}" is not one of the steps`);
        if (plan?.ladder_start && s.ladder.start !== plan.ladder_start) issues.push(`${where}.ladder.start: the teaching plan says "${plan.ladder_start}"`);
        if (node.kind !== 'procedure') issues.push(`${where}.ladder: only procedure nodes have a ladder`);
        else if (!templated(node.key) && s.ladder.fallback_instances.length < 3) {
          issues.push(`${where}.ladder.fallback_instances: with no variant template for ${node.key}, give 3 fallback instances (or add a template in variant_templates)`);
        }
      }
      if (s.kind === 'resolve') {
        for (const [label, x] of [[where, s] as const, ...s.alt_explanations.map((a, i) => [`${where}.alt_explanations.${i}`, a] as const)]) {
          checkAssets(label, x.assets, issues);
          if (x.format === 'visual' && !x.assets.some((a) => a.kind === 'mermaid' || a.kind === 'svg' || a.kind === 'notation')) {
            issues.push(`${label}: the visual format needs a mermaid or svg asset (a notation asset also counts)`);
          }
        }
        if (s.widget) checkWidgetAsset(`${where}.widget`, s.widget, { widgets: c.capabilities.widgets, nodeKey: node.key, leaks: hintLeaks }, issues);
        if (s.format === 'interactive' && !s.widget) issues.push(`${where}: the interactive format needs a widget in the segment's "widget" field`);
        s.alt_explanations.forEach((alt, i) => {
          const at = `${where}.alt_explanations.${i}`;
          if (alt.format === 'interactive' && !alt.widget) issues.push(`${at}: the interactive format needs a widget`);
          if (!alt.widget) return;
          if (alt.format !== 'interactive') issues.push(`${at}.format: an alternative with a widget must be interactive`);
          if (alt.widget.prediction_gate != null) issues.push(`${at}.widget.prediction_gate: an alternative has no prediction gate`);
          if (alt.widget.explain_prompt != null) issues.push(`${at}.widget.explain_prompt: an alternative has no explanation task`);
          if (alt.widget.retrieval_prompts?.length) issues.push(`${at}.widget.retrieval_prompts: an alternative must not name graded recall questions`);
          checkWidgetAsset(`${at}.widget`, alt.widget, { widgets: c.capabilities.widgets, nodeKey: node.key, leaks: hintLeaks }, issues);
        });
      }
    }

    const firstResolve = own.find((s): s is SegmentOfKind<'resolve'> => s.kind === 'resolve');
    if (firstResolve && node.kind !== 'procedure') {
      const where = `segments.${firstResolve.id}`;
      if (plan && firstResolve.format !== plan.primary_format) issues.push(`${where}.format: the teaching plan says "${plan.primary_format}"`);
      if (node.kind === 'concept' && !firstResolve.alt_explanations.some((a) => a.format !== firstResolve.format)) {
        issues.push(`${where}.alt_explanations: a concept needs one explanation in a different format`);
      }
      if (node.kind === 'fact' && !firstResolve.memory_hook_md?.trim()) issues.push(`${where}.memory_hook_md: a fact needs a memory hook`);
    }
    if (node.kind === 'procedure' && !node.hasTemplate && !lessonTemplates.has(node.key)) {
      issues.push(`variant_templates: ${node.key} has no variant template yet; add an entry (a template, or null with a reason)`);
    }

    const reviews = out.review_items.filter((r) => r.node_id === node.key);
    if (reviews.length === 0) issues.push(`review_items: ${node.key} needs at least one review item`);
    for (const r of reviews) {
      const where = `review_items.${r.id}`;
      if (r.source === 'variant_template') {
        if (!templated(node.key)) issues.push(`${where}.source: ${node.key} has no variant template; use "prompt"`);
      } else if (r.source === 'exercise') {
        // The exercise is asked again as it stands, so it must be one of this node's own checks from memory.
        const e = r.exercise_id ? exercises.get(r.exercise_id) : undefined;
        if (!r.exercise_id) issues.push(`${where}.exercise_id: an "exercise" review item names the exercise it asks again`);
        else if (!e) issues.push(`${where}.exercise_id: there is no exercise "${r.exercise_id}"`);
        else if (e.node_id !== node.key) issues.push(`${where}.exercise_id: "${e.id}" belongs to ${e.node_id ?? 'no node'}; a review item asks an exercise of its own node (${node.key})`);
        else if (!isSameFormExercise(e)) issues.push(`${where}.exercise_id: "${e.id}" is a ${e.type} item; only a sound-input or picture exercise is asked again this way, or a character written from memory (use "prompt" or "variant_template" for anything typed)`);
        else if (usedIn.get(e.id)?.kind !== 'verify') issues.push(`${where}.exercise_id: "${e.id}" is not one of ${node.key}'s verify items; a review asks a check from memory, never a practice item`);
        if (r.prompt_md?.trim() || r.rubric.length > 0) issues.push(`${where}: an "exercise" review item takes its question and rubric from the exercise it names; set prompt_md to null and rubric to []`);
      } else {
        if (!r.prompt_md?.trim()) issues.push(`${where}.prompt_md: a prompt review item needs its question`);
        checkRubric(where, r.rubric, issues);
      }
      if (r.source !== 'exercise' && r.exercise_id) issues.push(`${where}.exercise_id: only an "exercise" review item names an exercise; set it to null`);
    }
    const sameForm = reviews.filter((r) => r.source === 'exercise');
    if (sameForm.length > 1) issues.push(`review_items: ${node.key} has ${sameForm.length} "exercise" review items; one is enough`);
    // The typed item is what a device without the sensor is asked, and what every third review asks.
    if (sameForm.length > 0 && sameForm.length === reviews.length) issues.push(`review_items: ${node.key} needs a typed review item ("prompt" or "variant_template") beside its "exercise" one`);
    if (templated(node.key) && reviews.length > 0 && !reviews.some((r) => r.source === 'variant_template')) {
      issues.push(`review_items: ${node.key} has a variant template, so one of its review items must use source "variant_template"`);
    }
  }
  for (const r of out.review_items) {
    if (!nodeKeys.includes(r.node_id)) issues.push(`review_items.${r.id}.node_id: "${r.node_id}" is not a node of this lesson`);
  }

  const links = disallowedLinks(out, c.linkAllowlist ?? LINK_ALLOWLIST);
  if (links.length > 0) issues.push(`links: only allowlisted sites may be linked; remove ${links.slice(0, 3).join(', ')} and use search_suggestions instead`);
  if (c.grounding) issues.push(...checkGrounding(out, c.grounding));
  return issues.slice(0, MAX_ISSUES);
}

/** What the reviewer is told code has already checked (prompt 11, `tool_results`). */
export function lessonToolResults(out: LessonOutput, c: LessonCheckContext) {
  const supportedKinds = ANSWER_KINDS.filter((k) => c.capabilities.variant_answer_kinds.includes(k)) as AnswerKind[];
  return {
    schema: 'valid',
    references: 'every segment, exercise and review item resolves to a node of this lesson',
    segment_order: 'every node opens with a prediction and ends with a verify item',
    teaching_plan: 'primary format and ladder start match the plan',
    answer_keys: 'option, blank, ordering and matching keys are complete and consistent',
    hint_leak_scan: 'no practice hint contains a short answer, a blank, a correct option (text or id) or a numeric final answer (string check); hints for orderings, matchings and open answers are not covered',
    protected_items: 'verify items are free recall (or, for a procedure, a worked problem or a code exercise; or a music question graded by code) and carry no hints',
    code_exercises: CODE_CHECKS_SUMMARY,
    erroneous_examples:
      'every erroneous_example has three to eight steps with exactly one marked wrong, sits in its procedure\'s ladder segment (at most one per node), names an entry of the node\'s error_bank, is never a verify or review item, and no hint names the wrong step or states a numeric fix (string check); whether the marked step really is the only wrong one is for the blind solve and for you',
    review_items:
      'every node has a typed review item; an "exercise" review item names one sound-input or picture verify exercise of its own node, carries no question or rubric of its own, and there is at most one per node',
    sound_input: AUDIO_CHECKS_SUMMARY,
    picture_exercises: MEDIA_CHECKS_SUMMARY,
    stroke_order: STROKE_CHECKS_SUMMARY,
    music_keys:
      'every music_theory, notation_read and ear_training key was recomputed by a whitelisted tonal call and agrees with the stated key (written answers by spelling, heard answers by sound); every notation spec can be drawn and played; ear_training choices hold exactly one right answer',
    widgets:
      'every widget is from the catalog; its params pass the schema and its sanity rules (expressions evaluate everywhere, every control changes something, every outcome is reachable); planned widgets have free_recall exercises with no hints; alternative widgets have no gate, explanation task or graded recall; prediction gates where present and every text alternative do not contain a hidden value, step or order (string check)',
    link_allowlist: 'no links outside the allowlist',
    ...(c.grounding
      ? {
          learner_material: `every explanation names where it comes from; every name in a "sources" list is the source_id of a passage the lesson writer was given, or "model_knowledge"; a source_note_md sits only on an explanation that names a passage; no text in the lesson copies more than ${MAX_QUOTE_WORDS} words in a row from a passage. Whether an explanation agrees with the passage it names is for you`,
        }
      : {}),
    variant_templates: out.variant_templates
      .filter((t) => t.template)
      .map((t) => {
        const check = checkTemplate(t.template!, { supportedKinds });
        const first = check.samples[0];
        // For a template that names steps: the key code computed for each step of the example, so the reviewer can see the steps are the method's.
        const steps = first && 'steps' in first && first.steps ? { steps: first.steps.map((s) => ({ label: s.label, value: s.value })) } : {};
        return { node_id: t.node_id, samples_drawn: check.samples.length, all_valid: check.ok, example: first ? { stem: first.stem, answer: first.answer.value, ...steps } : null };
      }),
    not_checked_by_code: ['facts and language', 'chunk size', 'whether hints for open answers leak', 'rubric fairness', 'difficulty'],
  };
}
