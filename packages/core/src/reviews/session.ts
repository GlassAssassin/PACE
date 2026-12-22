// A sitting of reviews (spec/09 §9.8; spec/13 screen 9). Pure logic, like the lesson player:
// given the cards planned for this sitting, where the learner is and what they just did, it says
// what changes and what the browser may now see. The rules:
//   1. Recall first. The answer is stored, then the learner says how sure they are, and only
//      then does any sign of right or wrong exist.
//   2. Nothing that gives the answer away is part of a view before the item is graded.
//   3. A missed concept or fact is asked again later in the same sitting, up to three attempts in
//      all. Those re-asks never move the schedule.
//   4. A card may ask one of its lesson's own sound-input, picture or stroke-order exercises again,
//      in the form it was taught (`review_items[].source: "exercise"`). It is taken exactly like
//      that exercise as a check in its lesson: the same stand-in or words alternative (for a
//      character: choosing each stroke in place of drawing it), the same skip, and the same rule
//      that an answer which can be tried again never shows its answer.
import type { Grade, KnowledgeKind } from '@pace/db';
import { audioDetailOpen, audioProduction, slimAudioResponse } from '../audio/exercise';
import { judgeAudio } from '../audio/grade';
import { isAudioExercise, isAudioResponse } from '../audio/schema';
import type { LessonExercise, LessonResponse } from '../code/schema';
import type { Asset, ExerciseResponse, RubricRow } from '../content/exercise';
import { gradeDeterministic, gradeNumeric } from '../grading/deterministic';
import { judgeStrokeAnswer, strokeReveal, type StrokeReveal } from '../handwriting/judge';
import { isStrokeExercise, isStrokeResponse, strokeAnswerText, strokeModeRefusal, strokeProduction, strokeSeedKept, type StrokeData } from '../handwriting/schema';
import type { ReviewSource } from '../lessons/schema';
import { answerText, musicCodeGrade, publicExercise, retryableAnswer, type ExercisePublic } from '../lessons/session';
import { parseNumericAnswer } from '../math/evaluator';
import { mediaProduction } from '../media/item';
import { isMediaExercise, isMediaResponse, mediaAnswerMode, mediaResponseProblem, mediaReveal, type MediaReveal } from '../media/schema';
import { isMusicExercise, publicAssets, SKIPPED_LISTENING, type MusicPublic } from '../music/exercise';
import { notationView, type NotationView } from '../music/notation';
import { checkMusicVariantAnswer, generateMusicVariant, isMusicVariant, variantMusicPublic, type MusicVariant } from '../music/templates';
import { checkSteps, formatStepValue, publicSteps, type StepEntry, type StepFeedback, type StepMark, type StepPublic } from '../variants/steps';
import { checkNumericAnswer, generateVariant, type Variant, type VariantTemplate } from '../variants/template';
import { needsImageCall, questionInWords } from './exercise';

/** Attempts at one card in one sitting, counting the first. */
export const MAX_ASKS = 3;
const CONFIDENCE_BANDS = [90, 70, 50, 25];

/** Everything about a card that a sitting needs, read once from the lesson version it came from. */
export interface ReviewCardInfo {
  cardId: string;
  skillId: string;
  skillTitle: string;
  nodeKey: string;
  nodeTitle: string;
  kind: KnowledgeKind;
  contentVersionId: string;
  itemId: string;
  source: ReviewSource;
  prompt_md: string | null;
  rubric: RubricRow[];
  template: VariantTemplate | null;
  /** For an `exercise` item: the lesson's own sound-input, picture or stroke-order exercise, key included. Never sent as it is. */
  exercise?: LessonExercise | null;
  /** The typed question that stands in for a sound-input exercise, when it names one. Never sent as it is. */
  alternative?: LessonExercise | null;
  /** For an `exercise` item: what must not be said beside it before it is graded. Read by the tutor's last line of defense. */
  secrets?: { keys: string[]; ideas: string[] };
  /** The lesson's own explanation of the idea, with its pictures, shown again after a miss. */
  reteach_md: string | null;
  reteach_assets: Asset[];
  memory_hook_md: string | null;
}

export interface ReviewResult {
  grade: Grade;
  feedbackLine: string;
  criteria: { criterion: string; status: 'met' | 'partly' | 'missed' }[];
  ungradableReason: string | null;
  /** For a generated problem: the answer and how to check it. */
  answer_md: string | null;
  check_md: string | null;
  /** When the card is next due. Null when this answer did not move the schedule. */
  nextDueAt: number | null;
  /** A milestone worth saying out loud, e.g. "That now holds for about a week." */
  growthLine: string | null;
  /** True when the item will come back later in this sitting. */
  askAgain: boolean;
  /** When the learner entered their steps: what code found, in one line, and each step marked. It never changes the grade. */
  stepNote?: string;
  steps?: StepMark[];
}

export interface ReviewEntry {
  id: string;
  cardId: string;
  /** 1 for the review itself; 2 and 3 are the item asked again after a miss. */
  attemptNo: number;
  attemptId: string | null;
  /** The answer in words. For a sound or a picture answer: a short description of it, never the readings or the picture. */
  response: string | null;
  /**
   * The review item this entry asks, fixed when the sitting was planned. A card names what it will ask
   * next and that changes after a review that counted, so the sitting keeps its own record. Sittings
   * stored before this existed have none and ask what the card names.
   */
  itemId?: string;
  /** For a sound-input or picture question: the answer as it was given, without the pitch readings. */
  answer?: LessonResponse | null;
  /**
   * True once the learner took the typed stand-in for a sound-input question: the entry then asks that exercise.
   * For a character to write: true once the learner asked to choose each stroke in place of drawing it.
   */
  alt?: boolean;
  /** undefined until the learner picks a band or skips; null means skipped. */
  confidence?: number | null;
  /** What code found for a generated problem. Never part of a view before grading. */
  code: ReviewCode | null;
  /** What code found for the steps the learner entered, if any. Never part of a view before grading. */
  steps?: StepFeedback | null;
  receiptId: string | null;
  result: ReviewResult | null;
  gradingError: string | null;
}

/**
 * Code's own grade of a generated problem: a number checked against its key, or a music answer
 * checked against the key `tonal` computed. `notMeasured` is a listening problem the learner chose
 * not to hear: its receipt is `ungradable`, so it is never a miss and never moves the schedule.
 */
export interface ReviewCode {
  correct: boolean;
  answer: number | string;
  line?: string;
  notes?: string;
  notMeasured?: string;
}

export interface ReviewState {
  entries: ReviewEntry[];
  index: number;
  completed: boolean;
}

export interface ReviewContext {
  cards: ReviewCardInfo[];
  /** Seeds the generated problems, so a reload shows the same one. */
  seed: string;
  /** A "Need more information" check: the "how sure" pick is what it is for, so it cannot be skipped. */
  requireConfidence?: boolean;
  /** True when no AI call is left today, so a picture handed in now could not be judged. The learner is told before they draw. */
  noImageCall?: boolean;
  /** For cards that ask a character to be written: the strokes of each character, from the installed stroke data. A character the data lacks is null. */
  strokeData?: StrokeData;
}

const entry = (cardId: string, attemptNo: number, itemId?: string): ReviewEntry => ({
  id: `${cardId}.${attemptNo}`,
  cardId,
  attemptNo,
  attemptId: null,
  response: null,
  ...(itemId ? { itemId } : {}),
  code: null,
  receiptId: null,
  result: null,
  gradingError: null,
});

/**
 * A new sitting. `asks` names the review item each card asks in it, by card; a card it leaves out asks what the card itself names.
 * `choosing` names the cards whose character is answered by choosing its strokes from the start: the list was shown the last
 * time the card was on screen and no answer was given, so the shape has been seen.
 */
export const initialReview = (cardIds: readonly string[], asks: Readonly<Record<string, string>> = {}, choosing: ReadonlySet<string> = new Set()): ReviewState => ({
  entries: cardIds.map((id) => (choosing.has(id) ? { ...entry(id, 1, asks[id]), alt: true } : entry(id, 1, asks[id]))),
  index: 0,
  completed: cardIds.length === 0,
});

const cardOf = (ctx: ReviewContext, cardId: string): ReviewCardInfo | undefined => ctx.cards.find((c) => c.cardId === cardId);
const variantOf = (ctx: ReviewContext, card: ReviewCardInfo, e: ReviewEntry): Variant | MusicVariant | null => {
  if (card.source !== 'variant_template' || !card.template) return null;
  // A music procedure gets a fresh problem whose key `tonal` computes; any other, a fresh number.
  return card.template.answer.kind === 'music_theory' ? generateMusicVariant(card.template, `${ctx.seed}:${e.id}`) : generateVariant(card.template, `${ctx.seed}:${e.id}`);
};
/**
 * The exercise an entry asks, for a card that asks one: the card's own sound-input or picture
 * exercise, or its typed stand-in once the learner has taken it. Null for a typed card.
 */
export function entryExercise(card: ReviewCardInfo, e: Pick<ReviewEntry, 'alt'>): LessonExercise | null {
  if (card.source !== 'exercise' || !card.exercise) return null;
  return e.alt && card.alternative ? card.alternative : card.exercise;
}
/** True while an answer that could not be measured may still be given again: until then its key stays on the server. */
const retryOpen = (ex: LessonExercise | null, e: ReviewEntry): boolean => !!ex && retryableAnswer(ex, e.result?.grade, e.answer ?? null);
/** An answer in the words a sitting keeps and a tutor may be told: never pitch readings, strokes or a picture. */
function wordsOf(r: LessonResponse): string {
  if (isAudioResponse(r)) return audioProduction(r);
  if (isMediaResponse(r)) return mediaProduction(r);
  if (isStrokeResponse(r)) return strokeProduction(r);
  const { text = '', final = '' } = r as { text?: string; final?: string | null };
  return [text.trim(), final?.trim() ? `Final answer: ${final.trim()}` : ''].filter((t) => t).join('\n\n');
}

/**
 * The item in front of the learner with everything the server knows about it, key included. It is
 * never sent anywhere as it is: the tutor's rules read it to decide what must not be said.
 */
export function currentReviewItem(ctx: ReviewContext, state: ReviewState): { entry: ReviewEntry; card: ReviewCardInfo; variant: Variant | MusicVariant | null } | null {
  const e = state.completed ? undefined : state.entries[state.index];
  const card = e ? cardOf(ctx, e.cardId) : undefined;
  return e && card ? { entry: e, card, variant: variantOf(ctx, card, e) } : null;
}

/** A re-ask skips the "how sure" pick: that is measured once, on the review itself. */
const asksConfidence = (e: ReviewEntry): boolean => e.attemptNo === 1;
const phaseOf = (e: ReviewEntry): 'answer' | 'confidence' | 'grading' | 'graded' =>
  e.result ? 'graded' : e.response === null ? 'answer' : asksConfidence(e) && e.confidence === undefined ? 'confidence' : 'grading';

// ---- What the browser is shown ----

export interface ReviewItemView {
  id: string;
  skillId: string;
  skillTitle: string;
  nodeTitle: string;
  attemptNo: number;
  /** The question. For a sound-input or picture question: the question in words, with how it is answered and what the page shows beside it. */
  prompt_md: string;
  /**
   * A generated problem is answered with a number, or as its `music` says; a recall question in the learner's own
   * words; `exercise` as its `exercise` says: with the microphone, a keyboard, a voice, a drawing or an upload,
   * or by typing when it is the stand-in.
   */
  input: 'text' | 'number' | 'music' | 'exercise';
  /** For `exercise`: the lesson's own exercise as a learner may see it. Never its key, its rubric or the places to mark. */
  exercise?: ExercisePublic;
  /** For `exercise`: the answer as it was given, to show it back. Never pitch readings. */
  given?: LessonResponse | null;
  /** True when this entry is asking the typed stand-in for a sound-input question. */
  alternative?: boolean;
  /** True when the answer could not be measured and may be given again. While it is, nothing below gives the answer. */
  canRetry?: boolean;
  /** For `exercise`, once graded and not open to another try: the exercise's own explanation. */
  explanation_md?: string | null;
  /** For a marked-up drawing: where the right marks go. Only with the answer. */
  media_reveal?: MediaReveal | null;
  /** For a sound-input answer, once graded: more to read (for speech, possible issues to listen for). */
  audio_detail?: string[];
  /** For a character written from memory: its strokes in order, and what code found for each stroke the learner made. Only with the answer. */
  stroke_reveal?: StrokeReveal | null;
  /** True when the answer would be a picture and no AI call is left today to judge one. Said before the learner draws. */
  noImageCall?: boolean;
  /** For a generated music problem: the staff or the sound, and how to answer. Never the key. */
  music?: MusicPublic;
  /** For a generated problem whose template names steps: the intermediate results the learner may enter. Never their values. */
  steps?: StepPublic[];
  /** For a listening problem: what was played, drawn and in words. Only once graded. */
  music_reveal?: NotationView | null;
  phase: 'answer' | 'confidence' | 'grading' | 'graded';
  response: string | null;
  confidence: number | null;
  result: ReviewResult | null;
  /** The idea explained again. Only after a graded miss or part-miss. */
  reteach_md: string | null;
  reteach_assets: Asset[];
  memory_hook_md: string | null;
  gradingError: string | null;
}

export interface ReviewSummary {
  reviewed: number;
  recalled: number;
  partial: number;
  missed: number;
  growthLines: string[];
}

export interface ReviewView {
  current: ReviewItemView | null;
  /** Items finished and items in this sitting, counting re-asks as they are added. */
  position: number;
  total: number;
  completed: boolean;
  summary: ReviewSummary | null;
}

function summarize(state: ReviewState): ReviewSummary {
  // One line per card: its first answer is the review; re-asks are practice on the way out.
  const firsts = state.entries.filter((e) => e.attemptNo === 1 && e.result);
  const count = (g: Grade) => firsts.filter((e) => e.result!.grade === g).length;
  return {
    reviewed: firsts.length,
    recalled: count('recalled'),
    partial: count('partial'),
    missed: count('lapsed'),
    growthLines: firsts.map((e) => e.result!.growthLine).filter((l): l is string => !!l),
  };
}

/** Everything the browser may see now: the one item in front of the learner, or the summary. */
export function viewReview(ctx: ReviewContext, state: ReviewState): ReviewView {
  const base = { position: state.completed ? state.entries.length : state.index, total: state.entries.length, completed: state.completed };
  const e = state.completed ? undefined : state.entries[state.index];
  const card = e ? cardOf(ctx, e.cardId) : undefined;
  if (!e || !card) return { ...base, current: null, completed: true, summary: summarize(state) };
  const variant = variantOf(ctx, card, e);
  const graded = e.result !== null;
  const missed = graded && (e.result!.grade === 'lapsed' || e.result!.grade === 'partial');
  const ex = entryExercise(card, e);
  // An answer that could not be measured can be given again, so its key, its explanation and where the marks go stay
  // on the server until it is measured: the lesson's own rule (`retryableAnswer`), for sound and pictures alike.
  const reveal = graded && !retryOpen(ex, e);
  const exercise: Partial<ReviewItemView> = ex
    ? {
        // A character to write is a check from memory: nothing of it is sent, and the strokes to choose from only once the learner has asked.
        exercise: publicExercise(ex, ctx.seed, undefined, undefined, isStrokeExercise(ex) ? { data: ctx.strokeData, check: 'memory', choosing: e.alt === true } : undefined),
        given: e.answer ?? null,
        canRetry: retryOpen(ex, e),
        explanation_md: reveal ? ex.explanation_md : null,
        ...(e.alt ? { alternative: true } : {}),
        ...(isMediaExercise(ex) ? { media_reveal: reveal ? mediaReveal(ex) : null } : {}),
        // What to listen for can quote the phrase, so it waits for the answer unless the phrase was on the page.
        ...(isAudioExercise(ex) && graded && (reveal || audioDetailOpen(ex)) && e.answer && isAudioResponse(e.answer) ? { audio_detail: judgeAudio(ex, e.answer).detail } : {}),
        // The strokes of the character, and what code found for each stroke made: worked out again from the answer the sitting holds.
        ...(isStrokeExercise(ex) ? { stroke_reveal: reveal ? strokeReveal(ex, ctx.strokeData, e.answer && isStrokeResponse(e.answer) ? e.answer : null, ctx.seed) : null } : {}),
        ...(ctx.noImageCall && !graded && e.response === null && needsImageCall(ex) ? { noImageCall: true } : {}),
      }
    : {};
  return {
    ...base,
    summary: null,
    current: {
      id: e.id,
      skillId: card.skillId,
      skillTitle: card.skillTitle,
      nodeTitle: card.nodeTitle,
      attemptNo: e.attemptNo,
      prompt_md: ex ? questionInWords(ex) : variant ? variant.stem : (card.prompt_md ?? ''),
      input: ex ? 'exercise' : variant ? (isMusicVariant(variant) ? 'music' : 'number') : 'text',
      ...exercise,
      ...(isMusicVariant(variant) ? { music: variantMusicPublic(variant), music_reveal: graded && variant.present === 'sound' && variant.spec ? notationView(variant.spec) : null } : {}),
      ...(variant && !isMusicVariant(variant) && publicSteps(variant) ? { steps: publicSteps(variant) } : {}),
      phase: phaseOf(e),
      response: e.response,
      confidence: e.confidence ?? null,
      // The exercise's key in words, only once the rules above allow it. It is worked out here and never stored.
      // For a character it is written out from the stroke data, never from the lesson.
      result: e.result && ex ? { ...e.result, answer_md: reveal ? (isStrokeExercise(ex) ? strokeAnswerText(ex, ctx.strokeData) : answerText(ex)) : null } : e.result,
      // The explanation stays on the server until the answer has been graded.
      reteach_md: missed ? card.reteach_md : null,
      reteach_assets: missed ? publicAssets(card.reteach_assets) : [],
      memory_hook_md: missed ? card.memory_hook_md : null,
      gradingError: e.gradingError,
    },
  };
}

// ---- Actions ----

export type ReviewAction =
  | { type: 'answer'; text: string; skipped?: boolean; steps?: StepEntry[] }
  /** The answer to a sound-input or picture question (or to its typed stand-in), in the shape that exercise takes in a lesson. */
  | { type: 'respond'; response: LessonResponse }
  /** Give the answer again, after one that could not be measured. */
  | { type: 'retry' }
  /** Take the typed stand-in for a sound-input question whose sensor is missing or could not be trusted. For a character to write: choose each stroke in place of drawing it. */
  | { type: 'alternative' }
  | { type: 'confidence'; value: number | null }
  | { type: 'regrade' }
  | { type: 'continue' };

/** An answer to store, as decided by an action. The caller writes the row under `attemptId`. */
export interface ReviewAttemptRecord {
  attemptId: string;
  cardId: string;
  skillId: string;
  contentVersionId: string;
  itemId: string;
  nodeKey: string;
  /** A typed answer, or, for a sound-input or picture question, the answer in the shape that exercise takes in a lesson. */
  response: { type: 'free_recall' | 'worked_problem' | 'music_theory'; text: string; final?: string; skipped?: boolean; steps?: StepEntry[] } | LessonResponse;
  variant: Variant | MusicVariant | null;
  result: unknown;
}

/** An answer that is ready to be graded: by the blind grader, or by the number code already checked. */
export interface ReviewGradeRequest {
  entryId: string;
  attemptId: string;
  kind: 'review' | 'relearn';
  attemptNo: number;
  code: ReviewCode | null;
  /** Set when the answer was to one of the lesson's own exercises: it is graded as that exercise is in a lesson. */
  exerciseId?: string;
}

export type ReviewActResult =
  | { ok: false; error: string }
  | { ok: true; state: ReviewState; attempt?: ReviewAttemptRecord; confidenceFor?: { attemptId: string; confidence: number | null }; grade?: ReviewGradeRequest };

const refuse = (error: string): ReviewActResult => ({ ok: false, error });

/** Applies one action to the item in front of the learner. `newId` supplies the ID for an answer to be stored. */
export function actReview(ctx: ReviewContext, state: ReviewState, action: ReviewAction, newId: () => string): ReviewActResult {
  if (state.completed) return refuse('This session is finished.');
  const e = state.entries[state.index];
  const card = e ? cardOf(ctx, e.cardId) : undefined;
  if (!e || !card) return refuse('This session has no more items.');
  const put = (next: ReviewEntry): ReviewState => ({ ...state, entries: state.entries.map((x) => (x.id === e.id ? next : x)) });
  const ex = entryExercise(card, e);
  const gradeRequest = (x: ReviewEntry): ReviewGradeRequest => ({ entryId: x.id, attemptId: x.attemptId!, kind: x.attemptNo === 1 ? 'review' : 'relearn', attemptNo: x.attemptNo, code: x.code, ...(ex ? { exerciseId: ex.id } : {}) });

  switch (action.type) {
    case 'retry': {
      // Only after an answer a sensor or the picture grader could not measure: its receipt stays, and a new answer may be given.
      if (!retryOpen(ex, e)) return refuse('There is nothing to try again here.');
      // A character whose strokes have been shown as a list is still answered by choosing: trying again does not bring the square back.
      return { ok: true, state: put({ ...entry(e.cardId, e.attemptNo, e.itemId), ...(e.alt && ex && isStrokeExercise(ex) ? { alt: true } : {}) }) };
    }
    case 'alternative': {
      // A character to write: the other way is the same question answered by choosing each stroke in turn, as in its lesson.
      // Before answering, or after an answer that could not be measured and may be given again. Never after a skip, which is final.
      if (card.source === 'exercise' && card.exercise && isStrokeExercise(card.exercise)) {
        if (e.alt) return refuse('You are already choosing the strokes.');
        if (e.response !== null && !retryOpen(ex, e)) return refuse('This answer is already in.');
        return { ok: true, state: put({ ...entry(e.cardId, e.attemptNo, e.itemId), alt: true }) };
      }
      // Before answering, or after a measurement that could not be trusted: the stand-in is asked instead.
      if (card.source !== 'exercise' || !card.exercise || !isAudioExercise(card.exercise) || !card.alternative || e.alt) return refuse('There is no other question for this one.');
      if (e.response !== null && e.result?.grade !== 'ungradable') return refuse('This answer is already in.');
      return { ok: true, state: put({ ...entry(e.cardId, e.attemptNo, e.itemId), alt: true }) };
    }
    case 'respond': {
      if (!ex) return refuse('That answer does not fit this question.');
      if (e.result) return refuse('This answer has been graded.');
      if (e.response !== null) return refuse(asksConfidence(e) ? 'Your answer is already in. Pick how sure you are.' : 'Your answer is already in.');
      const r = action.response;
      if (r.type !== ex.type || isAudioExercise(ex) !== isAudioResponse(r) || isMediaExercise(ex) !== isMediaResponse(r) || isStrokeExercise(ex) !== isStrokeResponse(r)) return refuse('That answer does not fit this question.');
      let stored: unknown = null;
      let code: ReviewCode | null = null;
      // Nothing measured means nothing to be sure of: such an answer is not asked "how sure", and is recorded at once as not measured.
      let unmeasured = false;
      if (isAudioExercise(ex) && isAudioResponse(r)) {
        // The grade is code's, from what the device measured. Evidence that can't be trusted is `ungradable`, never a miss.
        const judged = judgeAudio(ex, r);
        stored = { audio: judged };
        unmeasured = judged.grade === 'ungradable';
      } else if (isMediaExercise(ex) && isMediaResponse(r)) {
        const problem = mediaResponseProblem(ex, r);
        if (problem) return refuse(problem);
        const mode = mediaAnswerMode(ex, r);
        stored = { media: { mode } };
        unmeasured = mode === 'skipped';
      } else if (isStrokeExercise(ex) && isStrokeResponse(r)) {
        // Code decides, from the strokes themselves, and decides again from the stored answer when the receipt is written.
        // Strokes are chosen from the list only once the learner has asked for it: before that the list was never sent.
        const mismatch = strokeModeRefusal(r, e.alt === true);
        if (mismatch) return refuse(mismatch);
        const judged = judgeStrokeAnswer(ex, ctx.strokeData, r, { check: 'memory', seed: ctx.seed });
        // The seed is kept with the answer, so choices can be read back by the grader.
        stored = { stroke: judged, ...strokeSeedKept(ctx.seed) };
        // A skip, or stroke data that has gone: nothing measured, so no "how sure" pick.
        unmeasured = judged.grade === 'ungradable';
      } else if (isMusicExercise(ex)) {
        // A stand-in that is a music question: checked by code against the key it computes.
        const music = gradeDeterministic(ex, r as ExerciseResponse).music ?? null;
        if (music?.unreadable) return refuse(music.note ?? 'That could not be read as an answer here.');
        if (music) {
          const g = musicCodeGrade(music);
          code = { correct: g.correct, answer: answerText(ex), line: g.line, notes: g.notes, ...(g.notMeasured ? { notMeasured: g.notMeasured } : {}) };
          stored = { music: { correct: music.correct, skipped: music.skipped, key: music.key } };
          unmeasured = !!music.skipped;
        }
      } else if (ex.type === 'worked_problem' && r.type === 'worked_problem') {
        // A numeric key is checked by code, and the grader is told the result rather than left to do sums.
        const key = parseNumericAnswer(ex.answer.final_answer_md);
        if (key !== null) stored = { numeric: { ...gradeNumeric(r.final ?? '', key), key } };
      }
      const attemptId = newId();
      // The sitting keeps the answer without the pitch readings; the stored answer has them all, for the grader.
      const answered: ReviewEntry = { ...e, attemptId, response: wordsOf(r), answer: isAudioResponse(r) ? slimAudioResponse(r) : r, code, ...(unmeasured ? { confidence: null } : {}) };
      return {
        ok: true,
        state: put(answered),
        // The answer is stored before any feedback exists. It is filed under the exercise that was asked, so it is graded as that exercise.
        attempt: { attemptId, cardId: card.cardId, skillId: card.skillId, contentVersionId: card.contentVersionId, itemId: ex.id, nodeKey: card.nodeKey, response: r, variant: null, result: stored },
        grade: unmeasured || !asksConfidence(e) ? gradeRequest(answered) : undefined,
      };
    }
    case 'continue': {
      if (!e.result) return refuse('Answer the question first. "I don\'t know" is a fine answer.');
      const index = state.index + 1;
      return { ok: true, state: { ...state, index: Math.min(index, state.entries.length - 1), completed: index >= state.entries.length } };
    }
    case 'answer': {
      if (ex) return refuse('That answer does not fit this question.');
      if (e.result) return refuse('This answer has been graded.');
      if (e.response !== null) return refuse(asksConfidence(e) ? 'Your answer is already in. Pick how sure you are.' : 'Your answer is already in.');
      // A blank is allowed: "I don't know" is an answer, and it is graded as a miss.
      const text = action.text.trim().slice(0, 8000);
      const attemptId = newId();
      const variant = variantOf(ctx, card, e);
      if (isMusicVariant(variant)) {
        const skipped = action.skipped === true && variant.present === 'sound';
        const check = skipped ? null : checkMusicVariantAnswer(variant, text);
        // Text that is not an answer of the right kind is asked for again, not marked wrong.
        if (check?.status === 'unreadable') return refuse(check.note ?? 'That could not be read as an answer here.');
        const right = check?.status === 'right';
        const code: ReviewCode = skipped
          ? { correct: false, answer: variant.answer.value, line: SKIPPED_LISTENING, notes: 'Not measured: the learner chose not to use sound.', notMeasured: SKIPPED_LISTENING }
          : { correct: right, answer: variant.answer.value, line: right ? 'Right.' : (check?.note ?? 'Not this time. The answer is below.'), notes: 'Checked against the key code computed with tonal.' };
        // A skipped problem is not asked how sure the learner is: there is nothing to be sure of.
        const answered: ReviewEntry = { ...e, attemptId, response: text, code, ...(skipped ? { confidence: null } : {}) };
        return {
          ok: true,
          state: put(answered),
          attempt: {
            attemptId,
            cardId: card.cardId,
            skillId: card.skillId,
            contentVersionId: card.contentVersionId,
            itemId: card.itemId,
            nodeKey: card.nodeKey,
            response: { type: 'music_theory', text, ...(skipped ? { skipped: true } : {}) },
            variant,
            result: { music: { correct: right, skipped, key: variant.answer.value } },
          },
          grade: skipped || !asksConfidence(e) ? gradeRequest(answered) : undefined,
        };
      }
      const checked = variant ? checkNumericAnswer(variant, text) : null;
      const code = variant && checked ? { correct: checked.correct, answer: variant.answer.value } : null;
      // Steps the learner chose to enter are checked by code too. The final answer alone decides the grade.
      const steps = variant && checked ? checkSteps(variant, action.steps, checked.correct) : null;
      const answered: ReviewEntry = { ...e, attemptId, response: text, code, ...(steps ? { steps } : {}) };
      return {
        ok: true,
        state: put(answered),
        // The answer is stored before any feedback exists.
        attempt: {
          attemptId,
          cardId: card.cardId,
          skillId: card.skillId,
          contentVersionId: card.contentVersionId,
          itemId: card.itemId,
          nodeKey: card.nodeKey,
          response: variant ? { type: 'worked_problem', text: '', final: text, ...(steps ? { steps: action.steps } : {}) } : { type: 'free_recall', text },
          variant,
          result: variant && checked ? { numeric: { ...checked, key: variant.answer.value }, ...(steps ? { steps } : {}) } : null,
        },
        grade: asksConfidence(e) ? undefined : gradeRequest(answered),
      };
    }
    case 'confidence': {
      if (!asksConfidence(e)) return refuse('That is not asked here.');
      if (e.response === null || !e.attemptId) return refuse('Answer the question first.');
      if (e.confidence !== undefined) return refuse('You have already said how sure you are.');
      if (action.value !== null && !CONFIDENCE_BANDS.includes(action.value)) return refuse('Pick one of the four choices, or skip.');
      if (action.value === null && ctx.requireConfidence) return refuse('This check is about how sure you are, so pick one of the four. You can leave the check from the top of the page.');
      const picked: ReviewEntry = { ...e, confidence: action.value };
      return { ok: true, state: put(picked), confidenceFor: { attemptId: e.attemptId, confidence: action.value }, grade: gradeRequest(picked) };
    }
    case 'regrade': {
      if (e.result) return refuse('This answer has been graded.');
      if (phaseOf(e) !== 'grading' || !e.attemptId) return refuse('There is nothing to grade yet.');
      return { ok: true, state: put({ ...e, gradingError: null }), grade: gradeRequest(e) };
    }
  }
}

/** True when a graded answer earns another ask later in the sitting. */
function shouldAskAgain(card: ReviewCardInfo, e: ReviewEntry, grade: Grade): boolean {
  if (card.kind === 'procedure' || card.source !== 'prompt' || e.attemptNo >= MAX_ASKS) return false;
  // The loop starts with a miss and runs until the first full recall.
  return e.attemptNo === 1 ? grade === 'lapsed' : grade === 'lapsed' || grade === 'partial';
}

/**
 * Records the outcome of grading an entry: the result, or why grading could not finish. A missed
 * concept or fact is queued again with one other item in between when there is one.
 *
 * `attemptId` is the stored answer the outcome is about. An entry can be answered again after an
 * answer that could not be measured, and two grading requests for one answer can overlap (a page
 * reopened while a picture is being judged asks again). So an outcome is applied only while the
 * entry still holds that answer: a late one for an earlier answer changes nothing.
 */
export function applyReviewGrade(
  ctx: ReviewContext,
  state: ReviewState,
  entryId: string,
  outcome: { receiptId: string; result: Omit<ReviewResult, 'askAgain' | 'answer_md' | 'check_md'> } | { error: string },
  attemptId?: string,
): ReviewState {
  const at = state.entries.findIndex((x) => x.id === entryId);
  const e = state.entries[at];
  const card = e ? cardOf(ctx, e.cardId) : undefined;
  if (!e || !card || e.result) return state;
  if (attemptId !== undefined && e.attemptId !== attemptId) return state;
  if ('error' in outcome) return { ...state, entries: state.entries.map((x) => (x.id === entryId ? { ...x, gradingError: outcome.error } : x)) };

  const askAgain = shouldAskAgain(card, e, outcome.result.grade);
  const result: ReviewResult = {
    ...outcome.result,
    askAgain,
    answer_md: e.code ? (typeof e.code.answer === 'number' ? formatStepValue(e.code.answer) : String(e.code.answer)) : null,
    check_md: e.code && card.template ? card.template.check_md : null,
    ...(e.steps ? { stepNote: e.steps.line, steps: e.steps.marks } : {}),
  };
  const entries = state.entries.map((x) => (x.id === entryId ? { ...x, receiptId: outcome.receiptId, result, gradingError: null } : x));
  if (askAgain) entries.splice(Math.min(at + 2, entries.length), 0, entry(e.cardId, e.attemptNo + 1, e.itemId));
  return { ...state, entries };
}
