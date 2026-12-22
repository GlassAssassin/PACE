import { describe, expect, it } from 'vitest';
import { buildPart2, buildPart3 } from './plan';
import { matchWord, scorePart2, scorePart3, scoreRecall } from './score';
import type { Part2Responses, Part3Responses } from './score';
import { WORD_BANK } from './wordBank';

const flags = { pauses: 0, tabSwitches: 0, timeouts: 0, accommodations: [] };

describe('word matching', () => {
  it.each([
    ['  APPLE  ', 'apple', true], ['a.p-p!le', 'apple', true], ['appple', 'apple', true],
    ['aple', 'apple', true], ['apxle', 'apple', true], ['appel', 'apple', true],
    ['xapple', 'apple', true], ['applex', 'apple', true], ['applexx', 'apple', false],
    ['axxle', 'apple', false], ['CAKE', 'cake', true], ['caek', 'cake', false],
    ['cakes', 'cake', false], ['coke', 'cake', false], ['', 'apple', false],
  ])('matches %s against %s: %s', (typed, target, expected) => {
    expect(matchWord(typed, target)).toBe(expected);
  });

  it('never accepts a different bank word', () => {
    for (const target of WORD_BANK) for (const typed of WORD_BANK) {
      if (target !== typed) expect(matchWord(typed, target), `${typed} / ${target}`).toBe(false);
    }
  });

  it('counts distinct recalled targets, repeats and intrusions without subtracting', () => {
    expect(scoreRecall(['apple', 'banana', 'cake'], ['APPLE', 'appple', 'banana', 'caek', 'cloud', 'CLOUD']))
      .toEqual({ correct: 2, total: 3, repeats: 2, intrusions: 2, matched: ['apple', 'banana'] });
    expect(scoreRecall(['apple', 'banana'], []).correct).toBe(0);
  });
});

describe('part scoring', () => {
  const p2 = buildPart2('scoring'), p3 = buildPart3('scoring', p2.words);
  it('scores submitted word trials and accessible spans without filling absent trials', () => {
    const responses: Part2Responses = {
      wordTrials: [{ recalled: [p2.words[0]!, p2.words[0]!, 'unlisted'], ms: 1234 }],
      forward: [{ length: 3, index: 0, response: p2.digitsForward[3]![0]!, ms: 500, timedOut: false }],
      backward: [], spatial: 'not_measured', flags,
    };
    const score = scorePart2(p2, responses);
    expect(score.wordTrials).toHaveLength(1);
    expect(score.wordTrials[0]).toMatchObject({ correct: 1, total: 12, repeats: 1, intrusions: 1, ms: 1234 });
    expect(score.forward).toEqual({ span: 3, trials: 1, correct: 1, finished: false });
    expect(score.spatial).toBeNull();
    expect(score.backward.trials).toBe(0);
  });

  it('scores pairs with correctness/confidence, ignores invalid and duplicate IDs, and keeps delayed targets', () => {
    const responses: Part3Responses = {
      pairCycles: [{ answers: [
        { pair: 2, typed: p3.pairs[2]!.word, confidence: 90, ms: 100 },
        { pair: 2, typed: 'wrong', confidence: 25, ms: 200 },
        { pair: 99, typed: 'wrong', confidence: 90, ms: 1 },
        { pair: 0, typed: 'wrong', confidence: null, ms: 300 },
      ] }],
      delayed: { words: [p2.words[0]!, p2.words[0]!], pairs: [{ pair: 1, typed: p3.pairs[1]!.word }], wordDelayMs: 300000, pairDelayMs: 90000 },
      reflection: null, flags,
    };
    const score = scorePart3(p3, responses);
    expect(score.pairCycles[0]).toMatchObject({ correct: 1, total: 2, answers: [
      { pair: 2, correct: true, confidence: 90, ms: 100 }, { pair: 0, correct: false, confidence: null, ms: 300 },
    ] });
    expect(score.delayed).toMatchObject({ words: { correct: 1, repeats: 1 }, pairs: { correct: 1, total: 1 }, wordDelayMs: 300000, pairDelayMs: 90000 });
    expect(scorePart3(p3, { ...responses, delayed: null }).delayed).toBeNull();
    expect(scorePart3(p3, { ...responses, pairCycles: Array.from({ length: 3 }, () => responses.pairCycles[0]!) }).pairCycles).toHaveLength(2);
  });
});
