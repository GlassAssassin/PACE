import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  isLook, proposedSessionMinutes, readSessionShape, SESSION_RULES, sessionShapeLine, sittingsFrom,
  type SessionShapeReadout, type TimedAnswer,
} from './sessionShape';

const MINUTE = 60_000;
const DAY = 86_400_000;
const answer = (minute: number, outcome: TimedAnswer['outcome'] = 1): TimedAnswer => ({ at: minute * MINUTE, outcome });
function histories(count: number, outcome: (minute: number, sitting: number) => TimedAnswer['outcome']): TimedAnswer[] {
  return Array.from({ length: count }, (_, sitting) => Array.from({ length: 41 }, (_, minute) => ({
    at: sitting * DAY + minute * MINUTE, outcome: outcome(minute, sitting),
  }))).flat();
}
const fast = { shuffles: 999 };
const fade: SessionShapeReadout = {
  status: 'fade', sittings: 20, typicalMinutes: 40, fadeAfterMinutes: 20,
  before: 1, after: 0, comparedSittings: 20, pValue: 0.001,
};

describe('sittingsFrom', () => {
  it('keeps an exact gap together and splits one millisecond beyond it', () => {
    const input = [answer(0), answer(10), { at: 20 * MINUTE + 1, outcome: 0.5 as const }];
    expect(sittingsFrom(input, { minAnswers: 1, gapMinutes: 10 })).toEqual([
      { startedAt: 0, minutes: 10, answers: [{ minute: 0, outcome: 1 }, { minute: 10, outcome: 1 }] },
      { startedAt: 20 * MINUTE + 1, minutes: 0, answers: [{ minute: 0, outcome: 0.5 }] },
    ]);
    const epoch = 1_800_000_000_001;
    expect(sittingsFrom(input.map((row) => ({ ...row, at: row.at + epoch })), { minAnswers: 1, gapMinutes: 10 }))
      .toEqual(sittingsFrom(input, { minAnswers: 1, gapMinutes: 10 }).map((row) => ({ ...row, startedAt: row.startedAt + epoch })));
  });

  it('sorts without changing the input and drops short sittings', () => {
    const input = [answer(101), answer(3), answer(100), answer(1), answer(50)];
    const original = structuredClone(input);
    expect(sittingsFrom(input, { minAnswers: 2 })).toEqual([
      { startedAt: MINUTE, minutes: 2, answers: [{ minute: 0, outcome: 1 }, { minute: 2, outcome: 1 }] },
      { startedAt: 100 * MINUTE, minutes: 1, answers: [{ minute: 0, outcome: 1 }, { minute: 1, outcome: 1 }] },
    ]);
    expect(input).toEqual(original);
  });

  it('accepts empty input and rejects invalid answers even in dropped sittings', () => {
    expect(sittingsFrom([])).toEqual([]);
    for (const at of [NaN, Infinity, -Infinity]) expect(() => sittingsFrom([{ at, outcome: 1 }])).toThrow(RangeError);
    for (const outcome of [-1, 0.25, 2, NaN, Infinity]) {
      expect(() => readSessionShape([{ at: 0, outcome } as TimedAnswer], 'bad')).toThrow(RangeError);
    }
  });

  it('preserves exactly the counted answers, with ordered nonnegative minutes', () => {
    fc.assert(fc.property(
      fc.array(fc.record({ at: fc.integer({ min: -1_000_000, max: 10_000_000 }), outcome: fc.constantFrom<0 | 0.5 | 1>(0, 0.5, 1) }), { maxLength: 100 }),
      fc.integer({ min: 1, max: 8 }),
      (input, minAnswers) => {
        const sorted = [...input].sort((a, b) => a.at - b.at);
        const groups: TimedAnswer[][] = [];
        for (const row of sorted) {
          const group = groups.at(-1);
          if (!group || row.at - group.at(-1)!.at > SESSION_RULES.gapMinutes * MINUTE) groups.push([row]);
          else group.push(row);
        }
        const counted = groups.filter((group) => group.length >= minAnswers);
        const actual = sittingsFrom(input, { minAnswers });
        expect(actual).toHaveLength(counted.length);
        actual.forEach((sitting, i) => {
          const group = counted[i]!;
          expect(sitting.startedAt).toBe(group[0]!.at);
          expect(sitting.answers).toHaveLength(group.length);
          sitting.answers.forEach((row, j) => {
            expect(row.minute).toBeGreaterThanOrEqual(0);
            expect(row.minute).toBeGreaterThanOrEqual(sitting.answers[j - 1]?.minute ?? 0);
            expect(row.minute).toBeCloseTo((group[j]!.at - sitting.startedAt) / MINUTE, 10);
            expect(row.outcome).toBe(group[j]!.outcome);
          });
          expect(sitting.minutes).toBe(sitting.answers.at(-1)!.minute);
        });
      },
    ), { seed: 20261115, numRuns: 150 });
  });
});

describe('session shape readouts', () => {
  it('reports the collection deficit and rounded median, including even lengths', () => {
    expect(readSessionShape([], 'median')).toEqual({ status: 'collecting', sittings: 0, needed: 10, typicalMinutes: null });
    const input = [0, 1, 2, 3].flatMap((day) => [
      { at: day * DAY, outcome: 1 as const }, { at: day * DAY + [2, 8, 3, 4][day]! * MINUTE, outcome: 0.5 as const },
    ]);
    expect(readSessionShape(input, 'median', { minAnswers: 2 })).toEqual({ status: 'collecting', sittings: 4, needed: 6, typicalMinutes: 4 });
    expect(readSessionShape(input.slice(0, 6), 'odd', { minAnswers: 2 }).typicalMinutes).toBe(3);
  });

  it('finds a clear fade at the right cut, with equal weight per sitting', () => {
    const readout = readSessionShape(histories(20, (m) => m < 20 ? 1 : 0), 'clear', { ...fast, cuts: [20] });
    expect(readout).toMatchObject({ ...fade, pValue: expect.any(Number) });
    if (readout.status === 'fade') expect(readout.pValue).toBeLessThanOrEqual(0.0125);
  });

  it('chooses, of several passing cuts, the one where answers fall the most, regardless of rule order', () => {
    // Right up to minute 20 and wrong after: cuts at 10 and 30 pass too, but the fall is greatest at 20.
    expect(readSessionShape(histories(20, (m) => m < 20 ? 1 : 0), 'largest', { ...fast, cuts: [30, 20, 10, 20] }))
      .toMatchObject({ status: 'fade', fadeAfterMinutes: 20, before: 1, after: 0 });
    expect(readSessionShape(histories(20, (m) => m < 20 ? 1 : 0), 'largest', { ...fast, cuts: [10, 30] }))
      .toMatchObject({ status: 'fade', fadeAfterMinutes: 10 });
  });

  it('counts answers exactly at the cut on the later side', () => {
    const input = histories(20, (m) => m < 20 ? 1 : 0).filter((a) => a.at % DAY <= 20 * MINUTE);
    expect(readSessionShape(input, 'boundary', { ...fast, cuts: [20], minAnswersPerSide: 1 }))
      .toMatchObject({ status: 'fade', before: 1, after: 0 });
    expect(readSessionShape(input, 'boundary', { ...fast, cuts: [20], minAnswersPerSide: 2 }).status).toBe('no_fade');
  });

  it('does not see a fade in flat answers or different day baselines', () => {
    expect(readSessionShape(histories(20, () => 0.5), 'flat', fast).status).toBe('no_fade');
    expect(readSessionShape(histories(20, (_, s) => s % 2 ? 0 : 1), 'days', fast).status).toBe('no_fade');
  });

  it('does not let longer, denser sittings outweigh the other sittings', () => {
    const input = histories(20, (m, s) => s % 2 ? (m < 20 ? 0 : 1) : (m < 20 ? 1 : 0))
      .filter((row) => Math.floor(row.at / DAY) % 2 === 0 || row.at % DAY % (5 * MINUTE) === 0);
    expect(readSessionShape(input, 'equal-sittings', { ...fast, cuts: [20] }).status).toBe('no_fade');
  });

  it('needs enough comparable sittings, even for a large fall', () => {
    const input = histories(10, (m) => m < 20 ? 1 : 0).filter((a) => Math.floor(a.at / DAY) < 5 || a.at % DAY < 10 * MINUTE);
    expect(readSessionShape(input, 'too-few', { ...fast, cuts: [20], minSittingsPerCut: 6 }).status).toBe('no_fade');
  });

  it('never acts on a fall smaller than minDrop, even with many sittings', () => {
    const input = histories(80, (m) => m === 20 ? 0.5 : 1);
    expect(readSessionShape(input, 'small', { ...fast, cuts: [20], minDrop: 0.03 }).status).toBe('no_fade');
  });

  it('is deterministic and respects stricter spending on later looks', () => {
    const input = histories(40, (m, s) => m < 20 ? (s % 3 ? 1 : 0.5) : (s % 4 ? 0.5 : 0));
    const first = readSessionShape(input, 'repeat', fast);
    expect(readSessionShape(input, 'repeat', fast)).toEqual(first);
    expect(first.status).toBe('fade');
    if (first.status === 'fade') expect(first.pValue).toBeLessThanOrEqual(0.00625);
  });

  it('validates rules rather than looping or dividing by zero', () => {
    for (const rules of [{ minAnswers: 0 }, { minSittings: 1.5 }, { shuffles: 0 }, { gapMinutes: Infinity }, { alpha: 1 }, { minDrop: -0.1 }, { cuts: [NaN] }]) {
      expect(() => readSessionShape([], 'rules', rules)).toThrow(RangeError);
    }
  });
});

describe('looks, proposals and wording', () => {
  it.each([[9, false], [10, true], [11, false], [19, false], [20, true], [40, true], [41, false], [80, true], [0, false], [NaN, false]])('isLook(%s) is %s', (n, expected) => {
    expect(isLook(n)).toBe(expected);
  });

  it('supports a configurable collection floor', () => {
    expect(isLook(6, { minSittings: 3 })).toBe(true);
    expect(isLook(10, { minSittings: 3 })).toBe(false);
  });

  it('only proposes shorter whole sessions of at least five minutes', () => {
    expect(proposedSessionMinutes(fade, 30)).toBe(20);
    expect(proposedSessionMinutes(fade, 20)).toBeNull();
    expect(proposedSessionMinutes(fade, 10)).toBeNull();
    expect(proposedSessionMinutes({ ...fade, fadeAfterMinutes: 4 }, 30)).toBeNull();
    expect(proposedSessionMinutes({ ...fade, fadeAfterMinutes: 4.9 }, 30)).toBeNull();
    expect(proposedSessionMinutes({ ...fade, fadeAfterMinutes: 5 }, 30)).toBe(5);
    expect(proposedSessionMinutes({ ...fade, fadeAfterMinutes: 19.6 }, 20)).toBeNull();
    expect(proposedSessionMinutes(fade, NaN)).toBeNull();
    expect(proposedSessionMinutes({ status: 'no_fade', sittings: 10, typicalMinutes: 40 }, 50)).toBeNull();
    expect(proposedSessionMinutes(readSessionShape([], 'proposal'), 50)).toBeNull();
    fc.assert(fc.property(fc.integer({ min: 0, max: 180 }), fc.integer({ min: 0, max: 180 }), (cut, current) => {
      const proposed = proposedSessionMinutes({ ...fade, fadeAfterMinutes: cut }, current);
      if (proposed !== null) {
        expect(Number.isInteger(proposed)).toBe(true);
        expect(proposed).toBeGreaterThanOrEqual(5);
        expect(proposed).toBeLessThan(current);
      }
    }), { seed: 20261115 });
  });

  it('uses calm wording with neither scores nor population comparisons', () => {
    expect(sessionShapeLine({ status: 'collecting', sittings: 9, needed: 1, typicalMinutes: 20 })).toContain('1 more study session the app');
    expect(sessionShapeLine({ status: 'collecting', sittings: 4, needed: 6, typicalMinutes: 20 })).toContain('6 more study sessions');
    expect(sessionShapeLine({ status: 'no_fade', sittings: 10, typicalMinutes: 20 })).toContain('length stays as it is');
    expect(sessionShapeLine(fade)).toContain('after about 20 minutes');
    expect(sessionShapeLine(fade)).not.toMatch(/%|p-value|pValue|other learners|score/i);
  });
});
