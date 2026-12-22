import { describe, expect, it } from 'vitest';
import { DAY_MS, defaultMinutes, firstSchedule, rankDue, recallAt, reviewSchedule, type DueCard } from './fsrs';

const T0 = Date.UTC(2026, 10, 11, 12);
const days = (n: number) => T0 + n * DAY_MS;

describe('firstSchedule', () => {
  it('books the first review at most 3 days after encoding, whatever the scheduler would choose', () => {
    const easy = firstSchedule(T0, 'easy');
    // The scheduler alone would wait longer after an easy first answer.
    expect(easy.card.due).toBeGreaterThan(days(3));
    expect(easy).toMatchObject({ dueAt: days(3), doseCapped: true });
    // The cap moves the date only: the memory state is the scheduler's own.
    expect(easy.card.stability).toBeGreaterThan(firstSchedule(T0, 'good').card.stability);

    const good = firstSchedule(T0, 'good');
    expect(good.dueAt).toBeLessThanOrEqual(days(3));
    expect(good.card).toMatchObject({ reps: 1, lapses: 0, last_review: T0 });
  });

  it('brings a missed first answer back sooner than a good one', () => {
    expect(firstSchedule(T0, 'again').dueAt).toBeLessThan(firstSchedule(T0, 'good').dueAt);
    expect(firstSchedule(T0, 'again').doseCapped).toBe(false);
  });

  it('is deterministic and stores dates as plain numbers', () => {
    expect(firstSchedule(T0, 'good')).toEqual(firstSchedule(T0, 'good'));
    const { card, log } = firstSchedule(T0, 'hard');
    expect(JSON.parse(JSON.stringify(card))).toEqual(card);
    expect(log).toMatchObject({ rating: 2, review: T0 });
  });
});

describe('reviewSchedule', () => {
  it('caps the second review at 9 days after the first, then leaves the scheduler alone', () => {
    const first = firstSchedule(T0, 'good');
    const second = reviewSchedule(first.card, days(3), 'easy', 0);
    expect(second.card.due).toBeGreaterThan(days(3 + 9));
    expect(second).toMatchObject({ dueAt: days(3 + 9), doseCapped: true });
    expect(second.card.reps).toBe(2);

    const third = reviewSchedule(second.card, days(12), 'good', 1);
    expect(third.doseCapped).toBe(false);
    expect(third.dueAt).toBe(third.card.due);
    expect(third.dueAt).toBeGreaterThan(days(12 + 9));
  });

  it('a lapse shortens the wait and is counted', () => {
    const first = firstSchedule(T0, 'good');
    const lapsed = reviewSchedule(first.card, days(3), 'again', 0);
    const held = reviewSchedule(first.card, days(3), 'good', 0);
    expect(lapsed.card.lapses).toBe(1);
    expect(lapsed.dueAt).toBeLessThan(held.dueAt);
    expect(lapsed.card.stability).toBeLessThan(held.card.stability);
  });

  it('never changes the card it was given', () => {
    const first = firstSchedule(T0, 'good');
    const copy = JSON.parse(JSON.stringify(first.card));
    reviewSchedule(first.card, days(3), 'good', 0);
    expect(first.card).toEqual(copy);
  });
});

describe('recallAt', () => {
  it('falls with time and is about the target on the scheduler’s own due date', () => {
    const { card } = firstSchedule(T0, 'good');
    expect(recallAt(card, T0)).toBeCloseTo(1, 5);
    expect(recallAt(card, days(10))).toBeLessThan(recallAt(card, days(2)));
    expect(recallAt(card, card.due)).toBeGreaterThan(0.85);
    expect(recallAt(card, card.due)).toBeLessThan(0.95);
  });
});

describe('rankDue', () => {
  // Six cards with different histories, all looked at on day 40.
  const at = days(40);
  const history = (ratings: ('again' | 'hard' | 'good' | 'easy')[], gaps: number[]) => {
    let t = T0;
    let s = firstSchedule(t, ratings[0]!);
    ratings.slice(1).forEach((r, i) => {
      t += gaps[i]! * DAY_MS;
      s = reviewSchedule(s.card, t, r, i);
    });
    return s;
  };
  const card = (id: string, nodeKey: string, s: ReturnType<typeof history>, extra: Partial<DueCard> = {}): DueCard => ({ id, nodeKey, card: s.card, dueAt: s.dueAt, ...extra });
  const fixture = (): DueCard[] => {
    const forgotten = history(['again'], []);
    return [
      card('fresh', 'n1', history(['good'], [])),
      card('solid', 'n2', history(['good', 'good', 'good'], [3, 9])),
      card('shaky', 'n3', history(['hard', 'again'], [3])),
      card('easy', 'n4', history(['easy', 'easy'], [3])),
      card('slow', 'n5', history(['good'], []), { measuredMinutes: 5 }),
      card('missed', 'n6', history(['again'], [])),
      // A memory with almost no stability, untouched for centuries. With this scheduler's slow
      // forgetting curve nothing milder falls below 10% recall, so the "relearn" rule rarely fires.
      card('forgotten', 'n7', { ...forgotten, card: { ...forgotten.card, stability: 0.001, last_review: at - 200_000 * DAY_MS } }),
    ];
  };

  it('orders by 30-day recall saved per minute, with nearly forgotten cards last', () => {
    const ranked = rankDue(fixture(), at);
    // Pinned from the scheduler's own numbers on day 40: a weak memory saves the most per minute,
    // a strong one the least, and a long item drops however much it would save.
    expect(ranked.map((r) => r.id)).toEqual(['fresh', 'missed', 'shaky', 'easy', 'solid', 'slow', 'forgotten']);
    const by = new Map(ranked.map((r) => [r.id, r]));
    expect(by.get('fresh')).toMatchObject({ minutes: 1, relearn: false });
    expect(by.get('fresh')!.recallNow).toBeCloseTo(0.64, 2);
    expect(by.get('fresh')!.saved).toBeCloseTo(0.33, 2);
    expect(by.get('solid')!.recallNow).toBeCloseTo(0.929, 2);
    expect(by.get('solid')).toMatchObject({ minutes: 0.6 });
    // The same memory, but five measured minutes instead of the default, ranks lower.
    expect(by.get('slow')!.saved).toBeCloseTo(by.get('fresh')!.saved, 10);
    expect(by.get('slow')!.rank).toBeCloseTo(by.get('fresh')!.rank / 5, 10);
    expect(by.get('forgotten')!.recallNow).toBeLessThan(0.1);
    expect(ranked.filter((r) => r.relearn).map((r) => r.id)).toEqual(['forgotten']);
    for (const r of ranked) expect(r.saved).toBeGreaterThan(0);
  });

  it('breaks ties by the most overdue, then the lowest node', () => {
    const s = history(['good'], []);
    const tied = [card('b', 'n12', s), card('a', 'n3', s), card('late', 'n20', s, { dueAt: s.dueAt - DAY_MS })];
    expect(rankDue(tied, at).map((r) => r.id)).toEqual(['late', 'a', 'b']);
  });

  it('expects longer on an item the learner has probably forgotten', () => {
    expect([0.9, 0.7, 0.5, 0.3, 0.1].map(defaultMinutes)).toEqual([0.6, 0.6, 1, 1, 2]);
  });
});
