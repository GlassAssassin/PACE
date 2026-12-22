import { describe, expect, it } from 'vitest';
import {
  candidateParams,
  DEFAULT_PARAMS,
  FIT_RULES,
  fitDue,
  fitItems,
  judgeLosses,
  logLoss,
  reviewLosses,
  runFit,
  splitByTime,
  tierFor,
  type CardHistory,
  type ScheduleFitter,
} from './fit';
import { simulateHistories, trueParams } from './fitTesting';
import { DAY_MS } from './fsrs';

const day = (n: number): number => Math.round(n * DAY_MS);
const fixed = (params: readonly number[]): ScheduleFitter => ({ fit: async () => [...params] });

describe('fitItems', () => {
  it('makes one item per review that came a day or more after the one before, with the card so far', () => {
    const history: CardHistory = {
      learnedAt: day(0),
      firstRating: 'good',
      reviews: [
        { at: day(3), rating: 'good' },
        { at: day(3.5), rating: 'again' }, // The same day: part of the card's past, never predicted.
        { at: day(12.9), rating: 'hard' },
      ],
    };
    const items = fitItems([history]);
    expect(items).toEqual([
      { ratings: [3, 3], deltas: [0, 3], at: day(3) },
      { ratings: [3, 3, 1, 2], deltas: [0, 3, 0, 9], at: day(12.9) },
    ]);
  });

  it('orders items by time across cards, and reads reviews in time order whatever order they arrive in', () => {
    const a: CardHistory = { learnedAt: day(0), firstRating: 'good', reviews: [{ at: day(10), rating: 'good' }, { at: day(2), rating: 'good' }] };
    const b: CardHistory = { learnedAt: day(1), firstRating: 'again', reviews: [{ at: day(4), rating: 'good' }] };
    expect(fitItems([a, b]).map((i) => i.at)).toEqual([day(2), day(4), day(10)]);
    expect(fitItems([a])[1]!.deltas).toEqual([0, 2, 8]);
  });

  it('gives nothing for a card that was only learned', () => {
    expect(fitItems([{ learnedAt: 0, firstRating: 'easy', reviews: [] }])).toEqual([]);
  });
});

describe('tiers and the split', () => {
  it('needs 64 usable reviews for any fit and 400 for a full one', () => {
    expect([0, 63, 64, 399, 400, 5000].map(tierFor)).toEqual([null, null, 'starting_stability', 'starting_stability', 'full', 'full']);
  });

  it('holds out the newest fifth, by time', () => {
    const items = Array.from({ length: 64 }, (_, i) => ({ ratings: [3, 3], deltas: [0, 1], at: 1000 - i }));
    const { train, test } = splitByTime(items);
    expect([train.length, test.length]).toEqual([52, 12]);
    expect(Math.max(...train.map((i) => i.at))).toBeLessThan(Math.min(...test.map((i) => i.at)));
  });

  it('never holds out everything', () => {
    const one = [{ ratings: [3, 3], deltas: [0, 1], at: 1 }];
    expect(splitByTime(one)).toEqual({ train: one, test: [] });
    expect(splitByTime([...one, { ratings: [3, 1], deltas: [0, 2], at: 2 }]).test).toHaveLength(1);
  });

  it('keeps only the four starting values at the first tier, and everything at the full one', () => {
    const fitted = DEFAULT_PARAMS.map((p) => p + 1);
    expect(candidateParams('starting_stability', fitted)).toEqual(DEFAULT_PARAMS.map((p, i) => (i < 4 ? p + 1 : p)));
    expect(candidateParams('full', fitted)).toEqual(fitted);
    expect(() => candidateParams('full', [1, 2, 3])).toThrow(RangeError);
    expect(() => candidateParams('full', DEFAULT_PARAMS.map(() => Number.NaN))).toThrow(RangeError);
  });
});

describe('the loss', () => {
  it('is small when what happened was likely, and large when it was not', () => {
    const remembered = { ratings: [3, 3], deltas: [0, 1], at: 0 };
    const forgotten = { ratings: [3, 1], deltas: [0, 1], at: 0 };
    const [likely, unlikely] = reviewLosses(DEFAULT_PARAMS, [remembered, forgotten]);
    expect(likely).toBeGreaterThan(0);
    expect(likely).toBeLessThan(0.1);
    expect(unlikely).toBeGreaterThan(2);
  });

  it('counts "hard" and "easy" as remembered', () => {
    const [hard, good, easy] = reviewLosses(DEFAULT_PARAMS, [2, 3, 4].map((last) => ({ ratings: [3, last], deltas: [0, 5], at: 0 })));
    expect(hard).toBe(good);
    expect(easy).toBe(good);
  });

  it('is lower for the parameters a learner really has than for the standard ones', () => {
    const histories = simulateHistories({ seed: 'loss', days: 90, stabilityFactor: 0.2, growthFactor: 0.5 });
    const items = fitItems(histories);
    expect(logLoss(trueParams(0.2, 0.5), items)).toBeLessThan(logLoss(DEFAULT_PARAMS, items));
  });

  it('is the same every time', () => {
    const items = fitItems(simulateHistories({ seed: 'same', days: 12, stabilityFactor: 1 }));
    expect(reviewLosses(DEFAULT_PARAMS, items)).toEqual(reviewLosses(DEFAULT_PARAMS, items));
  });
});

describe('judgeLosses', () => {
  it('passes an improvement that is clear of chance', () => {
    const before = Array.from({ length: 20 }, (_, i) => 0.5 + (i % 2) * 0.02);
    const after = before.map((b, i) => b - 0.1 - (i % 3) * 0.01);
    expect(judgeLosses(before, after)).toBe(true);
  });

  it('refuses a mean improvement that a few reviews carry', () => {
    const before = [0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 2.5];
    const after = [0.32, 0.32, 0.32, 0.32, 0.32, 0.32, 0.32, 0.32, 0.32, 1.2];
    expect(before.reduce((a, b) => a + b) / 10).toBeGreaterThan(after.reduce((a, b) => a + b) / 10);
    expect(judgeLosses(before, after)).toBe(false);
  });

  it('refuses no change, a worse fit, and fewer than two reviews', () => {
    expect(judgeLosses([0.4, 0.5, 0.6], [0.4, 0.5, 0.6])).toBe(false);
    expect(judgeLosses([0.4, 0.5, 0.6], [0.5, 0.6, 0.7])).toBe(false);
    expect(judgeLosses([0.9], [0.1])).toBe(false);
    expect(() => judgeLosses([0.1, 0.2], [0.1])).toThrow(RangeError);
  });
});

describe('runFit', () => {
  // A learner nothing like the standard model, so the verdicts below do not hang on a fine threshold:
  // two days after learning something they have forgotten it four times in five.
  const forgetful = (cards: number): CardHistory[] =>
    Array.from({ length: cards }, (_, i) => ({ learnedAt: day(i / 3), firstRating: 'good' as const, reviews: [{ at: day(i / 3 + 2), rating: i % 5 === 0 ? ('good' as const) : ('again' as const) }] }));
  const TRUE = trueParams(0.02);
  const fastForgetter = forgetful(120);

  it('does nothing under 64 usable reviews, and does not call the optimizer', async () => {
    let called = false;
    const few = simulateHistories({ seed: 'few', days: 8, stabilityFactor: 1 });
    expect(fitItems(few).length).toBeLessThan(FIT_RULES.minUsable);
    expect(await runFit(few, null, { fit: async () => ((called = true), [...DEFAULT_PARAMS]) })).toBeNull();
    expect(called).toBe(false);
  });

  it('passes a fit that predicts the held-out reviews clearly better, and keeps only its starting values at the first tier', async () => {
    const fitted = TRUE.map((p, i) => (i === 10 ? p + 0.3 : p));
    const outcome = (await runFit(fastForgetter, null, fixed(fitted)))!;
    expect(outcome.status).toBe('passed');
    expect(outcome.tier).toBe('starting_stability');
    expect(outcome.params).toEqual(TRUE);
    expect(outcome.lossAfter).toBeLessThan(outcome.lossBefore);
    expect(outcome.nUsable).toBe(fitItems(fastForgetter).length);
    expect(outcome.holdout.train + outcome.holdout.test).toBe(outcome.nUsable);
    expect(outcome.holdout.from).toBeLessThanOrEqual(outcome.holdout.to);
  });

  it('only gives the optimizer the earlier reviews', async () => {
    let seen: readonly { at: number }[] = [];
    const outcome = (await runFit(fastForgetter, null, { fit: async (train) => ((seen = train), [...DEFAULT_PARAMS]) }))!;
    expect(seen).toHaveLength(outcome.holdout.train);
    expect(Math.max(...seen.map((i) => i.at))).toBeLessThanOrEqual(outcome.holdout.from);
  });

  it('refuses a fit that is no better than what is in use', async () => {
    expect((await runFit(fastForgetter, null, fixed(DEFAULT_PARAMS)))!.status).toBe('refused');
    // Already on the right parameters: the same ones again gain nothing.
    expect((await runFit(fastForgetter, TRUE, fixed(TRUE)))!.status).toBe('refused');
  });

  it('refuses a fit judged on reviews that were nearly all remembered, however much better it looks on them', async () => {
    // Remembered every time: parameters that expect more remembering do better on every held-out review.
    const neverForgets: CardHistory[] = Array.from({ length: 120 }, (_, i) => ({ learnedAt: day(i / 3), firstRating: 'good' as const, reviews: [{ at: day(i / 3 + 3), rating: 'good' as const }] }));
    const outcome = (await runFit(neverForgets, null, fixed(trueParams(8))))!;
    expect(outcome.lossAfter).toBeLessThan(outcome.lossBefore);
    expect(outcome.status).toBe('refused');
  });

  it('refuses a fit that is worse', async () => {
    const outcome = (await runFit(fastForgetter, null, fixed(trueParams(6))))!;
    expect(outcome.status).toBe('refused');
    expect(outcome.lossAfter).toBeGreaterThan(outcome.lossBefore);
  });

  it('judges both tiers once there are 400 usable reviews, and keeps the simpler when they predict equally well', async () => {
    const many = forgetful(420);
    expect(fitItems(many).length).toBeGreaterThanOrEqual(FIT_RULES.fullFitAt);
    // These cards have one review each, so only the starting values can matter: the two tiers tie.
    const fitted = TRUE.map((p, i) => (i === 8 ? p * 4 : p));
    const outcome = (await runFit(many, null, fixed(fitted)))!;
    expect(outcome.tier).toBe('starting_stability');
    expect(outcome.status).toBe('passed');
    expect((await runFit(many, null, fixed(TRUE)))!.status).toBe('passed');
  });

  it('rejects parameters the scheduler cannot use', async () => {
    await expect(runFit(fastForgetter, null, fixed([1, 2, 3]))).rejects.toThrow(RangeError);
  });
});

describe('fitDue', () => {
  const now = day(400);
  it('waits for 64 usable reviews, then fits once', () => {
    expect(fitDue(63, null, now)).toBe(false);
    expect(fitDue(64, null, now)).toBe(true);
  });

  it('fits again after 100 new reviews, or a month with at least one', () => {
    const last = { nUsable: 64, at: now - day(5) };
    expect(fitDue(163, last, now)).toBe(false);
    expect(fitDue(164, last, now)).toBe(true);
    expect(fitDue(65, { nUsable: 64, at: now - day(29) }, now)).toBe(false);
    expect(fitDue(65, { nUsable: 64, at: now - day(30) }, now)).toBe(true);
    expect(fitDue(64, { nUsable: 64, at: now - day(300) }, now)).toBe(false);
  });
});
