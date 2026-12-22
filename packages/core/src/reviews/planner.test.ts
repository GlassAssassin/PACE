import { describe, expect, it } from 'vitest';
import { DAY_MS, firstSchedule } from '../scheduling/fsrs';
import { growthLine, medianMinutes, planReviews, reviewCap, type PlanCard } from './planner';

const T0 = Date.UTC(2026, 10, 11, 12);
const days = (n: number) => T0 + n * DAY_MS;

/** A card first learned `ago` days before day 10, due three days after that. */
const card = (id: string, skillId: string, ago: number, over: Partial<PlanCard> = {}): PlanCard => {
  const s = firstSchedule(days(10 - ago), 'good');
  return { id, skillId, nodeKey: `n${id.replace(/\D/g, '')}`, card: s.card, dueAt: s.dueAt, ...over };
};

describe('reviewCap', () => {
  it('is 5 for Quick and 12 for a 20-minute Standard day, scaled by minutes', () => {
    expect(reviewCap('quick', 30)).toBe(5);
    expect(reviewCap('quick', 3)).toBe(3);
    expect(reviewCap('quick', 1)).toBe(2);
    expect(reviewCap('standard', 20)).toBe(12);
    expect(reviewCap('standard', 10)).toBe(6);
    expect(reviewCap('standard', 60)).toBe(36);
    expect(reviewCap('standard', 240)).toBe(40);
    expect(reviewCap('standard', 2)).toBe(3);
    expect(reviewCap('deep', 20)).toBe(12);
    expect(reviewCap('standard', Number.NaN)).toBe(12);
  });
});

describe('medianMinutes', () => {
  it('uses the learner’s own pace only once five reviews were timed', () => {
    expect(medianMinutes([60_000, 60_000, 60_000, 60_000])).toBeUndefined();
    expect(medianMinutes([30_000, 240_000, 90_000, 60_000, 120_000])).toBe(1.5);
    expect(medianMinutes([30_000, 60_000, 90_000, 120_000, 150_000, 180_000])).toBe(1.75);
    // Zero and missing times are not measurements.
    expect(medianMinutes([0, 0, 60_000, 60_000, 60_000, 60_000])).toBeUndefined();
  });
});

describe('planReviews', () => {
  it('offers only what is due, up to the cap, and says more is due without counting it', () => {
    const cards = [card('c1', 'a', 9), card('c2', 'a', 8), card('c3', 'a', 7), card('c4', 'a', 1)];
    const plan = planReviews(cards, days(10), { cap: 2, lastActiveAt: days(9) });
    // c4 was learned yesterday and is not due for two more days.
    expect(plan.cardIds).toHaveLength(2);
    expect(plan.cardIds).not.toContain('c4');
    expect(plan.more).toBe(true);
    expect(plan.minutes).toBeGreaterThan(0);
    expect(plan.averageRecall).toBeGreaterThan(0);
    expect(plan.averageRecall).toBeLessThan(1);
    expect(planReviews(cards, days(10), { cap: 12, lastActiveAt: days(9) })).toMatchObject({ more: false, welcomeBack: false });
    // The same cards at the same moment always give the same plan.
    expect(planReviews(cards, days(10), { cap: 2, lastActiveAt: days(9) })).toEqual(plan);
  });

  it('says nothing is owed when nothing is due', () => {
    expect(planReviews([card('c1', 'a', 1)], days(10), { cap: 5, lastActiveAt: null })).toEqual({ cardIds: [], minutes: 0, more: false, welcomeBack: false, averageRecall: null, heldForCalls: false });
  });

  it('mixes skills rather than running one skill after another', () => {
    const cards = [card('c1', 'a', 9), card('c2', 'a', 9), card('c3', 'a', 9), card('c4', 'b', 6), card('c5', 'b', 6)];
    const plan = planReviews(cards, days(10), { cap: 5, lastActiveAt: days(9) });
    const order = plan.cardIds.map((id) => cards.find((c) => c.id === id)!.skillId);
    expect([...plan.cardIds].sort()).toEqual(['c1', 'c2', 'c3', 'c4', 'c5']);
    expect(order).toEqual(['a', 'b', 'a', 'b', 'a']);
    // Inside a skill the ranking still decides: ties go to the lowest node.
    expect(plan.cardIds.filter((id) => ['c1', 'c2', 'c3'].includes(id))).toEqual(['c1', 'c2', 'c3']);
  });

  it('opens with "welcome back" after a week away or when far more is due than a sitting holds', () => {
    const few = [card('c1', 'a', 9), card('c2', 'a', 9)];
    expect(planReviews(few, days(10), { cap: 5, lastActiveAt: days(4) }).welcomeBack).toBe(false);
    expect(planReviews(few, days(10), { cap: 5, lastActiveAt: days(3) }).welcomeBack).toBe(true);
    const many = Array.from({ length: 11 }, (_, i) => card(`c${i + 1}`, 'a', 9));
    expect(planReviews(many, days(10), { cap: 5, lastActiveAt: days(10) })).toMatchObject({ welcomeBack: true, more: true });
    expect(planReviews(many.slice(0, 10), days(10), { cap: 5, lastActiveAt: days(10) }).welcomeBack).toBe(false);
    // The longer catch-up holds twice the cap, and still never everything.
    expect(planReviews(many, days(10), { cap: 5, scope: 'catch_up', lastActiveAt: days(10) })).toMatchObject({ more: true });
    expect(planReviews(many, days(10), { cap: 5, scope: 'catch_up', lastActiveAt: days(10) }).cardIds).toHaveLength(10);
  });

  it('ranks by the learner’s measured pace when there is one', () => {
    const slow = card('c1', 'a', 9, { measuredMinutes: 5 });
    const quick = card('c2', 'a', 9);
    expect(planReviews([slow, quick], days(10), { cap: 1, lastActiveAt: days(9) }).cardIds).toEqual(['c2']);
  });
});

describe('growthLine', () => {
  it('speaks only when a memory crosses a milestone', () => {
    expect(growthLine(3, 6)).toBeNull();
    expect(growthLine(3, 8)).toBe('That now holds for about a week.');
    expect(growthLine(8, 20)).toBeNull();
    expect(growthLine(20, 31)).toBe('That now holds for about a month.');
    expect(growthLine(3, 40)).toBe('That now holds for about a month.');
    expect(growthLine(60, 95)).toBe('That now holds for about three months.');
    expect(growthLine(200, 400)).toBe('That now holds for about a year.');
    expect(growthLine(400, 900)).toBeNull();
    expect(growthLine(10, 5)).toBeNull();
  });
});
