import { describe, expect, it } from 'vitest';
import {
  cellId, nextCell, OVERALL_CAP, PER_STRAND_CAP, startingGuess, walkResult,
  type CanDoRating, type WalkAnswer, type WalkSetup,
} from '../placement/walk';
import { createRng } from '../random';
import { learners, type Learner } from './learners';

const SEEDS = ['pace-0', 'pace-1', 'pace-2', 'pace-3'];
const SHAPES = [3, 4, 5, 6].flatMap((levels) => [1, 2, 3, 4, 5].map((strands) => ({ levels, strands })));
const CASES = SHAPES.flatMap((shape) => SEEDS.map((seed) => ({ ...shape, seed })));

function outline(levelCount: number, strandCount: number, checklistGuess: number): WalkSetup {
  const levels = Array.from({ length: levelCount }, (_, i) => `l${i}`);
  const strands = Array.from({ length: strandCount }, (_, i) => `s${i}`);
  const ratings: Record<string, CanDoRating> = Object.fromEntries(levels.flatMap((level, index) =>
    [0, 1].map((statement) => [`${level}#${statement}`, index < checklistGuess ? 'yes' : 'not_yet'])));
  const guess = startingGuess(levels.map((key) => ({ key, statements: 2 })), ratings);
  expect(guess).toBe(checklistGuess);
  return { levels, strands, guess, available: levels.flatMap((level) => strands.map((strand) => cellId(level, strand))) };
}

function simulate(setup: WalkSetup, learner: Learner, seed: string) {
  const rng = createRng(`${seed}:${learner.name}:${setup.guess}`);
  const answers: WalkAnswer[] = [];
  // A hard bound makes a nonterminating walk fail instead of hanging the test runner.
  for (let i = 0; i <= OVERALL_CAP; i++) {
    const cell = nextCell(setup, answers);
    if (!cell) break;
    expect(answers.length, `${learner.name}: walk exceeded the cap`).toBeLessThan(OVERALL_CAP);
    expect(answers.some((answer) => answer.cellId === cell.cellId), 'cell asked twice').toBe(false);
    answers.push({
      cellId: cell.cellId,
      outcome: learner.placement({
        levelIndex: setup.levels.indexOf(cell.levelKey),
        strandIndex: setup.strands.indexOf(cell.strand),
        levelCount: setup.levels.length,
      }, rng),
    });
  }
  const result = walkResult(setup, answers);
  expect(nextCell(setup, answers)).toBeNull();
  expect(result.finished).toBe(true);
  expect(result.asked).toBe(answers.length);
  expect(result.asked).toBeLessThanOrEqual(OVERALL_CAP);
  expect(new Set(answers.map((answer) => answer.cellId)).size).toBe(answers.length);
  for (const strand of result.strands) expect(strand.asked.length).toBeLessThanOrEqual(PER_STRAND_CAP);
  return result;
}

const persona = (name: Learner['name']) => learners.find((learner) => learner.name === name)!;

describe('seeded rule-based placement simulations', () => {
  it.each(CASES)('terminates without repeated cells: $levels levels, $strands strands, $seed', ({ levels, strands, seed }) => {
    for (let guess = 0; guess < levels; guess++) {
      const setup = outline(levels, strands, guess);
      for (const learner of learners) {
        const result = simulate(setup, learner, seed);
        if (learner.name === 'beginner') expect(result.startLevelKey).toBe(setup.levels[0]);
        // The actual guarantee: every elevated bound has at least one shown cell,
        // not necessarily two. A single lucky guess can therefore fool this walk.
        for (const strand of result.strands) {
          if (strand.levelKey !== setup.levels[0]) expect(strand.asked.some((answer) => answer.outcome === 'shown')).toBe(true);
        }
        if (learner.name === 'guesser') expect(result.strands.flatMap((s) => s.asked).some((a) => a.outcome === 'idk')).toBe(false);
      }
    }
  });

  const expertCases = CASES.flatMap((shape) => Array.from({ length: shape.levels }, (_, guess) => ({ ...shape, guess })));
  const ceiling = ({ levels, strands, seed, guess }: typeof expertCases[number]) => {
    const setup = outline(levels, strands, guess);
    const result = simulate(setup, persona('expert'), seed);
    expect(result.startLevelKey).toBe(setup.levels.at(-1));
    expect(result.strands.map((strand) => strand.status)).toEqual(setup.strands.map(() => 'ceiling'));
    expect(result.provisional).toBe(false);
  };
  // Whatever the checklist guessed: the walk goes one level, then two, then straight to the top
  // (this simulation first showed that a one-level-at-a-time walk ran out of questions on long outlines).
  it.each(expertCases)('expert reaches the ceiling: $levels x $strands, $seed, guess $guess', ceiling);

  const unevenCases = expertCases;
  const weakest = ({ levels, strands, seed, guess }: typeof unevenCases[number]) => {
    const setup = outline(levels, strands, guess);
    const result = simulate(setup, persona('uneven'), seed);
    const weakestLevel = Math.min(...result.strands.map((strand) => setup.levels.indexOf(strand.levelKey!)));
    expect(setup.levels.indexOf(result.startLevelKey)).toBeLessThanOrEqual(weakestLevel);
  };
  it.each(unevenCases)('uneven starts no higher than its weakest strand: $levels x $strands, $seed, guess $guess', weakest);

  // One question is asked per cell, so one lucky answer can lift a strand by a level. That is the
  // walk's known limit; what it does guarantee is that luck never lifts it further than that.
  it('a guesser is never placed more than one level above the highest level it actually showed', () => {
    for (const { levels, strands, seed } of CASES) {
      for (let guess = 0; guess < levels; guess++) {
        const setup = outline(levels, strands, guess);
        const result = simulate(setup, persona('guesser'), seed);
        for (const strand of result.strands) {
          const shown = strand.asked.filter((answer) => answer.outcome === 'shown').map((answer) => setup.levels.findIndex((key) => answer.cellId.startsWith(`${key}:`)));
          expect(setup.levels.indexOf(strand.levelKey!)).toBeLessThanOrEqual(Math.max(-1, ...shown) + 1);
        }
        expect(setup.levels.indexOf(result.startLevelKey)).toBeLessThanOrEqual(Math.max(...result.strands.map((strand) => setup.levels.indexOf(strand.levelKey!))));
      }
    }
  });
});
