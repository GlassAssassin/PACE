// The app's tables (spec/05). Each phase adds its tables through a new migration.
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type {
  AssumedCoverJson,
  AssumedPrerequisiteJson,
  CanDoRatingJson,
  CourseImportSummaryJson,
  CourseOutlineJson,
  CriterionResultJson,
  ExamAnswerJson,
  ProjectDraftJson,
  ExamDraftJson,
  ExamTimingJson,
  ExamComponentScoreJson,
  ExamPolicyJson,
  ExamResultJson,
  FsrsCardJson,
  FsrsLogJson,
  FsrsRating,
  Grade,
  GuardrailMatchJson,
  KnowledgeKind,
  LevelCapstoneJson,
  LevelExamJson,
  MasteryPolicyJson,
  NodeContrastJson,
  NodeEdgesJson,
  NodePracticeJson,
  NodeVizJson,
  PlacementAnswerJson,
  PlacementResultJson,
  PlacementSummaryJson,
  IntakeJson,
  PlaybookJson,
  ReplanDecisionJson,
  ReplanProposalJson,
  ReportEvalCaseJson,
  ReportReason,
  ReceiptKind,
  RubricCriterionJson,
  TeachabilityReportJson,
  TeachabilityTier,
  TeachingPlanEntryJson,
  TraitId,
  AdaptationWording,
  NoteReplyJson,
  TraitJson,
  LevelGapReason,
  LevelGapStatus,
  UnitCheckAnswerJson,
  UnitCheckAssumedJson,
  UnitCheckResultJson,
  VerificationJson,
} from './courseTypes';

export * from './courseTypes';

/** Every table has a ULID `id` plus created/updated timestamps in epoch milliseconds. */
const base = {
  id: text('id').primaryKey(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
};

export interface ProfileSettings {
  theme?: 'system' | 'light' | 'dark';
  textScale?: number;
  dyslexiaFont?: boolean;
  reducedMotion?: boolean;
  extendedTime?: boolean;
  momentumLines?: boolean;
  focusProfile?: boolean;
  keepRecordings?: boolean;
  /** The daily reminder of the installed app (Phase 6, Part 6a): off unless turned on. Read with `readReminder`. */
  reminder?: { enabled: boolean; time: string };
}

export const profiles = sqliteTable('profiles', {
  ...base,
  displayName: text('display_name').notNull(),
  ageRange: text('age_range').notNull(),
  instructionLanguage: text('instruction_language').notNull(),
  timezone: text('timezone').notNull(),
  dailyMinutesDefault: integer('daily_minutes_default').notNull(),
  settings: text('settings_json', { mode: 'json' }).$type<ProfileSettings>().notNull(),
  /** Bumped whenever profile-level state that tasks read changes; used for stale-result checks. */
  revision: integer('revision').notNull().default(0),
});

/** 'none': the owner has not chosen an engine yet. A new installation starts there. */
export type AdapterId = 'none' | 'claude_code' | 'anthropic_api' | 'openai_compatible' | 'mock';
export interface TierMap {
  deep: string;
  standard: string;
  fast: string;
}

/**
 * Settings of the two web-API engines. Their keys are never here: the server keeps them in a file of
 * their own, protected by Windows for this user account (`engineKeys.ts`).
 */
export interface ApiEngineSettings {
  /** Model per tier for the Anthropic API engine. */
  anthropicModels: TierMap;
  /** The OpenAI-compatible service's base address, such as https://api.openai.com/v1. Null until set. */
  openaiBaseUrl: string | null;
  /** Model per tier for the OpenAI-compatible engine. Empty until the owner names them. */
  openaiModels: TierMap;
  /** True when the owner says those models can look at pictures. */
  openaiImages: boolean;
}

export const DEFAULT_API_ENGINES: ApiEngineSettings = {
  anthropicModels: { deep: 'claude-opus-5-5', standard: 'claude-sonnet-5-5', fast: 'claude-haiku-5-5' },
  openaiBaseUrl: null,
  openaiModels: { deep: '', standard: '', fast: '' },
  openaiImages: false,
};

/** One row (id = "default"): which AI engine runs tasks, and its limits. */
export const engineConfig = sqliteTable('engine_config', {
  ...base,
  adapter: text('adapter').$type<AdapterId>().notNull(),
  claudePath: text('claude_path'),
  tierMap: text('tier_map_json', { mode: 'json' }).$type<TierMap>().notNull(),
  /** Null on a row from before the API engines existed; read through `apiEngines()`. */
  apiEngines: text('api_engines_json', { mode: 'json' }).$type<ApiEngineSettings>(),
  concurrency: integer('concurrency').notNull(),
  dailyCallCap: integer('daily_call_cap').notNull(),
  dailyOutputTokenCap: integer('daily_output_token_cap').notNull(),
});

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'stale';

export const taskInstances = sqliteTable(
  'task_instances',
  {
    ...base,
    taskId: text('task_id').notNull(),
    profileId: text('profile_id'),
    refKind: text('ref_kind').notNull(),
    refId: text('ref_id').notNull(),
    inputRevision: integer('input_revision').notNull(),
    promptVersion: text('prompt_version').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    status: text('status').$type<TaskStatus>().notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    attempts: integer('attempts').notNull().default(0),
    errors: text('errors_json', { mode: 'json' }).$type<string[]>(),
    output: text('output_json', { mode: 'json' }).$type<unknown>(),
    jobId: text('job_id'),
  },
  (t) => [
    uniqueIndex('task_instances_idem').on(t.idempotencyKey),
    index('task_instances_ref').on(t.refKind, t.refId),
    index('task_instances_profile').on(t.profileId),
  ],
);

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'paused';

export const generationJobs = sqliteTable(
  'generation_jobs',
  {
    ...base,
    profileId: text('profile_id'),
    kind: text('kind').notNull(),
    refKind: text('ref_kind').notNull(),
    refId: text('ref_id').notNull(),
    params: text('params_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    priority: integer('priority').notNull(),
    stage: text('stage').notNull(),
    progress: integer('progress').notNull(),
    status: text('status').$type<JobStatus>().notNull(),
    reservedCalls: integer('reserved_calls').notNull(),
    usedCalls: integer('used_calls').notNull(),
    error: text('error'),
    cancelRequested: integer('cancel_requested', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('generation_jobs_status').on(t.status), index('generation_jobs_profile').on(t.profileId)],
);

export interface CallUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

/**
 * `sending` is a call still in flight: its row exists from the moment the request body is written.
 * `not_started` means no model call was made (Claude Code missing or signed out), so it used nothing.
 */
export type CallStatus = 'sending' | 'ok' | 'invalid_output' | 'adapter_error' | 'rate_limited' | 'cancelled' | 'not_started';

/** One row per AI call. Bodies live in files under media/logs, referenced by hash (spec/12 §12.3). */
export const aiCallLog = sqliteTable(
  'ai_call_log',
  {
    ...base,
    taskInstanceId: text('task_instance_id'),
    profileId: text('profile_id'),
    taskId: text('task_id').notNull(),
    adapter: text('adapter').notNull(),
    model: text('model'),
    promptVersion: text('prompt_version').notNull(),
    attempt: integer('attempt').notNull(),
    requestRef: text('request_ref'),
    responseRef: text('response_ref'),
    usage: text('usage_json', { mode: 'json' }).$type<CallUsage>(),
    durationMs: integer('duration_ms'),
    status: text('status').$type<CallStatus>().notNull(),
    error: text('error'),
  },
  (t) => [index('ai_call_log_created').on(t.createdAt), index('ai_call_log_profile').on(t.profileId)],
);

/** Maps the model's short scoped IDs (n12, e3) to database IDs, per resource. */
export const idMap = sqliteTable(
  'id_map',
  {
    ...base,
    scopeKind: text('scope_kind').notNull(),
    scopeId: text('scope_id').notNull(),
    modelKey: text('model_key').notNull(),
    entityId: text('entity_id').notNull(),
  },
  (t) => [uniqueIndex('id_map_key').on(t.scopeKind, t.scopeId, t.modelKey)],
);

// ---- Skills and courses (spec/05 §5.4). Everything hangs off a skill and is removed with it. ----

export type SkillStatus = 'intake' | 'declined' | 'mapping' | 'review_map' | 'placement' | 'active' | 'paused' | 'mastered' | 'retired';

const skillRef = () =>
  text('skill_id')
    .notNull()
    .references(() => skills.id, { onDelete: 'cascade' });

export const skills = sqliteTable(
  'skills',
  {
    ...base,
    profileId: text('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    requestText: text('request_text').notNull(),
    goal: text('goal').notNull(),
    targetLevel: text('target_level'),
    /** A local calendar date, YYYY-MM-DD, or null. */
    deadline: text('deadline'),
    dailyMinutes: integer('daily_minutes').notNull(),
    daysPerWeek: integer('days_per_week').notNull(),
    equipmentReported: text('equipment_reported').notNull(),
    priorExperience: text('prior_experience').notNull(),
    domain: text('domain'),
    status: text('status').$type<SkillStatus>().notNull(),
    /** When the learner accepted the scope the teachability check set. */
    scopeConfirmedAt: integer('scope_confirmed_at'),
    /** Bumped whenever something a task reads about the skill changes; stale results are rejected. */
    revision: integer('revision').notNull().default(0),
    /**
     * Bumped whenever the learner adds or removes material of their own (`skill_materials`). The tasks that are given
     * material read it with their revision, so a result written from material that has since changed is refused.
     * It only grows, and also numbers the materials (`m3`), so a number is never used twice in a skill.
     */
    materialRevision: integer('material_revision').notNull().default(0),
  },
  (t) => [index('skills_profile').on(t.profileId)],
);

export const teachabilityReports = sqliteTable(
  'teachability_reports',
  {
    ...base,
    skillId: skillRef(),
    /** The tier in effect, after code applied the score rules and the guardrail. */
    tier: text('tier').$type<TeachabilityTier>().notNull(),
    /** What the model answered, kept so an override is visible. */
    modelTier: text('model_tier').$type<TeachabilityTier>().notNull(),
    overallScore: integer('overall_score').notNull(),
    report: text('report_json', { mode: 'json' }).$type<TeachabilityReportJson>().notNull(),
    guardrailMatches: text('guardrail_matches_json', { mode: 'json' }).$type<GuardrailMatchJson[]>().notNull(),
    /** Plain sentences on why code changed the tier, if it did. */
    tierNotes: text('tier_notes_json', { mode: 'json' }).$type<string[]>().notNull(),
    taskInstanceId: text('task_instance_id'),
  },
  (t) => [index('teachability_reports_skill').on(t.skillId)],
);

export const equipmentItems = sqliteTable(
  'equipment_items',
  {
    ...base,
    skillId: skillRef(),
    name: text('name').notNull(),
    required: integer('required', { mode: 'boolean' }).notNull(),
    /** true: has it. false: will get it. null: not answered yet. */
    userHas: integer('user_has', { mode: 'boolean' }),
    alternativeNote: text('alternative_note'),
    order: integer('order').notNull(),
  },
  (t) => [index('equipment_items_skill').on(t.skillId)],
);

export type CourseMapStatus = 'draft' | 'approved' | 'superseded';

export const courseMaps = sqliteTable(
  'course_maps',
  {
    ...base,
    skillId: skillRef(),
    version: integer('version').notNull(),
    status: text('status').$type<CourseMapStatus>().notNull(),
    title: text('title').notNull(),
    outline: text('outline_json', { mode: 'json' }).$type<CourseOutlineJson>().notNull(),
    framework: text('framework_json', { mode: 'json' }).$type<CourseOutlineJson['framework']>().notNull(),
    /** Where the learner starts. The outline suggests it; placement may move it. */
    startLevelKey: text('start_level_key').notNull(),
    approvedAt: integer('approved_at'),
    /** The learner's change request that produced this version, if any. */
    ownerFeedback: text('owner_feedback'),
    taskInstanceId: text('task_instance_id'),
  },
  (t) => [uniqueIndex('course_maps_version').on(t.skillId, t.version)],
);

export type LevelMapState = 'outline' | 'mapped';

export const levels = sqliteTable(
  'levels',
  {
    ...base,
    mapId: text('map_id')
      .notNull()
      .references(() => courseMaps.id, { onDelete: 'cascade' }),
    skillId: skillRef(),
    levelKey: text('level_key').notNull(),
    order: integer('order').notNull(),
    name: text('name').notNull(),
    frameworkEquivalent: text('framework_equivalent').notNull(),
    canDo: text('can_do_json', { mode: 'json' }).$type<string[]>().notNull(),
    estHours: real('est_hours').notNull(),
    hoursBasis: text('hours_basis').notNull(),
    inScopeNote: text('in_scope_note').notNull(),
    /** `outline` until the level's concept nodes have been written. */
    mapState: text('map_state').$type<LevelMapState>().notNull(),
    mappedAt: integer('mapped_at'),
    exam: text('exam_json', { mode: 'json' }).$type<LevelExamJson>(),
    capstone: text('capstone_json', { mode: 'json' }).$type<LevelCapstoneJson>(),
    assumedPrerequisites: text('assumed_prerequisites_json', { mode: 'json' }).$type<AssumedPrerequisiteJson[]>(),
    /** Only for a level mapped below the start: which of its concepts teach each statement a later level takes for granted. */
    assumedCover: text('assumed_cover_json', { mode: 'json' }).$type<AssumedCoverJson[]>(),
    mapNotes: text('map_notes_json', { mode: 'json' }).$type<{ uncertain_items: string[]; warnings: string[] }>(),
  },
  (t) => [uniqueIndex('levels_key').on(t.mapId, t.levelKey), index('levels_skill').on(t.skillId)],
);

export const units = sqliteTable(
  'units',
  {
    ...base,
    levelId: text('level_id')
      .notNull()
      .references(() => levels.id, { onDelete: 'cascade' }),
    skillId: skillRef(),
    unitKey: text('unit_key').notNull(),
    order: integer('order').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    type: text('type').notNull(),
    strands: text('strands_json', { mode: 'json' }).$type<string[]>().notNull(),
  },
  (t) => [uniqueIndex('units_key').on(t.levelId, t.unitKey), index('units_skill').on(t.skillId)],
);

export type NodeState = 'untouched' | 'frontier' | 'learning' | 'mastered' | 'decaying' | 'retired';

export const nodes = sqliteTable(
  'nodes',
  {
    ...base,
    skillId: skillRef(),
    levelId: text('level_id')
      .notNull()
      .references(() => levels.id, { onDelete: 'cascade' }),
    unitId: text('unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    /** The model's short ID (n12), unique within the skill. Edges refer to these keys. */
    nodeKey: text('node_key').notNull(),
    version: integer('version').notNull().default(1),
    order: integer('order').notNull(),
    title: text('title').notNull(),
    kind: text('kind').$type<KnowledgeKind>().notNull(),
    claim: text('claim').notNull(),
    probe: text('probe').notNull(),
    rubric: text('rubric_json', { mode: 'json' }).$type<RubricCriterionJson[]>().notNull(),
    transferProbe: text('transfer_probe'),
    /**
     * The same transfer question as a sound or a picture question, for an idea that is taught that
     * way: written with the course map, stored as written, and checked before it is ever asked
     * (packages/core, `transfer/form.ts`). Null for an idea with none, and on every older course.
     */
    transferItem: text('transfer_item_json', { mode: 'json' }).$type<unknown>(),
    /** When the learner last said "not now" to this idea's transfer question. It is not offered again for a while. */
    transferSkippedAt: integer('transfer_skipped_at'),
    edges: text('edges_json', { mode: 'json' }).$type<NodeEdgesJson>().notNull(),
    threshold: integer('threshold', { mode: 'boolean' }).notNull(),
    strand: text('strand').notNull(),
    viz: text('viz_json', { mode: 'json' }).$type<NodeVizJson>(),
    contrast: text('contrast_json', { mode: 'json' }).$type<NodeContrastJson>(),
    practice: text('practice_json', { mode: 'json' }).$type<NodePracticeJson>(),
    masteryPolicy: text('mastery_policy_json', { mode: 'json' }).$type<MasteryPolicyJson>().notNull(),
    estMinutes: integer('est_minutes').notNull(),
    exerciseTypes: text('exercise_types_json', { mode: 'json' }).$type<string[]>().notNull(),
    toolsRequired: text('tools_required_json', { mode: 'json' }).$type<string[]>().notNull(),
    misconceptionsAddressed: text('misconceptions_addressed_json', { mode: 'json' }).$type<string[]>().notNull(),
    /**
     * Only in a course planned from the learner's own material: the passages (`m3p14`) the planner wrote this
     * concept from, or `model_knowledge`. Its lesson is given exactly those passages. Null for every other concept.
     */
    sources: text('sources_json', { mode: 'json' }).$type<string[]>(),
    state: text('state').$type<NodeState>().notNull(),
    retired: text('retired_json', { mode: 'json' }).$type<{ reason: string; at: number }>(),
  },
  (t) => [uniqueIndex('nodes_key').on(t.skillId, t.nodeKey), index('nodes_unit').on(t.unitId), index('nodes_level').on(t.levelId)],
);

// ---- Lessons and content versions (spec/05 §5.5). A version's body never changes once stored. ----

export type LessonStatus = 'queued' | 'generating' | 'ready' | 'started' | 'done' | 'invalidated';

export const lessons = sqliteTable(
  'lessons',
  {
    ...base,
    skillId: skillRef(),
    levelId: text('level_id')
      .notNull()
      .references(() => levels.id, { onDelete: 'cascade' }),
    unitId: text('unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    /** The short ID the builder is given (les3), unique within the skill. */
    lessonKey: text('lesson_key').notNull(),
    /** Position within the level. */
    order: integer('order').notNull(),
    purpose: text('purpose').$type<'new' | 'remediation'>().notNull(),
    nodeKeys: text('node_keys_json', { mode: 'json' }).$type<string[]>().notNull(),
    title: text('title'),
    targetMinutes: integer('target_minutes').notNull(),
    /** Added up by code from the published version's segments. */
    estMinutes: real('est_minutes'),
    teachingPlan: text('teaching_plan_json', { mode: 'json' }).$type<TeachingPlanEntryJson[]>().notNull(),
    currentVersionId: text('current_version_id'),
    status: text('status').$type<LessonStatus>().notNull(),
    /** Why the last attempt to write this lesson failed, in plain words. */
    failure: text('failure'),
    /** Counts generation requests. Versions record the run they belong to. */
    run: integer('run').notNull().default(0),
    revision: integer('revision').notNull().default(0),
  },
  (t) => [uniqueIndex('lessons_key').on(t.skillId, t.lessonKey), index('lessons_level').on(t.levelId)],
);

/** `pretest`: the questions of a unit's quick check, and the review questions for what it finds already known. */
export type ContentKind = 'lesson' | 'placement' | 'proof' | 'exam' | 'capstone' | 'transfer' | 'review_item' | 'pretest' | 'probe';
export type ContentStatus = 'draft' | 'checked' | 'pending_verification' | 'verified' | 'published' | 'superseded' | 'rejected';

export const contentVersions = sqliteTable(
  'content_versions',
  {
    ...base,
    skillId: skillRef(),
    kind: text('kind').$type<ContentKind>().notNull(),
    /** The row this is a version of: a lesson for now. */
    ownerId: text('owner_id').notNull(),
    version: integer('version').notNull(),
    status: text('status').$type<ContentStatus>().notNull(),
    body: text('body_json', { mode: 'json' }).$type<unknown>().notNull(),
    checks: text('checks_json', { mode: 'json' }).$type<unknown>(),
    verification: text('verification_json', { mode: 'json' }).$type<VerificationJson>().notNull(),
    createdByTaskInstance: text('created_by_task_instance'),
  },
  (t) => [uniqueIndex('content_versions_owner').on(t.ownerId, t.version), index('content_versions_skill').on(t.skillId)],
);

// ---- Taking a lesson: progress, attempts and receipts (spec/05 §5.6; DECISIONS §2.8) ----

/** Where a learner is in one lesson. The lesson's content version is fixed when they start it. */
export const lessonProgress = sqliteTable(
  'lesson_progress',
  {
    ...base,
    lessonId: text('lesson_id')
      .notNull()
      .references(() => lessons.id, { onDelete: 'cascade' }),
    skillId: skillRef(),
    profileId: text('profile_id').notNull(),
    contentVersionId: text('content_version_id').notNull(),
    /** Seeds every shuffle and generated problem in this lesson, so a reload shows the same thing. */
    seed: text('seed').notNull(),
    stepIndex: integer('step_index').notNull().default(0),
    state: text('state_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    completedAt: integer('completed_at'),
  },
  (t) => [uniqueIndex('lesson_progress_lesson').on(t.lessonId), index('lesson_progress_skill').on(t.skillId)],
);

export type AttemptContext = 'practice' | 'ladder' | 'verify' | 'review' | 'placement' | 'proof' | 'exam' | 'capstone' | 'transfer';

/** One answer the learner submitted, stored before it is graded. */
export const attempts = sqliteTable(
  'attempts',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    lessonId: text('lesson_id'),
    contentVersionId: text('content_version_id').notNull(),
    /** The exercise or review item inside that version, or a generated ladder instance. */
    itemId: text('item_id').notNull(),
    nodeKey: text('node_key').notNull(),
    context: text('context').$type<AttemptContext>().notNull(),
    response: text('response_json', { mode: 'json' }).$type<unknown>().notNull(),
    /** The generated problem this answer was for, when it came from a variant template. */
    variant: text('variant_json', { mode: 'json' }).$type<unknown>(),
    hintsUsed: integer('hints_used').notNull().default(0),
    told: integer('told', { mode: 'boolean' }).notNull().default(false),
    timeMs: integer('time_ms'),
    /** 90, 70, 50 or 25; null when the learner skipped the pick or none was asked. */
    confidence: integer('confidence'),
    /** What code's own grader found, for the closed types and numeric checks. */
    result: text('result_json', { mode: 'json' }).$type<unknown>(),
    submittedAt: integer('submitted_at').notNull(),
  },
  (t) => [index('attempts_lesson').on(t.lessonId), index('attempts_skill').on(t.skillId)],
);

/** Append-only. No receipt, no mastery; a receipt is never updated or deleted while its skill exists. */
export const receipts = sqliteTable(
  'receipts',
  {
    ...base,
    idempotencyKey: text('idempotency_key').notNull(),
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    attemptId: text('attempt_id').notNull(),
    nodeKey: text('node_key').notNull(),
    contentVersionId: text('content_version_id').notNull(),
    itemId: text('item_id').notNull(),
    kind: text('kind').$type<ReceiptKind>().notNull(),
    /** The learner's own words, as graded. */
    production: text('production').notNull(),
    confidence: integer('confidence'),
    /** The grade in effect: the lower of the model's and the one code derives from the criteria. */
    grade: text('grade').$type<Grade>().notNull(),
    modelGrade: text('model_grade').$type<Grade>().notNull(),
    /** again | hard | good | easy; null for ungradable and relearn receipts, which never touch the schedule. */
    rating: text('rating').$type<FsrsRating>(),
    score: real('score').notNull(),
    errorClass: text('error_class').$type<'slip' | 'conceptual'>(),
    criteria: text('criteria_json', { mode: 'json' }).$type<CriterionResultJson[]>().notNull(),
    misconceptions: text('misconceptions_json', { mode: 'json' }).$type<string[]>().notNull(),
    rubricNotes: text('rubric_notes').notNull(),
    probeGap: text('probe_gap_json', { mode: 'json' }).$type<string[]>().notNull(),
    feedbackLine: text('feedback_line').notNull(),
    ungradableReason: text('ungradable_reason'),
    /** Provider, model and prompt version of the grader. */
    graderIdentity: text('grader_identity').notNull(),
    /** Why this receipt should be looked at again: a grade the criteria contradict, or two graders who disagreed. */
    flags: text('flags_json', { mode: 'json' }).$type<string[]>().notNull(),
    hintsUsed: integer('hints_used').notNull().default(0),
    told: integer('told', { mode: 'boolean' }).notNull().default(false),
    attemptNo: integer('attempt_no').notNull().default(1),
  },
  (t) => [uniqueIndex('receipts_idem').on(t.idempotencyKey), index('receipts_node').on(t.skillId, t.nodeKey), index('receipts_attempt').on(t.attemptId)],
);

// ---- Spaced reviews (spec/05 §5.6; spec/09 §9.8) ----

/** One card per node a learner has encoded: its memory state and when it is next due. */
export const reviewCards = sqliteTable(
  'review_cards',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    nodeKey: text('node_key').notNull(),
    /** The lesson version whose review item this card asks. */
    contentVersionId: text('content_version_id').notNull(),
    reviewItemId: text('review_item_id').notNull(),
    /**
     * What the card asks at its next review. `prompt`: a free-recall question. `variant_template`: a freshly
     * generated problem each time. `exercise`: one of the lesson's own sound-input or picture exercises.
     */
    source: text('source').$type<'prompt' | 'variant_template' | 'exercise'>().notNull(),
    fsrs: text('fsrs_json', { mode: 'json' }).$type<FsrsCardJson>().notNull(),
    /** When the next review is due: the scheduler's date, or the first-month cap if that is sooner. */
    dueAt: integer('due_at').notNull(),
    reviewsDone: integer('reviews_done').notNull().default(0),
    suspended: integer('suspended', { mode: 'boolean' }).notNull().default(false),
    /** Which scheduler wrote `fsrs`, so a later change can tell old states from new. */
    scheduler: text('scheduler').notNull(),
  },
  (t) => [uniqueIndex('review_cards_node').on(t.skillId, t.nodeKey), index('review_cards_due').on(t.profileId, t.dueAt)],
);

/** One row per scheduled review: what the scheduler was told and what it decided. */
export const reviewLogs = sqliteTable(
  'review_logs',
  {
    ...base,
    cardId: text('card_id')
      .notNull()
      .references(() => reviewCards.id, { onDelete: 'cascade' }),
    skillId: skillRef(),
    receiptId: text('receipt_id').notNull(),
    rating: text('rating').$type<FsrsRating>().notNull(),
    log: text('log_json', { mode: 'json' }).$type<FsrsLogJson>().notNull(),
    reviewedAt: integer('reviewed_at').notNull(),
    doseCapped: integer('dose_capped', { mode: 'boolean' }).notNull(),
    measuredMs: integer('measured_ms'),
  },
  (t) => [index('review_logs_card').on(t.cardId), uniqueIndex('review_logs_receipt').on(t.receiptId)],
);

export type SessionMode = 'quick' | 'standard' | 'deep';

/** One sitting of reviews, across every skill of a profile. */
export const reviewSessions = sqliteTable(
  'review_sessions',
  {
    ...base,
    profileId: text('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    mode: text('mode').$type<SessionMode>().notNull(),
    plannedMinutes: integer('planned_minutes').notNull(),
    /** The cards planned for this sitting, in the order they were ranked. */
    cardIds: text('card_ids_json', { mode: 'json' }).$type<string[]>().notNull(),
    state: text('state_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    /** 'check': a "Need more information" sitting, where the "how sure" pick cannot be skipped. Null for an ordinary one. */
    purpose: text('purpose').$type<'check'>(),
    endedAt: integer('ended_at'),
  },
  (t) => [index('review_sessions_profile').on(t.profileId)],
);

// ---- Placement (spec/09 §9.4) ----

/** `checklist` → `preparing` (questions being written) → `walking` → `summarizing` → `done`; or `skipped`. */
export type PlacementStatus = 'checklist' | 'preparing' | 'walking' | 'summarizing' | 'done' | 'skipped';

/** One placement per skill: the can-do checklist, the walk over the outline, and what code made of it. */
export const placementSessions = sqliteTable(
  'placement_sessions',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    mapId: text('map_id').notNull(),
    status: text('status').$type<PlacementStatus>().notNull(),
    /** The can-do ratings, by statement ID (`<level>#<n>`). */
    ratings: text('ratings_json', { mode: 'json' }).$type<Record<string, CanDoRatingJson>>().notNull(),
    /** The level index the walk starts from, worked out from the ratings. */
    guess: integer('guess').notNull().default(0),
    /** The content version that holds the questions, once they are written and checked. */
    contentVersionId: text('content_version_id'),
    answers: text('answers_json', { mode: 'json' }).$type<PlacementAnswerJson[]>().notNull(),
    /** The cell whose question is on the learner's screen. It stays put while more questions arrive. */
    offeredCell: text('offered_cell'),
    /** An answer that is stored but not yet graded. */
    pending: text('pending_json', { mode: 'json' }).$type<{ cellId: string; itemId: string; attemptId: string; idk: boolean; error: string | null } | null>(),
    result: text('result_json', { mode: 'json' }).$type<PlacementResultJson | null>(),
    summary: text('summary_json', { mode: 'json' }).$type<PlacementSummaryJson | null>(),
    endedAt: integer('ended_at'),
  },
  (t) => [uniqueIndex('placement_sessions_skill').on(t.skillId)],
);

/**
 * `preparing` (questions being written) → `ready` (on offer, or part answered) → `done`; or
 * `passed_over` (the learner skipped it), or `not_ready` (the questions were not ready when the
 * learner got to the unit, or could not be written: the unit is taught in full).
 */
export type UnitCheckStatus = 'preparing' | 'ready' | 'done' | 'passed_over' | 'not_ready';

/**
 * The quick check at the start of a unit (spec/09 §9.4, stage B): at most one per unit. It asks one
 * question on each concept the learner may already know. While it is `preparing` or `ready`, the
 * unit's lessons are not written, because what they teach depends on its answers.
 */
export const unitChecks = sqliteTable(
  'unit_checks',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    unitId: text('unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    status: text('status').$type<UnitCheckStatus>().notNull(),
    /** The concepts to ask about, in the order they are asked: the deepest first. */
    targets: text('targets_json', { mode: 'json' }).$type<string[]>().notNull(),
    /** What the check also asks about earlier levels (their ids are among `targets`). Null for a check that asks none. */
    assumed: text('assumed_json', { mode: 'json' }).$type<UnitCheckAssumedJson[]>(),
    answers: text('answers_json', { mode: 'json' }).$type<UnitCheckAnswerJson[]>().notNull(),
    /** An answer that is stored but not yet graded. */
    pending: text('pending_json', { mode: 'json' }).$type<{ nodeKey: string; itemId: string; attemptId: string; idk: boolean; error: string | null } | null>(),
    result: text('result_json', { mode: 'json' }).$type<UnitCheckResultJson | null>(),
    endedAt: integer('ended_at'),
  },
  (t) => [uniqueIndex('unit_checks_unit').on(t.unitId), index('unit_checks_skill').on(t.skillId)],
);

/**
 * One row for each statement a level takes for granted that a unit's check has asked about
 * (spec/09 §9.3, item 3). A statement is asked once in a course, so there is one row per statement.
 */
export const levelGaps = sqliteTable(
  'level_gaps',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    /** `below:<level>:<n>`: the level whose map holds the statement, and its place there. */
    assumedId: text('assumed_id').notNull(),
    levelKey: text('level_key').notNull(),
    /** The earlier level that holds what is missing. */
    belowLevelKey: text('below_level_key').notNull(),
    strand: text('strand').notNull(),
    statement: text('statement').notNull(),
    /** The check that asked, and the unit it was for: that unit waits while the gap is `waiting`. */
    checkId: text('check_id').notNull(),
    unitId: text('unit_id')
      .notNull()
      .references(() => units.id, { onDelete: 'cascade' }),
    status: text('status').$type<LevelGapStatus>().notNull(),
    reason: text('reason').$type<LevelGapReason>(),
    /** The concepts of the earlier level that are gone over for it, once its lessons are planned. */
    nodeKeys: text('node_keys_json', { mode: 'json' }).$type<string[]>().notNull(),
    endedAt: integer('ended_at'),
  },
  (t) => [uniqueIndex('level_gaps_statement').on(t.skillId, t.assumedId), index('level_gaps_unit').on(t.unitId)],
);

// ---- The tutor (spec/09 §9.10) and observations ----

/**
 * One conversation with the tutor: beside one lesson, or beside the review questions of one sitting
 * that came from that lesson.
 */
export const tutorThreads = sqliteTable(
  'tutor_threads',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    lessonId: text('lesson_id').notNull(),
    /** Empty for the conversation beside the lesson itself; otherwise the review sitting it belongs to. */
    reviewKey: text('review_key').notNull().default(''),
  },
  (t) => [uniqueIndex('tutor_threads_place').on(t.lessonId, t.reviewKey)],
);

export type TutorRole = 'learner' | 'tutor';

export const tutorMessages = sqliteTable(
  'tutor_messages',
  {
    ...base,
    threadId: text('thread_id')
      .notNull()
      .references(() => tutorThreads.id, { onDelete: 'cascade' }),
    skillId: skillRef(),
    role: text('role').$type<TutorRole>().notNull(),
    /** What was said, as the learner saw it. */
    text: text('text').notNull(),
    /** The quick button that started a learner turn, if one did. */
    button: text('button'),
    /** The lesson step this turn was about, and what help was allowed on it. */
    stepId: text('step_id'),
    assistance: text('assistance'),
    /** The tool calls of a tutor turn: name, arguments, whether they ran, and any result. */
    tools: text('tools_json', { mode: 'json' }).$type<{ name: string; args: unknown; ok: boolean; error?: string; result?: unknown }[]>().notNull(),
    /** Notes the app showed with the reply ("Checked: 20", "Marked as told"). */
    notes: text('notes_json', { mode: 'json' }).$type<string[]>().notNull(),
    /** How many chunks of the reply were held back for giving an answer away. */
    leakBlocked: integer('leak_blocked').notNull().default(0),
    /** How the turn ended: done, error or cancelled. */
    ended: text('ended'),
  },
  (t) => [index('tutor_messages_thread').on(t.threadId)],
);

/**
 * What the tutor keeps about a learner between conversations (spec/09 §9.10): short notes, at most
 * 50 a profile. The learner can read every one and delete any of them.
 */
export const tutorNotes = sqliteTable(
  'tutor_notes',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    /** The skill the note was written in. It goes when the skill goes. */
    skillId: skillRef(),
    text: text('text').notNull(),
  },
  (t) => [index('tutor_notes_profile').on(t.profileId)],
);

/** `removed`: taken away by the learner after it had been answered; kept only because those answers refer to it. */
export type TutorReviewItemStatus = 'checking' | 'scheduled' | 'rejected' | 'removed';

/**
 * A question the learner asked the tutor to bring back in reviews (the `add_review_item` tool). It
 * becomes a review card only when its content version has passed an independent review; until then
 * it is `checking`, and one that fails is `rejected` and never asked.
 */
export const tutorReviewItems = sqliteTable(
  'tutor_review_items',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    /** The concept it is about. The card it gets is filed under a key of its own, so it never touches the concept's own card or its mastery. */
    nodeKey: text('node_key').notNull(),
    /** The lesson the concept was taught in. */
    lessonId: text('lesson_id').notNull(),
    promptMd: text('prompt_md').notNull(),
    rubric: text('rubric_json', { mode: 'json' }).$type<RubricCriterionJson[]>().notNull(),
    status: text('status').$type<TutorReviewItemStatus>().notNull(),
    /** Why it was not accepted, in a sentence the learner can read. */
    reason: text('reason'),
    cardId: text('card_id'),
  },
  (t) => [index('tutor_review_items_profile').on(t.profileId), index('tutor_review_items_skill').on(t.skillId)],
);

/** Something that happened while learning, recorded as it was seen. Code decides later what it means. */
export const observations = sqliteTable(
  'observations',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    nodeKey: text('node_key'),
    lessonId: text('lesson_id'),
    kind: text('kind').notNull(),
    detail: text('detail').notNull(),
    /** Who noticed: the tutor, or the lesson player itself. */
    source: text('source').$type<'tutor' | 'player'>().notNull(),
  },
  (t) => [index('observations_skill').on(t.skillId)],
);

/**
 * "Report a problem" (spec/05 §5.5): what the learner said was wrong with a piece of content, and
 * the case kept for the eval set. Deleted with its skill, and so with its profile.
 */
export const reports = sqliteTable(
  'reports',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    lessonId: text('lesson_id'),
    contentVersionId: text('content_version_id').notNull(),
    /** The exercise, segment or review item inside that version; null when the report is about the whole lesson. */
    itemId: text('item_id'),
    nodeKey: text('node_key'),
    surface: text('surface').$type<'lesson' | 'review'>().notNull(),
    reason: text('reason').$type<ReportReason>().notNull(),
    note: text('note').notNull().default(''),
    includeAnswer: integer('include_answer', { mode: 'boolean' }).notNull().default(false),
    status: text('status').$type<'open' | 'replaced' | 'dismissed'>().notNull().default('open'),
    replacementVersionId: text('replacement_version_id'),
    evalCase: text('eval_case_json', { mode: 'json' }).$type<ReportEvalCaseJson>().notNull(),
  },
  (t) => [index('reports_profile').on(t.profileId, t.createdAt), index('reports_item').on(t.contentVersionId, t.itemId)],
);

/**
 * One look at how a course is going (spec/09 §9.11): what set it off, the typed changes the
 * replanner proposed, and what the learner decided about each.
 */
export const replans = sqliteTable(
  'replans',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    trigger: text('trigger').$type<'unit_done' | 'pattern' | 'request'>().notNull(),
    learnerRequest: text('learner_request'),
    /** thinking: being written. proposed: changes wait for the learner. nothing: no change was needed. closed: every change decided. */
    status: text('status').$type<'thinking' | 'proposed' | 'nothing' | 'closed' | 'failed'>().notNull(),
    proposal: text('proposal_json', { mode: 'json' }).$type<ReplanProposalJson>(),
    /** One entry per proposed action, in the same order. */
    decisions: text('decisions_json', { mode: 'json' }).$type<ReplanDecisionJson[]>().notNull(),
    error: text('error'),
  },
  (t) => [index('replans_skill').on(t.skillId, t.createdAt)],
);

// ---- The learner profile (spec/05 §5.3; spec/07) ----

const profileRef = () =>
  text('profile_id')
    .notNull()
    .references(() => profiles.id, { onDelete: 'cascade' });

/**
 * One part of the one-time assessment, as it was taken: what was shown (made from the seed) and
 * what the learner answered. Part 1 is the intake questionnaire and has no plan.
 */
export const assessments = sqliteTable(
  'assessments',
  {
    ...base,
    profileId: profileRef(),
    part: text('part').$type<'intake' | 'memory' | 'pairs' | 'delayed'>().notNull(),
    status: text('status').$type<'in_progress' | 'done' | 'skipped'>().notNull(),
    seed: text('seed'),
    prng: text('prng'),
    plan: text('plan_json', { mode: 'json' }).$type<unknown>(),
    responses: text('responses_json', { mode: 'json' }).$type<unknown>(),
    /** When each milestone of a run was reached, by the app's own clock (name to epoch ms). Delays are worked out from these. */
    marks: text('marks_json', { mode: 'json' }).$type<Record<string, number>>(),
    endedAt: integer('ended_at'),
  },
  (t) => [index('assessments_profile').on(t.profileId, t.createdAt)],
);

/**
 * A version of what the app believes about how to teach a learner. Code sets every status and
 * the defaults; `profile.analyze` words the summary and the playbook. The newest row is in effect.
 */
export const learnerProfiles = sqliteTable(
  'learner_profiles',
  {
    ...base,
    profileId: profileRef(),
    version: integer('version').notNull(),
    /** analyzing: the summary is being written; the traits are already usable. */
    status: text('status').$type<'analyzing' | 'active' | 'failed'>().notNull(),
    intake: text('intake_json', { mode: 'json' }).$type<IntakeJson>().notNull(),
    metrics: text('metrics_json', { mode: 'json' }).$type<unknown>(),
    traits: text('traits_json', { mode: 'json' }).$type<Record<TraitId, TraitJson>>().notNull(),
    playbook: text('playbook_json', { mode: 'json' }).$type<PlaybookJson>().notNull(),
    summaryMd: text('summary_md'),
    /** A model's kind wording for each stated-versus-measured disagreement code found (spec/07 §7.9). */
    mismatches: text('mismatches_json', { mode: 'json' }).$type<{ candidate_id: string; message_md: string; teaching_implication: string }[]>(),
    /** Which experiment verdicts the summary was written with, so it is written again when one arrives. */
    summaryBasis: text('summary_basis'),
    error: text('error'),
  },
  (t) => [uniqueIndex('learner_profiles_version').on(t.profileId, t.version)],
);

// ---- Personal experiments (spec/07 §7.6) ----

/**
 * One question the app is settling about how to teach this learner (examples or rules first, the
 * format, the help after a miss). It is settled once, from the outcomes below, and never re-tested.
 */
export const experiments = sqliteTable(
  'experiments',
  {
    ...base,
    profileId: profileRef(),
    experiment: text('experiment').$type<'sequencing' | 'format' | 'feedback'>().notNull(),
    /** Seeds the assignment blocks and the randomization test, so both can be reproduced. */
    seed: text('seed').notNull(),
    status: text('status').$type<'running' | 'settled'>().notNull(),
    /** The verdict as it stood when it settled. */
    readout: text('readout_json', { mode: 'json' }).$type<unknown>(),
    settledAt: integer('settled_at'),
  },
  (t) => [uniqueIndex('experiments_one').on(t.profileId, t.experiment)],
);

/** One concept taught under an arm. `outcome` is how its first review went: 1, 0.5 or 0. */
export const experimentObservations = sqliteTable(
  'experiment_observations',
  {
    ...base,
    experimentId: text('experiment_id')
      .notNull()
      .references(() => experiments.id, { onDelete: 'cascade' }),
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    nodeKey: text('node_key').notNull(),
    /** Knowledge kind, whether the concept has a visual shape, and the skill's domain. */
    stratum: text('stratum').notNull(),
    arm: text('arm').notNull(),
    outcome: real('outcome'),
    outcomeAt: integer('outcome_at'),
  },
  (t) => [uniqueIndex('experiment_observations_node').on(t.skillId, t.nodeKey), index('experiment_observations_experiment').on(t.experimentId)],
);

/**
 * The adaptation log (spec/07 §7.8): a change to how the learner is taught, proposed by code from
 * evidence, and applied only when they say so. What is in effect for a field is its newest
 * `applied` row; undoing one marks it `reverted`.
 */
export const adaptations = sqliteTable(
  'adaptations',
  {
    ...base,
    profileId: profileRef(),
    /** `session_minutes` and `review_timing` came with the session-shape rule and the schedule fit (spec/07 section 7.8). */
    field: text('field').$type<'sequencing' | 'feedback_condition' | 'primary_format' | 'session_minutes' | 'review_timing'>().notNull(),
    fromValue: text('from_value').notNull(),
    toValue: text('to_value').notNull(),
    /** What the proposal rests on, as code computed it. */
    basis: text('basis_json', { mode: 'json' }).$type<{ kind: 'experiment'; experiment: string; line: string } | { kind: 'session_shape' | 'schedule_fit'; line: string }>().notNull(),
    status: text('status').$type<'proposed' | 'applied' | 'declined' | 'reverted'>().notNull(),
    decidedAt: integer('decided_at'),
    /** A declined proposal is not made again before this. */
    suppressedUntil: integer('suppressed_until'),
    /** The AI engine's plain-language words for this suggestion (`profile.explain`), or where asking for them stands. Null: never asked. */
    wording: text('wording_json', { mode: 'json' }).$type<AdaptationWording>(),
  },
  (t) => [index('adaptations_profile').on(t.profileId, t.createdAt)],
);

/**
 * One fit of the review schedule to a learner's own reviews (spec/05 `fsrs_params`; spec/09 section 9.8).
 * A fit that did no better on reviews held out from it is kept too, as `refused`.
 */
export const fsrsParams = sqliteTable(
  'fsrs_params',
  {
    ...base,
    profileId: profileRef(),
    /** The parameters that were judged: the scheduler's defaults with the fitted values in place. */
    params: text('params_json', { mode: 'json' }).$type<number[]>().notNull(),
    /** `starting_stability`: only the four starting values are the learner's own. `full`: every value. */
    tier: text('tier').$type<'starting_stability' | 'full'>().notNull(),
    nUsable: integer('n_usable').notNull(),
    /** Log loss on the held-out reviews of the parameters in use before, and of these. Lower is better. */
    lossBefore: real('loss_before').notNull(),
    lossAfter: real('loss_after').notNull(),
    holdout: text('holdout_json', { mode: 'json' }).$type<{ train: number; test: number; from: number; to: number }>().notNull(),
    /** `passed`: better than what was in use, so it is offered to the learner. `refused`: computed and not better. */
    status: text('status').$type<'passed' | 'refused'>().notNull(),
  },
  (t) => [index('fsrs_params_profile').on(t.profileId, t.createdAt)],
);

/** What the app made of a learner's sittings at one look (10 sittings, then each doubling). One row per look. */
export const sessionReadings = sqliteTable(
  'session_readings',
  {
    ...base,
    profileId: profileRef(),
    sittings: integer('sittings').notNull(),
    readout: text('readout_json', { mode: 'json' }).$type<unknown>().notNull(),
  },
  (t) => [uniqueIndex('session_readings_look').on(t.profileId, t.sittings)],
);

/** A "Need more information" check that was offered to a learner (spec/07 §7.7), and whether they started it or skipped it. */
export const profileChecks = sqliteTable(
  'profile_checks',
  {
    ...base,
    profileId: profileRef(),
    traitId: text('trait_id').$type<TraitId>().notNull(),
    outcome: text('outcome').$type<'started' | 'skipped'>().notNull(),
    /** The review sitting a started check ran as. */
    sessionId: text('session_id'),
    /** The written check (`profile_probes`) this row is about, when the check was one. */
    probeId: text('probe_id'),
  },
  (t) => [index('profile_checks_profile').on(t.profileId, t.createdAt)],
);

/**
 * Where a written check stands. `writing`: being written and checked. `ready`: can be offered. `started`: the learner
 * is in it. `done`: finished. `skipped`: the learner said no. `failed`: it could not be written. `dropped`: no longer
 * needed (the question it was for has been settled, or its concepts are gone).
 */
export type ProbeStatus = 'writing' | 'ready' | 'started' | 'done' | 'skipped' | 'failed' | 'dropped';

/** What code decided before anything was written: the kind of check, and which concept is practiced under which condition. */
export type ProbeDesignJson =
  | {
      /** Two matched practice problems; after a miss, hints one at a time on one and the worked solution on the other. */
      kind: 'feedback_pair';
      experiment: 'feedback';
      arms: { arm_id: string; node_id: string; condition: 'hint_ladder' | 'worked_solution' }[];
    }
  | {
      /** Two matched short explanations after a cold problem each: the example first on one, the rule first on the other. */
      kind: 'sequencing_pair';
      experiment: 'sequencing';
      arms: { arm_id: string; node_id: string; condition: 'example_first' | 'rule_first' }[];
    }
  | {
      /** Two matched short explanations after a cold problem each: in words on one, as a picture on the other. */
      kind: 'format_pair';
      experiment: 'format';
      arms: { arm_id: string; node_id: string; condition: 'text' | 'visual' }[];
    };

/**
 * A "Need more information" check written for the learner (`profile.probe`, spec/07 §7.7): two short matched
 * problems on concepts they have already learned, each followed by a question from memory. Its content is a
 * `content_versions` row of kind `probe`; what it found is kept here and read by the experiment it is for.
 */
export const profileProbes = sqliteTable(
  'profile_probes',
  {
    ...base,
    profileId: profileRef(),
    skillId: skillRef(),
    traitId: text('trait_id').$type<TraitId>().notNull(),
    design: text('design_json', { mode: 'json' }).$type<ProbeDesignJson>().notNull(),
    status: text('status').$type<ProbeStatus>().notNull(),
    currentVersionId: text('current_version_id'),
    failure: text('failure'),
    /** Seeds anything the player varies, as a lesson's progress row does. */
    seed: text('seed').notNull(),
    stepIndex: integer('step_index').notNull().default(0),
    state: text('state_json', { mode: 'json' }).$type<unknown>(),
    startedAt: integer('started_at'),
    completedAt: integer('completed_at'),
    /** How the question from memory went under each arm: 1, 0.5 or 0, by `arm_id`. Null until both are graded. */
    outcomes: text('outcomes_json', { mode: 'json' }).$type<Record<string, number>>(),
    outcomeAt: integer('outcome_at'),
  },
  (t) => [index('profile_probes_profile').on(t.profileId, t.createdAt)],
);

/**
 * "That's not right" on a trait (spec/07 §7.9): the learner's own note, kept as evidence. It never
 * overwrites a measured value.
 */
export const traitNotes = sqliteTable(
  'trait_notes',
  {
    ...base,
    profileId: profileRef(),
    traitId: text('trait_id').$type<TraitId>().notNull(),
    note: text('note').notNull(),
    /** The reply to this note: the facts code wrote when it was saved, and the engine's wording of them. Null: a note from before replies, or from an imported file. */
    reply: text('reply_json', { mode: 'json' }).$type<NoteReplyJson>(),
  },
  (t) => [index('trait_notes_profile').on(t.profileId, t.createdAt)],
);

// ---- Level exams and capstones (spec/05 §5.7; spec/09 §9.7) ----

export type ExamMode = 'level_exam' | 'capstone';

/**
 * The exam (or the capstone brief) of one level: the row its content versions belong to. Each
 * request to write one starts a new run; a retake after a fail is a new run with new items.
 */
export const exams = sqliteTable(
  'exams',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    levelId: text('level_id')
      .notNull()
      .references(() => levels.id, { onDelete: 'cascade' }),
    mode: text('mode').$type<ExamMode>().notNull(),
    /** queued: nothing usable yet. generating: being written and checked. ready: a published version exists. */
    status: text('status').$type<'queued' | 'generating' | 'ready'>().notNull(),
    currentVersionId: text('current_version_id'),
    /** Why the last attempt to write it failed, in fixed words. */
    failure: text('failure'),
    run: integer('run').notNull().default(0),
    /** A project only: what the learner has written for it and not handed in yet. Null when there is nothing, and on every level exam. */
    draft: text('draft_json', { mode: 'json' }).$type<ProjectDraftJson | null>(),
  },
  (t) => [uniqueIndex('exams_level').on(t.levelId, t.mode), index('exams_skill').on(t.skillId)],
);

/** One sitting of a level exam. `open` → `grading` → `graded`, or `abandoned`. */
export const examAttempts = sqliteTable(
  'exam_attempts',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    levelId: text('level_id')
      .notNull()
      .references(() => levels.id, { onDelete: 'cascade' }),
    examId: text('exam_id').notNull(),
    examVersionId: text('exam_version_id').notNull(),
    status: text('status').$type<'open' | 'grading' | 'graded' | 'abandoned'>().notNull(),
    /** The stored answers, in the order they were given: which item, and the attempt that holds the words. */
    answers: text('answers_json', { mode: 'json' }).$type<ExamAnswerJson[]>().notNull(),
    /** The policy this sitting is judged by, fixed when it starts. */
    policy: text('policy_json', { mode: 'json' }).$type<ExamPolicyJson>().notNull(),
    /** Worked out in code from the receipts, never by a model. */
    componentScores: text('component_scores_json', { mode: 'json' }).$type<ExamComponentScoreJson[] | null>(),
    result: text('result_json', { mode: 'json' }).$type<ExamResultJson | null>(),
    /** True or false once graded; null while open, and when the result is deferred. */
    passed: integer('passed', { mode: 'boolean' }),
    submittedAt: integer('submitted_at'),
    gradedAt: integer('graded_at'),
    /** Why grading could not finish, when it couldn't. The answers stay saved. */
    error: text('error'),
    /** The server's clock when the sitting began. Null on a sitting from before exams were timed. */
    startedAt: integer('started_at'),
    /** When the time allowed ends, by the server's clock. Null means the sitting has no clock. */
    deadlineAt: integer('deadline_at'),
    /** How the time allowed was worked out, fixed when the sitting starts. */
    timing: text('timing_json', { mode: 'json' }).$type<ExamTimingJson | null>(),
    /** What is typed so far for the question on screen, saved as the learner goes. */
    draft: text('draft_json', { mode: 'json' }).$type<ExamDraftJson | null>(),
    /** Who handed the sitting in: the learner, or the clock. */
    endedBy: text('ended_by').$type<'learner' | 'time'>(),
    /** True from the moment the sitting is graded until the learner opens the result; Today says "a result is ready" meanwhile. Null on older sittings. */
    resultUnread: integer('result_unread', { mode: 'boolean' }),
    /** When the pause under way began, by the server's clock. Null while the clock is running. */
    pausedAt: integer('paused_at'),
    /** How many pauses this sitting has had, counting one that is under way. */
    pauseCount: integer('pause_count').notNull().default(0),
    /** How long the pauses that have ended lasted in all, in milliseconds. The deadline was moved on by exactly this much. */
    pausedMs: integer('paused_ms').notNull().default(0),
    /** When the learner said "not now" to Today's offer of a new exam after this sitting. That offer is made once per result. */
    retakeOfferClosedAt: integer('retake_offer_closed_at'),
    /**
     * The sound questions of this sitting that the learner chose to answer through their written
     * stand-in, by item id. Once chosen, the written question is the one that counts. Null on a
     * sitting with none, and on every sitting from before exams could ask a sound question.
     */
    standIns: text('stand_ins_json', { mode: 'json' }).$type<string[] | null>(),
  },
  (t) => [index('exam_attempts_exam').on(t.examId), index('exam_attempts_skill').on(t.skillId)],
);

/** One handed-in capstone. The words are in the attempt `submissionRef` names. */
export const capstoneSubmissions = sqliteTable(
  'capstone_submissions',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    levelId: text('level_id')
      .notNull()
      .references(() => levels.id, { onDelete: 'cascade' }),
    examId: text('exam_id').notNull(),
    briefVersionId: text('brief_version_id').notNull(),
    /** The attempt that holds what was handed in. */
    submissionRef: text('submission_ref').notNull(),
    status: text('status').$type<'grading' | 'graded'>().notNull(),
    receiptIds: text('receipt_ids_json', { mode: 'json' }).$type<string[]>().notNull(),
    score: real('score'),
    passed: integer('passed', { mode: 'boolean' }),
    error: text('error'),
    /** True from the moment the project is graded until its result is shown on the course page; Today says "a result is ready" meanwhile. Null on older rows. */
    resultUnread: integer('result_unread', { mode: 'boolean' }),
  },
  (t) => [index('capstone_submissions_exam').on(t.examId), index('capstone_submissions_skill').on(t.skillId)],
);

/**
 * One browser on one computer, and what it can do (spec/10 §10.0): its microphone, MIDI, speech
 * engines and local voices, the measured sound delay, and what the learner agreed to on it. It
 * belongs to the installation, not to a profile: it describes hardware, and is never exported.
 * The JSON is validated by `deviceRecordSchema` in packages/core every time it is read.
 */
export const devices = sqliteTable(
  'devices',
  {
    ...base,
    /** A random id the browser made for itself and keeps in its own storage. */
    deviceKey: text('device_key').notNull(),
    record: text('record_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  },
  (t) => [uniqueIndex('devices_key').on(t.deviceKey)],
);

// ---- Pictures (spec/05 `media_assets`; spec/10 §10.7, §10.8) ----

export type MediaKind = 'upload' | 'drawing';

/**
 * A picture a learner uploaded, or the image made from a drawing so that a grader can be shown it.
 * The file is at `<data folder>/media/uploads/<profile id>/<id>.<ext>`: its place follows from the
 * row's own id and type, and the row never names a path. Rows go with their skill; the files are
 * removed with them.
 */
export const mediaAssets = sqliteTable(
  'media_assets',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    lessonId: text('lesson_id'),
    /** The exercise it answers, inside the lesson's version. */
    itemId: text('item_id'),
    /**
     * What a picture was uploaded for when that is not a lesson: `exam:<sitting id>` or
     * `transfer:<node id>`. With `itemId` it names the one question the picture may answer.
     * Null for a lesson's or a review's picture, which `lessonId` places.
     */
    scope: text('scope'),
    /** The answer it became part of. Null while it has only been uploaded. */
    attemptId: text('attempt_id'),
    kind: text('kind').$type<MediaKind>().notNull(),
    /** image/png, image/jpeg or image/webp: what the stored file is after re-encoding. */
    mime: text('mime').notNull(),
    bytes: integer('bytes').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    /** SHA-256 of the stored file. */
    sha256: text('sha256').notNull(),
    source: text('source').$type<'upload' | 'canvas'>().notNull(),
    /** Spec/05. A picture is kept until its skill or profile goes; a recording need not be. */
    keep: integer('keep', { mode: 'boolean' }).notNull().default(true),
    expiresAt: integer('expires_at'),
  },
  (t) => [index('media_assets_skill').on(t.skillId), index('media_assets_attempt').on(t.attemptId), index('media_assets_profile').on(t.profileId)],
);

// ---- A course that came from a file (Phase 6) ----

/**
 * One row for a skill whose course was imported from a course file: when, and what the file said about
 * itself. The course page reads it to say, in plain words, that the course came from a file. It goes
 * with its skill. A course written on this copy has no row.
 */
export const courseImports = sqliteTable(
  'course_imports',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    formatVersion: integer('format_version').notNull(),
    /** When the file was written, and by which version of the app, as the file says. */
    exportedAt: text('exported_at').notNull(),
    sourceAppVersion: text('source_app_version').notNull(),
    /** How much the file brought: counts only. */
    summary: text('summary_json', { mode: 'json' }).$type<CourseImportSummaryJson>().notNull(),
  },
  (t) => [uniqueIndex('course_imports_skill').on(t.skillId)],
);

// ---- PACE on the owner's other devices (Phase 6, Part 6b) ----

/**
 * Whether the app may be reached from the owner's other devices, and at which one address. One
 * row, `default`. It belongs to the installation and is never exported.
 */
export const remoteAccess = sqliteTable('remote_access', {
  ...base,
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  /** The one `Host` value the remote door accepts: a full name under ts.net, with its port unless that is 443. */
  host: text('host'),
});

/**
 * A device the owner paired, on purpose, with a code shown at the computer. The device holds a
 * random secret in a cookie; only its SHA-256 is kept here, so this file (or a copy of it) cannot
 * be used to act as the device. It belongs to the installation and is never exported.
 */
export const pairedDevices = sqliteTable('paired_devices', {
  ...base,
  /** The name the owner gave it. */
  name: text('name').notNull(),
  secretHash: text('secret_hash').notNull(),
  lastSeenAt: integer('last_seen_at'),
});

// ---- The learner's own material for a course (spec/09 §9.13; Phase 6, part 6c) ----

export type MaterialKind = 'text' | 'markdown' | 'pdf';

/**
 * One thing the learner gave a skill to be taught from: text they pasted, or a file of plain text, Markdown or PDF.
 * The row says what it is and what was understood of it; the text itself is in `material_passages`, and a file's
 * own bytes are kept beside the database (`media/materials/<profile>/<id>.<ext>`), named by this row's id and never
 * by anything the learner typed. Removed with its skill.
 */
export const skillMaterials = sqliteTable(
  'skill_materials',
  {
    ...base,
    profileId: text('profile_id').notNull(),
    skillId: skillRef(),
    /** `m3`: how a call and a lesson name this material. Unique in its skill and never used again there. */
    key: text('key').notNull(),
    /** The learner's name for it, or one taken from the file's name or first heading. Shown, and sent as data. */
    title: text('title').notNull(),
    kind: text('kind').$type<MaterialKind>().notNull(),
    /** `paste` has no file. */
    source: text('source').$type<'paste' | 'file'>().notNull(),
    /** The file's name as the learner had it, for display only. Null for pasted text. */
    fileName: text('file_name'),
    /** Size of what was given: the file's bytes, or the pasted text as UTF-8. */
    bytes: integer('bytes').notNull(),
    /** SHA-256 of what was given. The same thing is not added to a skill twice. */
    sha256: text('sha256').notNull(),
    /** Characters of text that were read from it and kept. */
    chars: integer('chars').notNull(),
    passages: integer('passages').notNull(),
    /** For a PDF: its pages, and how many of them had no text that could be read. Null otherwise. */
    pages: integer('pages'),
    pagesWithoutText: integer('pages_without_text'),
  },
  (t) => [index('skill_materials_skill').on(t.skillId), index('skill_materials_profile').on(t.profileId), uniqueIndex('skill_materials_key').on(t.skillId, t.key)],
);

/**
 * A material cut into passages by code, in reading order. A call is given some of them, each inside its own
 * delimited JSON field; a lesson points to the ones it used by `key`.
 */
export const materialPassages = sqliteTable(
  'material_passages',
  {
    ...base,
    materialId: text('material_id')
      .notNull()
      .references(() => skillMaterials.id, { onDelete: 'cascade' }),
    skillId: skillRef(),
    /** `m3p14`: the passage's `source_id`. Unique in its skill. */
    key: text('key').notNull(),
    ordinal: integer('ordinal').notNull(),
    /** Where it is in the material: its headings ("Chapter 2 › Percent change"), a page ("page 12"), or a part number. */
    label: text('label').notNull(),
    text: text('text').notNull(),
    chars: integer('chars').notNull(),
    /** When a course plan or a lesson that was given this passage was first stored. Null until then. */
    usedAt: integer('used_at'),
  },
  (t) => [index('material_passages_material').on(t.materialId, t.ordinal), uniqueIndex('material_passages_key').on(t.skillId, t.key)],
);
