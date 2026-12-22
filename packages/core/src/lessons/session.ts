// Taking a lesson (spec/09 §9.6; spec/08 §8.5). Pure logic: given the published lesson, where the
// learner is and what they just did, it says what changes and what the browser may now see.
// Two rules shape everything here:
//   1. Attempt first. Nothing is explained before the learner has committed to a prediction.
//   2. Protected items. An answer key, rubric or explanation is never part of a view until the
//      item's policy allows it: after a right answer or "just tell me" in practice, and only
//      after grading on a verify item.
import type { Grade, GroundingPointerJson, KnowledgeKind, TeachingPlanEntryJson } from '@pace/db';
import { audioAnswerText, audioDetailOpen, publicAudio, slimAudioResponse, type AudioPublic } from '../audio/exercise';
import { judgeAudio } from '../audio/grade';
import { isAudioExercise, isAudioResponse } from '../audio/schema';
import { isBlankCode, judgeRun } from '../code/grade';
import { isRunnable, isRunnableResponse, publicCode, solutionMarkdown, type CodePublic, type ExpectedRows, type LessonExercise, type LessonResponse } from '../code/schema';
import { isOpenType, type Asset, type ExerciseResponse, type Hint } from '../content/exercise';
import { gradeDeterministic, gradeNumeric, type DeterministicResult } from '../grading/deterministic';
import { matchText } from '../grading/normalize';
import { parseNumericAnswer } from '../math/evaluator';
import { MODEL_KNOWLEDGE } from '../material/limits';
import { judgeMarks } from '../media/marks';
import { isMediaExercise, isMediaResponse, mediaAnswerMode, mediaAnswerText, mediaResponseProblem, mediaReveal, publicMedia, type MediaPublic, type MediaReveal } from '../media/schema';
import { judgeStrokeAnswer, strokeReveal, type StrokeReveal } from '../handwriting/judge';
import { isStrokeExercise, isStrokeResponse, publicStroke, STROKE_KEY_NOTE, strokeAnswerMode, strokeAnswerText, type StrokeData, type StrokePublic, type StrokeResponse } from '../handwriting/schema';
import { isMusicExercise, musicAnswerText, musicReveal, publicAssets, publicMusic, SKIPPED_LISTENING, type MusicGrade, type MusicPublic } from '../music/exercise';
import type { NotationView } from '../music/notation';
import { checkMusicVariantAnswer, generateMusicVariant, isMusicVariant, variantMusicPublic, type MusicVariant } from '../music/templates';
import { applyErroneousGrade, actErroneous, erroneousAnswerText, erroneousDone, isErroneous, newErroneous, viewErroneous, type ErroneousExample, type ErroneousState, type ErroneousView } from '../procedures/erroneous';
import { actMixed, buildMixedSet, mixedDone, viewMixed, type ConfusableSibling, type MixedState, type MixedView } from '../procedures/mixed';
import { createRng } from '../random';
import { checkSteps, formatStepValue, publicSteps, type StepEntry, type StepMark, type StepPublic } from '../variants/steps';
import { generateVariant, type Variant, type VariantTemplate } from '../variants/template';
import type { WidgetAsset, WidgetInput, WidgetName } from '../widgets/schema';
import { applyWidgetInput, newWidgetState, publicWidget, widgetReady, type MinimapNode, type WidgetPublic, type WidgetState } from '../widgets/view';
import type { Ladder, LessonOutput, Segment, SegmentOfKind } from './schema';

export interface SessionNode {
  key: string;
  title: string;
  kind: KnowledgeKind;
  /** The node's variant template, from the course map or from this lesson. */
  template: VariantTemplate | null;
  /** The procedures this one is easily confused with (`practice.discriminates_from`), for the "which method fits?" problems. */
  confusable?: ConfusableSibling[];
}

export interface SessionContext {
  lesson: LessonOutput;
  nodes: SessionNode[];
  plan: TeachingPlanEntryJson[];
  /** Seeds every shuffle and generated problem, so a reload shows the same thing. */
  seed: string;
  /** The skill's concepts as they stand now, for a widget that shows where one sits. */
  map?: MinimapNode[];
  /** For SQL exercises: the rows a right answer gives, by exercise and test, from the version's sandbox check. */
  codeExpected?: Record<string, ExpectedRows>;
  /** For stroke-order exercises: the strokes of each character asked for, from the installed stroke data. A character the data lacks is null. */
  strokeData?: StrokeData;
  /** Only for a lesson written from the learner's own material: the passages its writer was given, as a pointer to each is worded. */
  grounding?: GroundingPointerJson[];
}

/**
 * Where an explanation comes from, for a lesson written from the learner's own material: the passages it points
 * to (the material's name and the place in it), whether any of it is from general knowledge instead, and a note
 * when the material and the engine disagree. Decided by code from the lesson's `sources`.
 */
export interface ExplanationBasis {
  from: { material: string; where: string }[];
  general: boolean;
  note_md: string | null;
}

function basisOf(ctx: SessionContext, s: { sources: string[]; source_note_md?: string | null }): ExplanationBasis | undefined {
  if (!ctx.grounding) return undefined;
  const known = new Map(ctx.grounding.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const from = s.sources.flatMap((id) => {
    const p = known.get(id);
    const line = p ? `${p.material}\n${p.label}` : '';
    if (!p || seen.has(line)) return [];
    seen.add(line);
    return [{ material: p.material, where: p.label }];
  });
  return { from, general: from.length === 0 || s.sources.includes(MODEL_KNOWLEDGE), note_md: from.length > 0 ? (s.source_note_md ?? null) : null };
}

/** How many struggle hints a learner may take before the lesson resolves (spec/09 §9.6). */
export const STRUGGLE_HINT_BUDGET = 2;
/** A ladder stops offering new problems after this many, so nobody is trapped on it. */
export const LADDER_MAX_PROBLEMS = 6;
const RUNGS = ['L1', 'L2', 'L3', 'L4'] as const;
type Rung = (typeof RUNGS)[number];

export type Step =
  | { id: string; nodeKey: string; type: 'read' | 'explain' | 'self_explain' | 'analogy' | 'ladder'; segmentId: string }
  | { id: string; nodeKey: string; type: 'predict'; segmentId: string; struggleId: string | null }
  | { id: string; nodeKey: string; type: 'widget'; segmentId: string }
  | { id: string; nodeKey: string; type: 'exercise' | 'verify'; segmentId: string; exerciseId: string };

/** The lesson as a list of steps the learner takes one at a time, in order. */
export function buildSteps(lesson: LessonOutput): Step[] {
  const steps: Step[] = [];
  // An erroneous example is taken inside its procedure's ladder, never as a step of its own.
  const inLadder = new Set(lesson.exercises.filter(isErroneous).map((e) => e.id));
  for (const s of lesson.segments) {
    const base = { nodeKey: s.node_id, segmentId: s.id };
    switch (s.kind) {
      case 'open_gap':
      case 'close':
        steps.push({ id: s.id, type: 'read', ...base });
        break;
      case 'predict': {
        const struggle = lesson.segments.find((x) => x.kind === 'struggle' && x.for_segment_id === s.id);
        steps.push({ id: s.id, type: 'predict', struggleId: struggle?.id ?? null, ...base });
        break;
      }
      case 'struggle':
        break; // Its hints are offered inside the prediction step.
      case 'resolve': {
        steps.push({ id: s.id, type: 'explain', ...base });
        // A widget follows its explanation as a step of its own, and its recall questions follow it:
        // protected checks, taken exactly like a verify item.
        const widget = s.widget;
        if (widget) {
          steps.push({ id: `${s.id}.widget`, type: 'widget', ...base });
          for (const exerciseId of widget.retrieval_prompts) steps.push({ id: `${s.id}.${exerciseId}`, type: 'verify', exerciseId, ...base });
        }
        break;
      }
      case 'self_explain':
        steps.push({ id: s.id, type: 'self_explain', ...base });
        break;
      case 'connect':
        steps.push({ id: s.id, type: s.analogy ? 'analogy' : 'read', ...base });
        break;
      case 'practice':
        if (s.ladder) steps.push({ id: `${s.id}.ladder`, type: 'ladder', ...base });
        for (const exerciseId of s.exercise_ids) if (!inLadder.has(exerciseId)) steps.push({ id: `${s.id}.${exerciseId}`, type: 'exercise', exerciseId, ...base });
        break;
      case 'verify':
        for (const exerciseId of s.exercise_ids) steps.push({ id: `${s.id}.${exerciseId}`, type: 'verify', exerciseId, ...base });
        break;
    }
  }
  return steps;
}

// ---- What is stored for each step ----

interface PredictState {
  attempts: { text: string; noIdea: boolean }[];
  hints: number;
}
interface ExplainState {
  /** 0 is the planned explanation; 1 and up are the alternatives. */
  showing: number;
  switches: number;
  /** Kept by alternative index; absent in progress saved before alternatives had widgets. */
  widgets?: Record<number, WidgetState>;
}
interface TextState {
  text: string | null;
}
interface WidgetStepState extends WidgetState {
  /** The answer to the prediction gate. Nothing of the widget is shown before it exists. */
  prediction: { text: string; noIdea: boolean } | null;
  /** What the learner wrote for the explain prompt; null until they have. */
  explanation: string | null;
}
export interface PracticeAttempt {
  attemptId: string;
  response: LessonResponse;
  /** null while an AI grade is still to come. */
  correct: boolean | null;
  score: number | null;
  grade: Grade | null;
  feedbackLine: string | null;
  feedback: { option_id: string; feedback_md: string }[];
  close: boolean;
  /** For a music answer: a line that is safe before the answer is shown (it never states the key). */
  note?: string | null;
  /** A listening question the learner chose not to hear. It is not a miss. */
  skipped?: boolean;
  /** For a sound-input answer: more to read once it is checked (for speech, possible issues to listen for). */
  detail?: string[];
}
interface ExerciseState {
  hints: number;
  told: boolean;
  attempts: PracticeAttempt[];
  /** True once the learner took the stand-in for a sound-input question: the step then asks that exercise instead. */
  alt?: boolean;
}
interface LadderProblem {
  no: number;
  stem: string;
  /** The key: a number for generated problems, text for a fallback instance or a music problem. */
  answer: number | string;
  variant: Variant | MusicVariant | null;
}
interface LadderState {
  rung: Rung;
  /** How many worked-example steps are revealed. */
  revealed: number;
  guesses: string[];
  problem: LadderProblem | null;
  results: LadderResult[];
  finished: boolean;
  /** The erroneous example, once the learner has reached it. Only in a lesson that has one. */
  erroneous?: ErroneousState;
  /** The "which method fits?" problems, set when the ladder's own problems end. Only when the node has taught siblings. */
  mixed?: MixedState;
}
export interface LadderResult {
  no: number;
  rung: Rung;
  given: string;
  correct: boolean;
  answer: string;
  skipped?: boolean;
  /** When the learner entered their steps: what code found, in one line, and each step marked. */
  stepNote?: string;
  steps?: StepMark[];
}
export interface VerifyResult {
  grade: Grade;
  feedbackLine: string;
  criteria: { criterion: string; status: 'met' | 'partly' | 'missed' }[];
  ungradableReason: string | null;
}
interface VerifyState {
  attemptId: string | null;
  response: LessonResponse | null;
  /** undefined until the learner picks a band or skips; null means skipped. */
  confidence?: number | null;
  receiptId: string | null;
  result: VerifyResult | null;
  /** Set when grading could not finish; the learner can ask again. */
  gradingError: string | null;
  /** True once the learner took the stand-in for a sound-input question: the step then asks that exercise instead. */
  alt?: boolean;
}

export interface ProgressState {
  stepIndex: number;
  steps: Record<string, unknown>;
  completed: boolean;
}

export const initialProgress = (): ProgressState => ({ stepIndex: 0, steps: {}, completed: false });

// ---- What the browser is shown ----

/** An exercise as a learner sees it: the question and the choices, never the key. */
export interface ExercisePublic {
  id: string;
  type: LessonExercise['type'];
  /** A code exercise: its language, starter code, tests and how to run them. Never its solution. */
  code?: CodePublic;
  prompt_md: string;
  assets: Asset[];
  options?: { id: string; text_md: string }[];
  items?: { id: string; text_md: string }[];
  left?: { id: string; text_md: string }[];
  right?: { id: string; text_md: string }[];
  blanks?: string[];
  /** For a music question: the staff or the sound, and how to answer. Never the key. */
  music?: MusicPublic;
  /** For a sound-input question: what it needs from the device, and what to read, hear or say. */
  audio?: AudioPublic;
  /** For a drawing or an upload: the surface or what to upload, and what is offered instead. Never the regions to mark. */
  media?: MediaPublic;
  /** For stroke-order practice: the square to write on. The strokes themselves only while practicing, never before a check from memory is graded. */
  stroke?: StrokePublic;
}

interface ViewBase {
  id: string;
  nodeKey: string;
  nodeTitle: string;
  /** The step the learner is on. Earlier steps are shown as they were left. */
  current: boolean;
  /** `open` allows help; `after_grading` allows none until the item is graded (DECISIONS §2.18). */
  assistance: 'open' | 'after_grading';
}

export type StepView = ViewBase &
  (
    | { type: 'read'; content_md: string }
    | {
        type: 'predict';
        prompt_md: string;
        response_kind: 'free_text' | 'numeric' | 'choice';
        choices: string[];
        attempts: { text: string; noIdea: boolean }[];
        hints: Hint[];
        canHint: boolean;
        canContinue: boolean;
      }
    | { type: 'explain'; format: string; content_md: string; assets: Asset[]; memory_hook_md: string | null; showing: number; alternatives: number; widget?: { view: WidgetPublic; text_alternative: string }; basis?: ExplanationBasis }
    | { type: 'self_explain'; prompt_md: string; text: string | null; model_answer_md: string | null }
    | {
        type: 'widget';
        widget: WidgetName;
        prediction_gate: string;
        prediction: { text: string; noIdea: boolean } | null;
        /** The widget itself. Null until the prediction is in: before that the browser has none of it. */
        view: WidgetPublic | null;
        text_alternative: string | null;
        /** True once the learner has done what the widget asks of them (always, for one that only shows). */
        ready: boolean;
        explain_prompt: string | null;
        explanation: string | null;
        canContinue: boolean;
      }
    | { type: 'analogy'; content_md: string; case_a_md: string; case_b_md: string; correspondence_prompt_md: string; text: string | null; principle_md: string | null }
    | {
        type: 'exercise';
        exercise: ExercisePublic;
        hints: Hint[];
        canHint: boolean;
        told: boolean;
        attempts: PracticeAttempt[];
        /** Shown once the learner got it right, was told, or (worked-solution style) missed once. */
        explanation_md: string | null;
        /** The key, shown only with the explanation. */
        answer_md: string | null;
        /** For a listening question: what was played, drawn and in words. Only with the answer. */
        music_reveal?: NotationView | null;
        /** For a marked-up drawing: where the right marks go. Only with the answer. */
        media_reveal?: MediaReveal | null;
        awaitingGrade: boolean;
        canContinue: boolean;
        /** True when this step is asking the stand-in for a sound-input question. */
        alternative?: boolean;
      }
    | {
        type: 'ladder';
        rung: Rung;
        worked: { stem_md: string; steps: { id: string; step_md: string | null; licensed_by_md: string | null; yours: boolean }[]; final_answer_md: string | null } | null;
        guesses: string[];
        /** `steps`: on the cold-solve rung of a template that names steps, the intermediate results the learner may enter. Never their values. */
        problem: { no: number; stem: string; music?: MusicPublic; steps?: StepPublic[] } | null;
        results: LadderResult[];
        /** A worked solution with one wrong step to find and put right, between the worked example and the problems. */
        erroneous?: ErroneousView;
        /** "Which method fits?": problems from this method and the ones it is confused with, at the end of the ladder. */
        mixed?: MixedView;
        canContinue: boolean;
      }
    | {
        type: 'verify';
        exercise: ExercisePublic;
        phase: 'answer' | 'confidence' | 'grading' | 'graded';
        response: LessonResponse | null;
        /** True when the answer could not be checked (the code runner gave no verdict) and may be tried again. */
        canRetry: boolean;
        confidence: number | null;
        result: VerifyResult | null;
        explanation_md: string | null;
        answer_md: string | null;
        /** For a listening question: what was played, drawn and in words. Only once graded. */
        music_reveal?: NotationView | null;
        /** For a sound-input answer, once graded: more to read (for speech, possible issues to listen for). */
        audio_detail?: string[];
        /** True when this step is asking the stand-in for a sound-input question. */
        alternative?: boolean;
        /** For a marked-up drawing: where the right marks go. Only once graded. */
        media_reveal?: MediaReveal | null;
        /** For a character written from memory: its strokes in order, and what code found for each stroke the learner made. Only once graded. */
        stroke_reveal?: StrokeReveal | null;
        gradingError: string | null;
      }
  );

export interface LessonView {
  title: string;
  steps: StepView[];
  /** How far through the lesson the learner is, counted in steps. */
  position: number;
  total: number;
  completed: boolean;
}

// ---- Helpers ----

const segmentOf = <K extends Segment['kind']>(ctx: SessionContext, id: string, kind: K): SegmentOfKind<K> => {
  const s = ctx.lesson.segments.find((x) => x.id === id);
  if (!s || s.kind !== kind) throw new Error(`The lesson has no ${kind} segment "${id}".`);
  return s as SegmentOfKind<K>;
};
const exerciseOf = (ctx: SessionContext, id: string): LessonExercise => {
  const e = ctx.lesson.exercises.find((x) => x.id === id);
  if (!e) throw new Error(`The lesson has no exercise "${id}".`);
  return e;
};
/**
 * The exercise a step is asking now: its own, or, once the learner has taken the stand-in for a
 * sound-input question (spec/10 §10.0), that exercise's declared alternative.
 */
const stepExercise = (ctx: SessionContext, step: { id: string; exerciseId: string }, progress: ProgressState): LessonExercise => {
  const own = exerciseOf(ctx, step.exerciseId);
  const alt = (progress.steps[step.id] as { alt?: boolean } | undefined)?.alt === true;
  return alt && isAudioExercise(own) && own.alternative_id ? exerciseOf(ctx, own.alternative_id) : own;
};
const nodeOf = (ctx: SessionContext, key: string): SessionNode => ctx.nodes.find((n) => n.key === key) ?? { key, title: key, kind: 'concept', template: null };

/** A stable shuffle: the same seed always gives the same order. */
function shuffled<T>(items: readonly T[], seed: string): T[] {
  const rng = createRng(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** The learner's view of an exercise. Built field by field, so a key can't slip through. */
export function publicExercise(
  e: LessonExercise,
  seed: string,
  promptOverride?: string,
  expected?: ExpectedRows | null,
  /** For a stroke-order exercise: the stroke data, whether each stroke is checked as it is drawn, and whether the learner chooses strokes in place of drawing. */
  stroke?: { data: StrokeData | undefined; check: 'practice' | 'memory'; choosing: boolean },
): ExercisePublic {
  // A listening question is sent no notation at all: the lesson checks refuse one, and this holds even so.
  const view: ExercisePublic = { id: e.id, type: e.type, prompt_md: promptOverride ?? e.prompt_md, assets: publicAssets(e.type === 'ear_training' ? e.assets.filter((a) => a.kind !== 'notation') : e.assets) };
  if (isRunnable(e)) view.code = publicCode(e, expected ?? null);
  if (isMusicExercise(e)) view.music = publicMusic(e, seed);
  if (isAudioExercise(e)) view.audio = publicAudio(e);
  if (isMediaExercise(e)) view.media = publicMedia(e);
  // Asked anywhere but in a lesson step (which supplies the data), it is a check from memory with nothing to show.
  if (isStrokeExercise(e)) view.stroke = publicStroke(e, stroke?.data, { check: stroke?.check ?? 'memory', choosing: stroke?.choosing ?? false, seed });
  if (e.type === 'mcq' || e.type === 'multi_select') view.options = shuffled(e.options, `${seed}:${e.id}`);
  if (e.type === 'ordering') view.items = shuffled(e.items, `${seed}:${e.id}`);
  if (e.type === 'matching') {
    view.left = e.left;
    view.right = shuffled(e.right, `${seed}:${e.id}`);
  }
  if (e.type === 'cloze') view.blanks = e.answer.blanks.map((b) => b.id);
  return view;
}

/** The key in words, for showing after the reveal policy allows it. */
export function answerText(e: LessonExercise): string {
  switch (e.type) {
    case 'code':
    case 'sql':
      return solutionMarkdown(e);
    case 'free_recall':
    case 'free_response':
      return e.answer.model_answer_md;
    case 'short_answer':
      return e.answer.canonical;
    case 'mcq':
    case 'multi_select':
      return e.options.filter((o) => e.answer.option_ids.includes(o.id)).map((o) => o.text_md).join('; ');
    case 'cloze':
      return e.answer.blanks.map((b) => b.accept[0]).join('; ');
    case 'ordering':
      return e.answer.order.map((id) => e.items.find((i) => i.id === id)?.text_md ?? id).join(' → ');
    case 'matching':
      return e.answer.pairs.map((p) => `${e.left.find((x) => x.id === p.left)?.text_md ?? p.left} = ${e.right.find((x) => x.id === p.right)?.text_md ?? p.right}`).join('; ');
    case 'worked_problem':
      return e.answer.final_answer_md;
    case 'erroneous_example':
      return erroneousAnswerText(e);
    case 'music_theory':
    case 'notation_read':
    case 'ear_training':
      // Worked out by code from the exercise's call, not read from the lesson.
      return musicAnswerText(e);
    case 'draw_canvas':
    case 'upload_critique':
      return mediaAnswerText(e);
    case 'handwriting_stroke':
      // The strokes are in the stroke data, not in the lesson. A lesson step shows them from the data (`keyText`).
      return STROKE_KEY_NOTE;
    default:
      // The sound-input types: the notes, the rhythm or the phrase, in words.
      return audioAnswerText(e);
  }
}

/**
 * Whether a check from memory may be answered again: only when its answer could not be measured (spec/10 §10.9),
 * by the code runner, a sensor or the picture grader. A picture question the learner chose to skip is not one of
 * these: the skip is their answer, and it is final.
 */
export const retryableAnswer = (e: LessonExercise, grade: Grade | undefined, response: LessonResponse | null): boolean =>
  grade === 'ungradable' &&
  (isRunnable(e) ||
    isAudioExercise(e) ||
    (isMediaExercise(e) && !(response && isMediaResponse(response) && response.skipped)) ||
    // Stroke order that could not be checked (its data is not installed) may be tried again; a skip is final, as for a picture.
    (isStrokeExercise(e) && !(response && isStrokeResponse(response) && response.skipped)));
const retryable = (e: LessonExercise, state: VerifyState): boolean => retryableAnswer(e, state.result?.grade, state.response);
/** The key in words as a lesson step shows it: for stroke order, written out from the stroke data. */
const keyText = (ctx: SessionContext, e: LessonExercise): string => (isStrokeExercise(e) ? strokeAnswerText(e, ctx.strokeData) : answerText(e));
/** What a practice step keeps in its own state of a stroke-order answer: how it was given, not the points. The whole answer is stored with the attempt. */
const slimStrokeResponse = (r: StrokeResponse): StrokeResponse => ({ ...r, characters: r.characters.map((c) => ({ strokes: [], ...(c.picks ? { picks: [] } : {}) })) });

const isBlank = (r: LessonResponse): boolean => {
  // A sound-input answer is evidence, not text: whether it holds anything is for its grader to say.
  if (isAudioResponse(r)) return false;
  // A drawing, a picture, words given instead of one, or a skip: any of them is an answer.
  if (isMediaResponse(r)) return !r.skipped && !r.text?.trim() && (r.type === 'draw_canvas' ? r.strokes.length === 0 : r.image_id === null);
  // Strokes drawn, strokes chosen, or a skip: any of them is an answer.
  if (isStrokeResponse(r)) return strokeAnswerMode(r) === 'blank';
  if ('code' in r) return !r.code.trim();
  if ('text' in r) return !r.text.trim() && !('final' in r && r.final?.trim());
  if ('option_ids' in r) return r.option_ids.length === 0;
  if ('order' in r) return r.order.length === 0;
  if ('pairs' in r) return r.pairs.length === 0;
  return r.blanks.every((b) => !b.text.trim());
};

function ladderProblem(ctx: SessionContext, step: Step, ladder: Ladder, no: number): LadderProblem | null {
  const node = nodeOf(ctx, step.nodeKey);
  if (node.template?.answer.kind === 'music_theory') {
    const variant = generateMusicVariant(node.template, `${ctx.seed}:${step.id}:${no}`);
    return { no, stem: variant.stem, answer: variant.answer.value, variant };
  }
  if (node.template) {
    const variant = generateVariant(node.template, `${ctx.seed}:${step.id}:${no}`);
    return { no, stem: variant.stem, answer: variant.answer.value, variant };
  }
  const fallback = ladder.fallback_instances[(no - 1) % Math.max(1, ladder.fallback_instances.length)];
  return fallback ? { no, stem: fallback.stem_md, answer: fallback.final_answer_md, variant: null } : null;
}

const get = <T>(progress: ProgressState, id: string, fallback: T): T => (progress.steps[id] as T | undefined) ?? fallback;
const newExercise = (): ExerciseState => ({ hints: 0, told: false, attempts: [] });
const newVerify = (): VerifyState => ({ attemptId: null, response: null, receiptId: null, result: null, gradingError: null });
const newWidgetStep = (): WidgetStepState => ({ ...newWidgetState(), prediction: null, explanation: null });
/** The erroneous example a practice segment carries for its ladder, if it has one. */
const erroneousOf = (ctx: SessionContext, practice: SegmentOfKind<'practice'>): ErroneousExample | null =>
  ctx.lesson.exercises.find((e): e is ErroneousExample => isErroneous(e) && practice.exercise_ids.includes(e.id)) ?? null;
const workedSolution = (ctx: SessionContext, nodeKey: string): boolean => ctx.plan.find((p) => p.node_id === nodeKey)?.feedback_condition === 'worked_solution';
const widgetOf = (ctx: SessionContext, segmentId: string): WidgetAsset => {
  const widget = segmentOf(ctx, segmentId, 'resolve').widget;
  if (!widget) throw new Error(`Segment "${segmentId}" has no widget.`);
  return widget;
};

function ladderStart(ctx: SessionContext, step: Step): LadderState {
  const ladder = segmentOf(ctx, step.segmentId, 'practice').ladder!;
  const rung = ladder.start;
  return {
    rung,
    revealed: 0,
    guesses: [],
    // Above the first rung there is no worked example to step through, so a problem is set at once.
    problem: rung === 'L1' ? null : ladderProblem(ctx, step, ladder, 1),
    results: [],
    finished: false,
  };
}

// ---- Views ----

function viewStep(ctx: SessionContext, step: Step, progress: ProgressState, current: boolean): StepView {
  const base: ViewBase = { id: step.id, nodeKey: step.nodeKey, nodeTitle: nodeOf(ctx, step.nodeKey).title, current, assistance: 'open' };
  switch (step.type) {
    case 'read': {
      const s = ctx.lesson.segments.find((x) => x.id === step.segmentId)!;
      return { ...base, type: 'read', content_md: 'content_md' in s ? s.content_md : '' };
    }
    case 'predict': {
      const s = segmentOf(ctx, step.segmentId, 'predict');
      const state = get<PredictState>(progress, step.id, { attempts: [], hints: 0 });
      const ladder = step.struggleId ? segmentOf(ctx, step.struggleId, 'struggle').hints : [];
      const budget = Math.min(STRUGGLE_HINT_BUDGET, ladder.length);
      return {
        ...base,
        type: 'predict',
        prompt_md: s.prompt_md,
        response_kind: s.response_kind,
        choices: s.choices,
        attempts: state.attempts,
        hints: ladder.slice(0, state.hints),
        // A hint follows a real attempt, and another attempt must follow each hint.
        canHint: current && state.attempts.length > state.hints && state.hints < budget,
        canContinue: state.attempts.length > 0,
      };
    }
    case 'explain': {
      const s = segmentOf(ctx, step.segmentId, 'resolve');
      const state = get<ExplainState>(progress, step.id, { showing: 0, switches: 0 });
      const alternative = state.showing > 0 ? s.alt_explanations[state.showing - 1] : undefined;
      const shown = alternative ?? s;
      return {
        ...base,
        type: 'explain',
        format: shown.format,
        content_md: shown.content_md,
        assets: publicAssets(shown.assets),
        memory_hook_md: s.memory_hook_md,
        showing: state.showing,
        alternatives: s.alt_explanations.length,
        ...(basisOf(ctx, s) ? { basis: basisOf(ctx, s)! } : {}),
        ...(alternative?.widget ? { widget: {
          view: publicWidget(alternative.widget, state.widgets?.[state.showing] ?? newWidgetState(), `${ctx.seed}:${step.id}:alt:${state.showing}`, ctx.map ?? []),
          text_alternative: alternative.widget.text_alternative,
        } } : {}),
      };
    }
    case 'self_explain': {
      const s = segmentOf(ctx, step.segmentId, 'self_explain');
      const state = get<TextState>(progress, step.id, { text: null });
      return { ...base, type: 'self_explain', prompt_md: s.prompt_md, text: state.text, model_answer_md: state.text === null ? null : s.model_answer_md };
    }
    case 'widget': {
      const asset = widgetOf(ctx, step.segmentId);
      const state = get<WidgetStepState>(progress, step.id, newWidgetStep());
      const open = state.prediction !== null;
      const ready = open && widgetReady(asset, state);
      return {
        ...base,
        type: 'widget',
        // Predict first: until the learner has committed, no help and nothing of the widget.
        assistance: open ? 'open' : 'after_grading',
        widget: asset.widget,
        prediction_gate: asset.prediction_gate,
        prediction: state.prediction,
        view: open ? publicWidget(asset, state, `${ctx.seed}:${step.id}`, ctx.map ?? []) : null,
        text_alternative: open ? asset.text_alternative : null,
        ready,
        explain_prompt: ready ? asset.explain_prompt : null,
        explanation: state.explanation,
        canContinue: state.explanation !== null,
      };
    }
    case 'analogy': {
      const s = segmentOf(ctx, step.segmentId, 'connect');
      const state = get<TextState>(progress, step.id, { text: null });
      const a = s.analogy!;
      return {
        ...base,
        type: 'analogy',
        content_md: s.content_md,
        case_a_md: a.case_a_md,
        case_b_md: a.case_b_md,
        correspondence_prompt_md: a.correspondence_prompt_md,
        text: state.text,
        principle_md: state.text === null ? null : a.principle_md,
      };
    }
    case 'exercise': {
      const e = stepExercise(ctx, step, progress);
      const state = get<ExerciseState>(progress, step.id, newExercise());
      const right = state.attempts.some((a) => a.correct === true);
      const worked = ctx.plan.find((p) => p.node_id === step.nodeKey)?.feedback_condition === 'worked_solution';
      const skipped = state.attempts.some((a) => a.skipped);
      // A skipped question, and a code answer the runner could not check, are not misses: nothing is known about them.
      const missed = state.attempts.some((a) => a.correct === false && !a.skipped && !((isRunnable(e) || isAudioExercise(e) || isMediaExercise(e) || isStrokeExercise(e)) && a.grade === 'ungradable'));
      // A skipped listening question shows what was played: everything heard is also there to read.
      const reveal = right || state.told || skipped || (worked && missed);
      const awaiting = state.attempts.some((a) => a.correct === null);
      return {
        ...base,
        type: 'exercise',
        exercise: publicExercise(e, ctx.seed, undefined, ctx.codeExpected?.[e.id], { data: ctx.strokeData, check: 'practice', choosing: false }),
        hints: e.hints.slice(0, state.hints),
        canHint: current && !reveal && state.hints < e.hints.length,
        told: state.told,
        // The grader has seen the key, and its sentence can give the answer away, so it waits for the reveal.
        // A sound-input answer's one line never states the key (it is kept as `note`); its detail can, so that waits too.
        // (Why a picture could not be checked is not about the answer, so it is shown at once.)
        attempts: reveal ? state.attempts : state.attempts.map((a) => (isMediaExercise(e) && a.grade === 'ungradable' ? a : { ...a, feedbackLine: null, ...(a.detail && !(isAudioExercise(e) && audioDetailOpen(e)) ? { detail: [] } : {}) })),
        explanation_md: reveal ? e.explanation_md : null,
        answer_md: reveal ? keyText(ctx, e) : null,
        ...(isMusicExercise(e) ? { music_reveal: reveal ? musicReveal(e) : null } : {}),
        ...(isMediaExercise(e) ? { media_reveal: reveal ? mediaReveal(e) : null } : {}),
        awaitingGrade: awaiting,
        canContinue: !awaiting && (state.attempts.length > 0 || state.told),
        ...(state.alt ? { alternative: true } : {}),
      };
    }
    case 'ladder': {
      const practice = segmentOf(ctx, step.segmentId, 'practice');
      const ladder = practice.ladder!;
      const state = get<LadderState>(progress, step.id, ladderStart(ctx, step));
      // The erroneous example opens once the worked example has been stepped through, and holds the problems back until it is done.
      const spot = state.rung === 'L1' ? null : erroneousOf(ctx, practice);
      const spotState = state.erroneous ?? newErroneous();
      const gate = spot !== null && !state.finished && !erroneousDone(spot, spotState, workedSolution(ctx, step.nodeKey));
      const variant = state.problem?.variant;
      const w = ladder.worked_example;
      const all = state.rung !== 'L1' || state.revealed >= w.steps.length;
      // L1 reveals the example step by step; L2 shows it whole; L3 hides the step that carries the idea; L4 shows nothing.
      const worked =
        (state.rung === 'L4' || state.mixed) && !state.finished
          ? null
          : {
              stem_md: w.stem_md,
              steps: w.steps.map((x, i) => {
                const hidden = (state.rung === 'L1' && i >= state.revealed) || (state.rung === 'L3' && x.id === ladder.principle_step_id && !state.finished);
                return { id: x.id, step_md: hidden ? null : x.step_md, licensed_by_md: hidden ? null : x.licensed_by_md, yours: state.rung === 'L3' && x.id === ladder.principle_step_id };
              }),
              final_answer_md: all ? w.final_answer_md : null,
            };
      return {
        ...base,
        type: 'ladder',
        rung: state.rung,
        worked,
        guesses: state.guesses,
        problem:
          state.problem && !state.finished && !state.mixed && !gate
            ? {
                no: state.problem.no,
                stem: state.problem.stem,
                ...(isMusicVariant(variant) ? { music: variantMusicPublic(variant) } : {}),
                // On the cold solve, the steps may be entered too. They are optional, and only their names are sent.
                ...(state.rung === 'L4' && variant && !isMusicVariant(variant) && publicSteps(variant) ? { steps: publicSteps(variant) } : {}),
              }
            : null,
        results: state.results,
        // Like the worked example, it is put away on the faded and cold rungs: a solution on screen would do the solving. It comes back when the practice ends.
        ...(spot && (gate || (state.rung === 'L2' && !state.mixed) || state.finished) ? { erroneous: viewErroneous(spot, spotState, workedSolution(ctx, step.nodeKey), current && gate) } : {}),
        ...(state.mixed ? { mixed: viewMixed(state.mixed) } : {}),
        canContinue: state.finished,
      };
    }
    case 'verify': {
      const e = stepExercise(ctx, step, progress);
      const state = get<VerifyState>(progress, step.id, newVerify());
      const graded = state.result !== null;
      // An answer that could not be measured can be tried again, so the key stays hidden until it is measured:
      // otherwise "not measured, then try again" would be a way to read the answer before giving it. This holds
      // for code, sound and pictures alike. A skipped picture question shows its answer, and cannot be tried again.
      const reveal = graded && !retryable(e, state);
      const phase = graded ? 'graded' : state.response === null ? 'answer' : state.confidence === undefined ? 'confidence' : 'grading';
      return {
        ...base,
        type: 'verify',
        assistance: reveal ? 'open' : 'after_grading',
        // The item is used exactly as written: its rubric and explanation were authored for this instance.
        // A learner who cannot draw the strokes may choose them in turn: only then are the candidates sent.
        exercise: publicExercise(e, ctx.seed, undefined, ctx.codeExpected?.[e.id], { data: ctx.strokeData, check: 'memory', choosing: state.alt === true }),
        phase,
        response: state.response,
        canRetry: current && retryable(e, state),
        confidence: state.confidence ?? null,
        result: state.result,
        // The key and the explanation stay on the server until the answer has been graded.
        explanation_md: reveal ? e.explanation_md : null,
        answer_md: reveal ? keyText(ctx, e) : null,
        ...(isMusicExercise(e) ? { music_reveal: graded ? musicReveal(e) : null } : {}),
        // What to listen for can quote the phrase, so it too waits for the reveal unless the phrase was on the page.
        ...(isAudioExercise(e) && graded && (reveal || audioDetailOpen(e)) && state.response && isAudioResponse(state.response) ? { audio_detail: judgeAudio(e, state.response).detail } : {}),
        ...(state.alt ? { alternative: true } : {}),
        ...(isMediaExercise(e) ? { media_reveal: reveal ? mediaReveal(e) : null } : {}),
        // The strokes of the character, and what code found for each stroke drawn: worked out again from the stored answer.
        ...(isStrokeExercise(e) ? { stroke_reveal: reveal ? strokeReveal(e, ctx.strokeData, state.response && isStrokeResponse(state.response) ? state.response : null, ctx.seed) : null } : {}),
        gradingError: state.gradingError,
      };
    }
  }
}

/** Everything the browser may see now: the steps taken so far and the current one. */
export function viewLesson(ctx: SessionContext, progress: ProgressState): LessonView {
  const steps = buildSteps(ctx.lesson);
  const upTo = progress.completed ? steps.length : Math.min(progress.stepIndex + 1, steps.length);
  return {
    title: ctx.lesson.title,
    steps: steps.slice(0, upTo).map((s, i) => viewStep(ctx, s, progress, !progress.completed && i === progress.stepIndex)),
    position: progress.completed ? steps.length : progress.stepIndex,
    total: steps.length,
    completed: progress.completed,
  };
}

// ---- Actions ----

export type LessonAction =
  | { type: 'continue' }
  | { type: 'commit'; text?: string; noIdea?: boolean }
  | { type: 'hint' }
  | { type: 'explain_differently' }
  | { type: 'answer'; response: LessonResponse }
  | { type: 'retry' }
  /** Take the stand-in for a sound-input question whose sensor is missing or could not be trusted. */
  | { type: 'alternative' }
  | { type: 'tell' }
  | { type: 'ladder_step'; text?: string }
  | { type: 'ladder_answer'; text: string; skipped?: boolean; steps?: StepEntry[] }
  | { type: 'erroneous_pick'; stepId: string }
  | { type: 'erroneous_fix'; text: string }
  | { type: 'method_pick'; key: string }
  | { type: 'method_answer'; text: string }
  | { type: 'confidence'; value: number | null }
  | { type: 'widget_input'; input: WidgetInput }
  | { type: 'regrade' };

/** An answer to store, as decided by an action. The caller writes the row under `attemptId`. */
export interface AttemptRecord {
  attemptId: string;
  itemId: string;
  nodeKey: string;
  context: 'practice' | 'ladder' | 'verify';
  response: unknown;
  variant: Variant | MusicVariant | null;
  hintsUsed: number;
  told: boolean;
  confidence: number | null;
  result: unknown;
}

export type ActResult =
  | { ok: false; error: string }
  | {
      ok: true;
      progress: ProgressState;
      /** An answer to store. */
      attempt?: AttemptRecord;
      /** An answer already stored whose confidence pick has just arrived. */
      confidenceFor?: { attemptId: string; confidence: number | null };
      /**
       * An answer to grade before the step can move on: by the AI grader, or, when `code` is set,
       * by what code already found (a music answer checked against the key it computed).
       */
      grade?: { stepId: string; attemptId: string; kind: 'practice' | 'encode'; code?: CodeGrade; /** The exercise that was answered, when it is not the step's own (a stand-in). */ itemId?: string };
      /** A format switch, logged as an observation (spec/09 §9.6). */
      observation?: { nodeKey: string; kind: 'explain_differently'; showing: number };
    };

/** What code found for an answer it grades itself. `notMeasured` makes the receipt `ungradable`: never a miss. */
export interface CodeGrade {
  correct: boolean;
  line: string;
  notes: string;
  notMeasured?: string;
}

/** The receipt code writes for a music answer, from the key it has just worked out again. */
export function musicCodeGrade(music: MusicGrade): CodeGrade {
  if (music.skipped) return { correct: false, line: SKIPPED_LISTENING, notes: 'Not measured: the learner chose not to use sound.', notMeasured: SKIPPED_LISTENING };
  return {
    correct: music.correct,
    line: music.correct ? 'Right.' : (music.note ?? (music.blank ? 'No answer this time. The answer is below.' : 'Not this time. The answer is below.')),
    notes: 'Checked against the key code computed with tonal.',
  };
}

const refuse = (error: string): ActResult => ({ ok: false, error });
const clean = (text: string | undefined, max = 4000): string => (text ?? '').trim().slice(0, max);

/** Applies one action to the current step. `newId` supplies the ID for an answer to be stored. */
export function act(ctx: SessionContext, progress: ProgressState, action: LessonAction, newId: () => string): ActResult {
  const steps = buildSteps(ctx.lesson);
  if (progress.completed) return refuse('This lesson is finished.');
  const step = steps[progress.stepIndex];
  if (!step) return refuse('This lesson has no more steps.');
  const next = (state?: unknown): ProgressState => ({ ...progress, steps: state === undefined ? progress.steps : { ...progress.steps, [step.id]: state } });
  const advance = (p: ProgressState): ProgressState => {
    const stepIndex = p.stepIndex + 1;
    return { ...p, stepIndex: Math.min(stepIndex, steps.length - 1), completed: stepIndex >= steps.length };
  };
  const view = viewStep(ctx, step, progress, true);

  if (action.type === 'continue') {
    if (view.type === 'predict' && !view.canContinue) return refuse('Have a go first. A guess, or "I have no idea", is enough.');
    if (view.type === 'self_explain' && view.text === null) return refuse('Write your explanation first, or say you are not sure.');
    if (view.type === 'analogy' && view.text === null) return refuse('Say how the two cases match first.');
    if (view.type === 'widget' && !view.canContinue) return refuse(view.prediction === null ? 'Have a go first. A guess, or "I have no idea", is enough.' : 'Say what you noticed first, or say you are not sure.');
    if (view.type === 'exercise' && !view.canContinue) return refuse(view.awaitingGrade ? 'Your answer is still being checked.' : 'Try the question first, or ask to be told.');
    if (view.type === 'ladder' && !view.canContinue) return refuse('Finish the practice problems first.');
    if (view.type === 'verify' && view.phase !== 'graded') return refuse('Answer the question first. "I don\'t know" is a fine answer.');
    return { ok: true, progress: advance(progress) };
  }

  switch (step.type) {
    case 'read':
      return refuse('There is nothing to answer here.');

    case 'predict': {
      const state = get<PredictState>(progress, step.id, { attempts: [], hints: 0 });
      if (action.type === 'commit') {
        const text = clean(action.text);
        if (!text && !action.noIdea) return refuse('Write a guess, or choose "I have no idea".');
        // A new attempt is only taken at the start, or after a hint.
        if (state.attempts.length > state.hints) return refuse('You have already answered. Ask for a hint to try again, or carry on.');
        return { ok: true, progress: next({ ...state, attempts: [...state.attempts, { text, noIdea: !text }] }) };
      }
      if (action.type === 'hint') {
        if (view.type !== 'predict' || !view.canHint) return refuse('No more hints here. Carry on to see how it works.');
        return { ok: true, progress: next({ ...state, hints: state.hints + 1 }) };
      }
      return refuse('That is not possible on this step.');
    }

    case 'explain': {
      const s = segmentOf(ctx, step.segmentId, 'resolve');
      const state = get<ExplainState>(progress, step.id, { showing: 0, switches: 0 });
      if (action.type === 'widget_input') {
        const widget = state.showing > 0 ? s.alt_explanations[state.showing - 1]?.widget : null;
        if (!widget) return refuse('There is no widget in this explanation.');
        const applied = applyWidgetInput(widget, state.widgets?.[state.showing] ?? newWidgetState(), action.input);
        if (!applied.ok) return refuse(applied.error);
        return { ok: true, progress: next({ ...state, widgets: { ...state.widgets, [state.showing]: applied.state } }) };
      }
      if (action.type !== 'explain_differently') return refuse('That is not possible on this step.');
      if (s.alt_explanations.length === 0) return refuse('There is no other explanation for this one.');
      const showing = (state.showing + 1) % (s.alt_explanations.length + 1);
      return {
        ok: true,
        progress: next({ ...state, showing, switches: state.switches + 1 }),
        observation: { nodeKey: step.nodeKey, kind: 'explain_differently', showing },
      };
    }

    case 'self_explain':
    case 'analogy': {
      if (action.type !== 'commit') return refuse('That is not possible on this step.');
      const state = get<TextState>(progress, step.id, { text: null });
      if (state.text !== null) return refuse('You have already answered this.');
      const text = clean(action.text);
      if (!text && !action.noIdea) return refuse('Write a sentence or two, or say you are not sure.');
      return { ok: true, progress: next({ text }) };
    }

    case 'widget': {
      const asset = widgetOf(ctx, step.segmentId);
      const state = get<WidgetStepState>(progress, step.id, newWidgetStep());
      if (action.type === 'commit') {
        const text = clean(action.text);
        if (!text && !action.noIdea) return refuse(state.prediction === null ? 'Write a guess, or choose "I have no idea".' : 'Write a sentence or two, or say you are not sure.');
        // The first commitment opens the widget; the second is the explanation, after it has been used.
        if (state.prediction === null) return { ok: true, progress: next({ ...state, prediction: { text, noIdea: !text } }) };
        if (state.explanation !== null) return refuse('You have already answered this.');
        if (!widgetReady(asset, state)) return refuse('Finish what the activity asks first.');
        return { ok: true, progress: next({ ...state, explanation: text }) };
      }
      if (action.type !== 'widget_input') return refuse('That is not possible on this step.');
      if (state.prediction === null) return refuse('Have a go at the question first. A guess is enough.');
      const applied = applyWidgetInput(asset, state, action.input);
      if (!applied.ok) return refuse(applied.error);
      return { ok: true, progress: next({ ...state, ...applied.state }) };
    }

    case 'exercise': {
      const e = stepExercise(ctx, step, progress);
      const state = get<ExerciseState>(progress, step.id, newExercise());
      // An erroneous example is never a step of its own (`buildSteps`); it is taken inside the ladder.
      if (view.type !== 'exercise' || isErroneous(e)) return refuse('That is not possible on this step.');
      if (action.type === 'alternative') {
        // Offered when the sensor is missing or a measurement could not be trusted; never after a right answer.
        if (!isAudioExercise(e) || !e.alternative_id) return refuse('There is no other question for this one.');
        if (state.attempts.some((a) => a.correct === true)) return refuse('This one is already done.');
        return { ok: true, progress: next({ ...newExercise(), alt: true }) };
      }
      if (action.type === 'hint') {
        if (!view.canHint) return refuse('There are no more hints for this question.');
        return { ok: true, progress: next({ ...state, hints: state.hints + 1 }) };
      }
      if (action.type === 'tell') {
        if (state.told) return refuse('The answer is already shown.');
        return { ok: true, progress: next({ ...state, told: true }) };
      }
      if (action.type !== 'answer') return refuse('That is not possible on this step.');
      if (view.awaitingGrade) return refuse('Your last answer is still being checked.');
      if (action.response.type !== e.type) return refuse('That answer does not fit this question.');
      const music = isMusicExercise(e) ? (gradeDeterministic(e, action.response as ExerciseResponse).music ?? null) : null;
      // A code question left for the computer holds no code on purpose: it is not a blank answer.
      const leftForComputer = isRunnableResponse(action.response) && action.response.postponed === true;
      if (isBlank(action.response) && !music?.skipped && !leftForComputer) return refuse('Give an answer first, or ask for a hint.');
      // Text that is not an answer of the right kind is asked for again, not marked wrong.
      if (music?.unreadable) return refuse(music.note ?? 'That could not be read as an answer here.');

      const attemptId = newId();
      const record = (result: unknown, attempt: PracticeAttempt): ActResult => ({
        ok: true,
        progress: next({ ...state, attempts: [...state.attempts, attempt] }),
        attempt: { attemptId, itemId: e.id, nodeKey: step.nodeKey, context: 'practice', response: action.response, variant: null, hintsUsed: state.hints, told: state.told, confidence: null, result },
        ...(attempt.correct === null ? { grade: { stepId: step.id, attemptId, kind: 'practice' as const } } : {}),
      });
      const blank: PracticeAttempt = { attemptId, response: action.response, correct: null, score: null, grade: null, feedbackLine: null, feedback: [], close: false };

      if (isAudioExercise(e)) {
        if (!isAudioResponse(action.response)) return refuse('That answer does not fit this question.');
        // The grade is code's, from what the device measured. Evidence that can't be trusted is `ungradable`, never a miss.
        const judged = judgeAudio(e, action.response);
        return record(
          { audio: judged },
          // The answer is stored whole; the lesson's own state keeps it without the pitch readings.
          { ...blank, response: slimAudioResponse(action.response), correct: judged.grade === 'recalled', score: judged.score, grade: judged.grade, feedbackLine: judged.ungradableReason ?? judged.feedbackLine, note: judged.ungradableReason ?? judged.feedbackLine, detail: judged.detail, ...(judged.postponed ? { skipped: true } : {}) },
        );
      }
      if (isAudioResponse(action.response)) return refuse('That answer does not fit this question.');

      if (isMediaExercise(e)) {
        if (!isMediaResponse(action.response)) return refuse('That answer does not fit this question.');
        const problem = mediaResponseProblem(e, action.response);
        if (problem) return refuse(problem);
        const mode = mediaAnswerMode(e, action.response);
        // Skipping is not a miss: nothing was measured, and the answer is shown.
        if (mode === 'skipped') return record({ media: { mode } }, { ...blank, correct: false, skipped: true });
        // Where the exercise defines what to mark, code decides at once. The line it gives says how many, never where.
        if (mode === 'marks' && e.type === 'draw_canvas' && e.answer.kind === 'mark' && action.response.type === 'draw_canvas') {
          const judged = judgeMarks(e.answer.targets, action.response.strokes);
          return record({ media: { mode, marks: judged } }, { ...blank, correct: judged.grade === 'recalled', score: judged.score, grade: judged.grade, note: judged.line });
        }
        // A picture, or words given instead of one, goes to a grader.
        return record({ media: { mode } }, blank);
      }
      if (action.response.type === 'draw_canvas' || action.response.type === 'upload_critique') return refuse('That answer does not fit this question.');

      if (isStrokeExercise(e)) {
        if (!isStrokeResponse(action.response)) return refuse('That answer does not fit this question.');
        // Code decides, from the strokes themselves: each one is tried again here against the stroke then due.
        // What the browser showed while the learner wrote is not part of the answer.
        const judged = judgeStrokeAnswer(e, ctx.strokeData, action.response, { check: 'practice', seed: ctx.seed });
        const kept = { ...blank, response: slimStrokeResponse(action.response) };
        // Skipping is not a miss: nothing was measured, and the stroke order is shown.
        if (judged.mode === 'skipped') return record({ stroke: judged }, { ...kept, correct: false, skipped: true });
        if (judged.grade === 'ungradable') return record({ stroke: judged }, { ...kept, correct: false, score: 0, grade: 'ungradable', feedbackLine: judged.line, note: judged.line });
        return record({ stroke: judged }, { ...kept, correct: judged.complete, score: judged.score, grade: judged.grade, feedbackLine: judged.line, note: judged.line, detail: judged.detail });
      }
      if (isStrokeResponse(action.response)) return refuse('That answer does not fit this question.');
      if (isRunnable(e)) {
        if (!isRunnableResponse(action.response)) return refuse('That answer does not fit this question.');
        // Left for the computer, from a device with no code runner: there is no code to ask for. It is not a skip
        // either: the step stays open and its answer stays hidden, so it can still be done at the computer.
        if (!action.response.postponed && isBlankCode(e, action.response.code)) return refuse('Write some code of your own first, or ask for a hint.');
        // The grade is code's, from what the sandbox reported. No verdict from the sandbox is `ungradable`, never a miss.
        const judged = judgeRun(e, action.response, ctx.codeExpected?.[e.id] ?? null);
        return record({ code: judged }, { ...blank, correct: judged.grade === 'recalled', score: judged.score, grade: judged.grade, feedbackLine: judged.ungradableReason ?? judged.feedbackLine, ...(judged.postponed ? { note: judged.ungradableReason ?? judged.feedbackLine } : {}) });
      }
      if (action.response.type === 'code' || action.response.type === 'sql') return refuse('That answer does not fit this question.');
      if (music) {
        // The key stays in the stored result; the browser gets only the mark and a line that doesn't state it.
        if (music.skipped) return record({ music: { skipped: true } }, { ...blank, correct: false, skipped: true });
        return record({ music: { correct: music.correct, key: music.key } }, { ...blank, correct: music.correct, score: music.correct ? 1 : 0, note: music.note });
      }
      if (!isOpenType(e.type)) {
        const result: DeterministicResult = gradeDeterministic(e, action.response);
        return record(result, {
          ...blank,
          correct: result.correct,
          score: result.score,
          feedback: result.feedback.map((f) => ({ option_id: f.option_id, feedback_md: f.feedback_md })),
          close: result.textMatch === 'accent' || result.textMatch === 'typo',
        });
      }
      if (e.type === 'worked_problem' && action.response.type === 'worked_problem') {
        // A numeric key is checked by code; the working is not judged in practice.
        const key = parseNumericAnswer(e.answer.final_answer_md);
        if (key !== null) {
          const numeric = gradeNumeric(action.response.final ?? '', key);
          return record({ numeric: { ...numeric, key } }, { ...blank, correct: numeric.correct, score: numeric.correct ? 1 : 0 });
        }
      }
      return record(null, blank);
    }

    case 'ladder': {
      const practice = segmentOf(ctx, step.segmentId, 'practice');
      const ladder = practice.ladder!;
      const state = get<LadderState>(progress, step.id, ladderStart(ctx, step));
      if (state.finished) return refuse('This practice is finished. Carry on.');
      // The erroneous example comes between the worked example and the problems (Phase 3, "Procedures, extended").
      const spot = state.rung === 'L1' ? null : erroneousOf(ctx, practice);
      const worked = workedSolution(ctx, step.nodeKey);
      if (spot && !erroneousDone(spot, state.erroneous ?? newErroneous(), worked)) {
        if (action.type !== 'hint' && action.type !== 'tell' && action.type !== 'erroneous_pick' && action.type !== 'erroneous_fix') return refuse('Find the wrong step in the example first, or ask to be told.');
        const r = actErroneous(spot, state.erroneous ?? newErroneous(), worked, action, newId);
        if (!r.ok) return refuse(r.error);
        const a = r.attempt;
        return {
          ok: true,
          progress: next({ ...state, erroneous: r.state }),
          ...(a ? { attempt: { attemptId: a.attemptId, itemId: spot.id, nodeKey: step.nodeKey, context: 'practice' as const, response: a.response, variant: null, hintsUsed: r.state.hints, told: r.state.told, confidence: null, result: a.result } } : {}),
          // A step put right in words goes to the blind grader, as practice: feedback only, no receipt.
          ...(a && r.toGrade ? { grade: { stepId: step.id, attemptId: a.attemptId, kind: 'practice' as const } } : {}),
        };
      }
      // "Which method fits?" ends the ladder when the node has taught siblings to tell apart.
      if (state.mixed) {
        if (action.type !== 'method_pick' && action.type !== 'method_answer') return refuse('Pick the method that fits, then solve the problem.');
        const r = actMixed(state.mixed, action);
        if (!r.ok) return refuse(r.error);
        const a = r.attempt;
        return {
          ok: true,
          progress: next({ ...state, mixed: r.state, finished: mixedDone(r.state) }),
          ...(a ? { attempt: { attemptId: newId(), itemId: `${step.id}#mix${a.no}`, nodeKey: step.nodeKey, context: 'ladder' as const, response: a.response, variant: a.variant, hintsUsed: 0, told: false, confidence: null, result: a.result } } : {}),
        };
      }
      if (action.type === 'ladder_step') {
        if (state.rung !== 'L1' || state.revealed >= ladder.worked_example.steps.length) return refuse('There is no further step to reveal.');
        const revealed = state.revealed + 1;
        const done = revealed >= ladder.worked_example.steps.length;
        return {
          ok: true,
          progress: next({
            ...state,
            revealed,
            guesses: [...state.guesses, clean(action.text, 600)],
            // After the last step, the learner moves up a rung and gets a problem of their own.
            rung: done ? 'L2' : 'L1',
            problem: done ? ladderProblem(ctx, step, ladder, 1) : null,
            finished: done && !ladderProblem(ctx, step, ladder, 1),
          }),
        };
      }
      if (action.type !== 'ladder_answer') return refuse('That is not possible on this step.');
      const problem = state.problem;
      if (!problem) return refuse('Step through the worked example first.');
      const given = clean(action.text, 300);
      // A music problem is generated again from its template and seed, so its key is worked out now
      // by code and not read back from what was stored when the problem was set.
      const regenerated = isMusicVariant(problem.variant) ? ladderProblem(ctx, step, ladder, problem.no)?.variant : null;
      const music = isMusicVariant(regenerated) ? regenerated : null;
      if (isMusicVariant(problem.variant) && !music) return refuse('This problem can no longer be checked. Carry on with the lesson.');
      if (action.skipped && music?.present === 'sound') {
        // A listening problem the learner chose not to hear ends the practice here. Nothing is marked.
        const attemptId = newId();
        return {
          ok: true,
          progress: next({ ...state, finished: true, results: [...state.results, { no: problem.no, rung: state.rung, given: '', correct: false, answer: music.answer.value, skipped: true }] }),
          attempt: { attemptId, itemId: `${step.id}#${problem.no}`, nodeKey: step.nodeKey, context: 'ladder', response: { text: '', skipped: true }, variant: music, hintsUsed: 0, told: false, confidence: null, result: { skipped: true, rung: state.rung } },
        };
      }
      if (!given) return refuse('Give your answer first.');
      const checked = music ? checkMusicVariantAnswer(music, given) : null;
      if (checked?.status === 'unreadable') return refuse(checked.note ?? 'That could not be read as an answer here.');
      const correct = checked ? checked.status === 'right' : typeof problem.answer === 'number' ? gradeNumeric(given, problem.answer).correct : matchText(given, [problem.answer]) === 'exact';
      const at = RUNGS.indexOf(state.rung);
      // A clean solve climbs one rung; a miss drops one for the next problem, never below L2.
      const rung = correct ? RUNGS[Math.min(at + 1, 3)]! : RUNGS[Math.max(at - 1, 1)]!;
      const finished = (correct && state.rung === 'L4') || problem.no >= LADDER_MAX_PROBLEMS;
      const attemptId = newId();
      const keyNow = music ? music.answer.value : problem.answer;
      // On the cold solve the learner may have entered their steps. Code checks each one; the final answer alone still decides right or wrong.
      const stepCheck = state.rung === 'L4' && problem.variant && !isMusicVariant(problem.variant) ? checkSteps(problem.variant, action.steps, correct) : null;
      const results = [...state.results, { no: problem.no, rung: state.rung, given, correct, answer: typeof keyNow === 'number' ? formatStepValue(keyNow) : String(keyNow), ...(stepCheck ? { stepNote: stepCheck.line, steps: stepCheck.marks } : {}) }];
      // When the problems end, a node with taught siblings gets the mixed set; the practice is finished only after it.
      const node = nodeOf(ctx, step.nodeKey);
      const mixed = finished ? buildMixedSet(node, node.confusable, `${ctx.seed}:${step.id}`) : null;
      return {
        ok: true,
        progress: next({ ...state, rung: finished ? state.rung : rung, results, finished: finished && !mixed, ...(mixed ? { mixed } : {}), problem: finished ? problem : ladderProblem(ctx, step, ladder, problem.no + 1) }),
        attempt: {
          attemptId,
          itemId: `${step.id}#${problem.no}`,
          nodeKey: step.nodeKey,
          context: 'ladder',
          response: { text: given, ...(stepCheck ? { steps: action.steps } : {}) },
          variant: music ?? problem.variant,
          hintsUsed: 0,
          told: false,
          confidence: null,
          result: { correct, rung: state.rung, key: keyNow, ...(stepCheck ? { steps: stepCheck } : {}) },
        },
      };
    }

    case 'verify': {
      const e = stepExercise(ctx, step, progress);
      const state = get<VerifyState>(progress, step.id, newVerify());
      // The lesson checks refuse an erroneous example as a verify item; this holds even so.
      if (isErroneous(e)) return refuse('That is not possible on this step.');
      if (action.type === 'retry') {
        // Only for an answer the code runner, a sensor or the picture grader could not check (spec/10 §10.9): the receipt stays, and a new answer may be given.
        if (!retryable(e, state)) return refuse('There is nothing to try again here.');
        // A character whose strokes have been shown as a list is still answered by choosing: trying again does not bring the square back.
        return { ok: true, progress: next(isStrokeExercise(e) && state.alt ? { ...newVerify(), alt: true } : newVerify()) };
      }
      if (action.type === 'alternative') {
        // For stroke order, the other way is the same question answered by choosing each stroke in turn in place of drawing it.
        if (isStrokeExercise(e)) {
          if (state.alt) return refuse('You are already choosing the strokes.');
          // Before answering, or after an answer that could not be measured and may be given again. Never after a skip:
          // a skip is final and has shown the answer.
          if (state.response !== null && !retryable(e, state)) return refuse('This answer is already in.');
          return { ok: true, progress: next({ ...newVerify(), alt: true }) };
        }
        // Before answering, or after a measurement that could not be trusted: the stand-in is asked instead.
        if (!isAudioExercise(e) || !e.alternative_id) return refuse('There is no other question for this one.');
        if (state.response !== null && state.result?.grade !== 'ungradable') return refuse('This answer is already in.');
        return { ok: true, progress: next({ ...newVerify(), alt: true }) };
      }
      if (state.result) return refuse('This answer has been graded.');
      if (action.type === 'answer') {
        if (state.response !== null) return refuse('Your answer is already in. Pick how sure you are.');
        if (action.response.type !== e.type) return refuse('That answer does not fit this question.');
        // A blank is allowed here: "I don't know" is an answer, and it is graded as one.
        const attemptId = newId();
        // A numeric key is checked by code, and the grader is told the result rather than left to do sums.
        const key = e.type === 'worked_problem' ? parseNumericAnswer(e.answer.final_answer_md) : null;
        const numeric = action.response.type === 'worked_problem' && key !== null ? { ...gradeNumeric(action.response.final ?? '', key), key } : null;
        // A code answer arrives with what the sandbox found. It is stored as it came; the grade is made from it after the confidence pick.
        const code = isRunnable(e) && isRunnableResponse(action.response) ? { code: judgeRun(e, action.response, ctx.codeExpected?.[e.id] ?? null) } : null;
        // A music answer is checked by code against the key it computes. Text that can't be read as an answer is asked for again.
        const music = isMusicExercise(e) ? (gradeDeterministic(e, action.response as ExerciseResponse).music ?? null) : null;
        if (music?.unreadable) return refuse(music.note ?? 'That could not be read as an answer here.');
        // A sound-input answer arrives as what the device measured. Nothing measured means nothing to be sure of, so that is graded at once.
        const audio = isAudioExercise(e) && isAudioResponse(action.response) ? judgeAudio(e, action.response) : null;
        if (isAudioExercise(e) !== isAudioResponse(action.response)) return refuse('That answer does not fit this question.');
        // A picture answer: stored as it came. A skip is graded at once as not measured, with no "how sure" pick.
        const media = isMediaExercise(e) && isMediaResponse(action.response) ? { problem: mediaResponseProblem(e, action.response), mode: mediaAnswerMode(e, action.response) } : null;
        if (media?.problem) return refuse(media.problem);
        // A stroke-order answer: checked by code at once, and what was found for each stroke is stored with the answer.
        // The grade itself is made again from the stored strokes when the receipt is written.
        if (isStrokeExercise(e) !== isStrokeResponse(action.response)) return refuse('That answer does not fit this question.');
        const stroke = isStrokeExercise(e) && isStrokeResponse(action.response) ? judgeStrokeAnswer(e, ctx.strokeData, action.response, { check: 'memory', seed: ctx.seed }) : null;
        // Strokes are chosen from the list only once the learner has asked for it: before that the list was never sent.
        if (stroke && (stroke.mode === 'draw' || stroke.mode === 'choose') && (stroke.mode === 'choose') !== (state.alt === true)) return refuse('That answer does not fit this question.');
        // A code question left for the computer: nothing was written, so there is nothing to be sure of either.
        const leftForComputer = code?.code.postponed === true;
        const unmeasured = music?.skipped || audio?.grade === 'ungradable' || media?.mode === 'skipped' || stroke?.grade === 'ungradable' || leftForComputer;
        const stored = stroke ? { stroke } : media ? { media: { mode: media.mode } } : music ? { music: { correct: music.correct, skipped: music.skipped, key: music.key } } : numeric ? { numeric } : audio ? { audio } : code;
        return {
          ok: true,
          // A skipped listening question is not asked how sure the learner is: there is nothing to be sure of.
          progress: next({ ...state, attemptId, response: isAudioResponse(action.response) ? slimAudioResponse(action.response) : action.response, ...(unmeasured ? { confidence: null } : {}) }),
          // The answer is stored before any feedback exists (spec/09 §9.6).
          attempt: { attemptId, itemId: e.id, nodeKey: step.nodeKey, context: 'verify', response: action.response, variant: null, hintsUsed: 0, told: false, confidence: null, result: stored },
          ...(music?.skipped ? { grade: { stepId: step.id, attemptId, kind: 'encode' as const, code: musicCodeGrade(music) } } : audio?.grade === 'ungradable' ? { grade: { stepId: step.id, attemptId, kind: 'encode' as const } } : {}),
          ...(media?.mode === 'skipped' || stroke?.grade === 'ungradable' || leftForComputer ? { grade: { stepId: step.id, attemptId, kind: 'encode' as const } } : {}),
        };
      }
      if (action.type === 'confidence') {
        if (state.response === null || !state.attemptId) return refuse('Answer the question first.');
        if (state.confidence !== undefined) return refuse('You have already said how sure you are.');
        if (action.value !== null && ![90, 70, 50, 25].includes(action.value)) return refuse('Pick one of the four choices, or skip.');
        return {
          ok: true,
          progress: next({ ...state, confidence: action.value }),
          confidenceFor: { attemptId: state.attemptId, confidence: action.value },
          grade: { stepId: step.id, attemptId: state.attemptId, kind: 'encode', ...(state.alt ? { itemId: e.id } : {}), ...codeGradeFor(e, state.response) },
        };
      }
      if (action.type === 'regrade') {
        if (state.response === null || state.confidence === undefined || !state.attemptId) return refuse('There is nothing to grade yet.');
        return { ok: true, progress: next({ ...state, gradingError: null }), grade: { stepId: step.id, attemptId: state.attemptId, kind: 'encode', ...(state.alt ? { itemId: e.id } : {}), ...codeGradeFor(e, state.response) } };
      }
      return refuse('That is not possible on this step.');
    }
  }
}

/** For a music question, the grade code gives it, with the key worked out again now. Empty for anything else. */
function codeGradeFor(e: LessonExercise, response: LessonResponse): { code?: CodeGrade } {
  // A music question is never answered with code, so its response is one of the ordinary kinds.
  const music = isMusicExercise(e) ? gradeDeterministic(e, response as ExerciseResponse).music : undefined;
  return music ? { code: musicCodeGrade(music) } : {};
}

/** Records what the grader said about a practice answer. */
export function applyPracticeGrade(progress: ProgressState, stepId: string, attemptId: string, graded: { grade: Grade; score: number; feedbackLine: string }): ProgressState {
  // A fix given in words to an erroneous example lives in its ladder's state.
  const ladder = progress.steps[stepId] as LadderState | undefined;
  if (ladder?.erroneous) return { ...progress, steps: { ...progress.steps, [stepId]: { ...ladder, erroneous: applyErroneousGrade(ladder.erroneous, attemptId, graded) } } };
  const state = get<ExerciseState>(progress, stepId, newExercise());
  const attempts = state.attempts.map((a) =>
    a.attemptId === attemptId
      ? { ...a, grade: graded.grade, score: graded.score, feedbackLine: graded.feedbackLine, correct: graded.grade === 'ungradable' ? false : graded.grade === 'recalled' }
      : a,
  );
  return { ...progress, steps: { ...progress.steps, [stepId]: { ...state, attempts } } };
}

/** Records the outcome of grading a verify answer: the result, or why grading could not finish. */
/**
 * Records how a check's answer was graded. `attemptId` names the answer the grade is about: when the
 * step now holds a different answer (the first could not be measured and was tried again while a second
 * request to grade it was still out), the late grade is dropped and the step is left as it is.
 */
export function applyVerifyGrade(progress: ProgressState, stepId: string, outcome: { receiptId: string; result: VerifyResult } | { error: string }, attemptId?: string): ProgressState {
  const state = get<VerifyState>(progress, stepId, newVerify());
  if (attemptId !== undefined && state.attemptId !== attemptId) return progress;
  const updated: VerifyState = 'error' in outcome ? { ...state, gradingError: outcome.error } : { ...state, receiptId: outcome.receiptId, result: outcome.result, gradingError: null };
  return { ...progress, steps: { ...progress.steps, [stepId]: updated } };
}

/** A practice answer whose AI grade could not be had: the learner may move on, and nothing is recorded as right. */
export function dropPendingGrade(progress: ProgressState, stepId: string, attemptId: string): ProgressState {
  const ladder = progress.steps[stepId] as LadderState | undefined;
  if (ladder?.erroneous) return { ...progress, steps: { ...progress.steps, [stepId]: { ...ladder, erroneous: applyErroneousGrade(ladder.erroneous, attemptId, null) } } };
  const state = get<ExerciseState>(progress, stepId, newExercise());
  return { ...progress, steps: { ...progress.steps, [stepId]: { ...state, attempts: state.attempts.map((a) => (a.attemptId === attemptId ? { ...a, correct: false, feedbackLine: 'This answer could not be checked just now.' } : a)) } } };
}
