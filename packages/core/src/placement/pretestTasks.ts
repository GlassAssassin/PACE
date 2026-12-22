// The AI tasks behind a unit's quick check (spec/09 §9.4, stage B). The questions are written by
// `placement.items` with node targets (prompt 06), answered blind by a second call so that a wrong
// key is caught (prompt 11, solve mode), and then read by an independent reviewer together with the
// review question each concept would get (prompt 11, review mode). Only what passes all three is
// ever asked. A question that fails is dropped, and its concept is then simply taught as planned.
//
// A right answer here leaves a concept without a lesson, which is why these questions get the full
// review that the walk's questions (stage A) do not: those only set a starting point.
import { and, contentVersions, eq, inArray, levels, nodes, unitChecks, units, type CourseOutlineJson, type Tx, type VerificationJson } from '@pace/db';
import { currentCapabilities } from '../catalog';
import { checkSolveOutput, verifyOutput, type KeyComparison, type SolveItem, type VerifyOutput } from '../content/verify';
import { latestMap } from '../course/tasks';
import type { ReviewItem } from '../lessons/schema';
import { getSkill, learnerContext, skillRevision, type LearnerContext } from '../skills/context';
import type { AiTask, DbLike } from '../tasks/types';
import { checkPlacementItems, PLACEMENT_TYPES, placementItemsOutput, type PlacementItem, type PlacementItemsOutput } from './items';
import { isAssumedId } from './gaps';
import { getUnitCheck, pretestReviewItem, pretestVersion, type PretestBody, type UnitCheckRow } from './pretestStore';
import { NO_OFFER } from './sound';
import { comparePlacementKeys, mismatchedItems, solveItems, type TargetInput } from './tasks';

type NodeRow = typeof nodes.$inferSelect;

/** A late result is dropped once the check has moved on, or its skill has changed or gone. */
const revisionWhilePreparing = (db: DbLike, checkId: string): number => {
  const check = db.select().from(unitChecks).where(eq(unitChecks.id, checkId)).get();
  return check && check.status === 'preparing' ? skillRevision(db, check.skillId) : -1;
};

/** The concepts a check asks about, as rows, in the order they are asked. One that has gone since (retired, or its level mapped again) is left out. */
function targetNodes(db: DbLike, check: UnitCheckRow): NodeRow[] {
  const rows = check.targets.length ? db.select().from(nodes).where(and(eq(nodes.skillId, check.skillId), inArray(nodes.nodeKey, check.targets))).all() : [];
  return check.targets.map((key) => rows.find((n) => n.nodeKey === key && n.state !== 'retired')).filter((n): n is NodeRow => n !== undefined);
}

/**
 * The statements about earlier levels that a check asks about, as targets for the question writer.
 * Each is described as stage A describes a cell of the outline (the earlier level's can-do statements
 * and its units for that strand), with the statement itself added: the question is about the statement.
 */
function assumedTargets(db: DbLike, check: UnitCheckRow): TargetInput[] {
  const assumed = (check.assumed ?? []).filter((a) => check.targets.includes(a.id));
  if (assumed.length === 0) return [];
  const map = latestMap(db, check.skillId, ['approved']);
  const strandLabel = new Map((map?.outline.strands ?? []).map((s) => [s.id, s.label]));
  return assumed.map((a) => {
    const level = map?.outline.levels.find((l) => l.id === a.belowLevelKey);
    return {
      target_id: a.id,
      kind: 'assumed',
      level_id: a.belowLevelKey,
      strand: a.strand,
      title: `${strandLabel.get(a.strand) ?? a.strand} at ${level?.name ?? a.belowLevelKey}`,
      can_do: level?.can_do ?? [],
      unit_titles: (level?.units ?? []).filter((u) => u.strands.includes(a.strand)).map((u) => u.title),
      node_kind: null,
      claim: null,
      probe: null,
      rubric: null,
      statement: a.statement,
    };
  });
}

/** Every target of a check, in the order its questions are asked. */
function checkTargets(db: DbLike, check: UnitCheckRow, levelKeys: ReadonlyMap<string, string>): TargetInput[] {
  const below = new Map(assumedTargets(db, check).map((t) => [t.target_id, t]));
  const own = new Map(
    targetNodes(db, check).map((n): [string, TargetInput] => [
      n.nodeKey,
      { target_id: n.nodeKey, kind: 'node', level_id: levelKeys.get(n.levelId) ?? '', strand: n.strand, title: n.title, can_do: [], unit_titles: [], node_kind: n.kind, claim: n.claim, probe: n.probe, rubric: n.rubric },
    ]),
  );
  return check.targets.map((id) => below.get(id) ?? own.get(id)).filter((t): t is TargetInput => t !== undefined);
}

/** A question on a statement about an earlier level names no concept, like a question on a cell of the outline. */
const targetKind = (targetId: string): 'cell' | 'node' => (isAssumedId(targetId) ? 'cell' : 'node');

export interface PretestItemsInput {
  skill: { title: string; domain: string | null; framework: CourseOutlineJson['framework'] | null; strands: CourseOutlineJson['strands'] };
  targets: TargetInput[];
  items_per_target: 1;
  exercise_catalog: { exercise_types: readonly string[]; expression_language: unknown };
  /** Always null: a unit's check is asked in writing only. */
  doing_catalog: null;
  learner: LearnerContext;
  grounding: null;
}

/**
 * Writes one question for each concept the check asks about. `ctx.ref` is the check. The job that
 * calls it stores the result (`storePretestItems`), so this task stores nothing itself.
 */
export const pretestItemsTask: AiTask<PretestItemsInput, PlacementItemsOutput> = {
  id: 'placement.items',
  promptFile: '06_placement_items.md',
  tier: 'standard',
  schemaVersion: 1,
  getRevision: (db, ctx) => revisionWhilePreparing(db, ctx.ref.id),
  buildInput(db, ctx) {
    const check = getUnitCheck(db, ctx.ref.id);
    const skill = getSkill(db, check.skillId);
    const map = latestMap(db, skill.id, ['approved']);
    const levelKeys = new Map(db.select({ id: levels.id, key: levels.levelKey }).from(levels).where(eq(levels.skillId, skill.id)).all().map((l) => [l.id, l.key]));
    return {
      skill: { title: skill.title, domain: skill.domain, framework: map?.framework ?? null, strands: map?.outline.strands ?? [] },
      targets: checkTargets(db, check, levelKeys),
      items_per_target: 1,
      exercise_catalog: { exercise_types: PLACEMENT_TYPES, expression_language: currentCapabilities().expression_language },
      doing_catalog: null,
      learner: learnerContext(db, check.profileId),
      grounding: null,
    };
  },
  outputSchema: placementItemsOutput,
  postValidate(db, ctx, out) {
    const check = db.select().from(unitChecks).where(eq(unitChecks.id, ctx.ref.id)).get();
    return check ? checkPlacementItems(out, checkTargets(db, check, new Map()).map((t) => t.target_id), NO_OFFER, targetKind) : [];
  },
  onResult: () => {},
};

/**
 * Stores a check's questions as a content version, ready for the blind solve. Beside each question
 * goes the review question its concept's card would ask if the learner answers correctly, so that
 * the reviewer reads both before either is used.
 */
export function storePretestItems(tx: Tx, check: UnitCheckRow, items: PlacementItem[], now: number, newId: () => string): string {
  const id = newId();
  const asked = new Set(items.map((i) => i.target_id));
  const body: PretestBody = {
    // Typed questions only, whatever the model sent.
    items: items.map((i) => ({ ...i, doing: null })),
    review_items: targetNodes(tx, check).filter((n) => asked.has(n.nodeKey)).map(pretestReviewItem),
    exercises: [],
    segments: [],
    variant_templates: [],
  };
  tx.insert(contentVersions)
    .values({
      id,
      createdAt: now,
      updatedAt: now,
      skillId: check.skillId,
      kind: 'pretest',
      ownerId: check.id,
      version: 1 + tx.select({ v: contentVersions.version }).from(contentVersions).where(eq(contentVersions.ownerId, check.id)).all().length,
      status: 'checked',
      body,
      checks: { targets: items.map((i) => i.target_id) },
      verification: { run: 1, generation: 0, patchedFrom: null, solve: null, review: null, rejected: null },
    })
    .run();
  return id;
}

/** The version's revision while it still waits for a verdict; anything else makes a late result stale. */
const versionRevision = (db: DbLike, versionId: string): number => {
  const version = db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get();
  return version && version.kind === 'pretest' && version.status === 'checked' ? skillRevision(db, version.skillId) : -1;
};

const bodyOf = (version: { body: unknown }): PretestBody => version.body as PretestBody;

/** Takes questions out of a check's content, together with the review questions of their concepts. */
function without(body: PretestBody, itemIds: readonly string[]): PretestBody {
  const items = body.items.filter((i) => !itemIds.includes(i.id));
  const kept = new Set(items.map((i) => i.target_id));
  return { ...body, items, review_items: body.review_items.filter((r) => kept.has(r.node_id)) };
}

export interface PretestSolveInput {
  content_kind: 'placement_items';
  mode: 'solve';
  skill_title: string;
  framework_equivalent: string;
  solve_items: SolveItem[];
}

/**
 * A second, blind call answers every question without its key. A question whose key the solver
 * contradicts is dropped. Nothing is published here: the review comes next. `ctx.ref` is the content version.
 */
export const pretestSolveTask: AiTask<PretestSolveInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'standard',
  schemaVersion: 1,
  getRevision: (db, ctx) => versionRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    if (!version) throw new Error('Those questions no longer exist.');
    return { content_kind: 'placement_items', mode: 'solve', skill_title: getSkill(db, version.skillId).title, framework_equivalent: '', solve_items: solveItems(bodyOf(version)) };
  },
  outputSchema: verifyOutput,
  postValidate(db, ctx, out) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    return version ? checkSolveOutput(out, solveItems(bodyOf(version))) : [];
  },
  onResult(tx, ctx, out, meta) {
    const version = tx.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    if (!version) return;
    const body = bodyOf(version);
    const comparison = comparePlacementKeys(body, out.resolutions);
    const dropped = mismatchedItems(body, comparison);
    const left = without(body, dropped);
    tx.update(contentVersions)
      .set({
        body: left,
        // With nothing left there is nothing to review: the check will not be offered.
        status: left.items.length > 0 ? 'checked' : 'rejected',
        verification: {
          ...version.verification,
          solve: { resolutions: out.resolutions, comparison },
          rejected: dropped.length ? `Dropped ${dropped.length} question(s) whose key a blind solver contradicted.` : null,
        },
        updatedAt: meta.now,
      })
      .where(eq(contentVersions.id, version.id))
      .run();
  },
};

export interface PretestReviewInput {
  content_kind: 'placement_items';
  mode: 'review';
  /** `items`: the check's questions, with keys and rubrics. `review_items`: for each concept, the question its review card asks after a right answer. */
  content: { items: PlacementItem[]; review_items: ReviewItem[] };
  /** The concepts the questions are about, as the course map has them. */
  nodes: { id: string; title: string; kind: string; claim: string; probe: string; rubric: unknown[] }[];
  /** Only when the check asks about earlier levels: the statements those questions are about. Such a question has no `review_items` entry. */
  assumed?: { id: string; level: string; strand: string; statement: string }[];
  solve_results: { item_id: string; my_answer_md: string; confidence: string }[];
  key_comparison: KeyComparison[];
  tool_results: { schema: string; keys: string; hints: string; what_a_right_answer_does: string; not_checked_by_code: string[] };
  learner: { age_range: string };
  unit: { title: string; level: string };
  grounding: null;
  patched_version: false;
}

/**
 * Which questions a review turns down: every one that a critical or major issue names, and every one a patch
 * would have changed (patches are not applied here, so a question the reviewer wanted changed is not asked as
 * it stands). Minor issues turn nothing down. Null when such an issue or patch names nothing that can be found,
 * so all go.
 */
export function turnedDown(body: PretestBody, out: Pick<VerifyOutput, 'verdict' | 'issues'> & { patches?: { id: string }[] }): string[] | null {
  if (out.verdict === 'pass') return [];
  if (out.verdict === 'regenerate') return null;
  const named = [...out.issues.filter((i) => i.severity !== 'minor').map((i) => i.target_id), ...(out.patches ?? []).map((p) => p.id)];
  const dropped = new Set<string>();
  for (const id of named) {
    const issue = { target_id: id };
    const review = body.review_items.find((r) => r.id === issue.target_id);
    const hit = body.items.filter((i) => i.id === issue.target_id || i.exercise.id === issue.target_id || i.target_id === issue.target_id || (review && i.target_id === review.node_id));
    if (hit.length === 0) return null;
    for (const item of hit) dropped.add(item.id);
  }
  return [...dropped];
}

/**
 * The independent review (prompt 11, review mode). No patch is applied: a question the reviewer
 * wants changed is dropped, and its concept is taught as planned. A check is published with the
 * questions that are left, or not at all. `ctx.ref` is the content version.
 */
export const pretestReviewTask: AiTask<PretestReviewInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'standard',
  schemaVersion: 1,
  getRevision: (db, ctx) => versionRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    if (!version) throw new Error('Those questions no longer exist.');
    const body = bodyOf(version);
    const skill = getSkill(db, version.skillId);
    const check = getUnitCheck(db, version.ownerId);
    const unit = db.select().from(units).where(eq(units.id, check.unitId)).get();
    const level = unit ? db.select().from(levels).where(eq(levels.id, unit.levelId)).get() : undefined;
    const asked = new Set(body.items.map((i) => i.target_id));
    const resolutions = version.verification.solve?.resolutions ?? [];
    const below = assumedTargets(db, check).filter((t) => asked.has(t.target_id));
    return {
      content_kind: 'placement_items',
      mode: 'review',
      content: { items: body.items, review_items: body.review_items },
      nodes: targetNodes(db, check).filter((n) => asked.has(n.nodeKey)).map((n) => ({ id: n.nodeKey, title: n.title, kind: n.kind, claim: n.claim, probe: n.probe, rubric: n.rubric })),
      ...(below.length > 0 ? { assumed: below.map((t) => ({ id: t.target_id, level: t.title, strand: t.strand, statement: t.statement ?? '' })) } : {}),
      solve_results: resolutions,
      // Recomputed against what is left after the solve dropped anything.
      key_comparison: comparePlacementKeys(body, resolutions.filter((r) => body.items.some((i) => i.exercise.id === r.item_id))),
      tool_results: {
        schema: 'valid',
        keys: 'every keyed question has a key in the right shape; every open question has a rubric with exactly one core criterion',
        hints: 'no question has a hint',
        what_a_right_answer_does:
          below.length > 0
            ? 'for a question on a node: the concept gets no lesson of its own; its review_items question is asked a few days later, and a miss there has it taught after all. For a question on an "assumed" statement: a right answer changes nothing, and a wrong one has that part of the earlier level taught before this unit'
            : 'the concept gets no lesson of its own; its review_items question is asked a few days later, and a miss there has it taught after all',
        not_checked_by_code: [
          ...(below.length > 0 ? ['whether each question on an "assumed" statement can only be answered by someone who can already do what the statement says, and asks for nothing this unit is about to teach'] : []),
          'whether each question can only be answered by someone who already holds its node\'s claim',
          'whether a question gives its own answer away',
          'whether each review_items question can be answered from its node\'s claim, and its rubric asks only for what the question asks',
        ],
      },
      learner: { age_range: learnerContext(db, skill.profileId).age_range },
      unit: { title: unit?.title ?? '', level: level?.frameworkEquivalent || level?.name || '' },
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
    if (!version) return;
    const body = bodyOf(version);
    const review: VerificationJson['review'] = { verdict: out.verdict!, issues: out.issues, patches: out.patches, regenerate_reason: out.regenerate_reason, checked_summary: out.checked_summary };
    const dropped = turnedDown(body, out);
    const left = dropped === null ? without(body, body.items.map((i) => i.id)) : without(body, dropped);
    const note = dropped === null ? 'The reviewer did not accept these questions.' : dropped.length ? `Dropped ${dropped.length} question(s) the reviewer did not accept.` : null;
    tx.update(contentVersions)
      .set({
        body: left,
        status: left.items.length > 0 ? 'published' : 'rejected',
        verification: { ...version.verification, review, rejected: [version.verification.rejected, note].filter(Boolean).join(' ') || null },
        updatedAt: meta.now,
      })
      .where(eq(contentVersions.id, version.id))
      .run();
  },
};

export type PretestStep = { step: 'write' } | { step: 'solve'; versionId: string } | { step: 'review'; versionId: string } | { step: 'done'; usable: boolean };

/** What a check's questions need next. Everything is read back from the database, so a restart picks up where it stopped. */
export function nextPretestStep(db: DbLike, checkId: string): PretestStep {
  const version = pretestVersion(db, checkId);
  if (!version) return { step: 'write' };
  if (version.status === 'published') return { step: 'done', usable: bodyOf(version).items.length > 0 };
  if (version.status !== 'checked') return { step: 'done', usable: false };
  if (!version.verification.solve) return { step: 'solve', versionId: version.id };
  if (!version.verification.review) return { step: 'review', versionId: version.id };
  return { step: 'done', usable: false };
}

/**
 * Opens a check whose questions are written and have passed: it asks only about the concepts that
 * still have a question. Returns false when the check has moved on meanwhile.
 */
export function openUnitCheck(tx: Tx, checkId: string, now: number): boolean {
  const check = getUnitCheck(tx, checkId);
  const version = pretestVersion(tx, checkId);
  if (check.status !== 'preparing' || !version || version.status !== 'published') return false;
  const asked = new Set(bodyOf(version).items.map((i) => i.target_id));
  const targets = check.targets.filter((k) => asked.has(k));
  if (targets.length === 0) return false;
  // A statement about an earlier level whose question did not get through is not on this check's list any more, so a later check can ask it.
  const assumed = (check.assumed ?? []).filter((a) => asked.has(a.id));
  tx.update(unitChecks)
    .set({ status: 'ready', targets, assumed: assumed.length > 0 ? assumed : null, updatedAt: now })
    .where(and(eq(unitChecks.id, checkId), eq(unitChecks.status, 'preparing')))
    .run();
  return true;
}
