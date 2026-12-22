// Where a stored answer's question is kept. A lesson's content version lists its questions under
// `exercises`. A placement's keeps one typed question for each item (`items[].exercise`), and beside
// it sometimes the same cell asked by sound or by marking a picture (`items[].doing`).
// The graders that find a question from an answer all look it up here, so they agree.

interface StoredQuestion {
  id: string;
  type: string;
}

/** The question with this id in a content version's body, or undefined. */
export function storedExercise(body: unknown, itemId: string): StoredQuestion | undefined {
  const b = (body ?? {}) as { exercises?: StoredQuestion[]; items?: { exercise?: StoredQuestion; doing?: StoredQuestion | null }[] };
  const inLesson = Array.isArray(b.exercises) ? b.exercises.find((x) => x?.id === itemId) : undefined;
  if (inLesson) return inLesson;
  if (!Array.isArray(b.items)) return undefined;
  for (const item of b.items) {
    if (item?.exercise?.id === itemId) return item.exercise;
    if (item?.doing?.id === itemId) return item.doing;
  }
  return undefined;
}
