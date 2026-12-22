// What an answer nothing could be measured from means to the walk (spec/09 §9.4, spec/10 §10.9).
// A cell asked by sound or on a picture can end four ways: measured (right or not), answered through
// its typed stand-in, skipped, or not measurable. The rule tested here: only a measured answer is
// evidence. An `unmeasured` one is passed over, so a missing sensor can never lower a starting level.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { cellId, nextCell, walkResult, type CellOutcome, type WalkAnswer, type WalkSetup } from './walk';

function setup(overrides: Partial<WalkSetup> = {}): WalkSetup {
  const levels = overrides.levels ?? ['l0', 'l1', 'l2', 'l3', 'l4'];
  const strands = overrides.strands ?? ['speaking', 'grammar', 'listening'];
  return { levels, strands, guess: 2, available: levels.flatMap((level) => strands.map((strand) => cellId(level, strand))), ...overrides };
}

/** Walks to the end. Before a cell's counted answer, `before` may add answers that count for nothing. */
function drive(walk: WalkSetup, answer: (level: number, strand: string) => CellOutcome, before: (level: number, strand: string) => CellOutcome[] = () => []): WalkAnswer[] {
  const answers: WalkAnswer[] = [];
  for (let i = 0; i < 200; i++) {
    const next = nextCell(walk, answers);
    if (!next) return answers;
    const level = walk.levels.indexOf(next.levelKey);
    for (const outcome of before(level, next.strand)) answers.push({ cellId: next.cellId, outcome });
    // The same cell is still the one to ask: an unmeasured answer did not close it.
    expect(nextCell(walk, answers)).toEqual(next);
    answers.push({ cellId: next.cellId, outcome: answer(level, next.strand) });
  }
  throw new Error('The walk did not end');
}

const at = (level: number, strand: string, outcome: CellOutcome): WalkAnswer => ({ cellId: cellId(`l${level}`, strand), outcome });
const knowsBelow = (boundary: number) => (level: number): CellOutcome => (level < boundary ? 'shown' : 'not_shown');

describe('a cell asked by sound or on a picture', () => {
  it('counts a measured answer like any other: right is shown, wrong is not', () => {
    // The walk is not told the form. A sung answer that was measured is simply shown or not shown.
    const walk = setup();
    const typed = walkResult(walk, drive(walk, knowsBelow(2)));
    expect(typed).toMatchObject({ startLevelKey: 'l2', provisional: false });
    expect(typed.strands.map((s) => s.status)).toEqual(['placed', 'placed', 'placed']);
  });

  it('passes over an answer that could not be measured: the cell stays open and nothing is used up', () => {
    const walk = setup();
    const first = nextCell(walk, [])!;
    const after = [{ cellId: first.cellId, outcome: 'unmeasured' as const }];
    expect(nextCell(walk, after)).toEqual(first);
    const result = walkResult(walk, after);
    expect(result.asked).toBe(0);
    expect(result.finished).toBe(false);
    expect(result.strands.every((s) => s.status === 'not_tested' && s.levelKey === null && s.asked.length === 0)).toBe(true);
  });

  it('places a learner the same whether they answered by sound or through the typed stand-in', () => {
    const walk = setup();
    const bySound = drive(walk, knowsBelow(3));
    // Every speaking question could not be measured first (no microphone), then its typed stand-in was answered.
    const byStandIn = drive(walk, knowsBelow(3), (_level, strand) => (strand === 'speaking' ? ['unmeasured'] : []));
    expect(byStandIn.length).toBeGreaterThan(bySound.length);
    expect(walkResult(walk, byStandIn)).toEqual(walkResult(walk, bySound));
  });

  it('treats a skipped sound question as no evidence, never as "does not know"', () => {
    const walk = setup({ strands: ['speaking'] });
    // Skipped at the guessed level, and the learner stopped there: nothing is known, so nothing is claimed.
    const skipped = walkResult(walk, [at(2, 'speaking', 'unmeasured')]);
    expect(skipped.strands[0]).toMatchObject({ status: 'not_tested', levelKey: null });
    // With nothing tested the start is the checklist's guess, exactly as if the question had never been asked.
    expect(skipped.startLevelKey).toBe(walkResult(walk, []).startLevelKey);
    // "I don't know" to the same question is an answer, and does move the walk down.
    const idk = walkResult(walk, [at(2, 'speaking', 'idk')]);
    expect(idk.strands[0]!.asked).toHaveLength(1);
    expect(nextCell(walk, [at(2, 'speaking', 'idk')])!.levelKey).toBe('l1');
  });

  it('keeps what was shown before an answer that could not be measured, and goes on asking', () => {
    const walk = setup({ strands: ['speaking'] });
    const answers = [at(2, 'speaking', 'shown'), at(3, 'speaking', 'unmeasured')];
    expect(nextCell(walk, answers)).toEqual({ cellId: cellId('l3', 'speaking'), levelKey: 'l3', strand: 'speaking' });
    expect(walkResult(walk, answers).strands[0]).toMatchObject({ status: 'not_enough_evidence', levelKey: 'l3', provisional: true });
    // A typed answer the grader could not grade is different: it ends the strand, as it always has.
    expect(nextCell(walk, [at(2, 'speaking', 'shown'), at(3, 'speaking', 'ungradable')])).toBeNull();
  });

  it('does not let unmeasured answers eat into the per-strand or the overall cap', () => {
    const walk = setup({ strands: ['speaking'], guess: 0, perStrandCap: 4, overallCap: 4 });
    const plain = drive(walk, () => 'shown');
    const noisy = drive(walk, () => 'shown', () => ['unmeasured', 'unmeasured', 'unmeasured']);
    expect(walkResult(walk, noisy)).toEqual(walkResult(walk, plain));
    expect(walkResult(walk, noisy).asked).toBe(4);
  });

  it('never changes a result, wherever unmeasured answers fall among the others', () => {
    const outcome = fc.constantFrom<CellOutcome>('shown', 'not_shown', 'idk', 'ungradable');
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4 }), fc.array(outcome, { minLength: 15, maxLength: 15 }), fc.array(fc.boolean(), { minLength: 15, maxLength: 15 }), (guess, outcomes, missing) => {
        const walk = setup({ guess });
        const index = (level: number, strand: string) => level * 3 + walk.strands.indexOf(strand);
        const clean = drive(walk, (level, strand) => outcomes[index(level, strand)]!);
        const withGaps = drive(walk, (level, strand) => outcomes[index(level, strand)]!, (level, strand) => (missing[index(level, strand)] ? ['unmeasured'] : []));
        expect(walkResult(walk, withGaps)).toEqual(walkResult(walk, clean));
        // And adding a stray unmeasured answer for every cell at the end changes nothing either.
        const trailing = [...clean, ...walk.available.map((id) => ({ cellId: id, outcome: 'unmeasured' as const }))];
        expect(walkResult(walk, trailing)).toEqual(walkResult(walk, clean));
        expect(nextCell(walk, trailing)).toEqual(nextCell(walk, clean));
      }),
      { numRuns: 200, seed: 20261116 },
    );
  });
});
