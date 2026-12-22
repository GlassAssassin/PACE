// Sound-input, picture and stroke-order questions in a level exam: prompt 09's "performance items".
//
// A skill taught by saying, singing, playing, drawing or writing a character by hand is examined in
// that form. The rules, all decided here in code:
//
//   - An exam may hold such a question only for an idea the course map teaches that way
//     (`nodes.exercise_types`). An exam for any other course is exactly what it was.
//   - Nobody is stopped by a device. A sound question names a written stand-in (`alternative_id`),
//     an ordinary exam question on the same idea that is asked only in its place. A picture
//     question carries the same question in words (`alternative`). Either is graded like any other
//     written exam answer and counts in the question's place, at the same weight.
//   - A character to write (`handwriting_stroke`) has its way through in the question itself: a
//     learner who cannot draw chooses each stroke in turn from a list. It is the same question, on
//     the same idea, checked by the same code against the same stroke data. A typed stand-in could
//     not ask about stroke order at all, because a model must never write one. Choosing shows the
//     shape of the character, so three things keep it from being the easier way: nothing of the
//     character is sent until the learner asks for the list; once it is sent the question can only
//     be answered by choosing, for good; and a chosen answer counts only when every stroke is right
//     (`judgeStrokeAnswer`, `chosenWhole`).
//   - Leaving a question unmeasured is never a miss, and never a pass either: the exam policy
//     already says a pass needs every answer graded (`exams/policy.ts`), so a sitting with a
//     question that was not measured is deferred unless what was graded already falls short.
//     Skipping the sensor therefore means answering the written question, not answering less.
//   - Exam conditions hold: no hints, no "come back to it later", no skip, and no second try after
//     an answer that was measured. A take that could not be measured may be made again while the
//     clock runs, or left.
//   - No dictation. A built-in voice speaks in the browser, so the words to be typed would have to
//     be sent there before the answer is graded, and an exam's answers stay on the server until
//     then. (A lesson and a review accept that limit; an exam does not.)
import { z } from 'zod';
import { judgeAudio } from '../audio/grade';
import { AUDIO_TYPES, audioExerciseSchemas, audioResponseSchemas, isAudioExercise, isAudioResponse, type AudioExercise, type AudioResponse, type AudioType } from '../audio/schema';
import type { DeviceSummary } from '../audio/capabilities';
import { exerciseSchema, isOpenType, responseSchema, type Exercise, type ExerciseResponse } from '../content/exercise';
import {
  isStrokeExercise,
  isStrokeResponse,
  STROKE_TYPE,
  strokeAnswerMode,
  strokeExerciseSchema,
  strokeModeRefusal,
  strokeResponseSchema,
  type StrokeExercise,
  type StrokeResponse,
} from '../handwriting/schema';
import {
  drawExerciseSchema,
  drawResponseSchema,
  isMediaExercise,
  isMediaResponse,
  MEDIA_TYPES,
  mediaAnswerMode,
  mediaResponseProblem,
  uploadExerciseSchema,
  uploadResponseSchema,
  type MediaExercise,
  type MediaResponse,
  type MediaType,
} from '../media/schema';

/** A sound-input type an exam can't ask, because asking it sends its answer to the browser. */
export const NOT_IN_EXAMS = 'dictation';
export const EXAM_PERFORMANCE_TYPES = [...AUDIO_TYPES.filter((t): t is Exclude<AudioType, typeof NOT_IN_EXAMS> => t !== NOT_IN_EXAMS), ...MEDIA_TYPES, STROKE_TYPE] as const;
export type ExamPerformanceType = Exclude<AudioType, typeof NOT_IN_EXAMS> | MediaType | typeof STROKE_TYPE;
export const isExamPerformanceType = (type: string): type is ExamPerformanceType => (EXAM_PERFORMANCE_TYPES as readonly string[]).includes(type);

/** What an exam may hold: the written types, and a sound-input, picture or stroke-order question. */
export const examItemSchema = z.discriminatedUnion('type', [...exerciseSchema.options, ...audioExerciseSchemas, drawExerciseSchema, uploadExerciseSchema, strokeExerciseSchema]);
export type ExamItem = Exercise | AudioExercise | MediaExercise | StrokeExercise;
export type PerformanceItem = AudioExercise | MediaExercise | StrokeExercise;
export const isPerformanceItem = (e: { type: string }): e is PerformanceItem => isAudioExercise(e) || isMediaExercise(e) || isStrokeExercise(e);

/** What a sitting may be sent as an answer or a draft: a written answer, what a device measured, a picture, or the strokes of a character. */
export const examResponseSchema = z.discriminatedUnion('type', [...responseSchema.options, ...audioResponseSchemas, drawResponseSchema, uploadResponseSchema, strokeResponseSchema]);
export type ExamResponse = ExerciseResponse | AudioResponse | MediaResponse | StrokeResponse;

/**
 * The name a component gives in `requires_capability` for each kind of performance question. They
 * are the app's own add-on names where one exists (`catalog.ts`), so the course map, the lesson
 * builder and the exam builder use one vocabulary.
 */
export const EXAM_CAPABILITY: Record<ExamPerformanceType, string> = {
  sing_pitch: 'mic_pitch',
  play_along_mic: 'mic_pitch',
  rhythm_tap: 'audio_playback',
  play_along_midi: 'midi',
  speak_phrase: 'speech_recognition',
  draw_canvas: 'drawing_canvas',
  upload_critique: 'upload_critique',
  handwriting_stroke: 'handwriting',
};

/** One kind of performance question an exam may ask, the capability it needs, and the ideas that are taught that way. */
export interface ExamPerformanceOption {
  type: ExamPerformanceType;
  requires_capability: string;
  node_ids: string[];
}

/**
 * The performance questions a level's exam may hold: for each sound-input or picture type, the
 * ideas whose course-map entry lists it. This is what the code checks hold an exam to. It does not
 * look at any device: every such question has a way through without one.
 *
 * `buildTypes` is what this installation can run (`capabilities.exercise_types`). A character to
 * write is checked against installed stroke data and against nothing else, so without that data
 * the type is not among them and is not offered here. Left out, nothing is filtered.
 */
export function coursePerformance(nodes: readonly { nodeKey: string; exerciseTypes: readonly string[] | null }[], buildTypes?: readonly string[]): ExamPerformanceOption[] {
  return EXAM_PERFORMANCE_TYPES.filter((type) => type !== STROKE_TYPE || !buildTypes || buildTypes.includes(type))
    .map((type) => ({ type, requires_capability: EXAM_CAPABILITY[type], node_ids: nodes.filter((n) => (n.exerciseTypes ?? []).includes(type)).map((n) => n.nodeKey) }))
    .filter((o) => o.node_ids.length > 0);
}

/** Whether the device seen most recently could answer a question of this type in its own form. Pictures need nothing special, and neither does a character to write: a pointer or the keyboard will do. */
function deviceCan(type: ExamPerformanceType, device: DeviceSummary | null): boolean {
  if (type === 'draw_canvas' || type === 'upload_critique' || type === STROKE_TYPE) return true;
  if (!device) return false;
  switch (type) {
    case 'sing_pitch':
    case 'play_along_mic':
      return device.microphone;
    case 'speak_phrase':
      return device.microphone && (device.speech_to_text_languages.length > 0 || device.online_speech_to_text_allowed);
    case 'play_along_midi':
      return device.midi_keyboard;
    case 'rhythm_tap':
      return true;
  }
}

/**
 * What the exam builder is offered: the course's performance questions that the learner's device
 * could answer in their own form. A sound question is not written for a device that has just been
 * seen without the sensor; the exam is then written as before.
 */
export function offeredPerformance(course: readonly ExamPerformanceOption[], device: DeviceSummary | null): ExamPerformanceOption[] {
  return course.filter((o) => deviceCan(o.type, device));
}

/** Each written stand-in of an exam, by its own id, with the sound question it stands in for. */
export function examStandIns(items: readonly ExamItem[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of items) if (isAudioExercise(e) && e.alternative_id !== null && !out.has(e.alternative_id)) out.set(e.alternative_id, e.id);
  return out;
}

/** The written question that may be answered in place of a sound question, if the exam holds it. */
export function standInOf(items: readonly ExamItem[], e: ExamItem): ExamItem | undefined {
  return isAudioExercise(e) && e.alternative_id !== null ? items.find((x) => x.id === e.alternative_id && !isPerformanceItem(x)) : undefined;
}

/**
 * The exercise a sitting puts in front of the learner for one of its questions: the question itself,
 * or its written stand-in once the learner has chosen that.
 */
export function askedItem(items: readonly ExamItem[], slot: ExamItem, standIns: readonly string[] | null | undefined): ExamItem {
  return (standIns ?? []).includes(slot.id) ? (standInOf(items, slot) ?? slot) : slot;
}

/** "I don't know", in the shape an answer to this question has. It is an answer, and a miss. */
export function blankExamResponse(e: ExamItem): ExamResponse {
  switch (e.type) {
    case 'sing_pitch':
      return { type: e.type, frames: [], duration_ms: 0, blank: true };
    case 'rhythm_tap':
      return { type: e.type, onsets_ms: [], input: 'tap', latency_ms: null, blank: true };
    case 'play_along_mic':
      return { type: e.type, frames: [], latency_ms: null, blank: true };
    case 'play_along_midi':
      return { type: e.type, events: [], source: 'device', latency_ms: null, blank: true };
    case 'speak_phrase':
      return { type: e.type, transcript: '', engine: 'web_speech_local', misheard: false, timing: null, blank: true };
    case 'dictation':
      return { type: e.type, text: '', plays: 0, blank: true };
    case 'draw_canvas':
      return { type: e.type, strokes: [] };
    case 'upload_critique':
      return { type: e.type, image_id: null };
    case 'handwriting_stroke':
      // Nothing written and nothing chosen: "I don't know".
      return { type: e.type, characters: [] };
    case 'worked_problem':
      return { type: e.type, text: '', final: '' };
    default:
      return { type: e.type, text: '' } as ExamResponse;
  }
}

/**
 * Why a sitting does not take this answer, in words for the learner, or null when it does. An exam
 * has no "later" and no skip: a question is answered, answered through its written form, or
 * answered "I don't know". `choosing` says whether the learner has asked to choose the strokes of
 * the character on screen in place of drawing them: a character is then answered by choosing only.
 */
export function examAnswerRefusal(e: ExamItem, r: ExamResponse, choosing = false): string | null {
  if (r.type !== e.type) return 'That answer does not fit this question.';
  if (isStrokeExercise(e) && isStrokeResponse(r)) {
    if (r.skipped) return 'An exam question can’t be skipped. Choose the strokes instead, or answer “I don’t know”.';
    return strokeModeRefusal(r, choosing);
  }
  if (isAudioResponse(r) && r.postponed) return 'An exam has no “later”. Do the written question instead, or answer “I don’t know”.';
  if (isMediaExercise(e) && isMediaResponse(r)) {
    if (r.skipped) return 'An exam question can’t be skipped. Answer it in words instead, or answer “I don’t know”.';
    return mediaResponseProblem(e, r);
  }
  return null;
}

/**
 * Whether a sound answer could be measured, decided by code the moment it arrives: the reason it
 * could not, or null. Nothing here says whether the answer was right. It is how the learner can be
 * told, during the sitting, that a take is worth making again (spec/10 §10.9).
 */
export function soundNotMeasured(e: ExamItem, r: ExamResponse): string | null {
  if (!isAudioExercise(e) || !isAudioResponse(r) || r.blank) return null;
  const judged = judgeAudio(e, r);
  return judged.grade === 'ungradable' ? (judged.ungradableReason ?? judged.feedbackLine) : null;
}

/** Whether something saved for the question on screen is an answer to hand in when the time ends. An empty box is not. */
export function draftHoldsAnswer(e: ExamItem, r: ExamResponse): boolean {
  if (r.type !== e.type) return false;
  if (isAudioResponse(r)) {
    if (r.postponed || r.blank) return false;
    switch (r.type) {
      case 'sing_pitch':
      case 'play_along_mic':
        return r.frames.length > 0;
      case 'rhythm_tap':
        return r.onsets_ms.length > 0;
      case 'play_along_midi':
        return r.events.length > 0 || (r.frames?.length ?? 0) > 0;
      case 'speak_phrase':
        return r.transcript.trim().length > 0;
      case 'dictation':
        return r.text.trim().length > 0;
    }
  }
  if (isMediaResponse(r)) return !r.skipped && isMediaExercise(e) && mediaAnswerMode(e, r) !== 'blank';
  // What was written so far, or chosen so far, is an answer: a character with strokes missing is graded as it stands.
  if (isStrokeResponse(r)) return strokeAnswerMode(r) === 'draw' || strokeAnswerMode(r) === 'choose';
  const typed = r as { text?: string; final?: string | null };
  return !!typed.text?.trim() || !!typed.final?.trim();
}

/**
 * How many AI calls grading one stored answer takes. Every answer in words is read by two
 * independent graders (spec/09 §9.7), and so is a picture a grader must look at. A sound answer, a
 * marked-up picture, a character written stroke by stroke, a typed word and "I don't know" are
 * decided by code.
 */
export function examGraderCalls(e: ExamItem, response: unknown, idk: boolean): number {
  if (idk) return 0;
  if (isAudioExercise(e) || isStrokeExercise(e)) return 0;
  if (isMediaExercise(e)) {
    const r = (e.type === 'draw_canvas' ? drawResponseSchema : uploadResponseSchema).safeParse(response);
    if (!r.success) return 0;
    const mode = mediaAnswerMode(e, r.data);
    return mode === 'words' || mode === 'picture' ? 2 : 0;
  }
  return isOpenType(e.type) ? 2 : 0;
}

/**
 * How an answer to a performance question was given, for the result: in its own form, in writing, or
 * not at all. A character is `strokes` when it was drawn and `chosen` when each stroke was chosen from the list.
 */
export type ExamAnswerForm = 'sound' | 'picture' | 'written' | 'strokes' | 'chosen';
export function examAnswerForm(asked: ExamItem, response: unknown): ExamAnswerForm {
  if (isAudioExercise(asked)) return 'sound';
  if (isStrokeExercise(asked)) {
    const r = strokeResponseSchema.safeParse(response);
    return r.success && strokeAnswerMode(r.data) === 'choose' ? 'chosen' : 'strokes';
  }
  if (isMediaExercise(asked)) {
    const r = (asked.type === 'draw_canvas' ? drawResponseSchema : uploadResponseSchema).safeParse(response);
    const mode = r.success ? mediaAnswerMode(asked, r.data) : 'blank';
    return mode === 'marks' || mode === 'picture' ? 'picture' : 'written';
  }
  return 'written';
}

/** What the reviewer is told code checked about an exam's performance questions (prompt 11, `tool_results`). */
export const EXAM_PERFORMANCE_SUMMARY =
  'every sound-input or picture item is of a type the course map plans for its idea, and none is a dictation; every sound-input item names a written stand-in on the same idea, which is an ordinary exam item, belongs to no component and stands in for that one item only; every picture item carries its question in words; no phrase is read from the page; each component names a capability its performance items need, or null when it has none. Not solved blind: a solver that answers in text can neither sing nor draw. Not checked by code: whether the stand-in or the question in words tests the same idea at the same difficulty';
