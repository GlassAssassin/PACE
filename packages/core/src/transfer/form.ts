// A transfer question in the form its idea is taught in: a sound-input question, a picture question,
// or a character to write from memory.
//
// The course map writes a node's transfer question in words (`transfer_probe`). For an idea taught
// by singing, playing, saying, drawing or writing a character by hand it may also write the same
// question to be answered that way (`transfer_item`). Code turns that into a full exercise and puts the written question beside
// it, so the rules are the ones a review card has (PROGRESS, Part 5c):
//
//   - a sound question can be answered through the written question instead;
//   - a picture question can be answered in words (the written question is its `alternative`);
//   - a character to write can be answered through the written question instead. The strokes to
//     choose from are not offered here: the written question is the other way through, so nothing
//     of the character is ever sent before the answer is graded;
//   - an answer that could not be measured is not an answer: the question stays open;
//   - nothing about the right answer is shown while it does.
//
// There is no skip and no "later" here: "Not now" on the question itself already rests it.
import { z } from 'zod';
import { checkAudioExercise } from '../audio/exercise';
import { dictationSchema, isAudioExercise, isAudioResponse, playAlongMicSchema, playAlongMidiSchema, rhythmTapSchema, singPitchSchema, speakPhraseSchema, type AudioExercise } from '../audio/schema';
import type { LessonResponse } from '../code/schema';
import type { RubricRow } from '../content/exercise';
import { checkStrokeExercise, checkStrokeUnseen } from '../handwriting/checks';
import { isStrokeExercise, isStrokeResponse, strokeExerciseSchema, strokeModeRefusal, type StrokeExercise } from '../handwriting/schema';
import { checkMediaExercise } from '../media/checks';
import { drawExerciseSchema, isMediaExercise, isMediaResponse, mediaResponseProblem, uploadExerciseSchema, type MediaExercise } from '../media/schema';

const line = (max: number) => z.string().min(1).max(max);
const text = (max: number) => z.string().max(max);

/** The written transfer question. Its id has never changed. */
export const TRANSFER_WRITTEN_ID = 't1';
/** The same question as a sound or a picture question, when the node has one. */
export const TRANSFER_FORM_ID = 'tf1';

/** What every form of the question gives. The rest (ids, the rubric, the stand-in) is filled in by code. */
const shared = {
  prompt_md: line(4000),
  /** Other answers that count, for a phrase or a dictation. */
  accept: z.array(line(300)).max(30).default([]),
  explanation_md: text(6000).default(''),
  est_minutes: z.number().min(0.5).max(60).default(3),
};

/**
 * `nodes[].transfer_item` in the course map: one sound-input or picture question in a new setting.
 * Each type's own fields are exactly those of the lesson's exercise of that type.
 */
export const transferFormSchema = z.discriminatedUnion('type', [
  z.object({ ...shared, type: z.literal('sing_pitch'), reference: singPitchSchema.shape.reference, answer: singPitchSchema.shape.answer }),
  z.object({ ...shared, type: z.literal('rhythm_tap'), answer: rhythmTapSchema.shape.answer }),
  z.object({ ...shared, type: z.literal('play_along_mic'), answer: playAlongMicSchema.shape.answer }),
  z.object({ ...shared, type: z.literal('play_along_midi'), answer: playAlongMidiSchema.shape.answer }),
  z.object({ ...shared, type: z.literal('speak_phrase'), answer: speakPhraseSchema.shape.answer }),
  z.object({ ...shared, type: z.literal('dictation'), answer: dictationSchema.shape.answer }),
  z.object({ ...shared, type: z.literal('draw_canvas'), canvas: drawExerciseSchema.shape.canvas, answer: drawExerciseSchema.shape.answer }),
  z.object({ ...shared, type: z.literal('upload_critique'), deliverable: uploadExerciseSchema.shape.deliverable, answer: uploadExerciseSchema.shape.answer }),
  // A character to write from memory: the script and the characters, and no answer. The strokes come from the installed stroke data.
  z.object({ ...shared, type: z.literal('handwriting_stroke'), script: strokeExerciseSchema.shape.script, characters: strokeExerciseSchema.shape.characters }),
]);
export type TransferForm = z.infer<typeof transferFormSchema>;

/** A stored `transfer_item`, read strictly; null when the node has none or what is stored no longer fits. */
export function readTransferForm(value: unknown): TransferForm | null {
  if (value === null || value === undefined) return null;
  const parsed = transferFormSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A node's rubric as an exercise carries it: the core criterion worth two points, the rest one. */
export const transferRubric = (rubric: readonly { id: string; criterion: string; core: boolean }[]): RubricRow[] => rubric.map((r) => ({ id: r.id, criterion: r.criterion, points: r.core ? 2 : 1, core: r.core }));

/**
 * The form as a full exercise. A sound question names the written question as its stand-in and is
 * graded by code, so it has no rubric. A picture question is judged by the node's own rubric, and
 * carries the written question as the one to answer in words instead. A character to write is
 * checked by code against stroke data: an empty square, no rubric and no key.
 */
export function transferFormExercise(node: { nodeKey: string; transferProbe: string; rubric: readonly { id: string; criterion: string; core: boolean }[] }, form: TransferForm): AudioExercise | MediaExercise | StrokeExercise {
  const base = {
    id: TRANSFER_FORM_ID,
    node_id: node.nodeKey,
    difficulty: 7,
    prompt_md: form.prompt_md,
    assets: [],
    accept: form.accept,
    hints: [],
    explanation_md: form.explanation_md,
    distractor_feedback: [],
    misconception_tags: [],
    solicit_explanation: false,
    sources: [],
    est_minutes: form.est_minutes,
  };
  switch (form.type) {
    case 'handwriting_stroke':
      return { ...base, type: form.type, rubric: [], script: form.script, characters: form.characters, guide: 'none' };
    case 'draw_canvas':
      return { ...base, type: form.type, rubric: transferRubric(node.rubric), canvas: form.canvas, answer: form.answer, alternative: { prompt_md: node.transferProbe.slice(0, 2000) } };
    case 'upload_critique':
      return { ...base, type: form.type, rubric: transferRubric(node.rubric), deliverable: form.deliverable, answer: form.answer, alternative: { prompt_md: node.transferProbe.slice(0, 2000) } };
    case 'sing_pitch':
      return { ...base, type: form.type, rubric: [], reference: form.reference, answer: form.answer, alternative_id: TRANSFER_WRITTEN_ID };
    case 'rhythm_tap':
      return { ...base, type: form.type, rubric: [], answer: form.answer, alternative_id: TRANSFER_WRITTEN_ID };
    case 'play_along_mic':
      return { ...base, type: form.type, rubric: [], answer: form.answer, alternative_id: TRANSFER_WRITTEN_ID };
    case 'play_along_midi':
      return { ...base, type: form.type, rubric: [], answer: form.answer, alternative_id: TRANSFER_WRITTEN_ID };
    case 'speak_phrase':
      return { ...base, type: form.type, rubric: [], answer: form.answer, alternative_id: TRANSFER_WRITTEN_ID };
    case 'dictation':
      return { ...base, type: form.type, rubric: [], answer: form.answer, alternative_id: TRANSFER_WRITTEN_ID };
  }
}

/**
 * The code checks for a transfer question's sound, picture or stroke-order form: the lesson's own
 * checks for a protected exercise of that type, and that it stands beside a written question on the
 * same idea. `at` is where problems are reported.
 */
export function checkTransferForm(at: string, e: { id: string; type: string; node_id: string | null }, written: { id: string; type: string; node_id: string | null; prompt_md?: string } | undefined, issues: string[]): void {
  if (!written) {
    issues.push(`${at}: a sound or picture transfer question needs the written question beside it, for a learner without the sensor`);
    return;
  }
  if (isAudioExercise(e)) {
    checkAudioExercise(at, e, new Map([e, written].map((x) => [x.id, x])), true, issues);
    if (e.alternative_id !== written.id) issues.push(`${at}.alternative_id: the written question "${written.id}" is the stand-in`);
  } else if (isMediaExercise(e)) {
    checkMediaExercise(at, e, issues);
    if (!e.alternative) issues.push(`${at}.alternative: a picture transfer question carries the written question, to be answered in words instead`);
  } else if (isStrokeExercise(e)) {
    // Only characters the installed stroke data has, on an empty square, with no rubric and no key.
    checkStrokeExercise(at, e, true, issues);
    // The written question is on the page beside it, so neither may show the character.
    checkStrokeUnseen(at, e, issues, written.prompt_md === undefined ? undefined : { at: `${at}: the written question "${written.id}"`, prompt_md: written.prompt_md });
  } else issues.push(`${at}.type: "${e.type}" is not a sound-input or a picture type, nor a character to write`);
}

/**
 * The course map's own check on a node's `transfer_item`, run with the level's other checks: it
 * needs a `transfer_probe` beside it, its type must be one the node is taught with, and it must
 * pass the checks above as the exercise code will build from it.
 */
export function checkNodeTransferItem(at: string, node: { id: string; transfer_probe: string | null; exercise_types: readonly string[]; rubric: readonly { id: string; criterion: string; core: boolean }[] }, form: TransferForm, issues: string[]): void {
  if (!node.transfer_probe?.trim()) {
    issues.push(`${at}: a transfer_item needs a transfer_probe beside it: the same question in words, for a learner without the sensor; write one, or use null`);
    return;
  }
  if (!node.exercise_types.includes(form.type)) issues.push(`${at}.type: "${form.type}" is not one of this node's exercise_types (${node.exercise_types.join(', ')}); a transfer_item is in a form the node is taught in`);
  const e = transferFormExercise({ nodeKey: node.id, transferProbe: node.transfer_probe, rubric: node.rubric }, form);
  checkTransferForm(at, e, { id: TRANSFER_WRITTEN_ID, type: 'free_response', node_id: node.id, prompt_md: node.transfer_probe }, issues);
}

/**
 * Why a transfer question does not take this answer, in words for the learner, or null when it
 * does. "Not now" is how this question is put off, so a "later" or a skip inside the answer is not taken.
 */
export function transferAnswerRefusal(e: { type: string }, r: LessonResponse): string | null {
  if (r.type !== e.type) return 'That answer does not fit this question.';
  if (isAudioResponse(r) && r.postponed) return 'To leave this question for another time, use “Not now”.';
  if (isMediaExercise(e) && isMediaResponse(r)) {
    if (r.skipped) return 'To leave this question for another time, use “Not now”.';
    return mediaResponseProblem(e, r);
  }
  if (isStrokeExercise(e) && isStrokeResponse(r)) {
    if (r.skipped) return 'To leave this question for another time, use “Not now”.';
    // The strokes to choose from are never sent here, so an answer made of choices is not one this question gave.
    return strokeModeRefusal(r, false);
  }
  return null;
}

export const TRANSFER_FORM_SUMMARY =
  'the sound or picture question is well formed by the lesson checks for its type, is of a type its idea is taught with, and stands beside the written question, which is what a learner without the sensor is asked. Not checked by code: whether it asks the same thing as the written question, and whether it really is a new setting';
