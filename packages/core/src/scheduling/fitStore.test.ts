import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adaptations, eq, fsrsParams, profiles, stamp } from '@pace/db';
import { adaptationViews, decideAdaptation, DECLINE_SUPPRESS_DAYS } from '../profile/adaptations';
import { makeSkill, makeTestEnv, type TestEnv } from '../testing';
import { DEFAULT_PARAMS, FIT_RULES, fitItems, type CardHistory, type ScheduleFitter } from './fit';
import { cardHistories, fitInEffect, fitIsDue, fitLine, fitSchedule, latestFit, scheduleParams, usableReviews } from './fitStore';
import { seedHistories, trueParams } from './fitTesting';
import { DAY_MS, firstSchedule, reviewSchedule } from './fsrs';

const day = (n: number): number => Math.round(n * DAY_MS);
/** Two days after learning something this learner has forgotten it four times in five: nothing like the standard model. */
const forgetful = (cards: number, from = 0): CardHistory[] =>
  Array.from({ length: cards }, (_, i) => ({ learnedAt: day((from + i) / 3), firstRating: 'good' as const, reviews: [{ at: day((from + i) / 3 + 2), rating: (from + i) % 5 === 0 ? ('good' as const) : ('again' as const) }] }));
const TRUE = trueParams(0.02);
const fixed = (params: readonly number[]): ScheduleFitter => ({ fit: async () => [...params] });

let env: TestEnv;
let skillId: string;
const write = <T,>(fn: Parameters<TestEnv['db']['transaction']>[0]): T => env.db.transaction(fn) as T;
const fit = (fitter: ScheduleFitter, now: number, profileId = env.profileId) => fitSchedule(env.db, write, profileId, fitter, now);
const rows = () => env.db.select().from(adaptations).where(eq(adaptations.profileId, env.profileId)).all();
const decide = (id: string, decision: 'apply' | 'decline' | 'undo', now: number) =>
  env.db.transaction((tx) => decideAdaptation(tx, tx.select().from(adaptations).where(eq(adaptations.id, id)).get()!, decision, now));

beforeEach(() => {
  env = makeTestEnv();
  skillId = makeSkill(env);
});
afterEach(() => env.close());

describe('a learner\'s review history', () => {
  it('is read back as it happened: the first rating in the lesson, then each scheduled review', () => {
    const histories: CardHistory[] = [
      { learnedAt: day(0), firstRating: 'hard', reviews: [{ at: day(3), rating: 'good' }, { at: day(12), rating: 'again' }] },
      { learnedAt: day(1), firstRating: 'easy', reviews: [] },
    ];
    seedHistories(env.db, env.profileId, skillId, histories);
    expect(cardHistories(env.db, env.profileId)).toEqual(histories);
    expect(usableReviews(env.db, env.profileId)).toBe(2);
  });

  it('keeps to its own profile', () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(5));
    const other = stamp();
    env.db.insert(profiles).values({ ...other, displayName: 'Other', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30, settings: {} }).run();
    expect(cardHistories(env.db, other.id)).toEqual([]);
    expect(usableReviews(env.db, other.id)).toBe(0);
  });
});

describe('fitSchedule', () => {
  it('waits for 64 usable reviews and never calls the optimizer before', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(FIT_RULES.minUsable - 1));
    let called = false;
    expect(fitIsDue(env.db, env.profileId, day(60))).toBe(false);
    expect(await fit({ fit: async () => ((called = true), [...TRUE]) }, day(60))).toBeNull();
    expect(called).toBe(false);
    expect(latestFit(env.db, env.profileId)).toBeUndefined();
  });

  it('stores a fit that passed and offers it, changing nothing until the learner applies it', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    const row = (await fit(fixed(TRUE), day(60)))!;
    expect(row).toMatchObject({ status: 'passed', tier: 'starting_stability', nUsable: 100, params: TRUE });
    expect(row.lossAfter).toBeLessThan(row.lossBefore);
    expect(rows()).toMatchObject([{ field: 'review_timing', fromValue: 'standard', toValue: `fit:${row.id}`, status: 'proposed', basis: { kind: 'schedule_fit' } }]);
    expect(scheduleParams(env.db, env.profileId)).toBeNull();
    expect(fitInEffect(env.db, env.profileId)).toBeUndefined();

    const [view] = adaptationViews(env.db, env.profileId);
    expect(view!.title).toBe('Time reviews from your own results');
    expect(view!.explanation).toBe(
      'From 100 of your reviews, the app worked out how well new ideas stick for you at first, and that predicted your 20 most recent reviews better than the standard timing did. ' +
        'Reviews booked from now on would use it; reviews already booked keep their dates. Until now: time reviews the standard way.',
    );
    // No loss figure, no parameter and no comparison with anyone reaches the learner.
    expect(JSON.stringify(view)).not.toMatch(/loss|0\.\d{3}|other learners|average/i);
  });

  it('books reviews with the fit once it is applied, and with the standard timing again once that is undone', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    const row = (await fit(fixed(TRUE), day(60)))!;
    const proposal = rows()[0]!;
    expect(decide(proposal.id, 'apply', day(61))).toBeNull();
    expect(scheduleParams(env.db, env.profileId)).toEqual(TRUE);
    expect(fitInEffect(env.db, env.profileId)?.id).toBe(row.id);
    // The first review of a new idea is on a fixed day either way (the scheduler's own floor and the first-month cap).
    // The fit shows from the second review on: after one success this learner's idea comes back sooner.
    const params = scheduleParams(env.db, env.profileId);
    const mine = firstSchedule(day(70), 'good', undefined, params);
    const standard = firstSchedule(day(70), 'good');
    expect(mine.dueAt).toBe(standard.dueAt);
    expect(mine.card.stability).toBeLessThan(standard.card.stability);
    expect(reviewSchedule(mine.card, mine.dueAt, 'good', 0, undefined, params).dueAt).toBeLessThan(reviewSchedule(standard.card, standard.dueAt, 'good', 0).dueAt);

    expect(decide(proposal.id, 'undo', day(62))).toBeNull();
    expect(scheduleParams(env.db, env.profileId)).toBeNull();
  });

  it('keeps a fit that did no better as "refused" and offers nothing', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    const row = (await fit(fixed(DEFAULT_PARAMS), day(60)))!;
    expect(row.status).toBe('refused');
    expect(rows()).toEqual([]);
    expect(env.db.select().from(fsrsParams).all()).toHaveLength(1);
  });

  it('does not fit again until 100 more reviews, or a month with a new one', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    await fit(fixed(DEFAULT_PARAMS), day(60));
    expect(fitIsDue(env.db, env.profileId, day(61))).toBe(false);
    expect(await fit(fixed(TRUE), day(61))).toBeNull();
    expect(fitIsDue(env.db, env.profileId, day(60 + FIT_RULES.refitEveryDays))).toBe(false); // A month on, but nothing new.
    seedHistories(env.db, env.profileId, skillId, forgetful(1, 100), 101);
    expect(fitIsDue(env.db, env.profileId, day(61))).toBe(false);
    expect(fitIsDue(env.db, env.profileId, day(60 + FIT_RULES.refitEveryDays))).toBe(true);
    seedHistories(env.db, env.profileId, skillId, forgetful(99, 101), 102);
    expect(fitIsDue(env.db, env.profileId, day(61))).toBe(true);
  });

  it('judges a later fit against the one in use, and replaces a suggestion still waiting rather than adding a second', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    const first = (await fit(fixed(TRUE), day(60)))!;
    seedHistories(env.db, env.profileId, skillId, forgetful(100, 100), 101);
    // Not applied yet: a second passed fit takes the first one's place in the one waiting suggestion.
    const second = (await fit(fixed(trueParams(0.03)), day(100)))!;
    expect(second.status).toBe('passed');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ status: 'proposed', fromValue: 'standard', toValue: `fit:${second.id}` });
    expect(first.id).not.toBe(second.id);

    decide(rows()[0]!.id, 'apply', day(101));
    // What a later suggestion says it was judged against is the timing in use, which is no longer the standard one.
    expect(fitLine({ nUsable: 300, tier: 'starting_stability', holdout: { train: 240, test: 60, from: 0, to: 1 } }, 'in_use')).toMatch(/better than the timing you use now did\.$/);
    seedHistories(env.db, env.profileId, skillId, forgetful(100, 200), 201);
    // The same parameters again gain nothing over what is in use.
    const third = (await fit(fixed(trueParams(0.03)), day(140)))!;
    expect(third.status).toBe('refused');
    expect(rows().filter((a) => a.status === 'proposed')).toEqual([]);
  });

  it('takes back a suggestion still waiting when a later fit no longer beats the standard timing', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    await fit(fixed(TRUE), day(60));
    expect(rows()).toHaveLength(1);
    seedHistories(env.db, env.profileId, skillId, forgetful(100, 100), 101);
    expect((await fit(fixed(DEFAULT_PARAMS), day(100)))!.status).toBe('refused');
    expect(rows()).toEqual([]);
  });

  it('leaves a learner who declined alone for 60 days', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    await fit(fixed(TRUE), day(60));
    decide(rows()[0]!.id, 'decline', day(61));
    seedHistories(env.db, env.profileId, skillId, forgetful(100, 100), 101);
    expect((await fit(fixed(TRUE), day(62)))!.status).toBe('passed');
    expect(rows().filter((a) => a.status === 'proposed')).toEqual([]);
    seedHistories(env.db, env.profileId, skillId, forgetful(100, 200), 201);
    expect((await fit(fixed(TRUE), day(61 + DECLINE_SUPPRESS_DAYS + 1)))!.status).toBe('passed');
    expect(rows().filter((a) => a.status === 'proposed')).toHaveLength(1);
  });

  it('stores one row when two runs finish for the same reviews', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    const [a, b] = await Promise.all([fit(fixed(TRUE), day(60)), fit(fixed(TRUE), day(60))]);
    expect(a!.id).toBe(b!.id);
    expect(env.db.select().from(fsrsParams).all()).toHaveLength(1);
    expect(rows()).toHaveLength(1);
  });

  it('drops a result that a run covering more reviews has already overtaken', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    // The older run is slow: it is still working when 100 more reviews arrive and a second run finishes first.
    let release: () => void = () => {};
    const slow: ScheduleFitter = { fit: () => new Promise((resolve) => (release = () => resolve([...DEFAULT_PARAMS]))) };
    const older = fit(slow, day(60));
    seedHistories(env.db, env.profileId, skillId, forgetful(100, 100), 101);
    const newer = (await fit(fixed(TRUE), day(61)))!;
    expect(newer).toMatchObject({ status: 'passed', nUsable: 200 });
    expect(rows()).toHaveLength(1);
    release();
    // The older run would have been "refused", and a refused fit takes a waiting suggestion back. It must not.
    expect((await older)!.id).toBe(newer.id);
    expect(env.db.select().from(fsrsParams).all()).toHaveLength(1);
    expect(rows()).toMatchObject([{ status: 'proposed', toValue: `fit:${newer.id}` }]);
  });

  it('stores nothing when the timing in use changed while the optimizer was working', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    const first = (await fit(fixed(TRUE), day(60)))!;
    seedHistories(env.db, env.profileId, skillId, forgetful(100, 100), 101);
    let release: () => void = () => {};
    const slow: ScheduleFitter = { fit: () => new Promise((resolve) => (release = () => resolve([...trueParams(0.03)]))) };
    // Started while the standard timing is in use, so it is judged against that...
    const running = fit(slow, day(100));
    // ...and the learner applies the first fit before it finishes.
    decide(rows()[0]!.id, 'apply', day(100));
    release();
    expect(await running).toBeNull();
    expect(env.db.select().from(fsrsParams).all().map((r) => r.id)).toEqual([first.id]);
    expect(rows().filter((a) => a.status === 'proposed')).toEqual([]);
    // A fit is still due, and the next one is judged against the fit now in use.
    expect(fitIsDue(env.db, env.profileId, day(101))).toBe(true);
    expect((await fit(fixed(trueParams(0.03)), day(101)))!.status).toBe('refused');
  });

  it('never uses a fit that belongs to another profile', async () => {
    seedHistories(env.db, env.profileId, skillId, forgetful(100));
    const mine = (await fit(fixed(TRUE), day(60)))!;
    const other = stamp();
    env.db.insert(profiles).values({ ...other, displayName: 'Other', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30, settings: {} }).run();
    env.db.insert(adaptations).values({ ...stamp(day(61)), profileId: other.id, field: 'review_timing', fromValue: 'standard', toValue: `fit:${mine.id}`, basis: { kind: 'schedule_fit', line: '' }, status: 'applied', decidedAt: day(61), suppressedUntil: null }).run();
    expect(scheduleParams(env.db, other.id)).toBeNull();
    expect(fitItems(cardHistories(env.db, other.id))).toEqual([]);
  });
});
