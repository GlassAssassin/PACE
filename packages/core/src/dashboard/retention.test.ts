import { describe, expect, it } from 'vitest';
import { DAY_MS } from '../scheduling/fsrs';
import { retentionLine, retentionReport, RETENTION_WINDOWS, transferTally, type TaughtIdea } from './retention';

const T0 = Date.parse('2030-01-01T12:00:00.000Z');
const day = (n: number): number => T0 + n * DAY_MS;
const idea = (nodeKey: string, learnedDay: number, reviews: [number, 'recalled' | 'partial' | 'lapsed'][] = [], skillId = 's1'): TaughtIdea => ({
  skillId,
  nodeKey,
  learnedAt: day(learnedDay),
  reviews: reviews.map(([d, grade]) => ({ at: day(d), grade })),
});
const win = (ideas: TaughtIdea[], now: number, days: 7 | 30 | 90) => retentionReport(ideas, day(now)).windows.find((w) => w.days === days)!;

describe('retentionReport', () => {
  it('uses three windows that do not overlap', () => {
    expect(RETENTION_WINDOWS.map((w) => [w.days, w.from, w.to])).toEqual([[7, 4, 14], [30, 21, 45], [90, 60, 120]]);
    for (const [i, w] of RETENTION_WINDOWS.entries()) if (i > 0) expect(w.from).toBeGreaterThan(RETENTION_WINDOWS[i - 1]!.to);
  });

  it('reports nothing, and guesses nothing, when there is no data', () => {
    const report = retentionReport([], day(0));
    expect(report).toMatchObject({ taught: 0, cameBack: 0 });
    for (const w of report.windows) {
      expect(w).toMatchObject({ reached: 0, measured: 0, recalled: 0, partly: 0, missed: 0, unmeasured: 0, tooSoon: 0 });
      expect(retentionLine(w)).toBe('Too soon to tell. Nothing was learned long enough ago.');
    }
  });

  it('says "too soon" for an idea learned today, at every checkpoint', () => {
    const report = retentionReport([idea('n1', 0)], day(0));
    expect(report).toMatchObject({ taught: 1, cameBack: 0 });
    expect(report.windows.map((w) => [w.tooSoon, w.reached, w.unmeasured])).toEqual([[1, 0, 0], [1, 0, 0], [1, 0, 0]]);
  });

  it('counts a single review inside the 7-day window, and only there', () => {
    const ideas = [idea('n1', 0, [[6, 'recalled']])];
    const report = retentionReport(ideas, day(10));
    expect(report).toMatchObject({ taught: 1, cameBack: 1 });
    expect(report.windows[0]).toMatchObject({ reached: 1, measured: 1, recalled: 1, unmeasured: 0, tooSoon: 0 });
    expect(report.windows[1]).toMatchObject({ reached: 0, tooSoon: 1 });
    expect(retentionLine(report.windows[0]!)).toBe('Recalled 1 of 1 measured.');
  });

  it('treats the window edges as inside, and a day either side as outside', () => {
    expect(win([idea('n1', 0, [[4, 'recalled']])], 20, 7)).toMatchObject({ measured: 1 });
    expect(win([idea('n1', 0, [[14, 'recalled']])], 20, 7)).toMatchObject({ measured: 1 });
    expect(win([idea('n1', 0, [[3.9, 'recalled']])], 20, 7)).toMatchObject({ measured: 0, unmeasured: 1 });
    expect(win([idea('n1', 0, [[14.1, 'recalled']])], 20, 7)).toMatchObject({ measured: 0, unmeasured: 1 });
    // The checkpoint is reached on the first day of its window, not before.
    expect(win([idea('n1', 0)], 3.9, 7)).toMatchObject({ reached: 0, tooSoon: 1 });
    expect(win([idea('n1', 0)], 4, 7)).toMatchObject({ reached: 1, unmeasured: 1, tooSoon: 0 });
  });

  it('counts an idea with no review in the window as unmeasured, never as recalled or missed', () => {
    // Reviewed on day 3 (too early for the window) and never again.
    const report = retentionReport([idea('n1', 0, [[3, 'recalled']])], day(200));
    expect(report.cameBack).toBe(1);
    for (const w of report.windows) expect(w).toMatchObject({ reached: 1, measured: 0, recalled: 0, missed: 0, unmeasured: 1, tooSoon: 0 });
    expect(retentionLine(report.windows[1]!)).toBe('Unmeasured. None of the 1 idea had a review in this window.');
  });

  it('handles a long gap: one late review falls in no window, so all three stay unmeasured', () => {
    const report = retentionReport([idea('n1', 0, [[300, 'recalled']])], day(400));
    expect(report.windows.map((w) => [w.reached, w.measured, w.unmeasured])).toEqual([[1, 0, 1], [1, 0, 1], [1, 0, 1]]);
    expect(report).toMatchObject({ taught: 1, cameBack: 1 });
  });

  it('keeps counts honest across a mix: measured, unmeasured and too soon add up to what was taught', () => {
    const ideas = [
      idea('n1', 0, [[5, 'recalled'], [30, 'recalled'], [95, 'lapsed']]),
      idea('n2', 0, [[6, 'partial'], [70, 'recalled']]),
      idea('n3', 0, [[10, 'lapsed']]),
      idea('n4', 0),
      idea('n5', 90, [[96, 'recalled']]),
      idea('n6', 98),
    ];
    const report = retentionReport(ideas, day(100));
    expect(report).toMatchObject({ taught: 6, cameBack: 4 });
    expect(report.windows[0]).toMatchObject({ reached: 5, measured: 4, recalled: 2, partly: 1, missed: 1, unmeasured: 1, tooSoon: 1 });
    expect(report.windows[1]).toMatchObject({ reached: 4, measured: 1, recalled: 1, unmeasured: 3, tooSoon: 2 });
    expect(report.windows[2]).toMatchObject({ reached: 4, measured: 2, recalled: 1, missed: 1, unmeasured: 2, tooSoon: 2 });
    for (const w of report.windows) {
      expect(w.reached + w.tooSoon).toBe(report.taught);
      expect(w.measured + w.unmeasured).toBe(w.reached);
      expect(w.recalled + w.partly + w.missed).toBe(w.measured);
    }
    expect(retentionLine(report.windows[0]!)).toBe('Recalled 2 of 4 measured, 1 partly, 1 missed.');
  });

  it('takes the first review in a window as the measurement, not a later, kinder one', () => {
    expect(win([idea('n1', 0, [[5, 'lapsed'], [6, 'recalled'], [12, 'recalled']])], 20, 7)).toMatchObject({ measured: 1, recalled: 0, missed: 1 });
    // Order of the input does not matter.
    expect(win([idea('n1', 0, [[12, 'recalled'], [5, 'lapsed']])], 20, 7)).toMatchObject({ measured: 1, missed: 1 });
  });

  it('ignores a review dated before the idea was learned', () => {
    const report = retentionReport([{ skillId: 's1', nodeKey: 'n1', learnedAt: day(10), reviews: [{ at: day(2), grade: 'recalled' }] }], day(30));
    expect(report.cameBack).toBe(0);
    expect(report.windows[0]).toMatchObject({ reached: 1, measured: 0, unmeasured: 1 });
  });

  it('counts only the ideas it is given, so a deleted skill leaves no ghost in the totals', () => {
    const both = [idea('n1', 0, [[6, 'recalled']], 's1'), idea('n1', 0, [[6, 'lapsed']], 's2')];
    expect(retentionReport(both, day(20)).windows[0]).toMatchObject({ reached: 2, measured: 2, recalled: 1, missed: 1 });
    // The second skill is deleted: its ideas and reviews are simply no longer passed in.
    const left = both.filter((i) => i.skillId === 's1');
    expect(retentionReport(left, day(20))).toMatchObject({ taught: 1, cameBack: 1 });
    expect(retentionReport(left, day(20)).windows[0]).toMatchObject({ reached: 1, measured: 1, recalled: 1, missed: 0 });
  });

  it('never writes a percentage or a comparison into its lines', () => {
    const report = retentionReport([idea('n1', 0, [[5, 'recalled']]), idea('n2', 0, [[5, 'lapsed']]), idea('n3', 0)], day(100));
    for (const w of report.windows) expect(retentionLine(w)).not.toMatch(/%|average|other learners|better than|streak/i);
  });
});

describe('transferTally', () => {
  it('counts tries, leaving out answers that could not be graded', () => {
    expect(transferTally([])).toEqual({ tried: 0, used: 0, partly: 0, notYet: 0 });
    expect(transferTally(['recalled', 'partial', 'lapsed', 'lapsed', 'ungradable'])).toEqual({ tried: 4, used: 1, partly: 1, notYet: 2 });
  });
});
