// Transfer questions (spec/09 §9.7): a node's `transfer_probe`, asked only once the memory is
// well settled, as a measure of its own. It never moves the schedule and never counts for mastery.
import { and, contentVersions, desc, eq, nodes, stamp, type RubricCriterionJson, type Tx, type VerificationJson, type VerifierPatchJson } from '@pace/db';
import { AUDIO_CHECKS_SUMMARY } from '../audio/exercise';
import { exerciseSchema, type Exercise } from '../content/exercise';
import { disallowedLinks } from '../content/links';
import { verifyOutput, type VerifyOutput } from '../content/verify';
import { examItemSchema, isPerformanceItem, type ExamItem } from '../exams/performance';
import { STROKE_ELSEWHERE_SUMMARY } from '../handwriting/checks';
import { isStrokeExercise } from '../handwriting/schema';
import { checkRubric } from '../lessons/checks';
import { MEDIA_CHECKS_SUMMARY } from '../media/checks';
import { DAY_MS } from '../scheduling/fsrs';
import { getSkill, learnerContext } from '../skills/context';
import type { AiTask, DbLike } from '../tasks/types';
import { checkTransferForm, readTransferForm, TRANSFER_FORM_ID, TRANSFER_FORM_SUMMARY, transferFormExercise } from './form';

/** The memory must have been stable for longer than this many days (the scheduler's own estimate). */
export const TRANSFER_MIN_STABILITY_DAYS = 21;
/** With at least this many reviews fully recalled. */
export const TRANSFER_MIN_RECALLS = 3;
/** And a node is asked at most once in this many days. */
export const TRANSFER_EVERY_DAYS = 30;

export const TRANSFER_ITEM_ID = 't1';
/** What the learner is told after a miss: the spec's own framing. */
export const TRANSFER_MISS_LINE = 'You remember it; it just doesn’t fire in a new setting yet.';

export interface TransferCandidate {
  /** The node has a transfer question written in the course map. */
  hasProbe: boolean;
  retired: boolean;
  /** The review card's stability in days, or null when the node has no card. */
  stabilityDays: number | null;
  suspended: boolean;
  /** Reviews (first attempts) that were fully recalled. */
  recalledReviews: number;
  /** When a transfer question on this node was last answered, or null. */
  lastTransferAt: number | null;
  /** When the learner last said "not now" to this node's question, or null. */
  lastSkippedAt?: number | null;
}

/**
 * Why a transfer question may not be asked now, or null when it may. A skip counts as being asked:
 * "at most once every 30 days per node" (spec/09 §9.7) is about how often the question is put in
 * front of the learner, so a "not now" rests the node for the same 30 days as an answer does.
 */
export function transferBlocked(c: TransferCandidate, now: number): 'no_question' | 'retired' | 'no_card' | 'not_stable' | 'too_few_recalls' | 'asked_recently' | 'skipped_recently' | null {
  if (!c.hasProbe) return 'no_question';
  if (c.retired) return 'retired';
  if (c.stabilityDays === null || c.suspended) return 'no_card';
  if (!(c.stabilityDays > TRANSFER_MIN_STABILITY_DAYS)) return 'not_stable';
  if (c.recalledReviews < TRANSFER_MIN_RECALLS) return 'too_few_recalls';
  if (c.lastTransferAt !== null && now - c.lastTransferAt < TRANSFER_EVERY_DAYS * DAY_MS) return 'asked_recently';
  if (c.lastSkippedAt != null && now - c.lastSkippedAt < TRANSFER_EVERY_DAYS * DAY_MS) return 'skipped_recently';
  return null;
}

/**
 * What a transfer content version holds. The first exercise is always the written question (`t1`).
 * A node taught by sound, by picture or by writing a character may have a second: the same question in that form (`tf1`).
 */
export interface TransferBody {
  exercises: ExamItem[];
  review_items: never[];
}

/** The written question of a transfer item, and its sound or picture form when it has one. */
export function transferItems(body: TransferBody | undefined): { written: ExamItem | undefined; form: ExamItem | undefined } {
  const written = body?.exercises.find((e) => e.id === TRANSFER_ITEM_ID);
  const form = body?.exercises.find((e) => e.id === TRANSFER_FORM_ID);
  return { written, form: form && isPerformanceItem(form) ? form : undefined };
}

/**
 * The transfer question as an item, built by code from the course map: the node's own question in
 * a new setting, judged by the node's own rubric (the core criterion worth two points, the rest one).
 */
export function transferExercise(node: { nodeKey: string; claim: string; transferProbe: string; rubric: RubricCriterionJson[] }): Exercise {
  return {
    id: TRANSFER_ITEM_ID,
    node_id: node.nodeKey,
    type: 'free_response',
    difficulty: 7,
    prompt_md: node.transferProbe,
    assets: [],
    answer: { model_answer_md: `A full answer uses this idea in the new setting: ${node.claim}`.slice(0, 6000) },
    accept: [],
    rubric: node.rubric.map((r) => ({ id: r.id, criterion: r.criterion, points: r.core ? 2 : 1, core: r.core })),
    hints: [],
    explanation_md: '',
    distractor_feedback: [],
    misconception_tags: [],
    solicit_explanation: false,
    sources: [],
    est_minutes: 2,
  };
}

/** Code's checks on a transfer item, before and after a reviewer's correction. */
export function checkTransferBody(body: TransferBody, nodeKey: string): string[] {
  const issues: string[] = [];
  const e = body.exercises[0];
  const form = body.exercises[1];
  if (!e || body.exercises.length > 2) return ['exercises: a transfer item is one written question, with at most one sound or picture form of it'];
  if (e.id !== TRANSFER_ITEM_ID || e.node_id !== nodeKey) issues.push('exercises.t1: the id and the node may not change');
  if (form) {
    // The same question in the form the idea is taught in: held to the lesson's checks for that type.
    if (form.id !== TRANSFER_FORM_ID || form.node_id !== nodeKey) issues.push(`exercises.${TRANSFER_FORM_ID}: the id and the node may not change`);
    if (form.hints.length > 0) issues.push(`exercises.${TRANSFER_FORM_ID}.hints: a transfer question has no hints`);
    checkTransferForm(`exercises.${TRANSFER_FORM_ID}`, form, e, issues);
  }
  if (e.type !== 'free_response') issues.push('exercises.t1.type: must stay free_response');
  if (e.hints.length > 0) issues.push('exercises.t1.hints: a transfer question has no hints');
  if (!e.prompt_md.trim()) issues.push('exercises.t1.prompt_md: the question is missing');
  checkRubric('exercises.t1', e.rubric, issues);
  const links = disallowedLinks(body);
  if (links.length > 0) issues.push(`links: only allowlisted sites may be linked; remove ${links.slice(0, 3).join(', ')}`);
  return issues;
}

type VersionRow = typeof contentVersions.$inferSelect;

/** The newest transfer item of a node, whatever its state. A node has one; it is stored under the node's own ID. */
export function transferVersion(db: DbLike, nodeId: string): VersionRow | undefined {
  return db.select().from(contentVersions).where(and(eq(contentVersions.ownerId, nodeId), eq(contentVersions.kind, 'transfer'))).orderBy(desc(contentVersions.version)).get();
}

/** Stores a node's transfer item as a checked content version, ready for its independent review. */
export function storeTransferItem(
  tx: Tx,
  node: { id: string; skillId: string; nodeKey: string; claim: string; transferProbe: string; rubric: RubricCriterionJson[]; transferItem?: unknown },
  now: number,
  newId: () => string,
): string {
  const written = transferExercise(node);
  const form = readTransferForm(node.transferItem);
  let body: TransferBody = { exercises: form ? [written, transferFormExercise(node, form)] : [written], review_items: [] };
  let problems = checkTransferBody(body, node.nodeKey);
  // A sound or picture form that code can't accept is left out; the written question is not lost with it.
  if (form && problems.length > 0) {
    body = { exercises: [written], review_items: [] };
    problems = checkTransferBody(body, node.nodeKey);
  }
  const id = newId();
  tx.insert(contentVersions)
    .values({
      id,
      createdAt: now,
      updatedAt: now,
      skillId: node.skillId,
      kind: 'transfer',
      ownerId: node.id,
      version: 1,
      // A question code can't accept (no core criterion, say) is never asked.
      status: problems.length > 0 ? 'rejected' : 'checked',
      body,
      checks: problems.length > 0 ? { problems } : { passed_at: now },
      verification: { run: 1, generation: 0, patchedFrom: null, solve: null, review: null, rejected: problems[0] ?? null },
    })
    .run();
  return id;
}

/** The fields a reviewer may replace: the written question's wording, rubric and answer; the form's wording, answer and what it is drawn on, or the characters it asks for (which code then looks up again). */
const WRITTEN_FIELDS = ['prompt_md', 'rubric', 'answer'];
const FORM_FIELDS = ['prompt_md', 'answer', 'accept', 'explanation_md', 'canvas', 'deliverable', 'reference', 'characters'];

function applyTransferPatches(body: TransferBody, patches: VerifierPatchJson[]): { body: TransferBody | null; problems: string[] } {
  const draft = structuredClone(body.exercises[0]) as Exercise & Record<string, unknown>;
  const formDraft = body.exercises[1] ? (structuredClone(body.exercises[1]) as ExamItem & Record<string, unknown>) : null;
  const problems: string[] = [];
  for (const [i, p] of patches.entries()) {
    const onWritten = p.target === 'exercise' && p.id === TRANSFER_ITEM_ID && WRITTEN_FIELDS.includes(p.field);
    const onForm = p.target === 'exercise' && p.id === TRANSFER_FORM_ID && !!formDraft && FORM_FIELDS.includes(p.field) && Object.hasOwn(formDraft, p.field);
    if (!onWritten && !onForm) {
      problems.push(`patches.${i}: only prompt_md, rubric or answer of exercise "${TRANSFER_ITEM_ID}" can be replaced${formDraft ? `, or ${FORM_FIELDS.filter((f) => Object.hasOwn(formDraft, f)).join(', ')} of exercise "${TRANSFER_FORM_ID}"` : ''}`);
      continue;
    }
    try {
      (onForm ? formDraft! : draft)[p.field] = JSON.parse(p.value_json);
    } catch {
      problems.push(`patches.${i}.value_json: not valid JSON`);
    }
  }
  if (problems.length > 0) return { body: null, problems };
  const parsed = exerciseSchema.safeParse(draft);
  if (!parsed.success) return { body: null, problems: parsed.error.issues.slice(0, 6).map((x) => `after patches, ${x.path.join('.')}: ${x.message}`) };
  if (!formDraft) return { body: { exercises: [parsed.data], review_items: [] }, problems: [] };
  const form = examItemSchema.safeParse(formDraft);
  if (!form.success) return { body: null, problems: form.error.issues.slice(0, 6).map((x) => `after patches, ${TRANSFER_FORM_ID}.${x.path.join('.')}: ${x.message}`) };
  return { body: { exercises: [parsed.data, form.data], review_items: [] }, problems: [] };
}

export interface TransferReviewInput {
  content_kind: 'transfer_item';
  mode: 'review';
  content: { exercises: ExamItem[] };
  node: { id: string; claim: string };
  solve_results: never[];
  key_comparison: never[];
  /** The last three lines are there only when the question also has a sound or a picture form. */
  tool_results: { schema: string; rubric: string; not_checked_by_code: string[]; form?: string; sound_input?: string; picture_exercises?: string };
  learner: { age_range: string };
  grounding: null;
  patched_version: boolean;
}

/**
 * The independent review of one transfer item (prompt 11, review mode). The question has no key to
 * solve blind, so the review is the verification: is it answerable, is it a new setting for the
 * claim, and does the rubric ask only for what the question asks. `ctx.ref` is the content version.
 */
export const transferReviewTask: AiTask<TransferReviewInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => (db.select({ status: contentVersions.status }).from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get()?.status === 'checked' ? 0 : -1),
  buildInput(db, ctx) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    if (!version) throw new Error('That transfer question no longer exists.');
    const body = version.body as TransferBody;
    const skill = getSkill(db, version.skillId);
    return {
      content_kind: 'transfer_item',
      mode: 'review',
      content: { exercises: body.exercises },
      node: { id: body.exercises[0]?.node_id ?? '', claim: db.select({ claim: nodes.claim }).from(nodes).where(eq(nodes.id, version.ownerId)).get()?.claim ?? '' },
      solve_results: [],
      key_comparison: [],
      tool_results: {
        schema: 'valid',
        rubric: 'exactly one core criterion; no hints',
        not_checked_by_code: ['whether the question can be answered from the idea', 'whether the rubric asks only for what the question asks'],
        ...(body.exercises[1] ? { form: TRANSFER_FORM_SUMMARY, sound_input: AUDIO_CHECKS_SUMMARY, picture_exercises: MEDIA_CHECKS_SUMMARY } : {}),
        // Only for a question asked as a character to write.
        ...(body.exercises[1] && isStrokeExercise(body.exercises[1]) ? { stroke_order: STROKE_ELSEWHERE_SUMMARY } : {}),
      },
      learner: { age_range: learnerContext(db, skill.profileId).age_range },
      grounding: null,
      patched_version: !!version.verification.patchedFrom,
    };
  },
  outputSchema: verifyOutput,
  postValidate(db, ctx, out) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    if (!version) return [];
    const issues: string[] = [];
    if (out.mode !== 'review') issues.push('mode: expected "review"');
    if (!out.verdict) return [...issues, 'verdict: a review needs pass, fix or regenerate'];
    const blocking = out.issues.filter((i) => i.severity !== 'minor');
    if (out.verdict === 'pass' && blocking.length > 0) issues.push('verdict: "pass" means no critical or major issues; use "fix" with patches, or "regenerate"');
    if (out.verdict === 'regenerate' && !out.regenerate_reason?.trim()) issues.push('regenerate_reason: say why');
    if (out.verdict === 'fix') {
      if (out.patches.length === 0) issues.push('patches: a "fix" verdict needs patches');
      const body = version.body as TransferBody;
      const patched = applyTransferPatches(body, out.patches);
      issues.push(...patched.problems);
      if (patched.body) issues.push(...checkTransferBody(patched.body, body.exercises[0]?.node_id ?? '').map((x) => `after patches, ${x}`));
    }
    return issues;
  },
  onResult(tx, ctx, out, meta) {
    const version = tx.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    if (!version) return;
    const review: VerificationJson['review'] = { verdict: out.verdict!, issues: out.issues, patches: out.patches, regenerate_reason: out.regenerate_reason, checked_summary: out.checked_summary };
    const set = (status: VersionRow['status'], rejected: string | null) =>
      tx.update(contentVersions).set({ status, verification: { ...version.verification, review, rejected }, updatedAt: meta.now }).where(eq(contentVersions.id, version.id)).run();
    if (out.verdict === 'pass') return void set('published', null);
    const body = version.body as TransferBody;
    // The question comes from the course map and can't be written again here, so anything but a
    // pass or a correction means it is simply never asked. One thing can still be done: when the
    // version that failed had a sound or picture form, the written question is put forward by itself
    // for a review of its own, so a faulty form does not cost the learner the question.
    const turnedDown = (reason: string): void => {
      set('rejected', reason);
      if (!body.exercises[1] || !body.exercises[0]) return;
      const written: TransferBody = { exercises: [body.exercises[0]], review_items: [] };
      if (checkTransferBody(written, written.exercises[0]!.node_id ?? '').length > 0) return;
      tx.insert(contentVersions)
        .values({
          ...stamp(meta.now),
          skillId: version.skillId,
          kind: 'transfer',
          ownerId: version.ownerId,
          version: version.version + 1,
          status: 'checked',
          body: written,
          checks: { passed_at: meta.now },
          verification: { run: version.verification.run, generation: version.verification.generation + 1, patchedFrom: null, solve: null, review: null, rejected: null },
        })
        .run();
    };
    if (out.verdict === 'regenerate') return void turnedDown(out.regenerate_reason ?? 'The reviewer rejected this question.');
    if (version.verification.patchedFrom) return void turnedDown('The corrected question did not pass its second review.');
    const patched = applyTransferPatches(body, out.patches);
    if (!patched.body) return void set('rejected', `The reviewer's corrections could not be applied: ${patched.problems[0] ?? 'unknown problem'}`);
    set('superseded', null);
    // The corrected question gets one more review before anyone sees it (DECISIONS §2.13).
    tx.insert(contentVersions)
      .values({
        ...stamp(meta.now),
        skillId: version.skillId,
        kind: 'transfer',
        ownerId: version.ownerId,
        version: version.version + 1,
        status: 'checked',
        body: patched.body,
        checks: { passed_at: meta.now, patched_from: version.id },
        verification: { run: version.verification.run, generation: version.verification.generation, patchedFrom: version.id, solve: null, review: null, rejected: null },
      })
      .run();
  },
};
