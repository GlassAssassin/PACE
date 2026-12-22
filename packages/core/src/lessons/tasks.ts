// `lesson.build` (prompt 08) and the two `content.verify` calls (prompt 11), plus the lifecycle
// that takes a lesson version from checked to published (DECISIONS §2.13).
import {
  and,
  asc,
  contentVersions,
  desc,
  eq,
  inArray,
  lessons,
  levels,
  nodes,
  reports,
  reviewCards,
  stamp,
  type GroundingPointerJson,
  type TeachingPlanEntryJson,
  type Tx,
  type VerificationJson,
  type VerifierIssueJson,
} from '@pace/db';
import { codeCatalog, type CodeCatalogEntry } from '../code/catalog';
import { mediaCatalog, type MediaCatalogEntry } from '../media/catalog';
import { strokeCatalog, type StrokeCatalogEntry } from '../handwriting/checks';
import { newCodeVerification } from '../code/queue';
import { needsCodeCheck } from '../code/verify';
import { ASSET_KINDS } from '../content/exercise';
import { LINK_ALLOWLIST } from '../content/links';
import { latestDeviceSummary } from '../audio/devices';
import { applyLessonPatches, checkReviewOutput, checkSolveOutput, compareKeys, lessonSolveItems, verifyOutput, type SolveItem, type VerifyOutput } from '../content/verify';
import { currentCapabilities, type Capabilities } from '../catalog';
import { latestMap } from '../course/tasks';
import type { GroundingCheck } from '../material/checks';
import type { Grounding } from '../material/select';
import { groundingCheckOf, groundingOfRecord, lessonGrounding, markPassagesUsed, materialRevision, pointersOf } from '../material/store';
import { checkOutcomes } from '../placement/pretestStore';
import { teachingDefaults } from '../profile/traits';
import { reportExcerpt } from '../reports';
import { getSkill, latestReport, learnerContext } from '../skills/context';
import type { AiTask, DbLike } from '../tasks/types';
import { checkLesson, lessonToolResults, type LessonCheckContext } from './checks';
import { getLesson, type LessonRow } from './plan';
import { pickReviewItem } from './reviewItem';
import { FORMATS, lessonOutput, type LessonOutput } from './schema';
import { widgetCatalog, type WidgetCatalogEntry } from '../widgets/catalog';

export type VersionRow = typeof contentVersions.$inferSelect;

/** The defaults a lesson is written for until the learner profile exists (Phase 2). */
export const DEFAULT_CHUNK_SIZE = 4;
export const DEFAULT_TARGET_SUCCESS = 0.82;
/**
 * What the learner is told when a lesson can't be published. The reviewer's own reasons stay in the
 * version record: they are AI-written and may quote the lesson or its answers.
 */
export const LESSON_NOT_VERIFIED = "This lesson didn't pass its independent check, twice, so it wasn't published. You can try again.";
export const LESSON_NOT_WRITTEN = "The lesson couldn't be written this time. You can try again; the details are under Settings, in What was sent.";
/** One regeneration is allowed after a failed verification (DECISIONS §2.13). */
export const MAX_GENERATIONS = 2;

export function lessonVersions(db: DbLike, lessonId: string): VersionRow[] {
  return db.select().from(contentVersions).where(eq(contentVersions.ownerId, lessonId)).orderBy(desc(contentVersions.version)).all();
}

export function getVersion(db: DbLike, versionId: string): VersionRow {
  const row = db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get();
  if (!row) throw new Error('That content version no longer exists.');
  return row;
}

/**
 * What a lesson's writing is stale against: its plan (`revision`) and which writing of it counts (`run`). Both only
 * grow, so their sum changes when either does. A result from a writing that was overtaken (a rewrite running when the
 * course was replanned, say) is refused instead of landing in the newer one.
 */
const lessonRevision = (db: DbLike, lessonId: string): number => {
  const row = db.select({ revision: lessons.revision, run: lessons.run, skillId: lessons.skillId }).from(lessons).where(eq(lessons.id, lessonId)).get();
  // Material added or removed while a lesson is being written makes that writing stale too (0 for a skill that never had any).
  return row ? row.revision + row.run + materialRevision(db, row.skillId) : -1;
};

function lessonNodes(db: DbLike, lesson: LessonRow) {
  const rows = db.select().from(nodes).where(and(eq(nodes.skillId, lesson.skillId), inArray(nodes.nodeKey, lesson.nodeKeys))).all();
  // Keep the order the lesson teaches them in.
  return lesson.nodeKeys.map((key) => rows.find((n) => n.nodeKey === key)).filter((n) => n !== undefined);
}

/** A lesson's concepts as questions to find passages of the learner's material by. */
const lessonQueries = (db: DbLike, lesson: LessonRow): string[] => lessonNodes(db, lesson).map((n) => `${n.title}. ${n.claim} ${n.probe}`);

/** The learner's material for a lesson that is about to be written: the passages about its concepts. Null for a skill with no material. */
const materialFor = (db: DbLike, lesson: LessonRow): Grounding | null =>
  lessonGrounding(
    db,
    lesson.skillId,
    lessonQueries(db, lesson),
    // The passages the course plan wrote each concept from come first.
    lessonNodes(db, lesson).flatMap((n) => n.sources ?? []),
  );

/** What a stored version was written from, by the record kept with it. Undefined for a version written with no material. */
const materialOf = (db: DbLike, lesson: LessonRow, record: GroundingPointerJson[] | undefined) => (record ? groundingOfRecord(db, lesson.skillId, record) : undefined);

/**
 * What the code checks need to know about a lesson, rebuilt from the database each time. `grounding` is what the
 * version being checked was written from: a new build's is chosen now, a stored version's is its own record.
 */
export function lessonCheckContext(db: DbLike, lesson: LessonRow, grounding?: GroundingCheck): LessonCheckContext {
  return {
    ...(grounding ? { grounding } : {}),
    lessonKey: lesson.lessonKey,
    nodes: lessonNodes(db, lesson).map((n) => ({ key: n.nodeKey, kind: n.kind, hasTemplate: !!n.practice?.variant_template, errorBank: n.practice?.error_bank.length ?? 0 })),
    plan: lesson.teachingPlan,
    capabilities: currentCapabilities(),
    linkAllowlist: LINK_ALLOWLIST,
  };
}

export interface LessonBuildInput {
  skill: { title: string; domain: string | null; goal: string; framework: unknown; in_scope: string[]; out_of_scope: unknown[]; safety_notes: string[] };
  lesson: { id: string; purpose: 'new' | 'remediation'; node_ids: string[]; target_minutes: number };
  nodes: unknown[];
  teaching_plan: TeachingPlanEntryJson[];
  learner: Record<string, unknown>;
  recent_performance: never[];
  remediation_targets: null;
  capabilities: Pick<Capabilities, 'exercise_types' | 'variant_answer_kinds' | 'expression_language' | 'music_calls' | 'device' | 'stroke_scripts'> & { formats: readonly string[]; asset_kinds: readonly string[] };
  exercise_catalog: readonly string[];
  /** Every widget the builder may use, with its params shape. It can pick from these and nothing else. */
  widget_catalog: WidgetCatalogEntry[];
  /** The code exercise types the builder may use (`code`, `sql`), with their fields, rules and an example each. */
  code_catalog: CodeCatalogEntry[];
  /** The picture exercise types this device can run (`draw_canvas`, `upload_critique`), each with its fields, rules and examples. */
  media_catalog: MediaCatalogEntry[];
  /** Stroke-order practice (`handwriting_stroke`), with its fields, rules, examples and the scripts whose stroke data is installed. Empty when none is. */
  stroke_catalog: StrokeCatalogEntry[];
  /** The learner's own material, when the skill has any: the passages about this lesson's concepts. Null otherwise. */
  grounding: Grounding | null;
  link_allowlist: readonly string[];
  /** On a regeneration: what the independent reviewer found wrong with the previous attempt. */
  verifier_feedback: VerifierIssueJson[] | string | null;
  /** On a rewrite after "Report a problem": what the learner said was wrong with the lesson they were given. Null otherwise. */
  reported_problems: ReportedProblem[] | null;
}

export interface ReportedProblem {
  about: 'lesson' | 'segment' | 'exercise' | 'review_item';
  node_id: string | null;
  reason: string;
  /** The learner's own words about it; may be empty. */
  note: string;
  /** The start of the question or passage as they saw it. Null when the report is about the whole lesson. */
  was: string | null;
}

/** Reports on any version of a lesson that have not been answered with a rewrite yet, oldest first. */
export function openReports(db: DbLike, lessonId: string) {
  const versionIds = lessonVersions(db, lessonId).map((v) => v.id);
  if (versionIds.length === 0) return [];
  return db.select().from(reports).where(and(inArray(reports.contentVersionId, versionIds), eq(reports.status, 'open'))).orderBy(asc(reports.createdAt), asc(reports.id)).all();
}

/** The most a writing is told about: enough to act on, not a log. */
const MAX_REPORTED = 10;

/**
 * The reports a writing of this lesson should be told about, decided by the job just before the call and passed in
 * the task's `params.reports`. Fixing the list there is what lets publishing close exactly the reports the builder
 * saw: one made while the call was running is not in it, and stays open.
 */
export function reportsToAnswer(db: DbLike, lessonId: string): string[] {
  return openReports(db, lessonId).slice(-MAX_REPORTED).map((r) => r.id);
}

/** The reports named in a task's params that are still open, oldest first. */
function suppliedReports(db: DbLike, lesson: LessonRow, ctx: { params?: Record<string, unknown> }) {
  const ids = Array.isArray(ctx.params?.reports) ? (ctx.params.reports as unknown[]).filter((id): id is string => typeof id === 'string') : [];
  return ids.length === 0 ? [] : openReports(db, lesson.id).filter((r) => ids.includes(r.id));
}

function reportedProblems(db: DbLike, lesson: LessonRow, ctx: { params?: Record<string, unknown> }): ReportedProblem[] | null {
  const open = suppliedReports(db, lesson, ctx);
  if (open.length === 0) return null;
  return open.map((r) => ({ about: r.evalCase.content.kind, node_id: r.nodeKey, reason: r.reason, note: r.note, was: reportExcerpt(r.evalCase.content, 800) }));
}

function scopeOf(db: DbLike, skillId: string) {
  const report = latestReport(db, skillId);
  return {
    in_scope: report?.report.in_scope ?? [],
    out_of_scope: [...(report?.report.out_of_scope ?? []), ...(report?.tierNotes ?? []).map((n) => ({ item: n, why: 'A limit set by the app.', where_to_get_it: '' }))],
    safety_notes: report?.report.safety_notes ?? [],
  };
}

/** The feedback a regeneration gets: the newest rejected version's review issues, or why it was rejected. */
function regenerationFeedback(db: DbLike, lesson: LessonRow): LessonBuildInput['verifier_feedback'] {
  const rejected = lessonVersions(db, lesson.id).find((v) => v.status === 'rejected' && v.verification.run === lesson.run);
  if (!rejected) return null;
  const issues = rejected.verification.review?.issues ?? [];
  return issues.length > 0 ? issues : (rejected.verification.rejected ?? rejected.verification.review?.regenerate_reason ?? null);
}

export const lessonBuildTask: AiTask<LessonBuildInput, LessonOutput> = {
  id: 'lesson.build',
  promptFile: '08_lesson_builder.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => lessonRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const lesson = getLesson(db, ctx.ref.id);
    const skill = getSkill(db, lesson.skillId);
    const map = latestMap(db, skill.id, ['approved']);
    const own = lessonNodes(db, lesson);
    const ownKeys = new Set(lesson.nodeKeys);
    const prerequisiteKeys = [...new Set(own.flatMap((n) => n.edges.requires))].filter((k) => !ownKeys.has(k));
    const prerequisites = prerequisiteKeys.length
      ? db.select().from(nodes).where(and(eq(nodes.skillId, skill.id), inArray(nodes.nodeKey, prerequisiteKeys))).all()
      : [];
    const caps = currentCapabilities();
    const learner = learnerContext(db, skill.profileId);
    const teach = teachingDefaults(db, skill.profileId);
    // What a quick check at the start of a unit found the learner already knows (spec/09 §9.4, stage B).
    const found = checkOutcomes(db, skill.id);
    return {
      skill: { title: skill.title, domain: skill.domain, goal: skill.goal, framework: map?.framework ?? null, ...scopeOf(db, skill.id) },
      lesson: { id: lesson.lessonKey, purpose: lesson.purpose, node_ids: lesson.nodeKeys, target_minutes: lesson.targetMinutes },
      nodes: own.map((n) => ({
        id: n.nodeKey,
        title: n.title,
        kind: n.kind,
        claim: n.claim,
        probe: n.probe,
        rubric: n.rubric,
        transfer_probe: n.transferProbe,
        strand: n.strand,
        misconceptions_addressed: n.misconceptionsAddressed,
        viz: n.viz,
        contrast: n.contrast,
        practice: n.practice,
        // Only in a course planned from the learner's own material: the passages the plan wrote this node from.
        ...(n.sources ? { sources: n.sources } : {}),
        prerequisites: n.edges.requires.map((key) => {
          const p = own.find((x) => x.nodeKey === key) ?? prerequisites.find((x) => x.nodeKey === key);
          // `shown_in_check`: the learner answered a question on it correctly before this unit, so it has no lesson
          // of its own. The field is present only then, so every other lesson's input is what it was.
          return { id: key, title: p?.title ?? '', claim: p?.claim ?? '', state: p?.state ?? 'untouched', in_this_lesson: ownKeys.has(key), ...(found.get(key) === 'known' && !ownKeys.has(key) ? { shown_in_check: true } : {}) };
        }),
      })),
      teaching_plan: lesson.teachingPlan,
      learner: {
        ...learner,
        chunk_size: teach.chunk_size,
        session_minutes: lesson.targetMinutes,
        feedback_style: teach.feedback_style,
        tone: teach.tone,
        target_success_rate: teach.target_success_rate,
        keep_for_engagement: teach.keep_for_engagement,
        goal: skill.goal,
        prior_experience: skill.priorExperience,
      },
      recent_performance: [],
      remediation_targets: null,
      capabilities: {
        exercise_types: caps.exercise_types,
        formats: FORMATS,
        asset_kinds: ASSET_KINDS,
        variant_answer_kinds: caps.variant_answer_kinds,
        expression_language: caps.expression_language,
        music_calls: caps.music_calls,
        // What the learner's device can do (microphone, MIDI, voices), from the one most recently seen.
        device: latestDeviceSummary(db),
        // The scripts whose stroke data is installed. With none, `handwriting_stroke` is not in the lists at all.
        stroke_scripts: caps.stroke_scripts,
      },
      // Only what this installation can run: a type that needs data which is not installed is not offered.
      exercise_catalog: caps.exercise_types,
      widget_catalog: widgetCatalog(caps.widgets),
      code_catalog: codeCatalog(caps.exercise_types),
      media_catalog: mediaCatalog(caps.exercise_types),
      stroke_catalog: strokeCatalog(caps.exercise_types),
      grounding: materialFor(db, lesson),
      link_allowlist: LINK_ALLOWLIST,
      verifier_feedback: regenerationFeedback(db, lesson),
      reported_problems: reportedProblems(db, lesson, ctx),
    };
  },
  outputSchema: lessonOutput,
  postValidate: (db, ctx, out, input) => {
    const lesson = db.select().from(lessons).where(eq(lessons.id, ctx.ref.id)).get();
    // A lesson deleted during the call is left alone here; the commit rejects the result as stale.
    if (!lesson) return [];
    // The passages this call was given, not the ones that would be chosen now: material that changed during the
    // call must not make a good lesson look wrong. (The result is then stale at the commit, and written again.)
    const material = input ? input.grounding : materialFor(db, lesson);
    return checkLesson(out, lessonCheckContext(db, lesson, material ? groundingCheckOf(material) : undefined));
  },
  onResult(tx, ctx, out, meta) {
    const lesson = getLesson(tx, ctx.ref.id);
    const versions = lessonVersions(tx, lesson.id);
    const builds = versions.filter((v) => v.verification.run === lesson.run && !v.verification.patchedFrom).length;
    const told = suppliedReports(tx, lesson, ctx).map((r) => r.id);
    // The same choice the builder was given: nothing about the material has changed since, or this result would be stale.
    const material = materialFor(tx, lesson);
    markPassagesUsed(tx, lesson.skillId, material, meta.now);
    tx.insert(contentVersions)
      .values({
        ...stamp(meta.now),
        skillId: lesson.skillId,
        kind: 'lesson',
        ownerId: lesson.id,
        version: Math.max(0, ...versions.map((v) => v.version)) + 1,
        // The code checks ran in postValidate, so a stored build is already `checked`. One that holds code exercises
        // waits as `pending_verification` until an app window has run that code in the sandbox (DECISIONS D12).
        status: needsCodeCheck(out) ? 'pending_verification' : 'checked',
        body: out,
        checks: { passed_at: meta.now },
        verification: {
          run: lesson.run,
          generation: builds,
          patchedFrom: null,
          ...(told.length > 0 ? { reports: told } : {}),
          ...(material ? { grounding: pointersOf(material) } : {}),
          solve: null,
          review: null,
          rejected: null,
          ...(needsCodeCheck(out) ? { code: newCodeVerification() } : {}),
        },
        createdByTaskInstance: meta.instanceId,
      })
      .run();
    tx.update(lessons).set({ title: out.title, updatedAt: meta.now }).where(eq(lessons.id, lesson.id)).run();
  },
  timeoutMs: 900_000,
};

/** A version can only be verified while it is `checked`; anything else makes a late result stale. */
const versionRevision = (db: DbLike, versionId: string): number =>
  db.select({ status: contentVersions.status }).from(contentVersions).where(eq(contentVersions.id, versionId)).get()?.status === 'checked' ? 0 : -1;

const bodyOf = (version: VersionRow): LessonOutput => version.body as LessonOutput;

function setVerification(tx: Tx, version: VersionRow, patch: Partial<VerificationJson>, now: number): void {
  tx.update(contentVersions)
    .set({ verification: { ...version.verification, ...patch }, updatedAt: now })
    .where(eq(contentVersions.id, version.id))
    .run();
}

function levelName(db: DbLike, lesson: LessonRow): string {
  return db.select({ f: levels.frameworkEquivalent, n: levels.name }).from(levels).where(eq(levels.id, lesson.levelId)).get()?.f ?? '';
}

export interface SolveInput {
  content_kind: 'lesson';
  mode: 'solve';
  skill_title: string;
  framework_equivalent: string;
  solve_items: SolveItem[];
}

export const contentSolveTask: AiTask<SolveInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => versionRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const version = getVersion(db, ctx.ref.id);
    const lesson = getLesson(db, version.ownerId);
    return {
      content_kind: 'lesson',
      mode: 'solve',
      skill_title: getSkill(db, lesson.skillId).title,
      framework_equivalent: levelName(db, lesson),
      // Built field by field from the lesson: no keys, rubrics, hints or teaching text.
      solve_items: lessonSolveItems(bodyOf(version)),
    };
  },
  outputSchema: verifyOutput,
  postValidate(db, ctx, out) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    return version ? checkSolveOutput(out, lessonSolveItems(bodyOf(version))) : [];
  },
  onResult(tx, ctx, out, meta) {
    const version = getVersion(tx, ctx.ref.id);
    setVerification(tx, version, { solve: { resolutions: out.resolutions, comparison: compareKeys(bodyOf(version), out.resolutions) } }, meta.now);
  },
};

export interface ReviewInput {
  content_kind: 'lesson';
  mode: 'review';
  content: LessonOutput;
  solve_results: { item_id: string; my_answer_md: string; confidence: string }[];
  key_comparison: { item_id: string; agreement: string }[];
  /** What code checked, plus `code_sandbox`: how each code exercise's own solution and broken solutions ran in the browser sandbox. */
  tool_results: ReturnType<typeof lessonToolResults> & { code_sandbox?: NonNullable<VerificationJson['code']>['summary'] };
  scope: ReturnType<typeof scopeOf>;
  learner: { age_range: string; chunk_size: number; target_success_rate: number; teaching_plan: TeachingPlanEntryJson[] };
  framework: { name: unknown; level: string };
  /** For a lesson written from the learner's own material: the passages its writer was given, to check its points against. Null otherwise. */
  grounding: Grounding | null;
  /** True when this is the one extra review of a version the reviewer's own patches produced. */
  patched_version: boolean;
  /** Prerequisites the learner showed they already know in a quick check before the unit. Present only when there are any. */
  known_before?: { id: string; title: string; claim: string }[];
}

export const contentReviewTask: AiTask<ReviewInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => versionRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const version = getVersion(db, ctx.ref.id);
    const lesson = getLesson(db, version.ownerId);
    const skill = getSkill(db, lesson.skillId);
    const body = bodyOf(version);
    const resolutions = version.verification.solve?.resolutions ?? [];
    // What a quick check found already known among the things this lesson builds on: the lesson only recaps those.
    const found = checkOutcomes(db, skill.id);
    const own = lessonNodes(db, lesson);
    const knownKeys = [...new Set(own.flatMap((n) => n.edges.requires))].filter((k) => !lesson.nodeKeys.includes(k) && found.get(k) === 'known');
    const knownBefore = knownKeys.length ? db.select().from(nodes).where(and(eq(nodes.skillId, skill.id), inArray(nodes.nodeKey, knownKeys))).all().map((n) => ({ id: n.nodeKey, title: n.title, claim: n.claim })) : [];
    const material = materialOf(db, lesson, version.verification.grounding);
    return {
      content_kind: 'lesson',
      mode: 'review',
      ...(knownBefore.length > 0 ? { known_before: knownBefore } : {}),
      content: body,
      solve_results: resolutions,
      // Recomputed against this version's keys, which a patch may have changed.
      key_comparison: compareKeys(body, resolutions),
      tool_results: { ...lessonToolResults(body, lessonCheckContext(db, lesson, material?.check)), ...(version.verification.code ? { code_sandbox: version.verification.code.summary } : {}) },
      scope: scopeOf(db, skill.id),
      learner: {
        age_range: learnerContext(db, skill.profileId).age_range,
        chunk_size: teachingDefaults(db, skill.profileId).chunk_size,
        target_success_rate: teachingDefaults(db, skill.profileId).target_success_rate,
        teaching_plan: lesson.teachingPlan,
      },
      framework: { name: latestMap(db, skill.id, ['approved'])?.framework ?? null, level: levelName(db, lesson) },
      grounding: material?.grounding ?? null,
      patched_version: !!version.verification.patchedFrom,
    };
  },
  outputSchema: verifyOutput,
  postValidate(db, ctx, out) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    const lesson = version && db.select().from(lessons).where(eq(lessons.id, version.ownerId)).get();
    if (!version || !lesson) return [];
    const context = lessonCheckContext(db, lesson, materialOf(db, lesson, version.verification.grounding)?.check);
    return checkReviewOutput(out, bodyOf(version), (patched) => checkLesson(patched, context));
  },
  onResult(tx, ctx, out, meta) {
    const version = getVersion(tx, ctx.ref.id);
    setVerification(
      tx,
      version,
      { review: { verdict: out.verdict!, issues: out.issues, patches: out.patches, regenerate_reason: out.regenerate_reason, checked_summary: out.checked_summary } },
      meta.now,
    );
  },
};

function reject(tx: Tx, version: VersionRow, reason: string, now: number): void {
  tx.update(contentVersions)
    .set({ status: 'rejected', verification: { ...version.verification, rejected: reason }, updatedAt: now })
    .where(eq(contentVersions.id, version.id))
    .run();
}

function publish(tx: Tx, lesson: LessonRow, version: VersionRow, now: number): void {
  // The reports this version answers: the ones its builder was told about, and no others.
  const told = version.verification.reports ?? [];
  const answered = told.length > 0 ? openReports(tx, lesson.id).filter((r) => told.includes(r.id)) : [];
  tx.update(contentVersions)
    .set({ status: 'superseded', updatedAt: now })
    .where(and(eq(contentVersions.ownerId, lesson.id), eq(contentVersions.status, 'published')))
    .run();
  tx.update(contentVersions).set({ status: 'published', updatedAt: now }).where(eq(contentVersions.id, version.id)).run();
  const minutes = bodyOf(version).segments.reduce((sum, s) => sum + s.est_minutes, 0);
  tx.update(lessons)
    // A lesson being written for the first time becomes ready. One rewritten after a report stays where the
    // learner has it: ready, under way or done.
    .set({ status: lesson.status === 'generating' ? 'ready' : lesson.status, currentVersionId: version.id, estMinutes: Math.round(minutes * 10) / 10, failure: null, updatedAt: now })
    .where(eq(lessons.id, lesson.id))
    .run();
  if (answered.length > 0) replaceReported(tx, lesson, version, answered.map((r) => r.id), now);
}

/**
 * A rewritten lesson has been published (spec/09 §9.12): the reports it answers are closed, and the review cards of
 * its ideas ask the new version's questions from now on, with their schedules untouched. A card a report set
 * aside comes back, unless a report on its idea is still open (one this version's builder was not told about). A card
 * whose idea has no question in the new version keeps its old one.
 */
function replaceReported(tx: Tx, lesson: LessonRow, version: VersionRow, reportIds: string[], now: number): void {
  tx.update(reports).set({ status: 'replaced', replacementVersionId: version.id, updatedAt: now }).where(inArray(reports.id, reportIds)).run();
  if (lesson.nodeKeys.length === 0) return;
  const cards = tx.select().from(reviewCards).where(and(eq(reviewCards.skillId, lesson.skillId), inArray(reviewCards.nodeKey, lesson.nodeKeys))).all();
  const stillReported = new Set(openReports(tx, lesson.id).filter((r) => r.surface === 'review').map((r) => r.nodeKey));
  for (const card of cards) {
    const item = pickReviewItem(bodyOf(version), card.nodeKey, card.reviewsDone);
    const suspended = stillReported.has(card.nodeKey) ? card.suspended : false;
    tx.update(reviewCards)
      .set(item ? { contentVersionId: version.id, reviewItemId: item.id, source: item.source, suspended, updatedAt: now } : { suspended, updatedAt: now })
      .where(eq(reviewCards.id, card.id))
      .run();
  }
}

/**
 * Applies what a finished review decided, with no AI call: publish on a pass, store the patched
 * version on a fix, reject otherwise. A patched version must pass its one extra review as it is.
 */
export function applyReviewDecision(tx: Tx, lessonId: string, now: number): void {
  const lesson = getLesson(tx, lessonId);
  const version = lessonVersions(tx, lessonId)[0];
  const review = version?.verification.review;
  if (!version || version.status !== 'checked' || !review) return;

  if (review.verdict === 'pass') return publish(tx, lesson, version, now);
  if (review.verdict === 'regenerate') return reject(tx, version, review.regenerate_reason ?? 'The reviewer asked for a new version.', now);
  if (version.verification.patchedFrom) return reject(tx, version, 'The corrected version did not pass its second review.', now);

  const patched = applyLessonPatches(bodyOf(version), review.patches);
  const problems = patched.lesson ? checkLesson(patched.lesson, lessonCheckContext(tx, lesson, materialOf(tx, lesson, version.verification.grounding)?.check)) : patched.problems;
  if (!patched.lesson || problems.length > 0) return reject(tx, version, `The reviewer's corrections could not be applied: ${problems[0] ?? 'unknown problem'}`, now);

  tx.update(contentVersions).set({ status: 'superseded', updatedAt: now }).where(eq(contentVersions.id, version.id)).run();
  tx.insert(contentVersions)
    .values({
      ...stamp(now),
      skillId: lesson.skillId,
      kind: 'lesson',
      ownerId: lesson.id,
      version: version.version + 1,
      // A correction may have changed code, so a corrected version with code exercises is run in the sandbox again.
      status: needsCodeCheck(patched.lesson) ? 'pending_verification' : 'checked',
      body: patched.lesson,
      checks: { passed_at: now, patched_from: version.id },
      // The blind solutions carry over; the comparison is recomputed against the corrected keys.
      verification: {
        run: version.verification.run,
        generation: version.verification.generation,
        patchedFrom: version.id,
        // A corrected version answers the same reports as the one it corrects.
        ...(version.verification.reports ? { reports: version.verification.reports } : {}),
        // And was written from the same material.
        ...(version.verification.grounding ? { grounding: version.verification.grounding } : {}),
        solve: version.verification.solve && {
          resolutions: version.verification.solve.resolutions,
          comparison: compareKeys(patched.lesson, version.verification.solve.resolutions),
        },
        review: null,
        rejected: null,
        ...(needsCodeCheck(patched.lesson) ? { code: newCodeVerification() } : {}),
      },
    })
    .run();
}

export type LessonStep =
  | { step: 'build' }
  /** Wait for an app window to run the version's code in the sandbox. Nothing else may happen to it first. */
  | { step: 'code'; versionId: string }
  | { step: 'solve'; versionId: string }
  | { step: 'review'; versionId: string }
  | { step: 'done' }
  | { step: 'fail'; reason: string };

/** What a lesson needs next. Decisions already made must be applied first (`applyReviewDecision`). */
export function nextLessonStep(db: DbLike, lessonId: string): LessonStep {
  const lesson = getLesson(db, lessonId);
  const run = lessonVersions(db, lessonId).filter((v) => v.verification.run === lesson.run);
  const latest = run[0];
  if (!latest) return { step: 'build' };
  if (latest.status === 'published') return { step: 'done' };
  if (latest.status === 'rejected') {
    const builds = run.filter((v) => !v.verification.patchedFrom).length;
    if (builds >= MAX_GENERATIONS) return { step: 'fail', reason: LESSON_NOT_VERIFIED };
    return { step: 'build' };
  }
  if (latest.status === 'pending_verification') return { step: 'code', versionId: latest.id };
  if (latest.status !== 'checked') return { step: 'fail', reason: `The lesson's newest version is ${latest.status}.` };
  if (!latest.verification.solve) return { step: 'solve', versionId: latest.id };
  if (!latest.verification.review) return { step: 'review', versionId: latest.id };
  return { step: 'fail', reason: 'A review decision was not applied.' };
}

/** Starts a new generation run for a lesson: earlier attempts no longer count against it. */
export function startLessonRun(tx: Tx, lessonId: string, now: number): void {
  const lesson = getLesson(tx, lessonId);
  tx.update(lessons)
    .set({ run: lesson.run + 1, status: 'generating', failure: null, updatedAt: now })
    .where(eq(lessons.id, lessonId))
    .run();
}

/**
 * Starts a rewrite of a lesson the learner already has (after "Report a problem"): a new run, so earlier attempts
 * do not count against it, and nothing about where the learner is in the lesson changes. The version they have
 * stays published until the rewrite has passed its checks.
 */
export function startLessonRewrite(tx: Tx, lessonId: string, now: number): void {
  const lesson = getLesson(tx, lessonId);
  tx.update(lessons).set({ run: lesson.run + 1, updatedAt: now }).where(eq(lessons.id, lessonId)).run();
}

/** True for a lesson the learner already has: published, and not being written or waiting to be. */
export const lessonInHand = (lesson: Pick<LessonRow, 'status' | 'currentVersionId'>): boolean =>
  lesson.currentVersionId !== null && (lesson.status === 'ready' || lesson.status === 'started' || lesson.status === 'done');

export function failLesson(tx: Tx, lessonId: string, reason: string, now: number): void {
  const lesson = getLesson(tx, lessonId);
  // A rewrite that fails leaves the lesson as the learner has it; only a first writing goes back in the queue.
  if (lesson.status !== 'generating') return;
  tx.update(lessons).set({ status: 'queued', failure: reason.slice(0, 600), updatedAt: now }).where(eq(lessons.id, lessonId)).run();
}
