// A review question the learner asked the tutor to bring back (the `add_review_item` tool; spec/09
// §9.10). Nothing unverified is ever scheduled (spec/04 §4.7), so the question goes the way every
// generated graded thing goes: code checks it, it is stored as a content version, an independent
// reviewer reads it, and only a pass gives it a review card.
//
// The card is filed under a key of its own (`added:<id>`), never under the concept's key. The
// concept keeps its one card and its mastery is worked out from its own receipts alone, so no tool
// call can move either (spec/12 §12.4).
import { and, attempts, contentVersions, desc, eq, inArray, nodes, reviewCards, stamp, tutorReviewItems, type RubricCriterionJson, type Tx, type VerificationJson } from '@pace/db';
import { disallowedLinks } from '../content/links';
import { verifyOutput, type VerifyOutput } from '../content/verify';
import { checkRubric } from '../lessons/checks';
import { scheduleParams } from '../scheduling/fitStore';
import { DEFAULT_RETENTION, firstSchedule, SCHEDULER_ID } from '../scheduling/fsrs';
import { getSkill, learnerContext } from '../skills/context';
import type { AiTask, DbLike } from '../tasks/types';
import { plainText } from '../widgets/view';
import { textLeaks } from './leakFilter';
import { ADDED_ITEMS_PER_SKILL, type ToolArgs } from './tools';

/** The id of the one question inside an added item's content version. */
export const ADDED_ITEM_ID = 'added1';
/** The key an added question's card, answers and receipts are filed under. No concept key can contain a colon. */
export const addedCardKey = (itemId: string): string => `added:${itemId}`;
export const isAddedCardKey = (nodeKey: string): boolean => nodeKey.startsWith('added:');

type ItemRow = typeof tutorReviewItems.$inferSelect;
type VersionRow = typeof contentVersions.$inferSelect;

/** An added question as a content version holds it: the shape a review card reads (`review_items`), and nothing else. */
export interface AddedItemBody {
  review_items: { id: string; node_id: string; source: 'prompt'; prompt_md: string; rubric: RubricCriterionJson[] }[];
  exercises: never[];
  segments: never[];
  variant_templates: never[];
}

const rubricOf = (args: ToolArgs<'add_review_item'>): RubricCriterionJson[] => args.rubric.map((r) => ({ id: r.id, criterion: r.criterion, points: r.points, core: r.core }));

/** Code's own checks on a question the tutor proposes. An empty list means it may go on to the reviewer. */
export function checkAddedItem(args: ToolArgs<'add_review_item'>, existing: readonly { promptMd: string; status: string }[]): string[] {
  const issues: string[] = [];
  checkRubric('add_review_item', args.rubric, issues);
  if (!/[?]\s*$|\b(?:explain|describe|say|state|name|list|give|recall|define|write|what|why|how|when|which|who|where)\b/i.test(args.prompt_md)) {
    issues.push('add_review_item.prompt_md: must ask the learner something to recall, as a question or an instruction');
  }
  // The rubric is the key. A question that carries its own criterion hands the answer over.
  const prompt = plainText(args.prompt_md);
  for (const r of args.rubric) {
    const criterion = plainText(r.criterion);
    // Stated outright, or said in most of the same words (the measure the tutor's reply filter uses for a withheld explanation).
    if ((criterion.length >= 12 && prompt.includes(criterion)) || textLeaks(args.prompt_md, { keys: [], optionIds: [], visible: [], ideas: [r.criterion] })) issues.push(`add_review_item.rubric.${r.id}: the question itself states this criterion, so it gives its own answer away`);
  }
  const links = disallowedLinks({ prompt_md: args.prompt_md, rubric: args.rubric });
  if (links.length > 0) issues.push(`add_review_item: only allowlisted sites may be linked; remove ${links.slice(0, 3).join(', ')}`);
  const live = existing.filter((x) => x.status === 'checking' || x.status === 'scheduled');
  if (live.some((x) => plainText(x.promptMd) === prompt)) issues.push('add_review_item.prompt_md: this question has already been added');
  if (live.length >= ADDED_ITEMS_PER_SKILL) issues.push(`add_review_item: this skill already has ${ADDED_ITEMS_PER_SKILL} added questions; one must be removed first`);
  return issues;
}

/**
 * Stores a proposed question: the learner's record of it (`checking`) and its content version
 * (`checked`, waiting for the reviewer). No card yet. Returns the item's id.
 */
export function storeAddedItem(
  tx: Tx,
  place: { profileId: string; skillId: string; nodeKey: string; lessonId: string },
  args: ToolArgs<'add_review_item'>,
  now: number,
  newId: () => string,
): string {
  const id = newId();
  const rubric = rubricOf(args);
  tx.insert(tutorReviewItems).values({ id, createdAt: now, updatedAt: now, ...place, promptMd: args.prompt_md, rubric, status: 'checking', reason: null, cardId: null }).run();
  const body: AddedItemBody = { review_items: [{ id: ADDED_ITEM_ID, node_id: place.nodeKey, source: 'prompt', prompt_md: args.prompt_md, rubric }], exercises: [], segments: [], variant_templates: [] };
  tx.insert(contentVersions)
    .values({
      ...stamp(now),
      skillId: place.skillId,
      kind: 'review_item',
      ownerId: id,
      version: 1,
      status: 'checked',
      body,
      checks: { passed_at: now },
      verification: { run: 1, generation: 0, patchedFrom: null, solve: null, review: null, rejected: null },
    })
    .run();
  return id;
}

/** The content version of an added question. It has exactly one. */
export function addedItemVersion(db: DbLike, itemId: string): VersionRow | undefined {
  return db.select().from(contentVersions).where(and(eq(contentVersions.ownerId, itemId), eq(contentVersions.kind, 'review_item'))).orderBy(desc(contentVersions.version)).get();
}

export interface AddedItemReviewInput {
  content_kind: 'review_item';
  mode: 'review';
  content: { review_items: AddedItemBody['review_items'] };
  node: { id: string; title: string; claim: string };
  solve_results: never[];
  key_comparison: never[];
  tool_results: { schema: string; rubric: string; not_checked_by_code: string[] };
  learner: { age_range: string };
  grounding: null;
  patched_version: false;
}

/**
 * The independent review of one added question (prompt 11, review mode). It has no key to solve
 * blind, so the review is the verification: can it be answered from the idea, is what the rubric
 * asks for true, and does the question keep its own answer to itself. `ctx.ref` is the content version.
 *
 * Only a pass schedules it. A reviewer who wants changes has not passed it, and nobody rewrites a
 * question the learner asked for behind their back: it is turned down with the reason, and the
 * learner can ask again.
 */
export const addedItemReviewTask: AiTask<AddedItemReviewInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'standard',
  schemaVersion: 1,
  getRevision: (db, ctx) => (db.select({ status: contentVersions.status }).from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get()?.status === 'checked' ? 0 : -1),
  buildInput(db, ctx) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    if (!version) throw new Error('That question no longer exists.');
    const body = version.body as AddedItemBody;
    const skill = getSkill(db, version.skillId);
    const node = db.select().from(nodes).where(and(eq(nodes.skillId, version.skillId), eq(nodes.nodeKey, body.review_items[0]?.node_id ?? ''))).get();
    return {
      content_kind: 'review_item',
      mode: 'review',
      content: { review_items: body.review_items },
      node: { id: node?.nodeKey ?? '', title: node?.title ?? '', claim: node?.claim ?? '' },
      solve_results: [],
      key_comparison: [],
      tool_results: {
        schema: 'valid',
        rubric: 'exactly one core criterion; the question does not state a criterion',
        not_checked_by_code: ['whether the question can be answered from the idea', 'whether what the rubric asks for is true', 'whether the rubric asks only for what the question asks'],
      },
      learner: { age_range: learnerContext(db, skill.profileId).age_range },
      grounding: null,
      patched_version: false,
    };
  },
  outputSchema: verifyOutput,
  postValidate(_db, _ctx, out) {
    const issues: string[] = [];
    if (out.mode !== 'review') issues.push('mode: expected "review"');
    if (!out.verdict) return [...issues, 'verdict: a review needs pass, fix or regenerate'];
    const blocking = out.issues.filter((i) => i.severity !== 'minor');
    if (out.verdict === 'pass' && blocking.length > 0) issues.push('verdict: "pass" means no critical or major issues; use "fix" or "regenerate"');
    if (out.verdict === 'regenerate' && !out.regenerate_reason?.trim()) issues.push('regenerate_reason: say why');
    return issues;
  },
  onResult(tx, ctx, out, meta) {
    const version = tx.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    const item = version ? tx.select().from(tutorReviewItems).where(eq(tutorReviewItems.id, version.ownerId)).get() : undefined;
    // Removed while it was being checked: nothing to schedule.
    if (!version || !item || item.status !== 'checking') return;
    const review: VerificationJson['review'] = { verdict: out.verdict!, issues: out.issues, patches: out.patches, regenerate_reason: out.regenerate_reason, checked_summary: out.checked_summary };
    if (out.verdict !== 'pass') {
      const why = out.verdict === 'regenerate' ? out.regenerate_reason : (out.issues.find((i) => i.severity !== 'minor') ?? out.issues[0])?.explanation;
      const reason = (why?.trim() || 'The reviewer did not accept this question as it was written.').slice(0, 600);
      tx.update(contentVersions).set({ status: 'rejected', verification: { ...version.verification, review, rejected: reason }, updatedAt: meta.now }).where(eq(contentVersions.id, version.id)).run();
      tx.update(tutorReviewItems).set({ status: 'rejected', reason, updatedAt: meta.now }).where(eq(tutorReviewItems.id, item.id)).run();
      return;
    }
    tx.update(contentVersions).set({ status: 'published', verification: { ...version.verification, review, rejected: null }, updatedAt: meta.now }).where(eq(contentVersions.id, version.id)).run();
    // Nothing has been recalled yet: the learner was only just told. So it starts where a missed first answer would, and comes back soon.
    // Booked with the learner's own timing where they have applied a fit, like every other card.
    const scheduled = firstSchedule(meta.now, 'again', DEFAULT_RETENTION, scheduleParams(tx, item.profileId));
    const card = stamp(meta.now);
    tx.insert(reviewCards)
      .values({ ...card, profileId: item.profileId, skillId: item.skillId, nodeKey: addedCardKey(item.id), contentVersionId: version.id, reviewItemId: ADDED_ITEM_ID, source: 'prompt', fsrs: scheduled.card, dueAt: scheduled.dueAt, scheduler: SCHEDULER_ID })
      .run();
    tx.update(tutorReviewItems).set({ status: 'scheduled', reason: null, cardId: card.id, updatedAt: meta.now }).where(eq(tutorReviewItems.id, item.id)).run();
  },
};

/**
 * Takes an added question away. Its card goes, so it is never asked again. If it was never
 * answered, the question itself is deleted; if it was, the answers given to it still refer to it,
 * so it is kept, marked `removed` and no longer listed.
 */
export function removeAddedItem(tx: Tx, item: ItemRow, now: number): void {
  tx.delete(reviewCards).where(and(eq(reviewCards.skillId, item.skillId), eq(reviewCards.nodeKey, addedCardKey(item.id)))).run();
  const versions = tx.select({ id: contentVersions.id }).from(contentVersions).where(and(eq(contentVersions.ownerId, item.id), eq(contentVersions.kind, 'review_item'))).all().map((v) => v.id);
  const answered = versions.length > 0 && !!tx.select({ id: attempts.id }).from(attempts).where(inArray(attempts.contentVersionId, versions)).get();
  if (answered) {
    tx.update(tutorReviewItems).set({ status: 'removed', cardId: null, updatedAt: now }).where(eq(tutorReviewItems.id, item.id)).run();
    if (versions.length > 0) tx.update(contentVersions).set({ status: 'superseded', updatedAt: now }).where(inArray(contentVersions.id, versions)).run();
    return;
  }
  if (versions.length > 0) tx.delete(contentVersions).where(inArray(contentVersions.id, versions)).run();
  tx.delete(tutorReviewItems).where(eq(tutorReviewItems.id, item.id)).run();
}
