import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  calibrationDirection, cellId, nextCell, OVERALL_CAP, PER_STRAND_CAP, startingGuess, walkResult,
  type CanDoRating, type CellOutcome, type WalkAnswer, type WalkSetup,
} from './walk';

function setup(overrides: Partial<WalkSetup> = {}): WalkSetup {
  const levels = overrides.levels ?? ['l0', 'l1', 'l2', 'l3', 'l4'];
  const strands = overrides.strands ?? ['grammar', 'vocabulary', 'listening'];
  return {
    levels,
    strands,
    guess: 2,
    available: levels.flatMap((level) => strands.map((strand) => cellId(level, strand))),
    ...overrides,
  };
}

function drive(walk: WalkSetup, answer: (level: number, strand: string) => CellOutcome): WalkAnswer[] {
  const answers: WalkAnswer[] = [];
  const limit = walk.levels.length * walk.strands.length;
  for (let i = 0; i <= limit; i++) {
    const next = nextCell(walk, answers);
    if (!next) return answers;
    if (i === limit) throw new Error('Walk did not end after all cells could have been asked');
    answers.push({ cellId: next.cellId, outcome: answer(walk.levels.indexOf(next.levelKey), next.strand) });
  }
  throw new Error('Unreachable');
}

const answerAt = (level: number, strand: string, outcome: CellOutcome): WalkAnswer => ({ cellId: cellId(`l${level}`, strand), outcome });
const knowsBelowTwo = (level: number): CellOutcome => level < 2 ? 'shown' : 'not_shown';

describe('startingGuess', () => {
  const levels = [{ key: 'first', statements: 2 }, { key: 'second', statements: 2 }, { key: 'third', statements: 1 }];

  it('starts at zero when nothing is rated, and moves past a claimed first level', () => {
    expect(startingGuess(levels, {})).toBe(0);
    expect(startingGuess(levels, { 'first#0': 'yes', 'first#1': 'yes' })).toBe(1);
  });

  it('includes an exact score of 0.75 and excludes 0.74', () => {
    expect(startingGuess(levels, { 'first#0': 'yes', 'first#1': 'sometimes' })).toBe(1);
    const ratings: Record<string, CanDoRating> = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`first#${i}`, i < 74 ? 'yes' : 'not_yet']));
    expect(startingGuess([{ key: 'first', statements: 100 }, levels[1]!], ratings)).toBe(0);
  });

  it('uses the last index when every level is claimed', () => {
    const ratings: Record<string, CanDoRating> = Object.fromEntries(levels.flatMap((level) =>
      Array.from({ length: level.statements }, (_, i) => [`${level.key}#${i}`, 'yes'])));
    expect(startingGuess(levels, ratings)).toBe(2);
  });

  it('does not claim an empty level or skip an unclaimed lower level', () => {
    expect(startingGuess([{ key: 'empty', statements: 0 }, ...levels], {})).toBe(0);
    expect(startingGuess(levels, { 'second#0': 'yes', 'second#1': 'yes', 'third#0': 'yes' })).toBe(0);
  });

  it('counts missing ratings as not yet and ignores unrelated ratings', () => {
    expect(startingGuess(levels, { 'first#0': 'yes', 'other#0': 'yes', 'first#99': 'yes' })).toBe(0);
    expect(startingGuess([{ key: 'first', statements: 4 }, levels[1]!], {
      'first#0': 'yes', 'first#1': 'yes', 'first#2': 'yes',
    })).toBe(1);
  });
});

describe('placement walk', () => {
  it('uses the public constants and exact cell encoding', () => {
    expect(PER_STRAND_CAP).toBe(4);
    expect(OVERALL_CAP).toBe(20);
    expect(cellId('level:one', 'grammar:verbs')).toBe('level:one:grammar:verbs');
  });

  // From below it goes one level, then two, overshoots and asks the level in between.
  it.each([[2, 2], [0, 4], [4, 4]])('brackets level 2 from guess %i in %i questions per strand', (guess, count) => {
    const walk = setup({ guess });
    const answers = drive(walk, knowsBelowTwo);
    const result = walkResult(walk, answers);
    expect(result).toMatchObject({ startLevelKey: 'l2', provisional: false, asked: count * 3, finished: true });
    expect(result.strands.map((strand) => [strand.status, strand.levelKey, strand.provisional, strand.asked.length]))
      .toEqual(walk.strands.map(() => ['placed', 'l2', false, count]));
  });

  it('reaches the floor when nothing is known', () => {
    const walk = setup();
    const result = walkResult(walk, drive(walk, () => 'not_shown'));
    expect(result).toMatchObject({ startLevelKey: 'l0', provisional: false, finished: true });
    expect(result.strands.map((strand) => [strand.status, strand.levelKey, strand.asked.length]))
      .toEqual(walk.strands.map(() => ['floor', 'l0', 3]));
  });

  it('reaches the ceiling when everything is known and the cap allows it', () => {
    const walk = setup({ guess: 0, perStrandCap: 5 });
    const result = walkResult(walk, drive(walk, () => 'shown'));
    expect(result).toMatchObject({ startLevelKey: 'l4', provisional: false, asked: 12, finished: true });
    expect(result.strands.map((strand) => [strand.status, strand.levelKey, strand.provisional]))
      .toEqual(walk.strands.map(() => ['ceiling', 'l4', false]));
  });

  it('stops at the per-strand cap going up, with the next level as a lower bound', () => {
    const walk = setup({ levels: ['l0', 'l1', 'l2', 'l3', 'l4', 'l5'], guess: 0, perStrandCap: 2 });
    const result = walkResult(walk, drive(walk, () => 'shown'));
    expect(result).toMatchObject({ startLevelKey: 'l2', provisional: true, asked: 6, finished: true });
    expect(result.strands.map((strand) => [strand.status, strand.levelKey, strand.asked.length]))
      .toEqual(walk.strands.map(() => ['not_enough_evidence', 'l2', 2]));
  });

  it('stops at the per-strand cap going down; nothing was shown, so the lower bound is the first level', () => {
    const walk = setup({ levels: ['l0', 'l1', 'l2', 'l3', 'l4', 'l5'], guess: 5, perStrandCap: 2 });
    const result = walkResult(walk, drive(walk, () => 'not_shown'));
    expect(result).toMatchObject({ startLevelKey: 'l0', provisional: true, finished: true });
    expect(result.strands.map((strand) => [strand.status, strand.levelKey, strand.asked.length]))
      .toEqual(walk.strands.map(() => ['not_enough_evidence', 'l0', 2]));
  });

  it('goes one level, then two, then straight to the end, so the top and the bottom are reached inside the cap', () => {
    const levels = ['l0', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8'];
    const knowsAll = setup({ levels, guess: 0 });
    const up = walkResult(knowsAll, drive(knowsAll, () => 'shown'));
    expect(up).toMatchObject({ startLevelKey: 'l8', provisional: false, finished: true });
    expect(up.strands.map((strand) => [strand.status, strand.asked.map((a) => a.cellId.split(':')[0])]))
      .toEqual(knowsAll.strands.map(() => ['ceiling', ['l0', 'l1', 'l3', 'l8']]));
    const knowsNone = setup({ levels, guess: 8 });
    const down = walkResult(knowsNone, drive(knowsNone, () => 'idk'));
    expect(down).toMatchObject({ startLevelKey: 'l0', provisional: false, finished: true });
    expect(down.strands.map((strand) => [strand.status, strand.asked.map((a) => a.cellId.split(':')[0])]))
      .toEqual(knowsNone.strands.map(() => ['floor', ['l8', 'l7', 'l5', 'l0']]));
    // A jump that overshoots is narrowed from both sides, and never claims a level that was not bracketed.
    const knowsFour = setup({ levels, guess: 0, perStrandCap: 6 });
    const mid = walkResult(knowsFour, drive(knowsFour, (level) => (level < 4 ? 'shown' : 'not_shown')));
    expect(mid).toMatchObject({ startLevelKey: 'l4', provisional: false });
    expect(mid.strands[0]!.asked.map((a) => a.cellId.split(':')[0])).toEqual(['l0', 'l1', 'l3', 'l8', 'l5', 'l4']);
  });

  it('a single miss at the guess, then a stop, does not vouch for the levels below it', () => {
    const walk = setup({ strands: ['grammar'] });
    const result = walkResult(walk, [answerAt(2, 'grammar', 'idk')]);
    expect(result.strands[0]).toMatchObject({ status: 'not_enough_evidence', levelKey: 'l0', provisional: true });
    expect(result).toMatchObject({ startLevelKey: 'l0', provisional: true, finished: false });
  });

  it('leaves strands untested when the overall cap runs out and excludes them from the minimum', () => {
    const walk = setup({ overallCap: 2 });
    const result = walkResult(walk, drive(walk, () => 'shown'));
    expect(result).toMatchObject({ startLevelKey: 'l3', provisional: true, asked: 2, finished: true });
    expect(result.strands[2]).toEqual({ strand: 'listening', status: 'not_tested', levelKey: null, provisional: true, asked: [] });
  });

  it('defaults to an overall cap of twenty', () => {
    const walk = setup({ strands: Array.from({ length: 7 }, (_, i) => `s${i}`), guess: 0 });
    const result = walkResult(walk, drive(walk, () => 'shown'));
    expect(result.asked).toBe(20);
    expect(result.finished).toBe(true);
    expect(result.strands.map((strand) => strand.asked.length)).toEqual([3, 3, 3, 3, 3, 3, 2]);
  });

  it('stops when the next question is missing and leaves a missing first question untested', () => {
    const walk = setup({ available: ['l2:grammar'] });
    const answers = drive(walk, () => 'shown');
    expect(answers).toEqual([answerAt(2, 'grammar', 'shown')]);
    expect(walkResult(walk, answers)).toMatchObject({
      startLevelKey: 'l3', provisional: true, finished: true,
      strands: [
        { status: 'not_enough_evidence', levelKey: 'l3' },
        { status: 'not_tested', levelKey: null },
        { status: 'not_tested', levelKey: null },
      ],
    });
  });

  it('moves down for idk exactly as for not_shown, including bracketing and the floor', () => {
    const walk = setup({ guess: 4 });
    const ordinary = drive(walk, knowsBelowTwo);
    const idk = drive(walk, (level) => level < 2 ? 'shown' : 'idk');
    expect(idk.map((answer) => answer.cellId)).toEqual(ordinary.map((answer) => answer.cellId));
    expect(walkResult(walk, idk).strands.map((strand) => [strand.status, strand.levelKey]))
      .toEqual(walk.strands.map(() => ['placed', 'l2']));
    const floorWalk = setup();
    expect(walkResult(floorWalk, drive(floorWalk, () => 'idk')).strands.every((strand) => strand.status === 'floor')).toBe(true);
  });

  it('brackets a guessed right answer followed by a wrong answer one level up', () => {
    const walk = setup();
    const result = walkResult(walk, drive(walk, (level) => level === walk.guess ? 'shown' : 'not_shown'));
    expect(result.strands.map((strand) => [strand.status, strand.levelKey, strand.asked.length]))
      .toEqual(walk.strands.map(() => ['placed', 'l3', 2]));
  });

  it('stops at ungradable; with no gradable evidence the lower bound is the first level', () => {
    const walk = setup();
    const result = walkResult(walk, drive(walk, () => 'ungradable'));
    expect(result).toMatchObject({ startLevelKey: 'l0', provisional: true, asked: 3, finished: true });
    expect(result.strands.map((strand) => [strand.status, strand.levelKey, strand.asked.length]))
      .toEqual(walk.strands.map(() => ['not_enough_evidence', 'l0', 1]));
  });

  it.each(['shown', 'not_shown', 'idk'] as const)('keeps the last %s lower bound when the following question is ungradable', (outcome) => {
    const walk = setup({ strands: ['grammar'] });
    const answers = drive(walk, (level) => level === 2 ? outcome : 'ungradable');
    expect(walkResult(walk, answers).strands[0]).toMatchObject({
      // Only a shown level raises the lower bound; a miss says nothing about the levels beneath it.
      status: 'not_enough_evidence', levelKey: outcome === 'shown' ? 'l3' : 'l0', provisional: true,
    });
    expect(answers).toHaveLength(2);
  });

  it('asks strands in rounds, with course order breaking ties', () => {
    const walk = setup();
    const answers: WalkAnswer[] = [];
    for (const expected of ['l2:grammar', 'l2:vocabulary', 'l2:listening', 'l3:grammar', 'l3:vocabulary', 'l3:listening']) {
      const next = nextCell(walk, answers);
      expect(next?.cellId).toBe(expected);
      answers.push({ cellId: next!.cellId, outcome: 'shown' });
    }
    expect(nextCell(walk, answers)).toEqual({ cellId: 'l4:grammar', levelKey: 'l4', strand: 'grammar' });
  });

  it('skips stopped strands while balancing the remaining ones', () => {
    const walk = setup();
    const answers = [answerAt(2, 'grammar', 'ungradable'), answerAt(2, 'vocabulary', 'shown')];
    expect(nextCell(walk, answers)?.cellId).toBe('l2:listening');
    answers.push(answerAt(2, 'listening', 'shown'));
    expect(nextCell(walk, answers)?.cellId).toBe('l3:vocabulary');
  });

  it('starts at the lowest settled level; an unsettled strand below it makes the result provisional', () => {
    const walk = setup();
    const result = walkResult(walk, drive(walk, (level, strand) => {
      if (strand !== 'grammar') return 'ungradable';
      return level < 1 ? 'shown' : 'not_shown';
    }));
    expect(result).toMatchObject({ startLevelKey: 'l1', provisional: true, finished: true });
    expect(result.strands.map((strand) => [strand.levelKey, strand.provisional])).toEqual([
      ['l1', false], ['l0', true], ['l0', true],
    ]);
  });

  it('is provisional when any strand tied at the minimum is provisional', () => {
    const walk = setup();
    const result = walkResult(walk, drive(walk, (level, strand) => strand === 'grammar' ? knowsBelowTwo(level) : 'ungradable'));
    expect(result).toMatchObject({ startLevelKey: 'l2', provisional: true });
    expect(result.strands[0]).toMatchObject({ status: 'placed', provisional: false });
  });

  it('an unsettled strand never pulls the start below a settled one, but marks it provisional', () => {
    const walk = setup({ strands: ['grammar', 'vocabulary'] });
    const result = walkResult(walk, drive(walk, (_level, strand) => strand === 'grammar' ? 'ungradable' : 'shown'));
    expect(result).toMatchObject({ startLevelKey: 'l4', provisional: true });
    expect(result.strands[1]).toMatchObject({ status: 'ceiling', levelKey: 'l4' });
  });

  it('never starts above a level that was missed, even when that strand ran out of questions', () => {
    const walk = setup({ levels: ['l0', 'l1', 'l2', 'l3', 'l4', 'l5'], strands: ['grammar', 'vocabulary'], guess: 5 });
    // Grammar is at the top. Vocabulary misses l5, l4 and l2, shows l0, and has no question left for l1.
    const result = walkResult(walk, drive(walk, (level, strand) => (strand === 'grammar' || level === 0 ? 'shown' : 'not_shown')));
    expect(result.strands.map((strand) => [strand.status, strand.levelKey, strand.asked.length])).toEqual([['ceiling', 'l5', 1], ['not_enough_evidence', 'l1', 4]]);
    expect(result).toMatchObject({ startLevelKey: 'l1', provisional: true, finished: true });
  });

  it('an untested strand makes a start above the first level provisional, and leaves a first-level start firm', () => {
    const walk = setup({ strands: ['grammar', 'vocabulary'], overallCap: 2 });
    // Grammar is bracketed at l2 with the only two questions allowed; vocabulary is never asked.
    const placed = walkResult(walk, [answerAt(2, 'grammar', 'not_shown'), answerAt(1, 'grammar', 'shown')]);
    expect(placed.strands.map((strand) => [strand.status, strand.levelKey])).toEqual([['placed', 'l2'], ['not_tested', null]]);
    expect(placed).toMatchObject({ startLevelKey: 'l2', provisional: true, finished: true });
    const floor = walkResult({ ...walk, guess: 0, overallCap: 1 }, [answerAt(0, 'grammar', 'idk')]);
    expect(floor.strands.map((strand) => strand.status)).toEqual(['floor', 'not_tested']);
    expect(floor).toMatchObject({ startLevelKey: 'l0', provisional: false });
  });

  it('is not provisional when every unsettled strand sits at or above the start', () => {
    const walk = setup({ strands: ['grammar', 'vocabulary'], perStrandCap: 1 });
    // Grammar is at the floor after one question; vocabulary showed the guessed level and was cut off.
    const result = walkResult({ ...walk, guess: 0 }, [answerAt(0, 'grammar', 'idk'), answerAt(0, 'vocabulary', 'shown')]);
    expect(result.strands.map((strand) => [strand.status, strand.levelKey])).toEqual([['floor', 'l0'], ['not_enough_evidence', 'l1']]);
    expect(result).toMatchObject({ startLevelKey: 'l0', provisional: false });
  });

  it('uses the guess with no tested strands or no strands at all', () => {
    for (const walk of [setup({ available: [] }), setup({ strands: [] }), setup({ overallCap: 0 }), setup({ perStrandCap: 0 })]) {
      expect(walkResult(walk, [])).toMatchObject({ startLevelKey: 'l2', provisional: true, asked: 0, finished: true });
      expect(nextCell(walk, [])).toBeNull();
    }
    expect(walkResult(setup(), [])).toMatchObject({ startLevelKey: 'l2', provisional: true, asked: 0, finished: false });
  });

  it('ignores unknown and repeated IDs, preserving the first outcome and answer order', () => {
    const walk = setup({ strands: ['grammar'], overallCap: 2 });
    const answers: WalkAnswer[] = [
      { cellId: 'other:grammar', outcome: 'shown' },
      answerAt(2, 'grammar', 'not_shown'),
      answerAt(2, 'grammar', 'shown'),
      { cellId: 'l2:other', outcome: 'not_shown' },
    ];
    expect(nextCell(walk, answers)?.cellId).toBe('l1:grammar');
    answers.push(answerAt(1, 'grammar', 'shown'));
    const result = walkResult(walk, answers);
    expect(result).toMatchObject({ startLevelKey: 'l2', provisional: false, asked: 2, finished: true });
    expect(result.strands[0]?.asked).toEqual([answerAt(2, 'grammar', 'not_shown'), answerAt(1, 'grammar', 'shown')]);
  });

  it('does not mutate frozen inputs and returns deterministic results', () => {
    const walk = setup();
    const answers = [answerAt(2, 'grammar', 'not_shown')];
    const ratings: Record<string, CanDoRating> = { 'l0#0': 'sometimes' };
    const checklist = [{ key: 'l0', statements: 1 }];
    Object.freeze(walk.levels);
    Object.freeze(walk.strands);
    Object.freeze(walk.available);
    Object.freeze(walk);
    answers.forEach(Object.freeze);
    Object.freeze(answers);
    Object.freeze(ratings);
    checklist.forEach(Object.freeze);
    Object.freeze(checklist);
    expect(nextCell(walk, answers)).toEqual(nextCell(walk, answers));
    expect(walkResult(walk, answers)).toEqual(walkResult(walk, answers));
    expect(startingGuess(checklist, ratings)).toBe(0);
    const result = walkResult(walk, answers);
    expect(calibrationDirection(walk, result)).toBe('insufficient');
    result.strands[0]!.asked[0]!.outcome = 'shown';
    expect(answers[0]?.outcome).toBe('not_shown');
  });

  it.each([[-10, 'l0'], [99, 'l4']])('clamps guess %i to %s', (guess, levelKey) => {
    const walk = setup({ guess });
    expect(nextCell(walk, [])?.levelKey).toBe(levelKey);
    expect(walkResult(walk, []).startLevelKey).toBe(levelKey);
  });

  it.each(['shown', 'not_shown', 'idk', 'ungradable'] as const)('handles a single-level course with %s', (outcome) => {
    const walk = setup({ levels: ['only'], guess: 8 });
    const result = walkResult(walk, drive(walk, () => outcome));
    expect(result).toMatchObject({ startLevelKey: 'only', asked: 3, finished: true, provisional: outcome === 'ungradable' });
    expect(result.strands.map((strand) => strand.status)).toEqual(walk.strands.map(() =>
      outcome === 'shown' ? 'ceiling' : outcome === 'ungradable' ? 'not_enough_evidence' : 'floor'));
  });

  it('places decisive answers even when they reach both caps', () => {
    const walk = setup({ strands: ['grammar'], perStrandCap: 2, overallCap: 2 });
    expect(walkResult(walk, drive(walk, knowsBelowTwo))).toMatchObject({
      startLevelKey: 'l2', provisional: false, asked: 2, finished: true,
      strands: [{ status: 'placed' }],
    });
  });

  it('matches keys containing colons without parsing the cell ID', () => {
    const walk = setup({ levels: ['first:level', 'second:level'], strands: ['grammar:verbs'], guess: 0 });
    const answers = drive(walk, (level) => level === 0 ? 'shown' : 'idk');
    expect(walkResult(walk, answers)).toMatchObject({ startLevelKey: 'second:level', provisional: false, asked: 2 });
  });
});

describe('calibrationDirection', () => {
  it.each([[4, 'overestimates'], [0, 'underestimates'], [2, 'accurate']] as const)('compares a guess of %i with definite placements', (guess, direction) => {
    const walk = setup({ guess });
    expect(calibrationDirection(walk, walkResult(walk, drive(walk, knowsBelowTwo)))).toBe(direction);
  });

  it('returns insufficient for absent or only provisional evidence', () => {
    const walk = setup();
    expect(calibrationDirection(walk, walkResult(walk, []))).toBe('insufficient');
    expect(calibrationDirection(walk, walkResult(walk, drive(walk, () => 'ungradable')))).toBe('insufficient');
  });

  it.each([[1, 2, 'overestimates'], [2, 3, 'underestimates'], [1, 3, 'accurate']] as const)(
    'uses the mean and inclusive half-level thresholds for levels %i and %i', (first, second, direction) => {
      const walk = setup({ strands: ['grammar', 'vocabulary', 'listening'] });
      const result = walkResult(walk, drive(walk, (level, strand) => {
        if (strand === 'listening') return 'ungradable';
        return level < (strand === 'grammar' ? first : second) ? 'shown' : 'not_shown';
      }));
      expect(calibrationDirection(walk, result)).toBe(direction);
    },
  );

  it('includes floor and ceiling results and uses the clamped guess', () => {
    const walk = setup({ guess: 99 });
    expect(calibrationDirection(walk, walkResult(walk, drive(walk, () => 'shown')))).toBe('accurate');
    const floor = setup({ guess: -99 });
    expect(calibrationDirection(floor, walkResult(floor, drive(floor, () => 'not_shown')))).toBe('accurate');
    const middle = setup();
    expect(calibrationDirection(middle, walkResult(middle, drive(middle, () => 'not_shown')))).toBe('overestimates');
    expect(calibrationDirection(middle, walkResult(middle, drive(middle, () => 'shown')))).toBe('underestimates');
  });
});

describe('walk properties', () => {
  const scenario = fc.record({
    levelCount: fc.integer({ min: 1, max: 12 }),
    strandCount: fc.integer({ min: 0, max: 8 }),
    guess: fc.integer({ min: -5, max: 16 }),
    perStrandCap: fc.option(fc.integer({ min: 0, max: 15 }), { nil: undefined }),
    overallCap: fc.option(fc.integer({ min: 0, max: 40 }), { nil: undefined }),
    available: fc.array(fc.boolean(), { minLength: 96, maxLength: 96 }),
    outcomes: fc.array(fc.constantFrom<CellOutcome>('shown', 'not_shown', 'idk', 'ungradable'), { minLength: 96, maxLength: 96 }),
  });

  it('ends within both caps, asks only available unique cells, and returns valid levels', () => {
    fc.assert(fc.property(scenario, (sample) => {
      const levels = Array.from({ length: sample.levelCount }, (_, i) => `l${i}`);
      const strands = Array.from({ length: sample.strandCount }, (_, i) => `s${i}`);
      const walk = setup({
        levels, strands, guess: sample.guess,
        perStrandCap: sample.perStrandCap, overallCap: sample.overallCap,
        available: levels.flatMap((level, i) => strands.filter((_strand, j) => sample.available[i * 8 + j]).map((strand) => cellId(level, strand))),
      });
      const answers = drive(walk, (level, strand) => sample.outcomes[level * 8 + strands.indexOf(strand)]!);
      const result = walkResult(walk, answers);
      expect(result.finished).toBe(true);
      expect(nextCell(walk, answers)).toBeNull();
      expect(result.asked).toBe(answers.length);
      expect(answers.length).toBeLessThanOrEqual(walk.overallCap ?? OVERALL_CAP);
      expect(new Set(answers.map((answer) => answer.cellId)).size).toBe(answers.length);
      expect(answers.every((answer) => walk.available.includes(answer.cellId))).toBe(true);
      expect(levels).toContain(result.startLevelKey);
      for (const strand of result.strands) {
        expect(strand.asked.length).toBeLessThanOrEqual(walk.perStrandCap ?? PER_STRAND_CAP);
        if (strand.status === 'not_tested') expect(strand.levelKey).toBeNull();
        else expect(levels).toContain(strand.levelKey);
      }
    }), { numRuns: 300, seed: 20261112 });
  });

  it('ignores duplicate and unknown answers throughout generated walks', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 4 }), fc.integer({ min: 0, max: 5 }), (guess, boundary) => {
      const walk = setup({ guess, perStrandCap: 5 });
      const clean = drive(walk, (level) => level < boundary ? 'shown' : 'not_shown');
      const noisy = clean.flatMap((answer): WalkAnswer[] => [
        answer, { ...answer, outcome: 'ungradable' }, { cellId: 'unknown', outcome: 'shown' },
      ]);
      expect(walkResult(walk, noisy)).toEqual(walkResult(walk, clean));
      expect(nextCell(walk, noisy)).toEqual(nextCell(walk, clean));
    }), { numRuns: 100, seed: 42 });
  });
});
