// What the exam, capstone, transfer and dashboard screens read. Kept beside the features rather
// than in the shared `api.ts`, so that file stays as it was.
import type { ExamOutcome, Grade } from '@pace/db';
import type { JobDto } from '../api';
import type { RetentionReport, TransferTally } from '../dashboard/retention';
import type { LessonResponse } from '../code/schema';
import type { StrokeReveal } from '../handwriting/judge';
import type { ExercisePublic } from '../lessons/session';
import type { MediaPublic, MediaReveal } from '../media/schema';
import type { MediaUploadDto } from '../api';
import type { ProjectDraft } from './draft';
import type { DeliverableKindAvailable, ProjectFile, ProjectFilesLanguage, ProjectLanguage, ProjectRun } from './handin';
import type { ExamAnswerForm, ExamResponse } from './performance';
import type { ExamReadiness } from './policy';

/**
 * Where a level's exam stands.
 * not_ready: the level isn't far enough along. offer: it can be written. writing: being written
 * and checked. stopped: writing failed. ready: written and waiting. open: a sitting is under way.
 * grading: handed in. passed, failed, deferred: the newest result. left: the newest sitting was
 * given up, or ran out of time with nothing answered; it has no result, its exam is used up, and a
 * new one can be written.
 */
export type ExamState = 'not_ready' | 'offer' | 'writing' | 'stopped' | 'ready' | 'open' | 'grading' | 'passed' | 'failed' | 'deferred' | 'left';
/** locked: the exam comes first. not_yet: handed in, and the rubric says not yet. */
export type CapstoneState = 'locked' | 'offer' | 'writing' | 'stopped' | 'ready' | 'grading' | 'passed' | 'not_yet';

export interface CriterionLineDto {
  criterion: string;
  status: 'met' | 'partly' | 'missed';
}

export interface CapstoneBriefDto {
  title: string;
  brief_md: string;
  deliverable_md: string;
  self_check_md: string;
  milestones: { description_md: string; estMinutes: number }[];
  safetyNotes: string[];
  estMinutes: number;
  criteria: { criterion: string; points: number; core: boolean }[];
  /** How this project is handed in. A brief written before there was a choice is `text`. */
  handIn: ProjectHandInDto;
}

/** How a project is handed in, and what is on the server for the next hand-in. */
export interface ProjectHandInDto {
  kind: DeliverableKindAvailable;
  /** For a program: the language it is written in. */
  language: ProjectLanguage | null;
  /** For pictures: what they must show. */
  picturesShow_md: string | null;
  /** For pictures: the same project, to be described in words by a learner who cannot make or photograph it. */
  inWords_md: string | null;
  /**
   * For pictures: the ones added for the next hand-in and not handed in yet, oldest first. They
   * are on the server already (a picture is checked and stripped there), so a reload shows them again.
   */
  waiting: MediaUploadDto[];
  /** For pictures: they could not be judged as pictures right now, and why (the engine in use cannot look at one). Said before anything is uploaded. */
  picturesProblem: string | null;
  /** For a program in SQL: the tables the queries run against, as the statements that make them. Null for everything else. */
  setupSql: string | null;
  /**
   * For a program handed in as several files: the names the brief starts it with, the entry file
   * first. Null for a program of one file and for everything else.
   */
  files: string[] | null;
  /**
   * What the learner has written for the next hand-in and not handed in yet, kept on this computer
   * so that closing the window loses nothing. It is never graded and never sent to a model. Null
   * when there is nothing. A part that is missing was left empty: after a hand-in, a draft with no
   * parts at all means the learner emptied the form, and it is not filled again from that hand-in.
   */
  draft: ProjectDraft | null;
}

/** What was handed in when it was not a written project, shown back with the result. */
export type ProjectGivenDto =
  | { type: 'pictures'; pictures: MediaUploadDto[]; note: string }
  | { type: 'words'; text: string }
  | { type: 'code'; language: ProjectLanguage; code: string; run: ProjectRun | null }
  | { type: 'files'; language: ProjectFilesLanguage; files: ProjectFile[]; entry: string; run: ProjectRun | null };

export interface CapstoneResultDto {
  passed: boolean | null;
  /** Rubric points earned and possible, counted by code. */
  points: number;
  outOf: number;
  criteria: CriterionLineDto[];
  feedbackLine: string;
  /** What was handed in, so it can be improved and handed in again. Empty for pictures and for a program, which are in `given`. */
  text: string;
  /** The pictures (with their note), the description given in their place, or the program. Null for a written project. */
  given: ProjectGivenDto | null;
  /** The hand-in could not be read at all, and why. It is then not a "not yet": nothing was judged, and it can be handed in again. */
  notRead: string | null;
}

/** One mapped level's exam and capstone, for the skill's page. */
export interface LevelCheckDto {
  levelKey: string;
  levelName: string;
  frameworkEquivalent: string;
  readiness: ExamReadiness;
  /** The rule a sitting is judged by, as two shares from 0 to 1. */
  policy: { minOverall: number; minComponent: number; capstoneMin: number };
  exam: {
    state: ExamState;
    job: JobDto | null;
    /** Why writing it failed, in fixed words. */
    failure: string | null;
    /** The sitting under way, being graded, or most recently graded; for `left`, the sitting that was given up. */
    attemptId: string | null;
    questions: number | null;
    /** The minutes the questions were planned to take. */
    minutes: number | null;
    /** How long a sitting started now would last, in whole minutes: said before the learner starts. Null when the exam is not waiting. */
    timeAllowedMinutes: number | null;
    /** That time includes the learner's extra time. */
    extendedTime: boolean;
    /** How a sitting started now could be paused: how many times, and for how many minutes in all. Null when it could not be, or the exam is not waiting. */
    pause: { times: number; minutes: number } | null;
    /** How many sittings have been graded so far. */
    sittings: number;
    /**
     * Said before the start, for an exam that waits with a sound or a picture question in it, or a
     * character to write (`writing`, present only when there is one): how many of each. Null for
     * every other exam.
     */
    performance: { sound: number; picture: number; writing?: number } | null;
  };
  capstone: {
    state: CapstoneState;
    job: JobDto | null;
    failure: string | null;
    brief: CapstoneBriefDto | null;
    result: CapstoneResultDto | null;
    /** Why grading could not finish, when it couldn't. */
    error: string | null;
  };
  /** The exam is passed and the capstone is passed. */
  achieved: boolean;
}

export interface ExamResultItemDto {
  number: number;
  nodeTitle: string;
  prompt_md: string;
  yourAnswer: string;
  /**
   * For a sound or a picture question. `form`: how it was answered. `given`: what was handed in,
   * without the pitch readings. `media` and `mediaReveal`: the picture that was drawn on, and
   * where its marks go. All shown only now that the exam is graded.
   */
  form: ExamAnswerForm | null;
  given: ExamResponse | null;
  media: MediaPublic | null;
  mediaReveal: MediaReveal | null;
  /** Only for a character to write: its strokes in order from the stroke data, and what code found for each stroke the learner made. */
  strokeReveal?: StrokeReveal | null;
  /** The written question was answered in place of the sound question. `prompt_md` is then the written one. */
  standIn: boolean;
  grade: Grade | null;
  feedbackLine: string;
  criteria: CriterionLineDto[];
  /** The time ran out before this question had an answer. */
  unanswered: boolean;
  /** Shown only now that the exam is handed in and graded. */
  answer_md: string;
  explanation_md: string;
}

export interface ExamResultDto {
  outcome: ExamOutcome;
  overall: number | null;
  deferredReason: string | null;
  components: { id: string; label: string; weight: number; score: number | null; met: boolean | null; questions: number; graded: number; recalled: number }[];
  /** The ideas to go back over, with the lesson each was taught in. */
  revisit: { nodeKey: string; title: string; lessonId: string | null }[];
  items: ExamResultItemDto[];
  /** Whether this pass, with the capstone, completes the level. */
  levelAchieved: boolean;
  /** The clock handed this sitting in, and how many questions had no answer by then. */
  timedOut: boolean;
  unanswered: number;
}

/**
 * A sitting's clock as the server has it. The browser counts down from `remainingMs` and never
 * compares anything with its own clock; every response brings a fresh figure.
 */
export interface ExamClockDto {
  /** The time this sitting was given, in whole minutes. */
  allowedMinutes: number;
  extendedTime: boolean;
  /** Time left when this was sent. Zero once the time is up or the sitting is closed. While paused it stands still. */
  remainingMs: number;
  pause: ExamPauseDto;
}

/**
 * Where a sitting's pauses stand, by the server's clock. While `paused`, the question is not sent
 * and the exam's clock stands still; `leftMs` runs down instead, and at zero the clock starts
 * again by itself.
 */
export interface ExamPauseDto {
  paused: boolean;
  /** A pause could be started now. */
  canPause: boolean;
  /** How many pauses this sitting may have, and how many have begun. */
  times: number;
  used: number;
  /** How long its pauses may last in all, in whole minutes. */
  minutes: number;
  /** Pause time not yet used when this was sent. */
  leftMs: number;
  /** How long the sitting has been paused in all so far. */
  pausedMs: number;
}

/** One sitting of a level exam. Nothing here says whether an answer was right until it is graded. */
export interface ExamSittingDto {
  id: string;
  skillId: string;
  skillTitle: string;
  levelKey: string;
  levelName: string;
  frameworkEquivalent: string;
  status: 'open' | 'grading' | 'graded' | 'abandoned';
  intro_md: string;
  total: number;
  answered: number;
  /**
   * The question in front of the learner, without its key. Null once every one has an answer.
   * `standIn`: it is the written question the learner chose in place of a sound question.
   * `canStandIn`: it is a sound question, and its written stand-in can be chosen.
   * A character to write says in `exercise.stroke.choosing` whether its strokes are being chosen in place of drawn.
   */
  question: { number: number; exercise: ExercisePublic; standIn: boolean; canStandIn: boolean } | null;
  /** The grading work, once handed in. */
  job: JobDto | null;
  error: string | null;
  policy: { minOverall: number; minComponent: number };
  result: ExamResultDto | null;
  /** Null for a sitting with no clock (one from before exams were timed). */
  clock: ExamClockDto | null;
  /** What was typed, drawn or recorded so far for the question on screen, so a reload loses nothing. */
  draft: { itemId: string; response: ExamResponse } | null;
  /** The picture a saved upload names, so it can be shown again. */
  draftPicture: MediaUploadDto | null;
  /**
   * The saved take or picture was handed in and could not be measured: why. The question stays
   * open: it can be answered again, answered in writing, or left as it is. Never a miss.
   */
  notMeasured: string | null;
  /** A picture handed in now could not be judged today: the day's AI calls are used up. Said before anything is drawn. */
  noImageCall: boolean;
  /** Who handed it in: the learner, or the clock. Null while it is open, and on older sittings. */
  endedBy: 'learner' | 'time' | null;
  /**
   * True when this sitting is the only one its written exam gets: giving it up, or letting the
   * time run out with nothing answered, closes that exam for good. False on a sitting started
   * before that rule, which can be left and its exam sat again.
   */
  oneSitting: boolean;
}

/**
 * One line on Today about a level's exam or its project. Never a score or a result: only that
 * something can be done.
 *
 * For the exam. offer: the level is far enough along for its exam to be written. stopped: writing
 * it failed. writing: being written and checked. ready: written and waiting. open: a sitting is
 * under way. grading: handed in. result: graded, and the result has not been opened yet.
 * retake: the last result has been opened, it was not a pass, and a new exam can be written; said
 * once per result, until the learner takes it up or says "not now". The same line is said once
 * after a sitting that was given up or ran out with nothing answered.
 *
 * For the project, once the exam is passed. offer: its brief can be written. stopped, writing: as
 * for the exam. ready: the brief is written and nothing has been handed in. open: something was
 * handed in, the result has been seen, and it can be improved and handed in again. grading:
 * handed in. result: graded, and the result has not been seen yet.
 */
export interface ExamTodayDto {
  subject: 'exam' | 'project';
  kind: 'offer' | 'stopped' | 'writing' | 'ready' | 'open' | 'grading' | 'result' | 'retake';
  skillId: string;
  skillTitle: string;
  levelKey: string;
  levelName: string;
  /** The exam sitting to open, for `open`, `grading` and `result`; for `retake`, the sitting whose offer this is. Null for the project. */
  attemptId: string | null;
  /** For `ready`: how many questions, and how long a sitting would last. */
  questions: number | null;
  timeAllowedMinutes: number | null;
  /** For `open`: whole minutes left on the clock, cut not rounded. Null when the sitting has no clock. */
  minutesLeft: number | null;
  /** For `open`: the sitting is paused, so its clock is standing still. */
  paused: boolean;
}

export interface TransferOfferDto {
  /** The one question on offer now, if any. */
  offer: { skillId: string; skillTitle: string; nodeKey: string; nodeTitle: string } | null;
}

export interface TransferPlayDto {
  skillId: string;
  skillTitle: string;
  nodeKey: string;
  nodeTitle: string;
  /** closed: there is no question to answer on this idea right now. */
  phase: 'answer' | 'confidence' | 'grading' | 'graded' | 'closed';
  /**
   * The question. For an idea taught by sound or by picture that has one, it is the question in
   * that form while it waits for an answer; otherwise the written question. Once an answer is in,
   * it is the question that was answered.
   */
  exercise: ExercisePublic | null;
  /** While `exercise` is a sound or picture question: the written question that may be answered instead. Null otherwise. */
  written: ExercisePublic | null;
  /** The last answer could not be measured, so nothing was recorded and the question is still open: why. */
  notMeasured: string | null;
  /** A picture handed in now could not be judged today: the day's AI calls are used up. */
  noImageCall: boolean;
  /** Once an answer is in: what was handed in, without any pitch readings. Null for a written answer. */
  given: LessonResponse | null;
  /** The written question was answered in place of the sound or picture one. */
  answeredWritten: boolean;
  error: string | null;
  result: { grade: Grade; line: string; feedbackLine: string; criteria: CriterionLineDto[]; ungradableReason: string | null } | null;
}

export interface SkillRetentionDto {
  id: string;
  title: string;
  report: RetentionReport;
  transfer: TransferTally;
}

/** The retention and come-back dashboard: counts only, worked out from receipts. */
export interface DashboardDto {
  now: number;
  overall: RetentionReport;
  transfer: TransferTally;
  skills: SkillRetentionDto[];
  /** Shown with the figures while no check of the grader is on record in the app (spec/14 §14.4). */
  graderNote: string;
}
