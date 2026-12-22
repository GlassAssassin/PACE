// A review card that asks one of its lesson's own exercises again: a sound-input question or a
// picture question (`review_items[].source: "exercise"`). What kind of card that makes it, how long
// it is expected to take, whether grading it needs an AI call that can see a picture, the question
// in words (for the tutor, who never sees the picture or hears the sound), and what must not be
// said while it is unanswered.
import { audioAnswerText, publicAudio } from '../audio/exercise';
import { isAudioExercise, isAudioType, type AudioType } from '../audio/schema';
import type { LessonExercise } from '../code/schema';
import { isStrokeExercise, STROKE_TYPE, strokeAnswerText, strokeCharsOf, strokeDataFor, strokeQuestionInWords, type StrokeData } from '../handwriting/schema';
import { isMediaExercise, mediaAnswerText, publicMedia } from '../media/schema';

/**
 * The kinds of review a planner tells apart, because they take different lengths of time:
 * a typed recall, a generated problem, a sound question, a picture to mark (code decides), a
 * drawing judged as an image, a task done away from the app with a picture of the result, and a
 * character written stroke by stroke from memory (code decides).
 */
export const REVIEW_FORMS = ['prompt', 'variant_template', 'sound', 'mark', 'drawing', 'upload', 'stroke'] as const;
export type ReviewForm = (typeof REVIEW_FORMS)[number];

/** The form of a card that asks this exercise. */
export function reviewFormOf(e: LessonExercise): ReviewForm {
  if (isAudioExercise(e)) return 'sound';
  if (isStrokeExercise(e)) return 'stroke';
  if (e.type === 'upload_critique') return 'upload';
  if (e.type === 'draw_canvas') return e.answer.kind === 'mark' ? 'mark' : 'drawing';
  return 'prompt';
}

/**
 * The form a stored review answer was given in, read from its type and how it was given, for
 * learning how long each form takes this learner. Only an answer given in the form counts for it:
 * marks for a picture to mark, a picture for a drawing or an upload. A picture question answered in
 * words, or left blank, counts for no form (it says nothing about how long drawing takes); a sound
 * question answered through its typed stand-in is a typed answer and counts as one. A character
 * counts only when it was drawn (`strokeMode`, how the stored answer was given): one answered by
 * choosing each stroke, skipped or left blank says nothing about how long writing takes.
 */
export function reviewFormOfAnswer(responseType: string | null, mediaMode: string | null, strokeMode: string | null = null): ReviewForm | null {
  if (!responseType) return null;
  if (isAudioType(responseType)) return 'sound';
  if (responseType === STROKE_TYPE) return strokeMode === 'draw' ? 'stroke' : null;
  if (responseType === 'upload_critique') return mediaMode === 'picture' ? 'upload' : null;
  if (responseType === 'draw_canvas') return mediaMode === 'marks' ? 'mark' : mediaMode === 'picture' ? 'drawing' : null;
  if (responseType === 'free_recall') return 'prompt';
  if (responseType === 'worked_problem' || responseType === 'music_theory') return 'variant_template';
  return null;
}

/** True when grading the exercise's own answer takes an AI call that is sent a picture. A marked-up picture, every sound answer and every character written stroke by stroke are graded by code. */
export const needsImageCall = (e: LessonExercise): boolean => isMediaExercise(e) && reviewFormOf(e) !== 'mark';

/**
 * The least a card of each form is counted as, in minutes, whatever the lesson's own estimate says.
 * A typed recall is counted at 0.6 to 2 minutes (`defaultMinutes`); these take longer: a count-in
 * and a take or two, a drawing and the wait for its grade, a task done on paper or in another program.
 * They are the app's own figures, used until five reviews of that form have been timed.
 * A character to write is counted at a minute (the writing, the "how sure" pick and a look at the
 * order shown afterwards), and half a minute more for each further character it asks for.
 */
export const FORM_FLOOR_MINUTES: Record<Exclude<ReviewForm, 'prompt' | 'variant_template'>, number> = { sound: 1.5, mark: 1, drawing: 3, upload: 5, stroke: 1 };
/** What each character after the first adds to the floor of a stroke-order card. */
export const STROKE_EXTRA_CHARACTER_MINUTES = 0.5;
const FORM_CEILING_MINUTES = 20;

/** How long a card that asks this exercise is expected to take: the lesson's own estimate for it, never below the floor for its form. */
export function expectedReviewMinutes(e: LessonExercise): number {
  const form = reviewFormOf(e);
  if (form === 'prompt' || form === 'variant_template') return Math.max(0.6, e.est_minutes);
  const own = Number.isFinite(e.est_minutes) ? e.est_minutes : 0;
  const floor = FORM_FLOOR_MINUTES[form] + (isStrokeExercise(e) ? Math.max(0, strokeCharsOf(e).length - 1) * STROKE_EXTRA_CHARACTER_MINUTES : 0);
  return Math.min(FORM_CEILING_MINUTES, Math.max(floor, own));
}

const HOW_SOUND: Record<AudioType, string> = {
  sing_pitch: 'It is answered by singing or humming into the microphone.',
  rhythm_tap: 'It is answered by tapping or clapping the rhythm shown on the page, after a count-in.',
  play_along_mic: 'It is answered by playing or singing the notes shown on the page to the microphone, after a count-in.',
  play_along_midi: 'It is answered by playing the notes shown on the page on a MIDI keyboard.',
  speak_phrase: 'It is answered by saying a phrase aloud.',
  dictation: 'It is answered by typing what a built-in voice says. The words are not on the page.',
};

/**
 * A sound-input, picture or stroke-order question in words: its own prompt, how it is answered, and
 * what the page shows beside it. Everything here is something the learner can already see or is
 * told; the notes of a note to sing back, a phrase to say from memory, the words of a dictation and
 * the strokes of a character are not.
 */
export function questionInWords(e: LessonExercise): string {
  const lines = [e.prompt_md.trim()];
  if (isAudioExercise(e)) {
    const audio = publicAudio(e);
    lines.push(HOW_SOUND[e.type]);
    if (e.type === 'sing_pitch' && audio.sound) lines.push('The note or notes can be played first, as often as the learner likes. They are not written on the page.');
    if (audio.notation) lines.push(`On the page: ${audio.notation.description}`);
    if (e.type === 'speak_phrase') lines.push(audio.phrase ? `The phrase is on the page: ${audio.phrase}` : 'The phrase is said from memory. It is not on the page.');
  } else if (isMediaExercise(e)) {
    const media = publicMedia(e);
    if (media.kind === 'upload') lines.push(`It is answered by doing the task away from the app and uploading one picture of the result: ${media.deliverable}`);
    else {
      lines.push(media.mode === 'mark' ? `It is answered by marking ${media.marks_wanted === 1 ? 'one place' : `${media.marks_wanted} places`} on a picture.` : 'It is answered by drawing on a canvas.');
      if (media.background_alt?.trim()) lines.push(`The picture to draw on shows: ${media.background_alt.trim()}`);
    }
  } else if (isStrokeExercise(e)) {
    // How it is answered, and nothing of the character: not its strokes, their number, their order or their direction.
    lines.push(strokeQuestionInWords({ ...e, guide: 'none' }));
  }
  return lines.filter((l) => l).join('\n\n');
}

/**
 * What must not be said beside this question while it is unanswered or may still be tried again:
 * the answer itself (`keys`) and the explanations that give it away (`ideas`). For a character to
 * write, `strokeData` supplies the stroke order in words, so a reply that describes it is held back too.
 */
export function exerciseSecrets(e: LessonExercise, standIn: LessonExercise | null, strokeData?: StrokeData): { keys: string[]; ideas: string[] } {
  const keys: string[] = [];
  const ideas: string[] = [e.explanation_md, ...e.rubric.map((r) => r.criterion)];
  if (isAudioExercise(e)) {
    // A rhythm or a piece shown on the page is not a secret; a note to sing back, a phrase from memory and a dictation are.
    if (e.type === 'sing_pitch') keys.push(...e.answer.notes);
    if (e.type === 'speak_phrase' && !e.answer.shown) keys.push(e.answer.phrase, ...e.accept);
    if (e.type === 'dictation') keys.push(e.answer.text, ...e.accept);
    if (e.type === 'speak_phrase' || e.type === 'dictation') ideas.push(audioAnswerText(e));
  } else if (isMediaExercise(e)) {
    ideas.push(mediaAnswerText(e));
    if (e.type === 'draw_canvas' && e.answer.kind === 'mark') ideas.push(...e.answer.targets.map((t) => t.label));
  } else if (isStrokeExercise(e)) {
    // The character itself is recalled too, unless the question shows it (what is on the page is never held back).
    keys.push(e.characters, ...strokeCharsOf(e));
    if (strokeDataFor(e, strokeData).every((c) => c !== null)) ideas.push(strokeAnswerText(e, strokeData));
  }
  if (standIn) {
    ideas.push(standIn.explanation_md, ...standIn.rubric.map((r) => r.criterion));
    if (standIn.type === 'free_recall' || standIn.type === 'free_response') ideas.push(standIn.answer.model_answer_md);
    if (standIn.type === 'worked_problem') keys.push(standIn.answer.final_answer_md);
  }
  const clean = (list: string[]): string[] => [...new Set(list.map((t) => t.trim()).filter((t) => t))];
  return { keys: clean(keys), ideas: clean(ideas) };
}
