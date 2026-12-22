// Which of a lesson's review items a node's card asks. One rule, used when a card is first made,
// after each review that moved its schedule, and when a rewritten lesson takes the place of the
// version a card came from.
//
// A node has a typed item: a generated problem for a templated procedure, otherwise its recall
// question. A node whose lesson checked it with a sound-input exercise, a picture exercise or a
// character written from memory (`handwriting_stroke`) may also have an item that points at that
// exercise (`source: "exercise"`), so the skill is practiced again in the form it is used in. When
// a node has both:
//
//   - two reviews in every three ask the exercise, in the form it was taught, starting with the
//     first review;
//   - every third review asks the typed item. It checks the idea behind the action, it works on
//     any device, and recalling the same thing by more than one route keeps the memory from
//     hanging on one cue.
//
// A lesson with no `exercise` item gets exactly what it got before this rule existed.
import { isAudioExercise } from '../audio/schema';
import type { LessonExercise } from '../code/schema';
import { isStrokeExercise } from '../handwriting/schema';
import { isMediaExercise } from '../media/schema';
import type { LessonOutput, ReviewItem, ReviewSource } from './schema';

/** Of every this many reviews of a card, the last is in the typed form. */
export const TYPED_EVERY = 3;

export interface PickedReviewItem {
  id: string;
  source: ReviewSource;
}

/** The forms a review can ask besides typing: a sound-input question, a picture question, or a character to write stroke by stroke. */
export const isSameFormExercise = (e: { type: string }): boolean => isAudioExercise(e) || isMediaExercise(e) || isStrokeExercise(e);

/** The exercise an `exercise` review item asks. Null when it names none, or one that is not a sound-input, picture or stroke-order question. */
export function reviewExercise(body: Pick<LessonOutput, 'exercises'> | undefined, item: Pick<ReviewItem, 'source' | 'exercise_id'> | undefined): LessonExercise | null {
  if (!item || item.source !== 'exercise' || !item.exercise_id) return null;
  const e = body?.exercises?.find((x) => x.id === item.exercise_id);
  return e && isSameFormExercise(e) ? e : null;
}

/** A node's two review items: the typed one, and the one that asks a sound-input or picture exercise. Either may be missing. */
export function reviewItemsOf(body: LessonOutput | undefined, nodeKey: string): { typed: ReviewItem | null; sameForm: ReviewItem | null } {
  const items = (body?.review_items ?? []).filter((r) => r.node_id === nodeKey);
  const typed = items.find((r) => r.source === 'variant_template') ?? items.find((r) => r.source !== 'exercise') ?? null;
  // An item that points at nothing that can be asked is passed over, as if it were not there.
  const sameForm = items.find((r) => reviewExercise(body, r) !== null) ?? null;
  return { typed, sameForm };
}

/** True when a card that has been reviewed `reviewsDone` times asks its typed item next. */
export const typedTurn = (reviewsDone: number): boolean => Math.max(0, Math.floor(reviewsDone)) % TYPED_EVERY === TYPED_EVERY - 1;

/**
 * The item a node's card asks at its next review, given how many reviews it has had. Null when the
 * lesson has none for the node.
 */
export function pickReviewItem(body: LessonOutput | undefined, nodeKey: string, reviewsDone = 0): PickedReviewItem | null {
  const { typed, sameForm } = reviewItemsOf(body, nodeKey);
  const chosen = sameForm && typed ? (typedTurn(reviewsDone) ? typed : sameForm) : (sameForm ?? typed);
  return chosen ? { id: chosen.id, source: chosen.source } : null;
}
