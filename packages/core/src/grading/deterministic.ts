import type { Exercise, ExerciseResponse } from '../content/exercise';
import { numbersMatch, parseNumericAnswer } from '../math/evaluator';
import { gradeMusic, isMusicExercise, type MusicGrade } from '../music/exercise';
import { matchText, type TextMatch } from './normalize';

export type ClosedType = 'short_answer' | 'mcq' | 'multi_select' | 'cloze' | 'ordering' | 'matching';
export interface PartResult { id: string; correct: boolean; match?: TextMatch }
export interface DeterministicResult {
  /** Fraction right, from 0 to 1. */
  score: number;
  correct: boolean;
  parts: PartResult[];
  textMatch?: TextMatch;
  /** Wrong selected options, in pick order. */
  feedback: { option_id: string; feedback_md: string; misconception_tag: string }[];
  blank: boolean;
  /** For a music question: what code found against the key it computed (`music/exercise.ts`). */
  music?: MusicGrade;
}
export interface GradeOptions {
  /** Language courses should require accents. Defaults to right. */
  accents?: 'right' | 'wrong';
  /** Defaults to right. */
  typos?: 'right' | 'wrong';
}

export class GradingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GradingError';
  }
}

function countsAsRight(match: TextMatch, opts: GradeOptions): boolean {
  return match === 'exact' || (match === 'accent' && opts.accents !== 'wrong') ||
    (match === 'typo' && opts.typos !== 'wrong');
}

function fraction(right: number, total: number): number {
  return total === 0 ? 0 : right / total;
}

function result(parts: PartResult[], blank: boolean): DeterministicResult {
  return {
    score: fraction(parts.filter((part) => part.correct).length, parts.length),
    correct: parts.every((part) => part.correct),
    parts,
    feedback: [],
    blank,
  };
}

function pickedFeedback(exercise: Exercise, picks: readonly string[], key: ReadonlySet<string>): DeterministicResult['feedback'] {
  return picks.flatMap((id) => key.has(id) ? [] : exercise.distractor_feedback.filter((entry) => entry.option_id === id));
}

function longestCommonSubsequence(left: readonly string[], right: readonly string[]): number {
  const row = new Array<number>(right.length + 1).fill(0);
  for (const id of left) {
    let diagonal = 0;
    for (let j = 1; j <= right.length; j++) {
      const above = row[j]!;
      row[j] = id === right[j - 1] ? diagonal + 1 : Math.max(above, row[j - 1]!);
      diagonal = above;
    }
  }
  return row[right.length]!;
}

/** Grades closed exercises without calling an AI or mutating the input. */
export function gradeDeterministic(exercise: Exercise, response: ExerciseResponse, opts: GradeOptions = {}): DeterministicResult {
  if (exercise.type !== response.type) throw new GradingError('The response type must match the exercise type.');

  if (exercise.type === 'short_answer' && response.type === 'short_answer') {
    const match = matchText(response.text, [exercise.answer.canonical, ...exercise.accept]);
    return { ...result([{ id: 'answer', correct: countsAsRight(match, opts), match }], !response.text.trim()), textMatch: match };
  }

  if (exercise.type === 'cloze' && response.type === 'cloze') {
    const given = new Map<string, string>();
    for (const blank of response.blanks) {
      if (!given.has(blank.id)) given.set(blank.id, blank.text);
    }
    const parts = exercise.answer.blanks.map((blank) => {
      const match = matchText(given.get(blank.id) ?? '', blank.accept);
      return { id: blank.id, correct: countsAsRight(match, opts), match };
    });
    const quality: TextMatch[] = ['exact', 'accent', 'typo'];
    const textMatch = [...quality].reverse().find((match) => parts.some((part) => part.correct && part.match === match)) ?? 'none';
    return { ...result(parts, response.blanks.every((blank) => !blank.text.trim())), textMatch };
  }

  if (exercise.type === 'mcq' && response.type === 'mcq') {
    const picked = response.option_ids[0];
    const known = exercise.options.some((option) => option.id === picked);
    const parts = [{ id: 'choice', correct: known && picked === exercise.answer.option_ids[0] }];
    return {
      ...result(parts, response.option_ids.length === 0),
      feedback: pickedFeedback(exercise, known && picked !== undefined ? [picked] : [], new Set(exercise.answer.option_ids)),
    };
  }

  if (exercise.type === 'multi_select' && response.type === 'multi_select') {
    const known = new Set(exercise.options.map((option) => option.id));
    const picks = new Set(response.option_ids.filter((id) => known.has(id)));
    const key = new Set(exercise.answer.option_ids);
    const parts = exercise.options.map(({ id }) => ({ id, correct: picks.has(id) === key.has(id) }));
    const rightPicks = [...picks].filter((id) => key.has(id)).length;
    return {
      ...result(parts, response.option_ids.length === 0),
      score: Math.max(0, fraction(rightPicks - (picks.size - rightPicks), key.size)),
      correct: picks.size === key.size && [...key].every((id) => picks.has(id)),
      feedback: pickedFeedback(exercise, [...picks], key),
    };
  }

  if (exercise.type === 'ordering' && response.type === 'ordering') {
    const known = new Set(exercise.items.map((item) => item.id));
    const order = [...new Set(response.order.filter((id) => known.has(id)))];
    const key = exercise.answer.order;
    const parts = key.map((id, i) => ({ id, correct: order[i] === id }));
    const correct = order.length === key.length && parts.every((part) => part.correct);
    const common = longestCommonSubsequence(order, key);
    return {
      ...result(parts, response.order.length === 0),
      // An extra known item must not earn full credit even if the entire key is a subsequence.
      score: fraction(correct ? key.length : Math.min(common, Math.max(0, key.length - 1)), key.length),
      correct,
    };
  }

  if (exercise.type === 'matching' && response.type === 'matching') {
    const pairs = new Map<string, string>();
    for (const pair of response.pairs) {
      if (!pairs.has(pair.left)) pairs.set(pair.left, pair.right);
    }
    const parts = exercise.answer.pairs.map(({ left, right }) => ({ id: left, correct: pairs.get(left) === right }));
    return result(parts, response.pairs.length === 0);
  }

  if (isMusicExercise(exercise) && (response.type === 'music_theory' || response.type === 'notation_read' || response.type === 'ear_training')) {
    // The key is worked out again here, from the exercise's call, every time an answer is graded.
    const music = gradeMusic(exercise, response);
    return { ...result([{ id: 'answer', correct: music.correct }], music.blank && !music.skipped), music };
  }

  throw new GradingError(`Exercise type "${exercise.type}" is not a closed type.`);
}

/** Compares a single numeric answer with a computed key using the shared tolerance rules. */
export function gradeNumeric(text: string, key: number, tolerance?: number): { parsed: number | null; correct: boolean } {
  const parsed = parseNumericAnswer(text);
  return { parsed, correct: parsed !== null && numbersMatch(parsed, key, tolerance) };
}
