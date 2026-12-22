import type { CellOutcome } from '../placement/walk';
import type { Rng } from '../random';

export type LearnerName = 'beginner' | 'expert' | 'uneven' | 'guesser' | 'struggling';
export type AnswerQuality = 'recalled' | 'partial' | 'lapsed' | null;
export interface LearnerAnswer {
  quality: AnswerQuality;
  confidence: 25 | 50 | 70 | 90;
}
export interface PlacementCell {
  levelIndex: number;
  strandIndex: number;
  levelCount: number;
}
export interface LearningQuestion {
  phase: 'prediction' | 'lesson' | 'review';
  strandIndex: number;
}
export interface Learner {
  name: LearnerName;
  description: string;
  placement(cell: PlacementCell, rng: Rng): CellOutcome;
  answer(question: LearningQuestion, rng: Rng): LearnerAnswer;
}

const response = (quality: AnswerQuality, confidence: LearnerAnswer['confidence'] = 70): LearnerAnswer => ({ quality, confidence });

export const learners: readonly Learner[] = [
  {
    name: 'beginner',
    description: 'Admits knowing nothing, learns the lesson, usually remembers later.',
    placement: () => 'idk',
    answer: ({ phase }, rng) => {
      if (phase === 'prediction') return response(null, 25);
      if (phase === 'lesson') return response('recalled');
      const chance = rng.next();
      return response(chance < 0.85 ? 'recalled' : chance < 0.95 ? 'partial' : 'lapsed');
    },
  },
  {
    name: 'expert',
    description: 'Knows every cell and gives complete answers throughout.',
    placement: () => 'shown',
    answer: () => response('recalled', 90),
  },
  {
    name: 'uneven',
    description: 'Knows the first strand through the middle level; other strands are weak.',
    placement: ({ levelIndex, strandIndex, levelCount }) =>
      strandIndex === 0 && levelIndex <= Math.floor((levelCount - 1) / 2) ? 'shown' : 'idk',
    answer: ({ strandIndex }, rng) => {
      if (strandIndex === 0) return response('recalled', 90);
      const chance = rng.next();
      return response(chance < 0.2 ? 'recalled' : chance < 0.5 ? 'partial' : 'lapsed', 50);
    },
  },
  {
    name: 'guesser',
    description: 'Always guesses, independently succeeding one time in four at any level.',
    placement: (_cell, rng) => rng.next() < 0.25 ? 'shown' : 'not_shown',
    answer: (_question, rng) => response(rng.next() < 0.25 ? 'recalled' : 'lapsed', 70),
  },
  {
    name: 'struggling',
    description: 'Tries but cannot yet recall reliably, sometimes confidently missing.',
    placement: (_cell, rng) => rng.next() < 0.1 ? 'shown' : 'not_shown',
    answer: ({ phase }, rng) => {
      // No complete recall yet: partial checks cannot meet the Demo mastery score.
      const chance = rng.next();
      const quality = chance < 0.1 ? null : phase !== 'review' && chance < 0.35 ? 'partial' : 'lapsed';
      return response(quality, rng.next() < 0.5 ? 90 : 25);
    },
  },
];

// Demo's open-answer grader counts words: >=6 full, 2..5 partial, <=1 lapsed.
export function demoWords(quality: AnswerQuality): string {
  switch (quality) {
    case 'recalled': return 'The idea holds because of the reason behind it.';
    case 'partial': return 'The central idea';
    case 'lapsed': return 'wrong';
    case null: return '';
  }
}
