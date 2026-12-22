// A picture answer as a grader and a receipt see it. Kept apart from the grading itself so that the
// shared grading code can use it without a circle of imports.
import type { RubricRow } from '../content/exercise';
import { drawResponseSchema, mediaAnswerMode, mediaAnswerText, uploadResponseSchema, type MediaExercise, type MediaResponse } from './schema';

/** A picture answer in the words a receipt keeps. The picture itself stays in `media_assets`; the strokes stay in the answer. */
export function mediaProduction(r: MediaResponse): string {
  if (r.skipped) return '';
  if (r.type === 'draw_canvas' && r.strokes.length > 0) return `[A drawing: ${r.strokes.length} ${r.strokes.length === 1 ? 'stroke' : 'strokes'}.]`;
  if (r.type === 'upload_critique' && r.image_id) return '[An uploaded picture.]';
  return (r.text ?? '').trim();
}

/** The response of a stored answer, read strictly. Null when it is not a picture answer of this exercise's type. */
export function readMediaResponse(e: MediaExercise, response: unknown): MediaResponse | null {
  const parsed = (e.type === 'draw_canvas' ? drawResponseSchema : uploadResponseSchema).safeParse(response);
  return parsed.success ? parsed.data : null;
}

/** What a grader may see of a picture exercise: the question, the rubric and what a right answer shows. */
export function mediaGradedItem(e: MediaExercise, response: unknown): { type: string; prompt_md: string; rubric: RubricRow[]; answer_key: unknown } {
  const r = readMediaResponse(e, response);
  const words = r !== null && mediaAnswerMode(e, r) === 'words';
  const drawnOn = e.type === 'draw_canvas' && e.canvas.background_alt?.trim() ? `\n\nThe picture the learner was given to draw on: ${e.canvas.background_alt.trim()}` : '';
  const asked = e.type === 'upload_critique' ? `\n\nWhat the learner was asked to upload: ${e.deliverable}` : drawnOn;
  return {
    // In words, it is an ordinary open answer, and the text grader reads it as one.
    type: words ? 'free_response' : e.type,
    prompt_md: words && e.alternative ? `${e.prompt_md}${asked}\n\nThe learner could not answer with a picture and was asked this instead, to be judged by the same rubric: ${e.alternative.prompt_md}` : `${e.prompt_md}${asked}`,
    rubric: e.rubric,
    answer_key: { model_answer_md: mediaAnswerText(e) },
  };
}
