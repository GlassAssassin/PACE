// Shapes of the JSON columns on the skill and course tables (DECISIONS §2.6, §2.7, §2.10).
// packages/core owns the Zod schemas; a result is only stored after it passed them.

export type TeachabilityTier = 'full' | 'partial' | 'not_suitable';
export type KnowledgeKind = 'concept' | 'procedure' | 'fact';

export interface EquipmentEntryJson {
  name: string;
  user_has: boolean | null;
}

export interface TeachabilityReportJson {
  tier: TeachabilityTier;
  tier_reason: string;
  dimension_scores: Record<string, number>;
  skill_title: string;
  domain: string;
  in_scope: string[];
  out_of_scope: { item: string; why: string; where_to_get_it: string }[];
  ceiling: { level: string; reason: string };
  equipment: {
    required: EquipmentEntryJson[];
    recommended: EquipmentEntryJson[];
    free_alternatives: { for: string; alternative: string; caveat: string }[];
  };
  addons_used: string[];
  capability_gaps: { addon: string; gap: string; workaround: string }[];
  knowledge_kinds_expected: { kind: KnowledgeKind; share: string }[];
  safety_notes: string[];
  learner_factors: string[];
  alternatives: { title: string; why_it_helps: string; tier_expected: string }[];
  user_message_md: string;
  uncertain_items: string[];
  warnings: string[];
}

export interface GuardrailMatchJson {
  category: string;
  label: string;
  max_tier: 'partial' | 'not_suitable';
  reason: string;
  /** Safer things to learn instead, for categories the app declines. */
  alternatives?: { title: string; why_it_helps: string }[];
}

export interface OutlineUnitJson {
  id: string;
  title: string;
  summary: string;
  type: string;
  strands: string[];
  /** Only on a course planned from the learner's own material: whether the unit rests on it or was added from general knowledge. */
  basis?: 'material' | 'general_knowledge';
}

export interface OutlineLevelJson {
  id: string;
  name: string;
  framework_equivalent: string;
  can_do: string[];
  est_hours: number;
  hours_basis: string;
  in_scope_note: string;
  units: OutlineUnitJson[];
}

export interface CourseOutlineJson {
  mode: 'outline';
  title: string;
  framework: { name: string; is_official: boolean; notes: string };
  strands: { id: string; label: string; description: string }[];
  levels: OutlineLevelJson[];
  start_level_id: string;
  out_of_scope_guidance: { at_level: string; item: string; suggestion: string }[];
  scoped_target: string | null;
  personalization_notes: string[];
  uncertain_items: string[];
  warnings: string[];
}

export interface RubricCriterionJson {
  id: string;
  criterion: string;
  core: boolean;
}

export interface PointsRubricRowJson {
  criterion: string;
  points: number;
  description: string;
}

export interface NodeEdgesJson {
  requires: string[];
  contrasts_with: string[];
  analogous_to: string[];
}

export interface NodeVizJson {
  affordance: 'high' | 'some';
  widget: string;
  hook: string;
}

export interface NodeContrastJson {
  deep_feature: string;
  cases: string[];
  invite: string;
}

export interface VariantTemplateJson {
  params: { name: string; type: 'int' | 'decimal' | 'choice'; min: number | null; max: number | null; step: number | null; options: string[] | null }[];
  constraints: string[];
  stem: string;
  answer: {
    kind: 'math_expr' | 'music_theory' | 'code_tests';
    expr: string | null;
    call: string | null;
    language: string | null;
    solution_code: string | null;
    tests: string | null;
  };
  check_md: string;
  /** Named intermediate results, each an expression over the parameters and the steps before it. Absent or null when only the answer is checked. */
  steps?: { name: string; label: string; expr: string }[] | null;
}

export interface NodePracticeJson {
  variant_template: VariantTemplateJson | null;
  discriminates_from: string[];
  error_bank: { error: string; misconception: string }[];
}

export type ReceiptKind = 'encode' | 'review' | 'pretest' | 'transfer' | 'audit' | 'relearn' | 'exam' | 'probe';

export interface MasteryPolicyJson {
  id: string;
  min_score: number;
  min_separate_days: number;
  min_delay_days: number;
  eligible_kinds: ReceiptKind[];
  count_hinted_attempts: boolean;
  performance_required: boolean;
}

export interface LevelExamJson {
  format: string;
  components: {
    id: string;
    strand: string;
    task: string;
    node_ids: string[];
    weight_points: number;
    rubric: PointsRubricRowJson[];
  }[];
  pass_policy: { min_overall: number; min_component: number };
}

export interface LevelCapstoneJson {
  title: string;
  brief_md: string;
  deliverable: string;
  node_ids: string[];
  rubric: PointsRubricRowJson[];
}

export interface AssumedPrerequisiteJson {
  level_id: string;
  strand: string;
  description_md: string;
}

// ---- Lessons and content versions (spec/05 §5.5; DECISIONS §2.9, §2.13) ----

export interface TeachingPlanEntryJson {
  node_id: string;
  sequencing: 'example_first' | 'rule_first';
  primary_format: 'text' | 'visual';
  ladder_start: 'L1' | 'L2' | 'L3' | 'L4' | null;
  feedback_condition: 'hint_ladder' | 'worked_solution';
}

export interface VerifierIssueJson {
  id: string;
  target: string;
  target_id: string;
  severity: 'critical' | 'major' | 'minor';
  type: string;
  explanation: string;
  suggested_fix: string;
}

export interface VerifierPatchJson {
  issue_id: string;
  target: string;
  id: string;
  field: string;
  value_json: string;
}

/** The record of how one content version was verified. The body itself never changes. */
/** One passage of the learner's material as a lesson points to it. */
export interface GroundingPointerJson {
  id: string;
  material: string;
  label: string;
}

export interface VerificationJson {
  /** Which generation request this version belongs to; a retry starts a new run. */
  run: number;
  /** 0 for the first build in a run, 1 for the one regeneration allowed. */
  generation: number;
  /** The version this one was patched from. A patched version gets one more review and no second solve. */
  patchedFrom: string | null;
  /** The reports ("Report a problem") the builder of this version was told about. Publishing it answers these, and only these. */
  reports?: string[];
  solve: {
    resolutions: { item_id: string; my_answer_md: string; confidence: 'low' | 'medium' | 'high' }[];
    comparison: { item_id: string; agreement: 'match' | 'mismatch' | 'needs_judgment' }[];
  } | null;
  review: {
    verdict: 'pass' | 'fix' | 'regenerate';
    issues: VerifierIssueJson[];
    patches: VerifierPatchJson[];
    regenerate_reason: string | null;
    checked_summary: string;
  } | null;
  /** Why this version was rejected, when it was. */
  rejected: string | null;
  /**
   * Only on a lesson written for a skill that had material of the learner's own: the passages its builder was given,
   * each with the words a pointer to it is shown in. Kept here so a pointer still reads after the material is removed.
   * An empty list means the skill had material and none of it was about this lesson.
   */
  grounding?: GroundingPointerJson[];
  /** Only on a version that holds code exercises: its check in the browser sandbox (DECISIONS D12, §2.13). */
  code?: CodeVerificationJson;
  /**
   * Only on content that came from a course file. Code checked its shape and its rules here; the blind
   * solve and the independent review were not repeated on this copy, so `solve` and `review` above are
   * null and what the file says about them is kept here, as a claim and nothing more. A sandbox check
   * (`code` above) is never a claim: imported code is run again here before the lesson is offered.
   */
  imported?: ImportedContentJson;
}

/** Where a piece of imported content came from, and what its file claimed about how it was checked. */
export interface ImportedContentJson {
  /** When it was imported here (epoch ms). */
  at: number;
  /** When the file was written and by which version of the app, as the file says. */
  exportedAt: string;
  sourceAppVersion: string;
  /** The file's own record of the blind solve and the review. Never read as a check made here. */
  claimed: { solve: VerificationJson['solve']; review: VerificationJson['review'] };
}

/** What a course file brought into a skill: counts only. */
export interface CourseImportSummaryJson {
  levels: number;
  lessons: number;
  exams: number;
  projects: number;
  transfers: number;
}

/**
 * The sandbox check of a content version's own code, and its place in the queue. The server never runs
 * the code: an open app window takes the check for a short lease, runs it, and reports back. Until
 * the report says the code is sound, the version stays `pending_verification` and is not served.
 */
export interface CodeVerificationJson {
  status: 'queued' | 'passed' | 'failed';
  /** How many times a window took this check and gave no verdict. */
  claims: number;
  /** The window holding the check now, and when its lease runs out (epoch ms). */
  claimedBy: string | null;
  leaseUntil: number | null;
  /** For SQL exercises: the rows the reference solution returned, by exercise id and test id. A learner's query is compared with these. */
  expected: Record<string, Record<string, (string | number | null)[][]>>;
  /** One line per exercise: what was run and how it came out. The reviewer is given this. */
  summary: { exercise_id: string; language: string; tests: number; reference_passed: number; starter_fails: boolean; mutants: number; mutants_caught: number }[];
  /** Why the check failed, when it did. Written by code. */
  reasons: string[];
  decidedAt: number | null;
}

// ---- Grades and receipts (DECISIONS §2.8) ----

export type Grade = 'recalled' | 'partial' | 'lapsed' | 'ungradable';
export type FsrsRating = 'again' | 'hard' | 'good' | 'easy';

export interface CriterionResultJson {
  criterion_id: string;
  status: 'met' | 'partly' | 'missed';
  points_awarded: number;
  note: string;
}

// ---- Spaced reviews (spec/09 §9.8). Dates are epoch milliseconds, so the state stores as plain JSON. ----

export interface FsrsCardJson {
  due: number;
  stability: number;
  difficulty: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  learning_steps: number;
  state: number;
  last_review: number | null;
}

export interface FsrsLogJson {
  rating: number;
  state: number;
  due: number;
  stability: number;
  difficulty: number;
  scheduled_days: number;
  review: number;
}

// ---- Placement (spec/09 §9.4) ----

export type CanDoRatingJson = 'yes' | 'sometimes' | 'not_yet';
/** `unmeasured`: asked by sound or by marking a picture, and nothing could be measured. It is no evidence either way, and the walk passes over it. */
export type PlacementOutcomeJson = 'shown' | 'not_shown' | 'idk' | 'ungradable' | 'unmeasured';
export type PlacementStrandStatus = 'placed' | 'floor' | 'ceiling' | 'not_enough_evidence' | 'not_tested';

/** One answered cell of the walk: which question, the stored answer, and what its grade means. */
export interface PlacementAnswerJson {
  cellId: string;
  itemId: string;
  attemptId: string;
  receiptId: string | null;
  outcome: PlacementOutcomeJson;
}

export interface PlacementStrandJson {
  strand: string;
  status: PlacementStrandStatus;
  /** The level this strand starts at; null when it was not tested. */
  levelKey: string | null;
  /** True when the level is a lower bound rather than a bracketed result. */
  provisional: boolean;
}

/** What code worked out from the walk. The summary explains it and can't change it. */
export interface PlacementResultJson {
  startLevelKey: string;
  provisional: boolean;
  strands: PlacementStrandJson[];
  asked: number;
  stoppedEarly: boolean;
  calibration: 'overestimates' | 'accurate' | 'underestimates' | 'insufficient';
}

/** The text `placement.summary` wrote about the result. */
export interface PlacementSummaryJson {
  learner_message_md: string;
  strand_notes: { strand: string; note: string }[];
  strengths: { text: string; evidence: string[] }[];
  gaps: { target_id: string; strand: string; severity: 'low' | 'medium' | 'high'; evidence: string[] }[];
  misconceptions: { tag: string; description: string; evidence: string[] }[];
  consolidation_topics: { target_id: string; why: string }[];
  self_assessment_note: string | null;
  warnings: string[];
}

// ---- The quick check at the start of a unit (spec/09 §9.4, stage B) ----

/**
 * What one answer in a unit check means. `known`: fully right. `missed`: wrong or part-right. `idk`:
 * "I don't know", which is never a guess. `ungradable`: the answer could not be read, so it says
 * nothing. `overturned`: was `known`, and then the concept's review was missed, so it is taught after all.
 */
export type UnitCheckOutcomeJson = 'known' | 'missed' | 'idk' | 'ungradable' | 'overturned';

/** One answered question of a unit check. `nodeKey` is the concept it asked about. */
export interface UnitCheckAnswerJson {
  nodeKey: string;
  itemId: string;
  attemptId: string;
  receiptId: string | null;
  outcome: UnitCheckOutcomeJson;
}

/** What code made of a finished check. Lists of concept keys; never a count shown to the learner. */
export interface UnitCheckResultJson {
  /** Answered fully right: no lesson of their own, a review card at once. */
  known: string[];
  /** Everything else that was planned for the unit: taught in full. */
  teach: string[];
  /** True when the learner stopped before the last question. */
  stoppedEarly: boolean;
  /**
   * Only for a check that asked about earlier levels: the statements answered fully right, and
   * those that were missed (a gap). Ids as in `UnitCheckAssumedJson.id`.
   */
  below?: { known: string[]; gaps: string[] };
}

/**
 * A statement about an earlier level that a unit's check asks about: something the unit's level takes
 * for granted from below (spec/09 §9.3, item 3). It is no concept of the course, so its question is
 * written for the outline, as placement's are.
 */
export interface UnitCheckAssumedJson {
  /** The question's target: `below:<level>:<n>`. Also the `nodeKey` of its answer. */
  id: string;
  /** The level whose map takes it for granted. */
  levelKey: string;
  /** Its place in that level's `assumed_prerequisites`. */
  index: number;
  /** The earlier level that holds it. */
  belowLevelKey: string;
  strand: string;
  statement: string;
}

/**
 * Where a statement a level takes for granted stands, once a check has asked about it.
 *   known     answered fully right: nothing changes, and it is never asked again
 *   waiting   missed: the earlier level that holds it is being mapped, and the unit waits
 *   planned   missed: its lessons are in the course, before the unit (`nodeKeys` says which concepts)
 *   dropped   nothing is gone over: see `reason`
 */
export type LevelGapStatus = 'known' | 'waiting' | 'planned' | 'dropped';
/**
 * Why nothing is gone over: the learner chose to go on, the earlier level could not be mapped,
 * nothing in it covers the statement, or the answer could not be read (so it says nothing either way).
 */
export type LevelGapReason = 'learner' | 'not_mapped' | 'nothing_found' | 'unreadable';

/** For a level mapped below the start: which of its concepts teach a statement that a later level takes for granted. */
export interface AssumedCoverJson {
  /** The statement's id, as in `UnitCheckAssumedJson.id`. */
  id: string;
  node_ids: string[];
}

/** What a learner can say is wrong with a piece of content ("Report a problem", spec/09 §9.9). */
export type ReportReason = 'wrong_answer' | 'unclear' | 'off_level' | 'broken' | 'other';

/**
 * A reported problem as a case for the eval set (spec/12 §12.3). `content` and `grading` hold only
 * what the app generated or decided. The learner's own words go under `learner`, and only when
 * they chose "Include my answer".
 */
export interface ReportEvalCaseJson {
  version: 1;
  surface: 'lesson' | 'review';
  reason: ReportReason;
  content: { kind: 'lesson' | 'segment' | 'exercise' | 'review_item'; versionId: string; itemId: string | null; item: unknown };
  grading: { grade: string; graderIdentity: string | null } | null;
  learner: { note: string; answer: unknown; feedbackLine: string | null } | null;
}

/** One typed change the replanner proposed (prompt 10). The core package holds the full shapes. */
export interface ReplanActionJson {
  action: 'skip_with_proof' | 'compress' | 'insert_remediation' | 'reorder' | 'adjust_pacing';
  [field: string]: unknown;
}

export interface ReplanProposalJson {
  actions: ReplanActionJson[];
  no_change_reasons: string[];
  learner_message_md: string;
  warnings: string[];
}

/** Where one proposed change stands. `proving`: the learner is answering the questions a skip depends on. */
export type ReplanActionState = 'pending' | 'applied' | 'declined' | 'proving' | 'proof_failed';

export interface ReplanProofJson {
  /** The content version that holds the proof questions. */
  versionId: string;
  answers: { itemId: string; attemptId: string; receiptId: string | null; grade: string }[];
  /** An answer that is stored but not yet graded. */
  pending: { itemId: string; attemptId: string; error: string | null } | null;
}

export interface ReplanDecisionJson {
  state: ReplanActionState;
  decidedAt: number | null;
  proof: ReplanProofJson | null;
}

// ---- The learner profile (spec/07; DECISIONS §2.14) ----

export type TraitId =
  | 'working_memory'
  | 'retention'
  | 'sequencing'
  | 'format_mix'
  | 'feedback_style'
  | 'session_shape'
  | 'calibration'
  | 'challenge'
  | 'motivation'
  | 'structure_preference'
  | 'accommodations';

/** waiting: the evidence can only exist later. unknown: nothing measured. early_hint: some evidence. settled: the rule is met. */
export type TraitStatus = 'waiting' | 'unknown' | 'early_hint' | 'settled';

export interface TraitJson {
  value: Record<string, unknown>;
  status: TraitStatus;
  /** How this shapes teaching, in plain words. Never an ability or a score. */
  plain_language: string;
  evidence_refs: string[];
  needs_evidence: boolean;
}

/**
 * Where the model's words for a suggested change stand. `for` names what they were asked for (the change
 * and the line it rests on): a suggestion that is changed while it waits needs new words, and words
 * written for one suggestion can never be shown for another.
 */
export type AdaptationWording =
  | { state: 'writing'; for: string; at: number }
  /** The call failed, or its words did not pass the checks. Code's own wording stays, and they are not asked for again. */
  | { state: 'refused'; for: string }
  | { state: 'written'; for: string; headline: string; what_changes_md: string; why_md: string; why_seeing: string; undo_note: string };

/**
 * What code wrote down about a trait at the moment the learner left a "That's not right" note on it.
 * A reply to the note rests on these sentences and nothing else, and they do not change afterwards.
 */
export interface NoteFactsJson {
  /** The trait's title on the page. */
  title: string;
  /** The page's plain line for the trait, as it stood. */
  plain: string;
  /** What the app had measured: its line of counts, or a sentence saying nothing was measured. */
  evidence: string;
  /** What the note changes, and what it does not. */
  note_effect: string;
  /** What the learner can change themselves, and where. */
  can_change: string;
  /** What would settle it, or what would change it once settled. */
  settles: string;
}

/**
 * Where the model's reply to a note stands. `writing` with no job under way means an attempt ended
 * without an answer (the engine could not be reached, or the job was stopped): it is asked again later.
 */
export type NoteEngineReply =
  | { state: 'writing'; at: number }
  /** Its words did not pass the checks. Code's own reply stays, and they are not asked for again. */
  | { state: 'refused' }
  /** The two parts a model words. What was measured, what a note changes and what would settle it are always code's own sentences. */
  | { state: 'written'; read: string; your_say: string };

/** The reply to one note: code's own, written when the note was saved, and the model's wording of it if there is one. */
export interface NoteReplyJson {
  /** When the facts were written down. */
  at: number;
  facts: NoteFactsJson;
  /** Null: the model has not been asked. */
  engine: NoteEngineReply | null;
}

export interface PlaybookJson {
  directives: { text: string; based_on: string[] }[];
  accommodation_notes: string[];
}

/** What the learner said in part 1 of the assessment. */
export interface IntakeJson {
  goals: string;
  drivers: string[];
  goal_orientation: 'mastery' | 'performance' | 'mixed';
  daily_minutes: number;
  focus_minutes: number;
  tone: 'encouraging' | 'neutral' | 'blunt';
  /** Each format statement's answer, 1 (not me) to 5 (very me), by item ID. */
  format_items: Record<string, number>;
  structure: 'guided' | 'balanced' | 'exploratory';
  big_picture_first: boolean;
  momentum_lines: boolean;
  accommodations: string[];
}

// ---- Level exams and capstones (spec/09 §9.7) ----

/**
 * The structured rule a level exam is judged by. Code applies it; no model decides a pass.
 * The two minimums come from the course map (never below the app's own floors).
 */
export interface ExamPolicyJson {
  id: 'level_exam_v1';
  /** The weighted mean of the component scores must reach this. */
  min_overall: number;
  /** Every required component must reach this by itself. */
  min_component: number;
  /** Component IDs that must each have at least one answer that could be graded. */
  required_components: string[];
  min_items_per_component: number;
  max_total_minutes: number;
  /**
   * How many times a timed sitting may be paused, and how long the pauses may last in all, in
   * whole minutes. A pause that reaches the limit ends by itself and the clock starts again.
   * Absent on a policy stored before pauses existed; such a sitting has none.
   */
  max_pauses?: number;
  max_pause_minutes?: number;
  /**
   * True when a written exam can be sat once and no more: a sitting that is given up, or that runs
   * out of time with nothing answered, uses the exam up, and another try needs a newly written
   * exam. Absent on a policy stored before this rule; such a sitting could be left and the same
   * exam sat again, and still can.
   */
  one_sitting?: boolean;
  /** A fail leads back to the ideas that were missed, then to a retake. */
  on_fail: 'review_then_retake';
  /** A retake is always a newly written exam. */
  retake: 'new_items';
  /** The capstone passes at this share of its rubric points, with its core criterion not missed. */
  capstone_min_score: number;
}

/**
 * What a learner has written for a level's project and not handed in yet (`exams.draft_json`, on
 * the project's row only). It is kept so that closing the window loses nothing. It is never
 * graded and never sent to a model, and it is removed when the project is handed in.
 */
export interface ProjectDraftJson {
  /** A written project. */
  text?: string;
  /** A project in pictures: the short note that goes with them. */
  note?: string;
  /** A project in pictures: the description written in their place. */
  words?: string;
  /** A project that is a program: the program as it stands. */
  code?: string;
  savedAt: number;
}

export interface ExamAnswerJson {
  itemId: string;
  attemptId: string;
  /** "I don't know": stored as a blank answer and marked by code. */
  idk: boolean;
  receiptId: string | null;
  /**
   * Set when a sound question was answered through its written stand-in: the stand-in's own item
   * id, which is the exercise the stored answer is graded as. `itemId` stays the sound question's,
   * so the answer counts in that question's place.
   */
  via?: string;
  /**
   * Set when the answer was a take or a picture that code found it could not measure, and the
   * learner left it as it was (or the time ended): the reason they were given. The answer is
   * recorded as not measured whatever a grader would say of it later.
   */
  notMeasured?: string;
}

/** How a sitting's time allowed was worked out (packages/core, `exams/timing.ts`). Fixed when the sitting starts. */
export interface ExamTimingJson {
  /** The minutes the questions were planned to take, added up by code. */
  planned_minutes: number;
  /** The time allowed without any accommodation, in whole minutes. */
  standard_minutes: number;
  /** The time this sitting was given, in whole minutes. */
  allowed_minutes: number;
  /** The learner's "extra time on anything timed" was applied. */
  extended_time: boolean;
  /** How long after the deadline an answer already on its way is still taken, in milliseconds. */
  grace_ms: number;
  /** How many pauses this sitting may have. Absent (none) on a sitting started before pauses existed. */
  max_pauses?: number;
  /** How long this sitting's pauses may last in all, in whole minutes, with the learner's extra time applied. */
  pause_minutes?: number;
}

/** What is typed so far for one question. `response` has the shape of an answer to that question. */
export interface ExamDraftJson {
  itemId: string;
  response: unknown;
  savedAt: number;
  /**
   * Set when `response` is a sound take or a picture that was handed in and could not be measured:
   * why, in words for the learner. It is kept here, not as an answer, so the question stays open
   * to be tried again. Left as it is, it becomes the answer when the question is left or the time
   * ends, and is then recorded as not measured, never as a miss.
   */
  notMeasured?: string;
}

export interface ExamComponentScoreJson {
  id: string;
  strand: string;
  /** This component's share of the whole, from the course map's weight points. */
  weight: number;
  /** Mean score of its graded answers, 0 to 1; null when none could be graded. */
  score: number | null;
  items: number;
  graded: number;
  recalled: number;
  met: boolean | null;
}

export type ExamOutcome = 'passed' | 'failed' | 'deferred';

export interface ExamResultJson {
  outcome: ExamOutcome;
  /** Weighted mean over the components that had graded answers; null when none had. */
  overall: number | null;
  /** Why the result was put off, in plain words, when it was. */
  deferredReason: string | null;
  /** The ideas to go back over, in course order: every one whose answer was not a full recall. */
  revisit: string[];
  /** `unanswered`: the time ran out before this question had an answer. It scores nothing and is no evidence about the idea. */
  items: { itemId: string; nodeKey: string; componentId: string; grade: Grade | null; score: number | null; unanswered?: true }[];
}
