// `exam.build` (prompt 09) and its two `content.verify` calls (prompt 11), plus the lifecycle that
// takes an exam or a capstone brief from checked to published (DECISIONS §2.13). It is the lesson
// lifecycle again, on a different body: build, solve blind, review, correct once, publish.
import {
  and,
  asc,
  contentVersions,
  desc,
  eq,
  exams,
  inArray,
  lessons,
  levels,
  nodes,
  stamp,
  units,
  type ExamMode,
  type ExamPolicyJson,
  type Tx,
  type VerificationJson,
  type VerifierIssueJson,
} from '@pace/db';
import type { DeviceSummary } from '../audio/capabilities';
import { latestDeviceSummary } from '../audio/devices';
import { currentCapabilities } from '../catalog';
import { checkSolveOutput, compareKeys, lessonSolveItems, verifyOutput, type SolveItem, type VerifyOutput } from '../content/verify';
import { latestMap, type LevelRow, type NodeRow } from '../course/tasks';
import { strokeCatalogFor, type StrokeCatalogEntry } from '../handwriting/checks';
import type { LessonOutput } from '../lessons/schema';
import { mediaCatalog, type MediaCatalogEntry } from '../media/catalog';
import { getSkill, latestReport, learnerContext, skillRevision, type LearnerContext } from '../skills/context';
import type { AiTask, DbLike } from '../tasks/types';
import { applyExamPatches, checkExamBuild, checkExamReviewOutput, examToolResults, normalizePrompt, type ExamCheckContext } from './checks';
import { DELIVERABLE_CAPABILITY, deliverableCatalog, levelDeliverables, levelTaughtBy, projectLanguages, type DeliverableCatalogEntry } from './deliverables';
import { PROJECT_TABLES_MAX, type DeliverableKindAvailable, type ProjectLanguage } from './handin';
import { coursePerformance, offeredPerformance, type ExamPerformanceOption } from './performance';
import { examPolicy } from './policy';
import { EXAM_TYPES, examBodyOf, examBuildOutput, examOutputOf, fillProjectTables, type ExamBuildOutput, type ExamContentBody, type ProjectTables } from './schema';

export type ExamRow = typeof exams.$inferSelect;
type VersionRow = typeof contentVersions.$inferSelect;

/**
 * What the learner is told when an exam can't be published. The reviewer's own reasons stay in the
 * version record: they are AI-written and may quote a question or its answer.
 */
export const EXAM_NOT_VERIFIED = "This didn't pass its independent check, twice, so it wasn't published. You can try again.";
export const EXAM_NOT_WRITTEN = "This couldn't be written this time. You can try again; the details are under Settings, in What was sent.";
/** One regeneration is allowed after a failed verification (DECISIONS §2.13). */
const MAX_GENERATIONS = 2;

export function getExam(db: DbLike, id: string): ExamRow {
  const row = db.select().from(exams).where(eq(exams.id, id)).get();
  if (!row) throw new Error('That exam no longer exists.');
  return row;
}

export function examVersions(db: DbLike, examId: string): VersionRow[] {
  return db.select().from(contentVersions).where(eq(contentVersions.ownerId, examId)).orderBy(desc(contentVersions.version)).all();
}

const bodyOf = (version: VersionRow): ExamContentBody => version.body as ExamContentBody;
/** The parts of a body the solver and the key comparison read, in the shape they already know. */
const asLesson = (body: ExamContentBody): LessonOutput => ({ exercises: body.exercises, review_items: [] }) as unknown as LessonOutput;

export function examLevel(db: DbLike, exam: ExamRow): LevelRow {
  const level = db.select().from(levels).where(eq(levels.id, exam.levelId)).get();
  if (!level) throw new Error("That exam's level no longer exists.");
  return level;
}

/** A level's ideas that still count, in course order. */
export function levelNodes(db: DbLike, levelId: string): NodeRow[] {
  const unitOrder = new Map(db.select({ id: units.id, order: units.order }).from(units).where(eq(units.levelId, levelId)).all().map((u) => [u.id, u.order]));
  return db
    .select()
    .from(nodes)
    .where(eq(nodes.levelId, levelId))
    .orderBy(asc(nodes.order))
    .all()
    .filter((n) => n.state !== 'retired')
    .sort((a, b) => (unitOrder.get(a.unitId) ?? 0) - (unitOrder.get(b.unitId) ?? 0) || a.order - b.order);
}

/** Every question of the level the learner has been given: its lessons' practice and review items, and earlier exams. */
function seenPrompts(db: DbLike, exam: ExamRow): string[] {
  const lessonIds = db.select({ id: lessons.id }).from(lessons).where(eq(lessons.levelId, exam.levelId)).all().map((l) => l.id);
  const owners = [...lessonIds, exam.id];
  const versions = db
    .select()
    .from(contentVersions)
    .where(and(inArray(contentVersions.ownerId, owners), inArray(contentVersions.status, ['published', 'superseded'])))
    .all()
    // Within one run, a corrected version must not count against the version it corrects.
    .filter((v) => v.ownerId !== exam.id || v.verification.run !== exam.run);
  const out = new Set<string>();
  for (const v of versions) {
    const body = v.body as Partial<LessonOutput>;
    for (const e of body.exercises ?? []) out.add(e.prompt_md);
    for (const r of body.review_items ?? []) if (r.prompt_md) out.add(r.prompt_md);
  }
  return [...out];
}

const canDoIds = (level: LevelRow): string[] => level.canDo.map((_, i) => `cd${i + 1}`);

/** The languages a level's lessons have asked for code in, from the lessons the learner was given. */
function taughtLanguages(db: DbLike, levelId: string): string[] {
  const lessonIds = db.select({ id: lessons.id }).from(lessons).where(eq(lessons.levelId, levelId)).all().map((l) => l.id);
  if (lessonIds.length === 0) return [];
  const versions = db
    .select({ body: contentVersions.body })
    .from(contentVersions)
    .where(and(inArray(contentVersions.ownerId, lessonIds), inArray(contentVersions.status, ['published', 'superseded'])))
    .all();
  const out = new Set<string>();
  for (const v of versions) for (const e of ((v.body as { exercises?: { type?: string; language?: unknown }[] } | null)?.exercises ?? [])) if (e?.type === 'code' && typeof e.language === 'string') out.add(e.language);
  return [...out];
}

/** How many sets of tables a brief in SQL is offered at most. */
const MAX_TABLE_SETS = 6;

/** A short, stable name for a piece of text (FNV-1a): the same tables get the same id every time they are looked up. */
function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * The sets of tables a project in SQL may run against: the tables of the SQL exercises in this
 * level's own lessons, as the learner is given them. A lesson with code is published only after
 * an open app window ran it in the sandbox, tables first (`code/queue.ts`), so every set here is
 * known to build. A brief names one of them and cannot bring its own: the server never runs SQL,
 * and tables nobody ran could leave a learner with a project that cannot be started.
 *
 * Only a version that is published now, and whose sandbox check is on record as passed, counts.
 * "Superseded" is not enough: a version that was never run, or that failed its check, is marked
 * superseded too when its lesson is written again.
 */
export function projectTableSets(db: DbLike, levelId: string): ProjectTables[] {
  const lessonIds = db.select({ id: lessons.id }).from(lessons).where(eq(lessons.levelId, levelId)).all().map((l) => l.id);
  if (lessonIds.length === 0) return [];
  const versions = db
    .select({ id: contentVersions.id, body: contentVersions.body, verification: contentVersions.verification })
    .from(contentVersions)
    .where(and(inArray(contentVersions.ownerId, lessonIds), eq(contentVersions.status, 'published')))
    .all()
    .filter((v) => v.verification.code?.status === 'passed')
    .sort((a, b) => a.id.localeCompare(b.id));
  const out = new Map<string, ProjectTables>();
  for (const v of versions) {
    for (const e of ((v.body as { exercises?: { type?: string; setup_sql?: unknown; prompt_md?: unknown }[] } | null)?.exercises ?? [])) {
      if (e?.type !== 'sql' || typeof e.setup_sql !== 'string') continue;
      const setup = e.setup_sql.trim();
      if (!setup || setup.length > PROJECT_TABLES_MAX) continue;
      const id = `tables_${shortHash(setup)}`;
      if (!out.has(id)) out.set(id, { id, setup_sql: setup, from: String(e.prompt_md ?? '').slice(0, 200) });
    }
  }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id)).slice(0, MAX_TABLE_SETS);
}

/**
 * How one level's project may be handed in, worked out from what the level teaches and nothing
 * else: no device and no engine is asked, so a check gives the same answer every time. A level
 * with neither pictures nor code gets `['text']`, and a brief for it is checked exactly as before.
 * SQL is among the languages only when the level is taught by SQL and its lessons have tables to run against.
 */
export function projectHandInOptions(db: DbLike, levelId: string): { kinds: DeliverableKindAvailable[]; languages: ProjectLanguage[]; tables: ProjectTables[] } {
  const nodes = levelNodes(db, levelId);
  const tables = levelTaughtBy(nodes, ['sql']) ? projectTableSets(db, levelId) : [];
  const kinds = levelDeliverables(nodes, tables.length > 0);
  if (!kinds.includes('code')) return { kinds, languages: [], tables: [] };
  const languages: ProjectLanguage[] = [...(levelTaughtBy(nodes, ['code']) ? projectLanguages(taughtLanguages(db, levelId)) : []), ...(tables.length > 0 ? (['sql'] as const) : [])];
  return { kinds, languages, tables };
}

/** What the code checks need to know about an exam, rebuilt from the database each time. */
export function examCheckContext(db: DbLike, exam: ExamRow): ExamCheckContext {
  const level = examLevel(db, exam);
  if (!level.exam) throw new Error("This level's concepts aren't written yet, so it has no exam plan.");
  const own = levelNodes(db, level.id);
  // A capstone has no performance questions: it is one project, handed in the way its brief says.
  // A character to write is among a level exam's only while this installation has stroke data.
  const performance = exam.mode === 'level_exam' ? coursePerformance(own, currentCapabilities().exercise_types) : [];
  const handIn = exam.mode === 'capstone' ? projectHandInOptions(db, level.id) : null;
  const more = handIn && handIn.kinds.length > 1;
  return {
    mode: exam.mode,
    levelKey: level.levelKey,
    nodeKeys: own.map((n) => n.nodeKey),
    canDoIds: canDoIds(level),
    components: level.exam.components.map((c) => ({ id: c.id, strand: c.strand, node_ids: c.node_ids })),
    policy: examPolicy(level.exam),
    seenPrompts: seenPrompts(db, exam).map(normalizePrompt),
    // What the course map teaches by sound or by picture. The device is not asked here: every such
    // question has a written way through, and a check must give the same answer whichever device was seen last.
    // For a capstone: the capability each way of handing in uses, which a brief may name.
    capabilities: handIn ? handIn.kinds.map((k) => DELIVERABLE_CAPABILITY[k]).filter((x): x is string => x !== null) : [...new Set(performance.map((o) => o.requires_capability))],
    performance,
    // Only for a level whose project may be more than something written; every other context is what it always was.
    ...(more ? { deliverables: handIn.kinds, ...(handIn.languages.length > 0 ? { projectLanguages: handIn.languages } : {}), ...(handIn.tables.length > 0 ? { projectTables: handIn.tables } : {}) } : {}),
  };
}

export interface ExamBuildInput {
  mode: ExamMode;
  level: { id: string; name: string; framework_equivalent: string; can_do: { id: string; statement: string }[]; strands: { id: string; label: string }[] };
  nodes: { id: string; title: string; kind: string; claim: string; probe: string; rubric: unknown; transfer_probe: string | null; strand: string }[];
  exam_spec: { format: string; components: { id: string; strand: string; task: string; node_ids: string[]; weight_points: number }[] } | null;
  /** The capstone the course map planned, to be worked out in full. */
  capstone_spec: { title: string; brief_md: string; deliverable: string; rubric: unknown } | null;
  exam_policy: { required_components: string[]; min_items_per_component: number; max_total_minutes: number; pass_rule: Pick<ExamPolicyJson, 'min_overall' | 'min_component' | 'capstone_min_score'> };
  practice_digest: string[];
  skill: { title: string; domain: string | null; goal: string; in_scope: string[]; out_of_scope: unknown[]; safety_notes: string[] };
  learner: LearnerContext;
  /**
   * `performance` lists the sound-input and picture questions this exam may hold: the type, the name to
   * put in `requires_capability`, and the ideas taught that way. It is empty for a course with none,
   * and then `device` and `media_catalog` are left out and the input is what it always was.
   */
  capabilities: { exercise_types: readonly string[]; deliverable_kinds: readonly string[]; performance: ExamPerformanceOption[]; expression_language: string; device?: DeviceSummary | null };
  exercise_catalog: readonly string[];
  /** The picture types on offer, each with its fields, rules and an example. Only when one is. */
  media_catalog?: MediaCatalogEntry[];
  /** A character to write from memory, with its fields, rules, an example and the scripts whose stroke data is installed. Only when it is on offer. */
  stroke_catalog?: StrokeCatalogEntry[];
  /**
   * For a capstone whose level may hand in more than something written: each further way
   * (`upload`, `code`) with its fields, its rules and an example. Left out otherwise, and then
   * `capabilities.deliverable_kinds` is `["text"]` and the input is what it always was.
   */
  deliverable_catalog?: DeliverableCatalogEntry[];
  grounding: null;
  /** 1 for a first exam; higher for a retake, which must be made of new questions. */
  sitting_no: number;
  /** On a regeneration: what the independent reviewer found wrong with the previous attempt. */
  verifier_feedback: VerifierIssueJson[] | string | null;
}

function scopeOf(db: DbLike, skillId: string) {
  const report = latestReport(db, skillId);
  return {
    in_scope: report?.report.in_scope ?? [],
    out_of_scope: [...(report?.report.out_of_scope ?? []), ...(report?.tierNotes ?? []).map((n) => ({ item: n, why: 'A limit set by the app.', where_to_get_it: '' }))],
    safety_notes: report?.report.safety_notes ?? [],
  };
}

function regenerationFeedback(db: DbLike, exam: ExamRow): ExamBuildInput['verifier_feedback'] {
  const rejected = examVersions(db, exam.id).find((v) => v.status === 'rejected' && v.verification.run === exam.run);
  if (!rejected) return null;
  const issues = rejected.verification.review?.issues ?? [];
  return issues.length > 0 ? issues : (rejected.verification.rejected ?? rejected.verification.review?.regenerate_reason ?? null);
}

/** A late result is dropped once the exam has moved on (a newer run, or no longer being written), or its skill changed or went. */
const examRevision = (db: DbLike, examId: string): number => {
  const exam = db.select().from(exams).where(eq(exams.id, examId)).get();
  return exam && exam.status === 'generating' ? skillRevision(db, exam.skillId) * 10_000 + exam.run : -1;
};

export const examBuildTask: AiTask<ExamBuildInput, ExamBuildOutput> = {
  id: 'exam.build',
  promptFile: '09_exam_builder.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => examRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const exam = getExam(db, ctx.ref.id);
    const level = examLevel(db, exam);
    if (!level.exam || !level.capstone) throw new Error("This level's concepts aren't written yet.");
    const skill = getSkill(db, exam.skillId);
    const map = latestMap(db, skill.id, ['approved']);
    const policy = examPolicy(level.exam);
    const own = levelNodes(db, level.id);
    const strandIds = new Set(own.map((n) => n.strand));
    // Sound and picture questions are offered for a level exam only, for the ideas taught that way, and only
    // in forms the device seen most recently could answer. The code checks do not depend on that device.
    const device = latestDeviceSummary(db);
    const performance = exam.mode === 'level_exam' ? offeredPerformance(coursePerformance(own, currentCapabilities().exercise_types), device) : [];
    const types = [...EXAM_TYPES, ...performance.map((o) => o.type)];
    const pictures = mediaCatalog(performance.map((o) => o.type));
    const strokes = strokeCatalogFor('exam', performance.map((o) => o.type));
    // How this level's project may be handed in: something written, and pictures or a program where the level is taught that way.
    const handIn = exam.mode === 'capstone' ? projectHandInOptions(db, level.id) : { kinds: ['text' as const], languages: [], tables: [] };
    const deliverables = deliverableCatalog(handIn.kinds, handIn.languages, handIn.tables);
    return {
      mode: exam.mode,
      level: {
        id: level.levelKey,
        name: level.name,
        framework_equivalent: level.frameworkEquivalent,
        can_do: level.canDo.map((statement, i) => ({ id: `cd${i + 1}`, statement })),
        strands: (map?.outline.strands ?? []).filter((s) => strandIds.has(s.id)).map((s) => ({ id: s.id, label: s.label })),
      },
      nodes: own.map((n) => ({ id: n.nodeKey, title: n.title, kind: n.kind, claim: n.claim, probe: n.probe, rubric: n.rubric, transfer_probe: n.transferProbe, strand: n.strand })),
      exam_spec:
        exam.mode === 'level_exam'
          ? { format: level.exam.format, components: level.exam.components.map((c) => ({ id: c.id, strand: c.strand, task: c.task, node_ids: c.node_ids.filter((k) => own.some((n) => n.nodeKey === k)), weight_points: c.weight_points })) }
          : null,
      capstone_spec: exam.mode === 'capstone' ? { title: level.capstone.title, brief_md: level.capstone.brief_md, deliverable: level.capstone.deliverable, rubric: level.capstone.rubric } : null,
      exam_policy: {
        // Prompt 09 defines this field as the strands that must each have a component. The component
        // IDs themselves, which code's own policy requires, reach the builder through `exam_spec`.
        required_components: [...new Set(level.exam.components.map((c) => c.strand))],
        min_items_per_component: policy.min_items_per_component,
        max_total_minutes: policy.max_total_minutes,
        pass_rule: { min_overall: policy.min_overall, min_component: policy.min_component, capstone_min_score: policy.capstone_min_score },
      },
      // Short wordings only: enough to avoid a repeat, not a copy of the lessons.
      practice_digest: seenPrompts(db, exam).map((p) => p.replace(/\s+/g, ' ').slice(0, 200)).slice(0, 80),
      skill: { title: skill.title, domain: skill.domain, goal: skill.goal, ...scopeOf(db, skill.id) },
      learner: learnerContext(db, skill.profileId),
      capabilities: { exercise_types: types, deliverable_kinds: handIn.kinds, performance, expression_language: currentCapabilities().expression_language, ...(performance.length > 0 ? { device } : {}) },
      exercise_catalog: types,
      ...(pictures.length > 0 ? { media_catalog: pictures } : {}),
      ...(strokes.length > 0 ? { stroke_catalog: strokes } : {}),
      ...(deliverables.length > 0 ? { deliverable_catalog: deliverables } : {}),
      grounding: null,
      sitting_no: exam.run,
      verifier_feedback: regenerationFeedback(db, exam),
    };
  },
  outputSchema: examBuildOutput,
  postValidate(db, ctx, out) {
    const exam = db.select().from(exams).where(eq(exams.id, ctx.ref.id)).get();
    // An exam deleted during the call is left alone here; the commit rejects the result as stale.
    return exam ? checkExamBuild(out, examCheckContext(db, exam)) : [];
  },
  onResult(tx, ctx, out, meta) {
    const exam = getExam(tx, ctx.ref.id);
    const versions = examVersions(tx, exam.id);
    const builds = versions.filter((v) => v.verification.run === exam.run && !v.verification.patchedFrom).length;
    tx.insert(contentVersions)
      .values({
        ...stamp(meta.now),
        skillId: exam.skillId,
        kind: exam.mode === 'capstone' ? 'capstone' : 'exam',
        ownerId: exam.id,
        version: Math.max(0, ...versions.map((v) => v.version)) + 1,
        // The code checks ran in postValidate, so a stored build is already `checked`.
        status: 'checked',
        // A project in SQL is stored with the tables it names, copied from the lesson they come from.
        body: exam.mode === 'capstone' ? fillProjectTables(examBodyOf(out), projectTableSets(tx, exam.levelId)) : examBodyOf(out),
        checks: { passed_at: meta.now },
        verification: { run: exam.run, generation: builds, patchedFrom: null, solve: null, review: null, rejected: null },
        createdByTaskInstance: meta.instanceId,
      })
      .run();
  },
  timeoutMs: 900_000,
};

/** A version can only be verified while it is `checked`; anything else makes a late result stale. */
const versionRevision = (db: DbLike, versionId: string): number =>
  db.select({ status: contentVersions.status }).from(contentVersions).where(eq(contentVersions.id, versionId)).get()?.status === 'checked' ? 0 : -1;

function versionAndExam(db: DbLike, versionId: string): { version: VersionRow; exam: ExamRow } {
  const version = db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get();
  if (!version) throw new Error('That content version no longer exists.');
  return { version, exam: getExam(db, version.ownerId) };
}

function setVerification(tx: Tx, version: VersionRow, patch: Partial<VerificationJson>, now: number): void {
  tx.update(contentVersions).set({ verification: { ...version.verification, ...patch }, updatedAt: now }).where(eq(contentVersions.id, version.id)).run();
}

export interface ExamSolveInput {
  content_kind: 'exam';
  mode: 'solve';
  skill_title: string;
  framework_equivalent: string;
  solve_items: SolveItem[];
}

/** A fresh call answers every exam question without its key (spec/04 §4.7). `ctx.ref` is the content version. */
export const examSolveTask: AiTask<ExamSolveInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => versionRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const { version, exam } = versionAndExam(db, ctx.ref.id);
    return {
      content_kind: 'exam',
      mode: 'solve',
      skill_title: getSkill(db, exam.skillId).title,
      framework_equivalent: examLevel(db, exam).frameworkEquivalent,
      // Built field by field: no keys, rubrics, explanations or node claims.
      solve_items: lessonSolveItems(asLesson(bodyOf(version))),
    };
  },
  outputSchema: verifyOutput,
  postValidate(db, ctx, out) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    return version ? checkSolveOutput(out, lessonSolveItems(asLesson(bodyOf(version)))) : [];
  },
  onResult(tx, ctx, out, meta) {
    const { version } = versionAndExam(tx, ctx.ref.id);
    setVerification(tx, version, { solve: { resolutions: out.resolutions, comparison: compareKeys(asLesson(bodyOf(version)), out.resolutions) } }, meta.now);
  },
};

export interface ExamReviewInput {
  content_kind: 'exam' | 'capstone';
  mode: 'review';
  content: ExamBuildOutput;
  solve_results: { item_id: string; my_answer_md: string; confidence: string }[];
  key_comparison: { item_id: string; agreement: string }[];
  tool_results: ReturnType<typeof examToolResults>;
  scope: ReturnType<typeof scopeOf>;
  learner: { age_range: string; accommodations: string[] };
  framework: { name: unknown; level: string };
  level: { can_do: { id: string; statement: string }[]; nodes: { id: string; claim: string; kind: string }[] };
  grounding: null;
  /** True when this is the one extra review of a version the reviewer's own patches produced. */
  patched_version: boolean;
}

export const examReviewTask: AiTask<ExamReviewInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => versionRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const { version, exam } = versionAndExam(db, ctx.ref.id);
    const skill = getSkill(db, exam.skillId);
    const level = examLevel(db, exam);
    const body = bodyOf(version);
    const resolutions = version.verification.solve?.resolutions ?? [];
    const learner = learnerContext(db, skill.profileId);
    return {
      content_kind: exam.mode === 'capstone' ? 'capstone' : 'exam',
      mode: 'review',
      content: examOutputOf(body),
      solve_results: resolutions,
      // Recomputed against this version's keys, which a patch may have changed.
      key_comparison: compareKeys(asLesson(body), resolutions),
      // A project's review is told how the brief is handed in and what code checked of that.
      tool_results: examToolResults(examCheckContext(db, exam), body.mode === 'capstone' ? body.capstone.deliverable : undefined),
      scope: scopeOf(db, skill.id),
      learner: { age_range: learner.age_range, accommodations: learner.accommodations },
      framework: { name: latestMap(db, skill.id, ['approved'])?.framework ?? null, level: level.frameworkEquivalent },
      level: { can_do: level.canDo.map((statement, i) => ({ id: `cd${i + 1}`, statement })), nodes: levelNodes(db, level.id).map((n) => ({ id: n.nodeKey, claim: n.claim, kind: n.kind })) },
      grounding: null,
      patched_version: !!version.verification.patchedFrom,
    };
  },
  outputSchema: verifyOutput,
  postValidate(db, ctx, out) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    const exam = version && db.select().from(exams).where(eq(exams.id, version.ownerId)).get();
    if (!version || !exam) return [];
    const context = examCheckContext(db, exam);
    return checkExamReviewOutput(out, bodyOf(version), (patched) => checkExamBuild(examOutputOf(patched), context));
  },
  onResult(tx, ctx, out, meta) {
    const { version } = versionAndExam(tx, ctx.ref.id);
    setVerification(tx, version, { review: { verdict: out.verdict!, issues: out.issues, patches: out.patches, regenerate_reason: out.regenerate_reason, checked_summary: out.checked_summary } }, meta.now);
  },
};

function reject(tx: Tx, version: VersionRow, reason: string, now: number): void {
  tx.update(contentVersions).set({ status: 'rejected', verification: { ...version.verification, rejected: reason }, updatedAt: now }).where(eq(contentVersions.id, version.id)).run();
}

function publish(tx: Tx, exam: ExamRow, version: VersionRow, now: number): void {
  tx.update(contentVersions).set({ status: 'superseded', updatedAt: now }).where(and(eq(contentVersions.ownerId, exam.id), eq(contentVersions.status, 'published'))).run();
  tx.update(contentVersions).set({ status: 'published', updatedAt: now }).where(eq(contentVersions.id, version.id)).run();
  tx.update(exams).set({ status: 'ready', currentVersionId: version.id, failure: null, updatedAt: now }).where(eq(exams.id, exam.id)).run();
}

/**
 * Applies what a finished review decided, with no AI call: publish on a pass, store the patched
 * version on a fix, reject otherwise. A patched version must pass its one extra review as it is.
 */
export function applyExamReviewDecision(tx: Tx, examId: string, now: number): void {
  const exam = getExam(tx, examId);
  const version = examVersions(tx, examId)[0];
  const review = version?.verification.review;
  if (!version || version.status !== 'checked' || !review) return;

  if (review.verdict === 'pass') return publish(tx, exam, version, now);
  if (review.verdict === 'regenerate') return reject(tx, version, review.regenerate_reason ?? 'The reviewer asked for a new version.', now);
  if (version.verification.patchedFrom) return reject(tx, version, 'The corrected version did not pass its second review.', now);

  const patched = applyExamPatches(bodyOf(version), review.patches);
  const problems = patched.body ? checkExamBuild(examOutputOf(patched.body), examCheckContext(tx, exam)) : patched.problems;
  if (!patched.body || problems.length > 0) return reject(tx, version, `The reviewer's corrections could not be applied: ${problems[0] ?? 'unknown problem'}`, now);
  // A corrected brief in SQL keeps (or is given again) exactly the tables it names.
  const corrected = exam.mode === 'capstone' ? fillProjectTables(patched.body, projectTableSets(tx, exam.levelId)) : patched.body;

  tx.update(contentVersions).set({ status: 'superseded', updatedAt: now }).where(eq(contentVersions.id, version.id)).run();
  tx.insert(contentVersions)
    .values({
      ...stamp(now),
      skillId: exam.skillId,
      kind: version.kind,
      ownerId: exam.id,
      version: version.version + 1,
      status: 'checked',
      body: corrected,
      checks: { passed_at: now, patched_from: version.id },
      // The blind solutions carry over; the comparison is recomputed against the corrected keys.
      verification: {
        run: version.verification.run,
        generation: version.verification.generation,
        patchedFrom: version.id,
        solve: version.verification.solve && { resolutions: version.verification.solve.resolutions, comparison: compareKeys(asLesson(corrected), version.verification.solve.resolutions) },
        review: null,
        rejected: null,
      },
    })
    .run();
}

export type ExamStep = { step: 'build' } | { step: 'solve'; versionId: string } | { step: 'review'; versionId: string } | { step: 'done' } | { step: 'fail'; reason: string };

/** What an exam needs next. Decisions already made must be applied first (`applyExamReviewDecision`). */
export function nextExamStep(db: DbLike, examId: string): ExamStep {
  const exam = getExam(db, examId);
  const run = examVersions(db, examId).filter((v) => v.verification.run === exam.run);
  const latest = run[0];
  if (!latest) return { step: 'build' };
  if (latest.status === 'published') return { step: 'done' };
  if (latest.status === 'rejected') {
    const builds = run.filter((v) => !v.verification.patchedFrom).length;
    return builds >= MAX_GENERATIONS ? { step: 'fail', reason: EXAM_NOT_VERIFIED } : { step: 'build' };
  }
  if (latest.status !== 'checked') return { step: 'fail', reason: `The newest version is ${latest.status}.` };
  if (!latest.verification.solve) return { step: 'solve', versionId: latest.id };
  if (!latest.verification.review) return { step: 'review', versionId: latest.id };
  return { step: 'fail', reason: 'A review decision was not applied.' };
}

/**
 * A capstone brief has no keyed questions, so there is nothing for a blind solver to answer. Code
 * records that, and the brief goes straight to its review.
 */
export function skipCapstoneSolve(tx: Tx, versionId: string, now: number): void {
  const { version, exam } = versionAndExam(tx, versionId);
  if (exam.mode === 'capstone' && version.status === 'checked' && !version.verification.solve) setVerification(tx, version, { solve: { resolutions: [], comparison: [] } }, now);
}

/** Starts a new run: a first exam, another try after a failure, or a retake made of new questions. */
export function startExamRun(tx: Tx, examId: string, now: number): void {
  const exam = getExam(tx, examId);
  tx.update(exams).set({ run: exam.run + 1, status: 'generating', failure: null, updatedAt: now }).where(eq(exams.id, examId)).run();
}

/** Writing failed. An exam that already has a published version stays usable; the failure is shown beside it. */
export function failExam(tx: Tx, examId: string, reason: string, now: number): void {
  const exam = getExam(tx, examId);
  const published = examVersions(tx, examId).some((v) => v.status === 'published');
  tx.update(exams).set({ status: published && exam.currentVersionId ? 'ready' : 'queued', failure: reason.slice(0, 600), updatedAt: now }).where(eq(exams.id, examId)).run();
}
