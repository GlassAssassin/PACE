// `profile.probe` (prompt 02) and the two `content.verify` calls a written check goes through before it can be
// offered, plus the bookkeeping around a check: which concepts it uses, where it stands, and what it found.
// The rules and the checks on what the model writes are in `probe.ts`.
import {
  and,
  asc,
  contentVersions,
  desc,
  eq,
  inArray,
  levels,
  nodes,
  profileProbes,
  receipts,
  stamp,
  type ProbeDesignJson,
  type TraitId,
  type Tx,
  type VerificationJson,
  type VerifierIssueJson,
  type VerifierPatchJson,
} from '@pace/db';
import { exerciseSchema } from '../content/exercise';
import { checkSolveOutput, compareKeys, lessonSolveItems, verifyOutput, type SolveItem, type VerifyOutput } from '../content/verify';
import { getSkill, learnerContext } from '../skills/context';
import type { AiTask, DbLike } from '../tasks/types';
import { recordProbeOutcome } from './experimentStore';
import { EXPERIMENTS } from './experiments';
import {
  checkProbe,
  choosePair,
  comparisonMet,
  designOf,
  hasExplanation,
  outcomeOf,
  PAIR_NEEDS,
  probeAsLesson,
  probeOutput,
  probeOutputOf,
  PROBE_RULES,
  probeTeach,
  type PairCandidate,
  type ProbeBody,
  type ProbeExperiment,
  type ProbeOutput,
  type ProbeState,
  type ProbeTeach,
} from './probe';
import { teachingDefaults } from './traits';

export type ProbeRow = typeof profileProbes.$inferSelect;
type VersionRow = typeof contentVersions.$inferSelect;

/** What the learner is told when a check can't be had. The reasons stay in the version record and the call log. */
export const PROBE_NOT_WRITTEN = "The quick check couldn't be written this time.";
export const PROBE_NOT_VERIFIED = "The quick check didn't pass its independent review, so it wasn't offered.";

/** A check that is still wanted: being written, waiting to be offered, or under way. A learner has at most one. */
export const PROBE_OPEN = ['writing', 'ready', 'started'] as const;

export function getProbe(db: DbLike, probeId: string): ProbeRow {
  const row = db.select().from(profileProbes).where(eq(profileProbes.id, probeId)).get();
  if (!row) throw new Error('That check no longer exists.');
  return row;
}

export function probeVersions(db: DbLike, probeId: string): VersionRow[] {
  return db.select().from(contentVersions).where(eq(contentVersions.ownerId, probeId)).orderBy(desc(contentVersions.version)).all();
}

const bodyOf = (version: VersionRow): ProbeBody => version.body as ProbeBody;

/**
 * The skill's concepts the learner has learned: each with the time its first "from memory" answer in a lesson was
 * graded, whether it has been reviewed since, and how its latest review went.
 */
export function learnedCandidates(db: DbLike, skillId: string): PairCandidate[] {
  const first = new Map<string, number>();
  const lastReview = new Map<string, string>();
  for (const r of db.select({ nodeKey: receipts.nodeKey, at: receipts.createdAt, grade: receipts.grade, kind: receipts.kind }).from(receipts).where(and(eq(receipts.skillId, skillId), inArray(receipts.kind, ['encode', 'review']))).orderBy(asc(receipts.createdAt), asc(receipts.id)).all()) {
    if (r.grade === 'ungradable') continue;
    if (r.kind === 'encode' && !first.has(r.nodeKey)) first.set(r.nodeKey, r.at);
    if (r.kind === 'review') lastReview.set(r.nodeKey, r.grade);
  }
  return db
    .select()
    .from(nodes)
    .where(eq(nodes.skillId, skillId))
    .orderBy(asc(nodes.order))
    .all()
    .filter((n) => first.has(n.nodeKey))
    .map((n) => ({
      nodeKey: n.nodeKey,
      kind: n.kind,
      levelId: n.levelId,
      estMinutes: n.estMinutes,
      learnedAt: first.get(n.nodeKey)!,
      order: n.order,
      reviewed: lastReview.has(n.nodeKey),
      shaky: lastReview.has(n.nodeKey) && lastReview.get(n.nodeKey) !== 'recalled',
      live: n.state !== 'retired',
      visual: n.viz !== null,
    }));
}

/**
 * Concepts a check has already used in this skill, whatever came of it. A check that could not be written keeps its
 * two as well: the same pair would be picked again and would most likely fail again. Only one that was dropped
 * before the learner saw it frees them.
 */
function usedNodes(db: DbLike, skillId: string): Set<string> {
  return new Set(db.select().from(profileProbes).where(eq(profileProbes.skillId, skillId)).all().filter((p) => p.status !== 'dropped').flatMap((p) => p.design.arms.map((a) => a.node_id)));
}

/**
 * Starts a check for one teaching question: picks the two concepts, tosses which gets which way, and stores the row
 * its writing works on. Null when the skill has no two learned concepts that this question's design can fairly use
 * (`PAIR_NEEDS`). Left to itself it plans the "help after a miss" check, as it did when that was the only one.
 */
export function planProbe(tx: Tx, profileId: string, skillId: string, now: number, experiment: ProbeExperiment = 'feedback'): ProbeRow | null {
  const pair = choosePair(learnedCandidates(tx, skillId), usedNodes(tx, skillId), now, PAIR_NEEDS[experiment]);
  if (!pair) return null;
  // Nothing about the learner's teaching questions is touched here: a check that is never taken leaves no trace on them.
  const meta = stamp(now);
  tx.insert(profileProbes)
    .values({ ...meta, profileId, skillId, traitId: EXPERIMENTS[experiment].trait, design: designOf(experiment, [pair[0].nodeKey, pair[1].nodeKey], meta.id), status: 'writing', currentVersionId: null, failure: null, seed: meta.id })
    .run();
  return getProbe(tx, meta.id);
}

// ---- The writing ----

export interface ProbeBuildInput {
  target_trait: { id: TraitId; evidence_needed: string };
  design: { kind: ProbeDesignJson['kind']; arms: ProbeDesignJson['arms'] };
  skill: { title: string; domain: string | null; goal: string };
  nodes: unknown[];
  learner: Record<string, unknown>;
  exercise_catalog: readonly string[];
  minutes_budget: number;
  /** On a second writing: what the independent reviewer found wrong with the first. */
  verifier_feedback: VerifierIssueJson[] | string | null;
}

function probeNodes(db: DbLike, probe: ProbeRow) {
  const keys = probe.design.arms.map((a) => a.node_id);
  const rows = db.select().from(nodes).where(and(eq(nodes.skillId, probe.skillId), inArray(nodes.nodeKey, keys))).all();
  return keys.map((key) => rows.find((n) => n.nodeKey === key)).filter((n) => n !== undefined);
}

function regenerationFeedback(db: DbLike, probeId: string): ProbeBuildInput['verifier_feedback'] {
  const rejected = probeVersions(db, probeId).find((v) => v.status === 'rejected');
  if (!rejected) return null;
  const issues = rejected.verification.review?.issues ?? [];
  return issues.length > 0 ? issues : (rejected.verification.rejected ?? rejected.verification.review?.regenerate_reason ?? null);
}

/** What code tells the writer is missing, for each design. Plain words: the prompt passes them on as they are. */
const EVIDENCE_NEEDED: Record<ProbeDesignJson['kind'], string> = {
  feedback_pair:
    'Which help serves this learner better after a miss: hints one step at a time, or the worked solution. Lessons rarely show it, because that help is only met after a wrong practice answer. The check counts only when both practice problems are missed at the first try, so each must be a real test of its concept.',
  sequencing_pair:
    'Which order of a short explanation serves this learner better: a worked example and then the rule, or the rule and then a worked example. The learner slipped on both concepts at their last review. First both practice problems are asked, once each, and the learner is not told how they went. Then each concept gets the explanation in the order the app chose, and a question from memory. The working of the problems is shown at the very end. The check counts only when both practice problems are missed at the first try, so each must be a real test of its concept, and each explanation must be what a learner who missed it needs.',
  format_pair:
    'Which form of a short explanation serves this learner better: words, or a picture with a short caption. The learner slipped on both concepts at their last review, and the course map says a picture fits both. First both practice problems are asked, once each, and the learner is not told how they went. Then each concept gets the explanation in the form the app chose, and a question from memory. The working of the problems is shown at the very end. The check counts only when both practice problems are missed at the first try, so each must be a real test of its concept, and each explanation must be what a learner who missed it needs.',
};

export const profileProbeTask: AiTask<ProbeBuildInput, ProbeOutput> = {
  id: 'profile.probe',
  promptFile: '02_profile_probe.md',
  tier: 'standard',
  schemaVersion: 1,
  // A check is written only while it is wanted; one the learner no longer needs makes a late result stale.
  getRevision: (db, ctx) => (db.select({ status: profileProbes.status }).from(profileProbes).where(eq(profileProbes.id, ctx.ref.id)).get()?.status === 'writing' ? 0 : -1),
  buildInput(db, ctx) {
    const probe = getProbe(db, ctx.ref.id);
    // A check that was dropped while its writing waited is not written after all: no call is made for it.
    if (probe.status !== 'writing') throw new Error('That check is no longer wanted.');
    const skill = getSkill(db, probe.skillId);
    const teach = teachingDefaults(db, probe.profileId);
    const levelNames = new Map(db.select({ id: levels.id, name: levels.name }).from(levels).where(eq(levels.skillId, probe.skillId)).all().map((l) => [l.id, l.name]));
    const candidates = learnedCandidates(db, probe.skillId);
    return {
      target_trait: { id: probe.traitId, evidence_needed: EVIDENCE_NEEDED[probe.design.kind] },
      design: { kind: probe.design.kind, arms: probe.design.arms },
      skill: { title: skill.title, domain: skill.domain, goal: skill.goal },
      nodes: probeNodes(db, probe).map((n) => ({
        id: n.nodeKey,
        title: n.title,
        kind: n.kind,
        level: levelNames.get(n.levelId) ?? '',
        claim: n.claim,
        probe: n.probe,
        rubric: n.rubric,
        misconceptions_addressed: n.misconceptionsAddressed,
        already_learned: true,
        // True when the learner's latest review of it was not a full recall.
        shaky: candidates.find((c) => c.nodeKey === n.nodeKey)?.shaky ?? false,
        // What the course map says a picture of it would show. Only the design that draws one is told.
        ...(probe.design.kind === 'format_pair' ? { picture_idea: n.viz?.hook ?? null } : {}),
      })),
      learner: { ...learnerContext(db, probe.profileId), tone: teach.tone, target_success_rate: teach.target_success_rate },
      exercise_catalog: [...PROBE_RULES.practiceTypes, 'free_recall'],
      minutes_budget: PROBE_RULES.seconds / 60,
      verifier_feedback: regenerationFeedback(db, probe.id),
    };
  },
  outputSchema: probeOutput,
  postValidate(db, ctx, out) {
    const probe = db.select().from(profileProbes).where(eq(profileProbes.id, ctx.ref.id)).get();
    return probe ? checkProbe(out, probe.design) : [];
  },
  onResult(tx, ctx, out, meta) {
    const probe = getProbe(tx, ctx.ref.id);
    const versions = probeVersions(tx, probe.id);
    tx.insert(contentVersions)
      .values({
        ...stamp(meta.now),
        skillId: probe.skillId,
        kind: 'probe',
        ownerId: probe.id,
        version: Math.max(0, ...versions.map((v) => v.version)) + 1,
        // The code checks ran in postValidate, so a stored writing is already `checked`.
        status: 'checked',
        body: probeAsLesson(out, probe.design),
        checks: { passed_at: meta.now },
        verification: { run: 0, generation: versions.filter((v) => !v.verification.patchedFrom).length, patchedFrom: null, solve: null, review: null, rejected: null },
        createdByTaskInstance: meta.instanceId,
      })
      .run();
  },
  timeoutMs: 300_000,
};

// ---- The independent checks ----

const versionRevision = (db: DbLike, versionId: string): number =>
  db.select({ status: contentVersions.status }).from(contentVersions).where(eq(contentVersions.id, versionId)).get()?.status === 'checked' ? 0 : -1;

function version(db: DbLike, versionId: string): VersionRow {
  const row = db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get();
  if (!row) throw new Error('That content version no longer exists.');
  return row;
}

function setVerification(tx: Tx, row: VersionRow, patch: Partial<VerificationJson>, now: number): void {
  tx.update(contentVersions).set({ verification: { ...row.verification, ...patch }, updatedAt: now }).where(eq(contentVersions.id, row.id)).run();
}

export interface ProbeSolveInput {
  content_kind: 'probe';
  mode: 'solve';
  skill_title: string;
  solve_items: SolveItem[];
}

export const probeSolveTask: AiTask<ProbeSolveInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => versionRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const row = version(db, ctx.ref.id);
    // Built field by field from the check: no keys, rubrics, hints or teaching text.
    return { content_kind: 'probe', mode: 'solve', skill_title: getSkill(db, row.skillId).title, solve_items: lessonSolveItems(bodyOf(row)) };
  },
  outputSchema: verifyOutput,
  postValidate(db, ctx, out) {
    const row = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    return row ? checkSolveOutput(out, lessonSolveItems(bodyOf(row))) : [];
  },
  onResult(tx, ctx, out, meta) {
    const row = version(tx, ctx.ref.id);
    setVerification(tx, row, { solve: { resolutions: out.resolutions, comparison: compareKeys(bodyOf(row), out.resolutions) } }, meta.now);
  },
};

export interface ProbeReviewInput {
  content_kind: 'probe';
  mode: 'review';
  content: {
    learner_intro_md: string;
    design: ProbeDesignJson;
    segments: ProbeBody['segments'];
    exercises: ProbeBody['exercises'];
    /** Only in the designs with an explanation: each arm's explanation as written, which is what a correction replaces. */
    explanations?: ({ id: string; node_id: string; condition: string } & ProbeTeach)[];
  };
  solve_results: { item_id: string; my_answer_md: string; confidence: string }[];
  key_comparison: { item_id: string; agreement: string }[];
  /** What code already checked, so the reviewer spends its attention on what code can't see. */
  tool_results: { checked_by_code: string[] };
  nodes: { id: string; kind: string; claim: string }[];
  learner: { age_range: string; target_success_rate: number };
  /** True when this is the one extra review of a writing the reviewer's own corrections produced. */
  patched_version: boolean;
}

export const PROBE_CHECKED_BY_CODE = [
  'one segment per arm, in the design\'s order, each copying its arm exactly',
  'each arm has one practice problem (short_answer or mcq, with four hints H1 to H4 and a worked solution in explanation_md) and one free_recall question from memory with a rubric and no hints; there is no teaching text',
  'the two practice problems share a type and a difficulty; the two questions from memory share a difficulty',
  'no hint before the last gives the keyed answer away as a string',
  'the introduction starts with "Need more information:" and does not use the words experiment, hint ladder or worked solution',
  'the estimated time adds up to three minutes or less',
  'the two questions from memory have rubrics of the same size (the same number of criteria and the same points in all)',
] as const;

/** What code checked in a check of each design with an explanation, for its reviewer. */
const TAUGHT_CHECKED_BY_CODE = (design: ProbeDesignJson): string[] => [
  'one segment per arm, in the design\'s order, each copying its arm exactly',
  'each arm has one practice problem (short_answer or mcq, with no hints, no assets, and a short worked solution in explanation_md), one short explanation, and one free_recall question from memory with a rubric and no hints',
  'the practice problems are asked first, once each, as the predict segments in content.segments show them; their working is shown in the close segments at the end, after both answers from memory; a choice problem has at most six options, no two with the same words',
  'the two practice problems share a type and a difficulty; the two questions from memory share a difficulty',
  design.kind === 'sequencing_pair'
    ? 'each explanation is two parts, rule_md and example_md, each within its size; the app put them in the order of the arm (content.segments shows them as the learner will see them); the two explanations are about the same length'
    : 'the arm explained in words has no picture and the arm shown as a picture has exactly one mermaid or svg asset with alt text and a short caption; each is within its size',
  'no explanation holds, word for word, the model answer of the question from memory that follows it',
  'the introduction starts with "Need more information:" and does not use the words experiment, hint ladder or worked solution',
  'the estimated time adds up to three minutes or less',
  'the two questions from memory have rubrics of the same size (the same number of criteria and the same points in all)',
];

/** The list of what code already checked, for a review of a check of this design. */
export const probeCheckedByCode = (design: ProbeDesignJson): string[] => (hasExplanation(design) ? TAUGHT_CHECKED_BY_CODE(design) : [...PROBE_CHECKED_BY_CODE]);

const FIXED_FIELDS = new Set(['id', 'node_id', 'type']);
/** The parts of an explanation a review may replace, by design. */
const TEACH_FIELDS: Record<ProbeDesignJson['kind'], readonly string[]> = { feedback_pair: [], sequencing_pair: ['rule_md', 'example_md'], format_pair: ['content_md', 'assets'] };

/**
 * Applies the reviewer's corrections to a copy of a check. A correction names one exercise and replaces one whole
 * field of it: a rubric, a prompt, a hint list. In the designs with an explanation it may also name an arm and
 * replace one part of that arm's explanation; the app then puts the explanation together again in the arm's order.
 * Nothing else can be corrected, and an exercise keeps its id, its concept and its type. The result must pass every
 * check the first writing had to pass.
 */
export function applyProbePatches(body: ProbeBody, design: ProbeDesignJson, patches: VerifierPatchJson[]): { body: ProbeBody | null; problems: string[] } {
  const draft = structuredClone(body);
  const problems: string[] = [];
  const taught = hasExplanation(design);
  for (const [i, p] of patches.entries()) {
    const at = `patches.${i}`;
    if (taught && p.target === 'segment') {
      // The id is the reviewer's text. It must be one of this design's own arms and nothing else: looked up as a
      // bare key, a name like "__proto__" would find the object every object inherits from, and write to that.
      const named = design.arms.some((a) => a.arm_id === p.id) && draft.probe.teach !== undefined && Object.hasOwn(draft.probe.teach, p.id);
      const teach = named ? (draft.probe.teach![p.id] as Record<string, unknown>) : undefined;
      if (!teach) {
        problems.push(`${at}.id: to correct an explanation, name its arm (${design.arms.map((a) => `"${a.arm_id}"`).join(' or ')}); there is no arm "${p.id}"`);
        continue;
      }
      if (!TEACH_FIELDS[design.kind].includes(p.field)) {
        problems.push(`${at}.field: "${p.field}" is not a part of a ${design.kind} explanation that can be replaced; use ${TEACH_FIELDS[design.kind].join(' or ')}`);
        continue;
      }
      try {
        teach[p.field] = JSON.parse(p.value_json);
      } catch {
        problems.push(`${at}.value_json: not valid JSON`);
      }
      continue;
    }
    if (p.target !== 'exercise') {
      problems.push(`${at}.target: only a whole field of an exercise can be corrected in a check, not a "${p.target}"`);
      continue;
    }
    const entity = draft.exercises.find((e) => e.id === p.id) as Record<string, unknown> | undefined;
    if (!entity) {
      problems.push(`${at}.id: there is no exercise "${p.id}"`);
      continue;
    }
    if (FIXED_FIELDS.has(p.field) || !Object.hasOwn(entity, p.field)) {
      problems.push(`${at}.field: "${p.field}" is not a field of exercise ${p.id} that can be replaced`);
      continue;
    }
    try {
      entity[p.field] = JSON.parse(p.value_json);
    } catch {
      problems.push(`${at}.value_json: not valid JSON`);
    }
  }
  if (problems.length > 0) return { body: null, problems };
  const exercises = draft.exercises.map((e) => exerciseSchema.safeParse(e));
  const bad = exercises.flatMap((r, i) => (r.success ? [] : r.error.issues.slice(0, 3).map((x) => `after corrections, exercises.${draft.exercises[i]!.id}.${x.path.join('.')}: ${x.message}`)));
  if (bad.length > 0) return { body: null, problems: bad };
  let next: ProbeBody = { ...draft, exercises: exercises.map((r) => r.data!) };
  if (taught) {
    // A corrected part must still be an explanation's part, and what the learner is shown is made from the parts again.
    const parts = design.arms.map((arm) => probeTeach.safeParse(next.probe.teach?.[arm.arm_id] ?? {}));
    const wrong = parts.flatMap((r, i) => (r.success ? [] : r.error.issues.slice(0, 3).map((x) => `after corrections, the explanation of ${design.arms[i]!.arm_id}.${x.path.join('.')}: ${x.message}`)));
    if (wrong.length > 0) return { body: null, problems: wrong };
    next = { ...next, probe: { ...next.probe, teach: Object.fromEntries(design.arms.map((arm, i) => [arm.arm_id, parts[i]!.data!])) } };
    const again = probeOutputOf(next, design);
    const issues = checkProbe(again, design).map((x) => `after corrections, ${x}`);
    return issues.length > 0 ? { body: null, problems: issues } : { body: probeAsLesson(again, design), problems: [] };
  }
  const issues = checkProbe(probeOutputOf(next, design), design).map((x) => `after corrections, ${x}`);
  return issues.length > 0 ? { body: null, problems: issues } : { body: next, problems: [] };
}

/**
 * The rules for a review of a check. Like a lesson's, it ends in `pass`, `fix` with corrections, or `regenerate`.
 * A check could at first only be passed or written again; the real engine's reviewer then turned down two writings
 * for a rubric line each time, which a correction would have put right (the real-engine check of 19 Nov 2026).
 */
export function checkProbeReview(out: VerifyOutput, body?: ProbeBody, design?: ProbeDesignJson): string[] {
  const issues: string[] = [];
  if (out.mode !== 'review') issues.push('mode: expected "review"');
  if (!out.verdict) return [...issues, 'verdict: a review needs pass, fix or regenerate'];
  const blocking = out.issues.filter((i) => i.severity !== 'minor');
  const issueIds = new Set(out.issues.map((i) => i.id));
  if (issueIds.size !== out.issues.length) issues.push('issues: every issue needs its own id');
  if (out.verdict === 'pass' && blocking.length > 0) issues.push(`verdict: "pass" means no critical or major issues, but ${blocking.map((i) => i.id).join(', ')} are; use "fix" with patches, or "regenerate"`);
  if (out.verdict === 'regenerate' && !out.regenerate_reason?.trim()) issues.push('regenerate_reason: say why the check must be written again');
  if (out.verdict === 'fix') {
    if (out.patches.length === 0) issues.push('patches: a "fix" verdict needs patches');
    for (const p of out.patches) if (!issueIds.has(p.issue_id)) issues.push(`patches: issue_id "${p.issue_id}" is not one of the issues`);
    const patched = new Set(out.patches.map((p) => p.issue_id));
    const unfixed = blocking.filter((i) => !patched.has(i.id)).map((i) => i.id);
    if (unfixed.length > 0) issues.push(`patches: "fix" must patch every critical and major issue; nothing patches ${unfixed.join(', ')}`);
    // A bad correction goes back to the reviewer instead of being stored.
    if (body && design) issues.push(...applyProbePatches(body, design, out.patches).problems);
  }
  return issues.slice(0, 25);
}

export const probeReviewTask: AiTask<ProbeReviewInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => versionRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const row = version(db, ctx.ref.id);
    const probe = getProbe(db, row.ownerId);
    const body = bodyOf(row);
    const resolutions = row.verification.solve?.resolutions ?? [];
    const teach = teachingDefaults(db, probe.profileId);
    return {
      content_kind: 'probe',
      mode: 'review',
      content: {
        learner_intro_md: body.probe.intro_md,
        design: probe.design,
        segments: body.segments,
        exercises: body.exercises,
        ...(body.probe.teach ? { explanations: probe.design.arms.map((arm) => ({ id: arm.arm_id, node_id: arm.node_id, condition: arm.condition, ...body.probe.teach![arm.arm_id] })) } : {}),
      },
      solve_results: resolutions,
      key_comparison: compareKeys(body, resolutions),
      tool_results: { checked_by_code: probeCheckedByCode(probe.design) },
      nodes: probeNodes(db, probe).map((n) => ({ id: n.nodeKey, kind: n.kind, claim: n.claim })),
      learner: { age_range: learnerContext(db, probe.profileId).age_range, target_success_rate: teach.target_success_rate },
      patched_version: !!row.verification.patchedFrom,
    };
  },
  outputSchema: verifyOutput,
  postValidate(db, ctx, out) {
    const row = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    const probe = row && db.select().from(profileProbes).where(eq(profileProbes.id, row.ownerId)).get();
    return row && probe ? checkProbeReview(out, bodyOf(row), probe.design) : checkProbeReview(out);
  },
  onResult(tx, ctx, out, meta) {
    const row = version(tx, ctx.ref.id);
    setVerification(tx, row, { review: { verdict: out.verdict!, issues: out.issues, patches: out.patches, regenerate_reason: out.regenerate_reason, checked_summary: out.checked_summary } }, meta.now);
  },
};

// ---- From written to ready ----

export type ProbeStep = { step: 'build' } | { step: 'solve'; versionId: string } | { step: 'review'; versionId: string } | { step: 'done' } | { step: 'fail'; reason: string };

/**
 * Applies what a finished review decided, with no AI call: the check becomes ready on a pass; on a fix its corrected
 * copy is stored for the one extra review it must pass as it is; otherwise the writing is rejected.
 */
export function applyProbeDecision(tx: Tx, probeId: string, now: number): void {
  const probe = getProbe(tx, probeId);
  const latest = probeVersions(tx, probeId)[0];
  const review = latest?.verification.review;
  if (probe.status !== 'writing' || !latest || latest.status !== 'checked' || !review) return;
  if (review.verdict === 'pass') {
    tx.update(contentVersions).set({ status: 'published', updatedAt: now }).where(eq(contentVersions.id, latest.id)).run();
    tx.update(profileProbes).set({ status: 'ready', currentVersionId: latest.id, failure: null, updatedAt: now }).where(eq(profileProbes.id, probeId)).run();
    return;
  }
  const reject = (reason: string): void =>
    void tx.update(contentVersions).set({ status: 'rejected', verification: { ...latest.verification, rejected: reason }, updatedAt: now }).where(eq(contentVersions.id, latest.id)).run();
  if (review.verdict === 'regenerate') return reject(review.regenerate_reason ?? 'The review asked for it to be written again.');
  if (latest.verification.patchedFrom) return reject('The corrected version did not pass its second review.');
  const patched = applyProbePatches(bodyOf(latest), probe.design, review.patches);
  if (!patched.body) return reject(`The reviewer's corrections could not be applied: ${patched.problems[0] ?? 'unknown problem'}`);
  tx.update(contentVersions).set({ status: 'superseded', updatedAt: now }).where(eq(contentVersions.id, latest.id)).run();
  tx.insert(contentVersions)
    .values({
      ...stamp(now),
      skillId: probe.skillId,
      kind: 'probe',
      ownerId: probe.id,
      version: latest.version + 1,
      status: 'checked',
      body: patched.body,
      checks: { passed_at: now, patched_from: latest.id },
      // The blind solutions carry over; the comparison is recomputed against the corrected keys.
      verification: {
        run: 0,
        generation: latest.verification.generation,
        patchedFrom: latest.id,
        solve: latest.verification.solve && { resolutions: latest.verification.solve.resolutions, comparison: compareKeys(patched.body, latest.verification.solve.resolutions) },
        review: null,
        rejected: null,
      },
      createdByTaskInstance: null,
    })
    .run();
}

/** What a check needs next. Decisions already made must be applied first (`applyProbeDecision`). */
export function nextProbeStep(db: DbLike, probeId: string): ProbeStep {
  const probe = getProbe(db, probeId);
  if (probe.status !== 'writing') return { step: 'done' };
  const versions = probeVersions(db, probeId);
  const latest = versions[0];
  if (!latest) return { step: 'build' };
  // A corrected copy is not a writing of its own: only what the model wrote from nothing counts against the limit.
  if (latest.status === 'rejected') return versions.filter((v) => !v.verification.patchedFrom).length >= PROBE_RULES.builds ? { step: 'fail', reason: PROBE_NOT_VERIFIED } : { step: 'build' };
  if (latest.status !== 'checked') return { step: 'fail', reason: `The check's newest version is ${latest.status}.` };
  if (!latest.verification.solve) return { step: 'solve', versionId: latest.id };
  if (!latest.verification.review) return { step: 'review', versionId: latest.id };
  return { step: 'fail', reason: 'A review decision was not applied.' };
}

/** A check that could not be written. Its two concepts are free for another one, later. */
export function failProbe(tx: Tx, probeId: string, reason: string, now: number): void {
  tx.update(profileProbes).set({ status: 'failed', failure: reason.slice(0, 600), updatedAt: now }).where(and(eq(profileProbes.id, probeId), eq(profileProbes.status, 'writing'))).run();
}

/** A check nobody needs any more: its question was settled first, or the learner never got to it. */
export function dropProbe(tx: Tx, probeId: string, now: number): void {
  tx.update(profileProbes).set({ status: 'dropped', updatedAt: now }).where(and(eq(profileProbes.id, probeId), inArray(profileProbes.status, ['writing', 'ready']))).run();
}

// ---- What it found ----

/**
 * Both arms' results, once both questions from memory have been graded and neither grade is `ungradable`.
 * A check with one of its two answers missing or unreadable is not counted at all: half a pair compares nothing.
 */
export function probeOutcomes(db: DbLike, probe: ProbeRow): Record<string, number> | null {
  if (!probe.currentVersionId) return null;
  const body = bodyOf(version(db, probe.currentVersionId));
  // Unless both practice problems were missed at the first try, only one kind of help was met, or neither. A check
  // with an explanation has its own rule (`bothRecapsNeeded`): each design counts by the one that fits it.
  if (!comparisonMet(body, probe.design, (probe.state ?? {}) as ProbeState)) return null;
  const rows = db.select().from(receipts).where(and(eq(receipts.contentVersionId, probe.currentVersionId), eq(receipts.kind, 'probe'))).all();
  const outcomes: Record<string, number> = {};
  for (const arm of probe.design.arms) {
    const receipt = rows.find((r) => r.itemId === body.probe.checks[arm.arm_id]);
    const value = receipt ? outcomeOf(receipt.grade) : null;
    if (value === null) return null;
    outcomes[arm.arm_id] = value;
  }
  return outcomes;
}

/** Records what a check found, if it has found it. Safe to call after every graded answer. */
export function settleProbe(tx: Tx, probeId: string, now: number): void {
  const probe = getProbe(tx, probeId);
  if (probe.outcomeAt !== null) return;
  // Only a check that is under way, or was taken to its end, can count: one closed half done never does.
  if (probe.status !== 'started' && !(probe.status === 'done' && probe.completedAt !== null)) return;
  const outcomes = probeOutcomes(tx, probe);
  if (outcomes) recordProbeOutcome(tx, probeId, outcomes, now);
}
