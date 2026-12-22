// Shapes shared by the server and the web app. Keep them plain data.
import type {
  AdapterId,
  ApiEngineSettings,
  CallStatus,
  CallUsage,
  CourseMapStatus,
  JobStatus,
  KnowledgeKind,
  LessonStatus,
  LevelGapReason,
  LevelMapState,
  NodeState,
  PlacementStatus,
  IntakeJson,
  PlacementStrandStatus,
  ReplanActionJson,
  ReplanActionState,
  ReportReason,
  TraitId,
  TraitStatus,
  CanDoRatingJson,
  ProfileSettings,
  SessionMode,
  SkillStatus,
  TeachabilityReportJson,
  TeachabilityTier,
  TierMap,
  UnitCheckStatus,
} from '@pace/db';
import type { AudioType } from './audio/schema';
import type { CourseEstimate } from './course/estimate';
import type { ExamTodayDto } from './exams/api';
import type { ExercisePublic, LessonView } from './lessons/session';
import type { LookbackPublic } from './profile/lookback';
import type { Part2Plan, Part3Plan } from './profile/plan';
import type { ProviderStatus, RateLimitInfo } from './provider';
import type { ReviewScope } from './reviews/planner';
import type { ReviewView } from './reviews/session';
import type { NotationView } from './music/notation';
import type { WidgetPublic } from './widgets/view';

export interface SessionDto {
  /** Where the code sandbox is served, or null when it isn't (not built, or its port is taken). Never part of the app's own origin. */
  sandboxOrigin?: string | null;
  token: string;
  appName: string;
  version: string;
  /**
   * True when this window reached the app through the owner's remote address, from a paired device
   * (Phase 6, Part 6b). Such a window has no code sandbox, and what belongs to the computer is refused to it.
   */
  remote?: boolean;
  /** The name the owner gave this paired device. Only with `remote`. */
  deviceName?: string;
}

export interface ProfileDto {
  id: string;
  displayName: string;
  ageRange: string;
  instructionLanguage: string;
  timezone: string;
  dailyMinutesDefault: number;
  settings: ProfileSettings;
  createdAt: number;
}

export interface ProfileInput {
  displayName: string;
  ageRange: string;
  instructionLanguage: string;
  timezone: string;
  dailyMinutesDefault: number;
}

/** Whole SQLite storage rows: JSON columns remain text, booleans remain integers. */
export type ProfileExportRow = Record<string, string | number | null>;
export interface ProfileExportDocument {
  format: 'pace-profile-export';
  formatVersion: 1;
  schema: string;
  exportedAt: string;
  appVersion: string;
  profileId: string;
  tables: Record<string, ProfileExportRow[]>;
}
export interface ProfileExportDto {
  json: ProfileExportDocument;
  passportMd: string;
  /** Safe basename; the browser adds .json and -passport.md. */
  filename: string;
}

export const AGE_RANGES = ['under_13', '13_17', '18_29', '30_49', '50_plus'] as const;

export interface EngineConfigDto {
  adapter: AdapterId;
  claudePath: string | null;
  tierMap: TierMap;
  /** The Anthropic API and OpenAI-compatible engines' settings. */
  apiEngines: ApiEngineSettings;
  concurrency: number;
  dailyCallCap: number;
  dailyOutputTokenCap: number;
}

/** Which API keys are stored. The keys themselves never leave the server. */
export interface EngineKeysDto {
  anthropic_api: boolean;
  /** A key is stored for the service the address now names. */
  openai_compatible: boolean;
  /** A key is stored, but for another service than the address now names; it is not sent anywhere. */
  openaiKeyElsewhere: boolean;
  /** "dpapi": sealed by Windows for this user account. "plain": stored without sealing (not on Windows). */
  protection: 'dpapi' | 'plain';
}

export interface UsageTodayDto {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

export interface EngineStatusDto {
  config: EngineConfigDto;
  /** Which keys are set. Absent for a paired device. */
  keys?: EngineKeysDto;
  status: ProviderStatus;
  /** The provider's latest report on the owner's plan limits, if any call has returned one. */
  rateLimit: RateLimitInfo | null;
  usageToday: UsageTodayDto;
  /** Epoch ms until which background work is paused by a plan limit, or null. */
  pausedUntil: number | null;
  /**
   * When the latest piece of work for Claude Code could not be started at all (it was not installed, or would not
   * take the call because it is not signed in), the time of that try; null once a later call has been sent. Only
   * the fact and the time: nothing of what the call was about.
   */
  lastCallRefused: number | null;
}

export interface CallDto {
  id: string;
  createdAt: number;
  taskId: string;
  adapter: string;
  model: string | null;
  attempt: number;
  status: CallStatus;
  durationMs: number | null;
  usage: CallUsage | null;
  error: string | null;
}

export interface CallDetailDto extends CallDto {
  /** The exact system prompt and input that were sent, or null once retention removed them. */
  request: unknown;
  response: unknown;
  /** The pictures that were sent with the request. Empty for a call without any, and once retention has removed the request. */
  images?: CallImageDto[];
}

/** A picture that went to the AI engine with a call. Shown under "What was sent" from `/api/media/<id>`. */
export interface CallImageDto {
  id: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  /** False when the picture has since been deleted (with its skill), or is not on this computer. */
  available: boolean;
}

/** What the server kept of an uploaded picture, after re-encoding it. */
export interface MediaUploadDto {
  id: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
}

export interface UsageDayDto {
  day: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  byTask: Record<string, { calls: number; outputTokens: number }>;
}

export interface JobDto {
  id: string;
  kind: string;
  stage: string;
  progress: number;
  status: JobStatus;
  error: string | null;
  usedCalls: number;
  reservedCalls: number;
  createdAt: number;
  updatedAt: number;
}

// ---- Skills and courses ----

/** Where a skill is on the way from request to course. The server works it out; the screens follow it. */
export type SkillStep =
  | 'checking'
  | 'check_failed'
  | 'declined'
  | 'confirm_scope'
  | 'outlining'
  | 'outline_failed'
  | 'review_outline'
  | 'detailing'
  | 'detailing_failed'
  | 'placement'
  | 'ready';

export interface SkillInput {
  requestText: string;
  goal: string;
  targetLevel: string | null;
  /** YYYY-MM-DD, or null. */
  deadline: string | null;
  dailyMinutes: number;
  daysPerWeek: number;
  equipmentReported: string;
  priorExperience: string;
}

export interface SkillSummaryDto {
  id: string;
  title: string;
  status: SkillStatus;
  step: SkillStep;
  domain: string | null;
  tier: TeachabilityTier | null;
  levelCount: number;
  nodeCount: number;
  /** Ideas the learner has started on, and ideas whose receipts meet the mastery rule. */
  learningCount: number;
  masteredCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface TeachabilityDto {
  /** The tier in effect, after the app's own rules. */
  tier: TeachabilityTier;
  modelTier: TeachabilityTier;
  overallScore: number;
  /** Why the app made the tier stricter than the AI's answer, if it did. */
  tierNotes: string[];
  guardrail: { label: string; reason: string; alternatives: { title: string; why_it_helps: string }[] }[];
  report: TeachabilityReportJson;
}

export interface EquipmentItemDto {
  id: string;
  name: string;
  required: boolean;
  userHas: boolean | null;
  alternativeNote: string | null;
}

export interface CourseNodeDto {
  key: string;
  title: string;
  kind: KnowledgeKind;
  claim: string;
  strand: string;
  estMinutes: number;
  threshold: boolean;
  requires: string[];
  state: NodeState;
  /** A procedure whose practice problems the app can generate itself. */
  hasVariantTemplate: boolean;
}

export interface CourseUnitDto {
  key: string;
  title: string;
  summary: string;
  type: string;
  strands: string[];
  nodes: CourseNodeDto[];
  /** Only in a course planned from the learner's own material: whether the unit rests on it or was added from general knowledge. */
  basis?: 'material' | 'general_knowledge';
}

/** One thing the learner gave a skill to be taught from, as its page lists it. */
export interface MaterialDto {
  id: string;
  /** `m3`: how a call names it. */
  key: string;
  title: string;
  kind: 'text' | 'markdown' | 'pdf';
  source: 'paste' | 'file';
  fileName: string | null;
  bytes: number;
  /** Characters of text read from it. */
  chars: number;
  passages: number;
  /** For a PDF: its pages, and how many had no text to read. */
  pages: number | null;
  pagesWithoutText: number | null;
  /** Passages a stored course plan or lesson has been given so far. */
  passagesUsed: number;
  /** Passages a written lesson points to. */
  passagesPointedTo: number;
  /** Its headings or pages, in order: the first forty, and how many there are. */
  sections: string[];
  sectionsTotal: number;
  /** How it starts, as it was read. */
  opening: string;
  /** False for a file whose bytes are not on this computer (after a profile was restored from a file). Null for pasted text. */
  fileHere: boolean | null;
  createdAt: number;
}

export interface MaterialListDto {
  materials: MaterialDto[];
  /** Characters of text all of them hold together, against `limits.charsPerSkill`. */
  chars: number;
  limits: { perSkill: number; textFileBytes: number; pdfBytes: number; pdfPages: number; charsEach: number; charsPerSkill: number };
  /** The most passage text one call carries, in characters. */
  perCall: { outline: number; level: number; lesson: number };
  /** Whether this installation can read PDF files. */
  pdf: boolean;
}

/** One material with everything that was read from it, for the learner to look through. */
export interface MaterialDetailDto extends MaterialDto {
  text: { key: string; label: string; text: string; used: boolean }[];
}

/** A refusal to add material: what was wrong and what to do. */
export interface MaterialRefusedDto {
  error: string;
  fix: string;
  code: string;
}

export interface CourseLevelDto {
  key: string;
  name: string;
  frameworkEquivalent: string;
  canDo: string[];
  estHours: number;
  hoursBasis: string;
  inScopeNote: string;
  mapState: LevelMapState;
  units: CourseUnitDto[];
  examFormat: string | null;
  capstoneTitle: string | null;
  warnings: string[];
}

export interface CourseMapDto {
  id: string;
  version: number;
  status: CourseMapStatus;
  title: string;
  framework: { name: string; is_official: boolean; notes: string };
  strands: { id: string; label: string; description: string }[];
  startLevelKey: string;
  levels: CourseLevelDto[];
  outOfScopeGuidance: { at_level: string; item: string; suggestion: string }[];
  scopedTarget: string | null;
  personalizationNotes: string[];
  warnings: string[];
  ownerFeedback: string | null;
  estimate: CourseEstimate;
}

export interface LessonSummaryDto {
  /** Only for a lesson that is in the course because a unit's check found a gap: what it goes over, in the course map's words. */
  goesOver?: string;
  /**
   * Only for a lesson that has not been started and must wait: for its unit's quick check (`check`), or for
   * something from an earlier level that is gone over first, which is still being prepared (`gap_preparing`)
   * or has a lesson that has not been started (`gap_to_take`). A lesson that waits is not written, and one
   * that was written already cannot be started yet.
   */
  heldBy?: 'check' | 'gap_preparing' | 'gap_to_take';
  id: string;
  key: string;
  levelKey: string;
  unitKey: string;
  order: number;
  title: string | null;
  nodeKeys: string[];
  nodeTitles: string[];
  status: LessonStatus;
  targetMinutes: number;
  estMinutes: number | null;
  /** Why the last attempt to write it failed, in plain words. */
  failure: string | null;
  /** The newest job writing this lesson, for progress. */
  job: JobDto | null;
  /** What a ready lesson holds, without giving its content away. */
  contents: { steps: number; practiceItems: number; reviewItems: number; correctionsApplied: number } | null;
  /**
   * Only for a written lesson of a skill that had material of the learner's own: how many passages of it the
   * lesson points to, and how many notes it carries where the material and the AI engine disagree.
   */
  material?: { pointsTo: number; notes: number };
}

/** A lesson as the player needs it: where the learner is and what they may see now. */
export interface LessonPlayDto {
  lessonId: string;
  skillId: string;
  skillTitle: string;
  title: string;
  status: LessonStatus;
  estMinutes: number | null;
  started: boolean;
  /**
   * Why a lesson that is written cannot be started yet, in words: something a quick check found missing from an
   * earlier level comes first. Left out when nothing holds the lesson.
   */
  waitsFor?: string;
  view: LessonView | null;
}

export interface SkillDetailDto extends SkillSummaryDto, SkillInput {
  teachability: TeachabilityDto | null;
  equipment: EquipmentItemDto[];
  map: CourseMapDto | null;
  /** The lessons of the levels mapped so far, in teaching order. */
  lessons: LessonSummaryDto[];
  /** The newest background job for this skill, for progress and errors. */
  job: JobDto | null;
  /** The quick checks at the start of this course's units that are on offer or have been taken. Usually empty. */
  unitChecks: UnitCheckLineDto[];
}

/** A unit's quick check as Today and the course page mention it. No marks, and no count of right answers. */
export interface UnitCheckLineDto {
  id: string;
  skillId: string;
  skillTitle: string;
  /** The level and the unit the check stands before. A unit key is only unique inside its level. */
  levelKey: string;
  unitKey: string;
  unitTitle: string;
  status: UnitCheckStatus;
  /** How many questions it has, and how many have been answered (right or wrong). */
  questions: number;
  answered: number;
  /** After it was taken: the concepts that get no lesson of their own, by title. */
  known: string[];
  /**
   * True for the check that stands beside a course's first lesson: it asks only about earlier levels, and
   * no lesson waits for it.
   */
  atStart: boolean;
  /** What the check found missing from an earlier level, if anything. Usually empty. */
  gaps: LevelGapDto[];
}

/**
 * Something a level takes for granted from an earlier level, which a unit's check found missing
 * (spec/09 §9.3, item 3). Words only: no mark and no count.
 */
export interface LevelGapDto {
  id: string;
  /** What the learner was taken to be able to do already, in the course map's words. */
  statement: string;
  /** The earlier level that holds it, by name. */
  fromLevel: string;
  /** The unit that builds on it, and waits for it. */
  unitTitle: string;
  /** True when a lesson of that unit was already under way or done when this was found: it is gone over before the rest of the unit. */
  unitUnderWay: boolean;
  /**
   * `preparing`: the earlier level's concepts are being written, and the unit waits.
   * `to_take`: the lessons that go over it are in the course, ahead of the unit.
   * `done`: they have been taken. `dropped`: nothing is gone over (`reason` says why).
   */
  stage: 'preparing' | 'to_take' | 'done' | 'dropped';
  /** While preparing: whether the work is under way, or waiting for a limit on AI calls to lift. */
  waitingFor: 'writing' | 'limit' | null;
  reason: LevelGapReason | null;
  /** True while the learner can go on without it with one button: it is being prepared, or one of its lessons has not been started. */
  canDrop: boolean;
  /** The lessons that go over it, in the order they are taken. */
  lessons: { id: string; title: string; status: LessonStatus }[];
}

/** A unit's quick check, as its own page shows it (spec/09 §9.4, stage B). Built field by field: no key or rubric is part of it. */
export interface UnitCheckDto {
  id: string;
  skillId: string;
  skillTitle: string;
  unitTitle: string;
  status: UnitCheckStatus;
  questions: number;
  answered: number;
  /** True when some of its questions are about what the unit's level takes for granted from an earlier level. */
  asksBelow: boolean;
  /**
   * True for the check that stands beside a course's first lesson. All of its questions are about earlier
   * levels, nothing waits for it, and it says nothing about the unit's own concepts.
   */
  atStart: boolean;
  /** The question in front of the learner, without its key. */
  question: { number: number; exercise: ExercisePublic } | null;
  /** True while an answer is stored and its check has not come back. */
  awaitingGrade: boolean;
  /** Why the last answer could not be checked, when it couldn't. */
  pendingError: string | null;
  /**
   * What happens to each concept that was planned for the unit, once the check has ended. Words only.
   * `brief`: no lesson of its own; a review on `reviewDueAt`, and a short reminder in the lesson named by `recapIn`
   * when one builds on it. `full`: taught in full.
   */
  result: {
    brief: { key: string; title: string; reviewDueAt: number | null; recapIn: string | null }[];
    full: { key: string; title: string }[];
    stoppedEarly: boolean;
    /**
     * Only for a check that asked about earlier levels. `inPlace`: what the learner showed they can
     * already do, which changes nothing. `gaps`: what is gone over before the unit, and where that stands.
     */
    below: { inPlace: string[]; gaps: LevelGapDto[] } | null;
  } | null;
  /** The lesson that comes next in this course, if one is planned. */
  nextLesson: { id: string; status: LessonStatus; title: string } | null;
  now: number;
}

export interface SelftestDto {
  status: string;
  instanceId: string;
  output: { echo: string; ready: boolean; note: string } | null;
  errors: string[];
  durationMs: number;
  resetsAt: number | null;
}

/** A lesson as Today lists it. */
export interface TodayLessonDto {
  lessonId: string;
  skillId: string;
  skillTitle: string;
  title: string;
  estMinutes: number | null;
  started: boolean;
}

/** A written "Need more information" check as Today shows it. */
export interface QuickCheckTodayDto {
  probeId: string;
  skillTitle: string;
  /** True when the learner has started it and not finished. */
  started: boolean;
  /** Present, and true, when the check asks its two practice problems first and then gives each idea a short recap and a question from memory. */
  recap?: true;
}

/** A written check as its page needs it. The steps are a lesson's, so the lesson player shows them. */
export interface ProbePlayDto {
  probeId: string;
  skillId: string;
  skillTitle: string;
  /** `gone`: it was skipped, could not be written, or is no longer needed. */
  status: 'writing' | 'ready' | 'started' | 'done' | 'gone';
  /** The one or two sentences shown before it starts. They begin "Need more information:". */
  intro: string;
  view: LessonView | null;
  /** Present, and true, when the check asks its two practice problems first and then gives each idea a short recap. */
  recap?: true;
  /** Present while the recap on screen is still held: how many milliseconds until the learner can carry on from it. */
  holdMs?: number;
}

/** Today's plan, in the order the learner should take it: reviews, the lesson in progress, new lessons. */
export interface TodayDto {
  /** The app's own clock when the plan was made, for saying how far off the next review is. */
  now: number;
  mode: SessionMode;
  minutes: number;
  reviews: {
    /** How many reviews this sitting would hold. Capped: never the whole overdue pile. */
    count: number;
    minutes: number;
    /** More is due than the sitting holds. Deliberately not a number. */
    more: boolean;
    /** A sitting started today and not yet finished. */
    session: { id: string; position: number; total: number } | null;
    /** When nothing is due now: when the next review comes due. Null when there are no cards yet. */
    nextDueAt: number | null;
    /** True once the learner has anything to review at all. */
    hasCards: boolean;
    /**
     * True when a review whose answer is a picture is due and was left out of the plan, because today's
     * limit on AI calls is used up and a picture needs one to be judged. Deliberately not a number.
     */
    heldForCalls: boolean;
  };
  /** Set after a week away, or when far more is due than a sitting holds. */
  welcomeBack: { costLine: string | null; skills: { id: string; title: string }[] } | null;
  inProgress: TodayLessonDto[];
  next: TodayLessonDto[];
  /** Skills with a suggested change to the course that is waiting for a yes or a no. */
  planChecks: { skillId: string; skillTitle: string }[];
  /** "Need more information": a short check on offer today, made of reviews that are due anyway. Usually null. */
  check: { skillTitle: string; items: number } | null;
  /** "Need more information", the written kind: two short practice problems on offer today, or under way. Usually null, and never beside `check`. */
  quickCheck: QuickCheckTodayDto | null;
  /** Level exams that can be taken, are under way, are being written or graded, or have a result to read. One line each. */
  exams: ExamTodayDto[];
  /** True while the two-minute look back at the memory activities is open and has not been put away. */
  lookBack: boolean;
  /** A quick check that is waiting at the start of a unit, one line each. Never in Quick mode. */
  unitChecks: UnitCheckLineDto[];
}

export interface ReviewStartInput {
  mode: SessionMode;
  minutes: number;
  scope?: ReviewScope;
  /** Reviews from one skill only. */
  skillId?: string;
}

/** A sitting of reviews as the player needs it. */
export interface ReviewPlayDto {
  id: string;
  /** The app's own clock, for saying how far off the next review is. */
  now: number;
  mode: SessionMode;
  ended: boolean;
  view: ReviewView;
  /** A "Need more information" check: a few reviews where the "how sure" pick cannot be skipped. */
  check: boolean;
}

/** Placement as its screen needs it. Nothing here says whether an answer was right until the end. */
export interface PlacementDto {
  status: PlacementStatus;
  /** The outline's "I can…" statements, level by level. */
  checklist: { levelKey: string; levelName: string; statements: { id: string; text: string }[] }[];
  ratings: Record<string, CanDoRatingJson>;
  /** The background work behind "preparing" and "summarizing". */
  job: JobDto | null;
  /** Where the course starts if placement is skipped: the level its outline suggests. */
  suggestedStart: { key: string; name: string };
  /**
   * The question in front of the learner, without its key. `standsInFor` is set when this typed
   * question is asked in place of one answered by sound, by marking a picture or by writing a
   * character, from which nothing could be measured: it says which form that was and why, never how
   * an answer did.
   */
  question: { number: number; levelName: string; strandLabel: string; exercise: ExercisePublic; standsInFor: { form: 'sound' | 'picture' | 'writing'; reason: string | null } | null } | null;
  /**
   * While the checklist is up: the sound forms this course could ask a question in, whatever the
   * device. The card uses it to offer the sound check once, before any question is written.
   */
  soundTypes: AudioType[];
  /** True while an answer is stored and its check has not come back. */
  awaitingGrade: boolean;
  /** True when the next question is still being written. */
  waitingForQuestions: boolean;
  /** Why the last answer could not be checked, when it couldn't. */
  pendingError: string | null;
  asked: number;
  /** What code worked out. Present from the moment the walk ends. */
  result: {
    startLevelKey: string;
    startLevelName: string;
    /** True when the starting level is a cautious lower bound rather than a clear result. */
    provisional: boolean;
    stoppedEarly: boolean;
    /** The level below the starting one, for "I'm rusty, start lower". Null at the first level. */
    lowerLevel: { key: string; name: string } | null;
    firstLevel: { key: string; name: string };
    strands: { strand: string; label: string; status: PlacementStrandStatus; levelName: string | null; provisional: boolean }[];
  } | null;
  /** The written explanation of the result, once it exists. */
  summary: { message_md: string; strandNotes: { label: string; note: string }[]; selfAssessmentNote: string | null } | null;
}

/** Something the app drew in the tutor's conversation because the tutor asked for it. */
export type TutorCardDto =
  | {
      kind: 'widget';
      id: string;
      widget: WidgetPublic['widget'];
      /** Asked, and answered, before anything of the widget is shown. */
      prediction_gate: string;
      prediction: string | null;
      /** Null until the learner has answered the question above. */
      view: WidgetPublic | null;
      text_alternative: string | null;
      explain_prompt: string | null;
      /** Questions to answer from memory afterwards, in the conversation. Nobody grades them. */
      retrieval_prompts: string[];
    }
  | { kind: 'notation'; id: string; caption: string; view: NotationView }
  /** A word or phrase to hear. The words are shown too; a voice on this device says them when the learner asks. */
  | { kind: 'speech'; id: string; text: string; language: string; rate: number }
  /** Code to change and run in this window's sandbox. Nothing is graded, and nothing the learner types leaves the window. */
  | { kind: 'sandbox'; id: string; language: 'python' | 'javascript' | 'typescript'; code: string; instructions_md: string }
  /** A question the learner asked to have brought back in reviews, and where it stands. */
  | { kind: 'review_item'; id: string; prompt_md: string | null; status: 'checking' | 'scheduled' | 'rejected' | 'removed'; reason: string | null };

/** A question the tutor's turn ended on, which only the learner's window can answer. */
export type TutorAskDto = { id: string; kind: 'confidence' } | { id: string; kind: 'code'; language: 'python' | 'javascript' | 'typescript'; code: string };

/** A note the tutor keeps about the learner. `text` is null while it would give away the question on screen. */
export interface TutorNoteDto {
  id: string;
  text: string | null;
  skillTitle: string;
  createdAt: number;
}

/** The conversation with the tutor beside a lesson or a review question. */
export interface TutorThreadDto {
  /** False until the lesson has been started, and when a review sitting has no question on screen. */
  available: boolean;
  /** What help is allowed on the step in front of the learner. */
  assistance: 'open' | 'after_grading';
  messages: {
    id: string;
    role: 'learner' | 'tutor';
    text: string;
    /** The quick button that started a learner turn, if one did. */
    button: string | null;
    /** What the app did during a tutor turn, in words ("Checked: 12*7 = 84"). */
    notes: string[];
    /** True when part of the reply was held back for giving an answer away. */
    blocked: boolean;
    /** What the app drew for this turn, in order. */
    cards: TutorCardDto[];
  }[];
  /** What the tutor is waiting on from this window, if anything. Nothing else can be sent until it is answered. */
  ask: TutorAskDto | null;
  /** What the tutor keeps about this learner, newest first. */
  notes: TutorNoteDto[];
  /** The review questions the learner asked for, newest first. */
  reviewItems: Extract<TutorCardDto, { kind: 'review_item' }>[];
}

/** One of the app's AI prompts, as the prompt editor lists it. */
export interface PromptSummaryDto {
  file: string;
  title: string;
  /** The task this prompt drives, when it names one. */
  task: string | null;
  /** True when the owner has a local edit in place of the shipped prompt. */
  edited: boolean;
}

export interface PromptDetailDto extends PromptSummaryDto {
  /** A short hash of the prompt in effect; it is stored with every AI call. */
  version: string;
  shipped: string;
  /** The text in effect: the local edit when there is one, otherwise the shipped prompt. */
  current: string;
}

/** One "Report a problem", as listed under Settings. */
export interface ReportDto {
  id: string;
  createdAt: number;
  surface: 'lesson' | 'review';
  reason: ReportReason;
  note: string;
  includeAnswer: boolean;
  status: 'open' | 'replaced' | 'dismissed';
  skillTitle: string;
  lessonTitle: string | null;
  /** The first words of the reported question or passage. Null when the report is about a whole lesson. */
  excerpt: string | null;
  /** The rewrite of the lesson it is about: not started, under way, published (the report is then `replaced`), or not passed. */
  rewrite: 'waiting' | 'writing' | 'done' | 'failed';
}

/** One proposed change to a course, as the learner sees it. */
export interface ReplanActionDto {
  index: number;
  kind: ReplanActionJson['action'];
  /** What the change is, in plain words, written by code. */
  title: string;
  reason: string;
  evidence: string[];
  state: ReplanActionState;
  /** The questions a skip depends on, once the learner has agreed to try them. */
  proof: { total: number; answered: number; current: ExercisePublic | null; awaitingGrade: boolean; error: string | null } | null;
}

/** A look at how a course is going (spec/09 §9.11). */
export interface ReplanDto {
  id: string;
  status: 'thinking' | 'proposed' | 'nothing' | 'closed' | 'failed';
  trigger: 'unit_done' | 'pattern' | 'request';
  request: string | null;
  message: string;
  noChange: string[];
  actions: ReplanActionDto[];
  createdAt: number;
  error: string | null;
}

/** The intake questionnaire, as the page draws it. */
export interface IntakeFormDto {
  formatItems: { id: string; text: string }[];
  drivers: { id: string; label: string }[];
  accommodations: { id: string; label: string }[];
  focusMinutes: number[];
}

export interface TraitCardDto {
  id: TraitId;
  title: string;
  core: boolean;
  status: TraitStatus;
  /** "Settled", "Still learning about you" or "Waiting for your first reviews". Never a score. */
  statusLabel: string;
  plain: string;
  /** What the status rests on, as a count in words. Null when there is nothing to count yet. */
  evidence: string | null;
  /** The learner's latest "That's not right" note on this trait, if they left one, and the reply to it. */
  note: { text: string; at: number; reply: NoteReplyDto | null } | null;
}

/**
 * The reply to a note. `lines` is the app's own, written from what it had recorded when the note was
 * saved: there at once, and for good when the engine's words fail their checks or never come.
 * `engine` is the engine's wording of two of its parts, once it has passed the checks: that the note was read, and
 * what the learner can change. What was measured (`lines[1]`), what a note changes (`lines[2]`) and what would
 * settle it (`lines[4]`) are always the app's own sentences.
 */
export interface NoteReplyDto {
  /** When the facts were written down. */
  at: number;
  lines: string[];
  engine: { read: string; yourSay: string } | null;
}

export type ActivityPart = 'memory' | 'pairs';
/** A moment in a run that the server times: the word list learned; the symbols learned; each look-back begun. */
export type ActivityMark = 'words_done' | 'pairs_done' | 'words_recall' | 'pairs_recall';

/** One change to how the learner is taught: suggested, in effect, declined or undone (spec/07 §7.8). */
export interface AdaptationDto {
  id: string;
  status: 'proposed' | 'applied' | 'declined' | 'reverted';
  title: string;
  explanation: string;
  decidedAt: number | null;
  /** The AI engine's wording of the suggestion, once written and checked; null until then, and when it was refused. */
  wording: { headline: string; whatChanges: string; why: string; whySeeing: string; undoNote: string } | null;
}

/** One memory activity, ready to run in the browser: everything it will show, made from a seed. */
export type ActivityDto =
  | { id: string; part: 'memory'; plan: Part2Plan; slow: boolean }
  | { id: string; part: 'pairs'; plan: Part3Plan; slow: boolean; askWordList: boolean }
  /** The later look-back: the symbols to ask about and nothing else. No word is sent. */
  | { id: string; part: 'delayed'; plan: LookbackPublic; slow: boolean };

/** The "How you learn" page (spec/07 §7.9). */
export interface HowYouLearnDto {
  assessed: boolean;
  form: IntakeFormDto;
  /** What the learner said in part 1, for showing and changing it. */
  intake: IntakeJson | null;
  summary: { state: 'none' | 'writing' | 'ready' | 'failed'; md: string | null; error: string | null };
  playbook: string[];
  traits: TraitCardDto[];
  /** True once every core trait is settled. */
  complete: boolean;
  /** Changes the app suggests, at most three at a time; and the ones in effect, each with an undo. */
  proposals: AdaptationDto[];
  changes: AdaptationDto[];
  /** Every suggestion ever made and what became of it, newest first. */
  history: AdaptationDto[];
  /** True while the engine is wording a waiting suggestion: the page looks again shortly. */
  wordingUnderWay: boolean;
  /** True while the engine is wording the reply to a note: the page looks again shortly. */
  replyUnderWay: boolean;
  /** Where the learner's own results disagree with what they said they prefer. Found by code; usually empty. */
  mismatches: { id: string; message: string; implication: string }[];
  /** The two short memory activities (parts 2 and 3). Never forced; offered until done. */
  activities: { part: ActivityPart; title: string; minutes: number; done: boolean }[];
  /**
   * The look back a day or so after "Symbols and words": waiting until `opensAt`, ready, or done.
   * Null until that activity has been finished.
   */
  lookBack: { state: 'waiting' | 'ready' | 'done'; opensAt: number | null; title: string; minutes: number } | null;
}
