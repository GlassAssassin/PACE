import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adaptations, eq, learnerProfiles, sessionReadings, stamp, type IntakeJson } from '@pace/db';
import { seedReceipt } from '../scheduling/fitTesting';
import { makeSkill, makeTestEnv, type TestEnv } from '../testing';
import { adaptationViews, decideAdaptation } from './adaptations';
import { FORMAT_ITEMS } from './intake';
import { SESSION_RULES, type SessionShapeReadout } from './sessionShape';
import { appliedSessionMinutes, latestReading, recordSessionLook, sessionMinutesInEffect, sittingCount, timedAnswers } from './sessionShapeStore';
import { activeProfile, currentTraits, defaultPlaybook, teachingDefaults, traitsFromIntake } from './traits';

const MINUTE = 60_000;
const DAY = 86_400_000;
// 30 minutes a day and focus for 25: sessions start out planned at 25 minutes.
const intake: IntakeJson = {
  goals: 'A trip.', drivers: ['trip'], goal_orientation: 'mixed', daily_minutes: 30, focus_minutes: 25, tone: 'encouraging',
  format_items: Object.fromEntries(FORMAT_ITEMS.map((i) => [i.id, 3])), structure: 'balanced', big_picture_first: true, momentum_lines: true, accommodations: [],
};

let env: TestEnv;
let skillId: string;
let serial = 0;

function addProfile(): void {
  const traits = traitsFromIntake(intake);
  env.db
    .insert(learnerProfiles)
    .values({ ...stamp(), profileId: env.profileId, version: 1, status: 'active', intake, metrics: null, traits, playbook: defaultPlaybook(traits), summaryMd: null, mismatches: null, summaryBasis: null, error: null })
    .run();
}

/** One graded answer, with the look that every receipt triggers. */
function answer(at: number, right: boolean, over: { attemptNo?: number; grade?: 'ungradable' } = {}): void {
  const receipt = seedReceipt(env.db, { profileId: env.profileId, skillId, nodeKey: 'n1', at, kind: 'review', rating: over.grade ? null : right ? 'good' : 'again', key: String(serial++), ...over });
  env.db.transaction((tx) => recordSessionLook(tx, receipt));
}

/** A sitting on its own day: an answer every two minutes for half an hour. */
function sitting(dayIndex: number, right: (minute: number) => boolean): void {
  for (let minute = 0; minute <= 30; minute += 2) answer(dayIndex * DAY + minute * MINUTE, right(minute));
}

const readings = () => env.db.select().from(sessionReadings).all();
const proposals = () => env.db.select().from(adaptations).where(eq(adaptations.profileId, env.profileId)).all();
const trait = () => currentTraits(env.db, activeProfile(env.db, env.profileId)!).traits.session_shape;
const decide = (id: string, decision: 'apply' | 'decline' | 'undo', now: number) =>
  env.db.transaction((tx) => decideAdaptation(tx, tx.select().from(adaptations).where(eq(adaptations.id, id)).get()!, decision, now));

beforeEach(() => {
  env = makeTestEnv();
  skillId = makeSkill(env);
  serial = 0;
});
afterEach(() => env.close());

describe('the session-shape look', () => {
  it('waits until ten sittings are over, then looks once', () => {
    addProfile();
    for (let d = 0; d < 3; d++) sitting(d, () => true);
    expect(trait()).toMatchObject({ status: 'early_hint', needs_evidence: true });
    expect(trait().plain_language).toBe('Sessions are planned at about 25 minutes, from what you said about your time and focus. After 7 more study sessions the app can tell whether that length suits you.');

    for (let d = 3; d < 10; d++) sitting(d, () => true);
    // The tenth sitting has only just ended as far as the app can tell: nothing is judged while it may still be going on.
    expect(sittingCount(env.db, env.profileId)).toBe(10);
    expect(readings()).toEqual([]);
    expect(trait().plain_language).toMatch(/At your next study session the app will look at whether that length suits you\.$/);

    answer(10 * DAY, true);
    expect(readings()).toHaveLength(1);
    expect(readings()[0]).toMatchObject({ profileId: env.profileId, sittings: 10, readout: { status: 'no_fade', sittings: 10 } });
    // The rest of the eleventh sitting, and the sittings up to the next look at twenty, add nothing.
    for (let minute = 2; minute <= 30; minute += 2) answer(10 * DAY + minute * MINUTE, true);
    for (let d = 11; d < 15; d++) sitting(d, () => true);
    expect(readings()).toHaveLength(1);
  });

  it('settles the trait when answers hold up to the end, and offers nothing', () => {
    addProfile();
    for (let d = 0; d < 10; d++) sitting(d, () => true);
    answer(10 * DAY, true);
    expect(proposals()).toEqual([]);
    expect(trait()).toMatchObject({ status: 'settled', needs_evidence: false, value: { session_minutes: 25 } });
    expect(trait().plain_language).toBe(
      'Sessions are planned at about 25 minutes, from what you said about your time and focus. Your answers have not shown a clear fall near the end of your sessions, so their length stays as it is.',
    );
  });

  it('offers a shorter session when answers fade, and changes nothing until the learner applies it', () => {
    addProfile();
    for (let d = 0; d < 10; d++) sitting(d, (minute) => minute < 20);
    answer(10 * DAY, true);
    const reading = latestReading(env.db, env.profileId) as Extract<SessionShapeReadout, { status: 'fade' }>;
    expect(reading).toMatchObject({ status: 'fade', fadeAfterMinutes: 20, before: 1, after: 0, comparedSittings: 10 });
    expect(proposals()).toMatchObject([{ field: 'session_minutes', fromValue: 'as_stated', toValue: '20', status: 'proposed', basis: { kind: 'session_shape' } }]);

    const [view] = adaptationViews(env.db, env.profileId);
    expect(view!.title).toBe('Plan sessions of about 20 minutes');
    expect(view!.explanation).toBe(
      'In your sessions so far, answers after about 20 minutes were right less often than the ones before. ' +
        'This is what was seen, not why: the later questions in a session can also simply be the harder ones. ' +
        'Lessons planned from now on would be sized for the shorter length; lessons already planned stay as they are, and you can still study for as long as you like on any day. ' +
        'Until now: plan sessions at the length you said.',
    );

    // Waiting for an answer: nothing is in effect, and the trait is not settled while the app has something to ask.
    expect(sessionMinutesInEffect(env.db, env.profileId)).toBe(25);
    expect(teachingDefaults(env.db, env.profileId).session_minutes).toBe(25);
    expect(trait()).toMatchObject({ status: 'early_hint', value: { session_minutes: 25 } });
    expect(trait().plain_language).toMatch(/A suggestion is waiting for you on this page\.$/);

    decide(proposals()[0]!.id, 'apply', 11 * DAY);
    expect(appliedSessionMinutes(env.db, env.profileId)).toBe(20);
    expect(sessionMinutesInEffect(env.db, env.profileId)).toBe(20);
    expect(teachingDefaults(env.db, env.profileId).session_minutes).toBe(20);
    expect(trait()).toMatchObject({ status: 'settled', value: { session_minutes: 20, break_every_minutes: 20 } });
    expect(trait().plain_language).toBe('Sessions are planned at about 20 minutes, as you chose. In your sessions so far, answers after about 20 minutes were right less often than the ones before.');

    decide(proposals()[0]!.id, 'undo', 12 * DAY);
    expect(sessionMinutesInEffect(env.db, env.profileId)).toBe(25);
    expect(trait().value.session_minutes).toBe(25);
  });

  it('settles the trait all the same when the learner declines', () => {
    addProfile();
    for (let d = 0; d < 10; d++) sitting(d, (minute) => minute < 20);
    answer(10 * DAY, true);
    decide(proposals()[0]!.id, 'decline', 11 * DAY);
    expect(trait()).toMatchObject({ status: 'settled', value: { session_minutes: 25 } });
  });

  it('takes back a suggestion still waiting when the next look no longer shows a fade', () => {
    addProfile();
    for (let d = 0; d < 10; d++) sitting(d, (minute) => minute < 20);
    answer(10 * DAY, true);
    expect(proposals()).toHaveLength(1);
    // Ten more sittings that go the other way (shaky at first, sure by the end): over all twenty there is no fall left.
    for (let minute = 2; minute <= 30; minute += 2) answer(10 * DAY + minute * MINUTE, minute >= 20);
    for (let d = 11; d < 20; d++) sitting(d, (minute) => minute >= 20);
    answer(20 * DAY, true);
    const looks = readings().map((r) => [r.sittings, (r.readout as SessionShapeReadout).status]);
    expect(looks[0]).toEqual([10, 'fade']);
    expect(looks.at(-1)![1]).toBe('no_fade');
    expect(proposals()).toEqual([]);
    expect(trait().status).toBe('settled');
  });

  it('never suggests a longer session, or one no shorter than the one in use', () => {
    addProfile();
    // Answers fall after minute 30 of a 40-minute sitting, but sessions are already planned at 25.
    for (let d = 0; d < 10; d++) for (let minute = 0; minute <= 40; minute += 2) answer(d * DAY + minute * MINUTE, minute < 30);
    answer(10 * DAY, true);
    expect(latestReading(env.db, env.profileId)).toMatchObject({ status: 'fade', fadeAfterMinutes: 30 });
    expect(proposals()).toEqual([]);
  });

  it('keeps the reading but offers nothing to a learner with no profile yet', () => {
    for (let d = 0; d < 10; d++) sitting(d, (minute) => minute < 20);
    answer(10 * DAY, true);
    expect(latestReading(env.db, env.profileId)).toMatchObject({ status: 'fade' });
    expect(proposals()).toEqual([]);
    expect(sessionMinutesInEffect(env.db, env.profileId)).toBeNull();
  });

  it('counts only first answers that were graded', () => {
    answer(0, true);
    answer(MINUTE, true, { attemptNo: 2 });
    answer(2 * MINUTE, true, { grade: 'ungradable' });
    expect(timedAnswers(env.db, env.profileId)).toEqual([{ at: 0, outcome: 1 }]);
    // A sitting needs four of them.
    for (let minute = 3; minute < 3 + SESSION_RULES.minAnswers - 2; minute++) answer(minute * MINUTE, false);
    expect(sittingCount(env.db, env.profileId)).toBe(0);
    answer(10 * MINUTE, false);
    expect(sittingCount(env.db, env.profileId)).toBe(1);
  });
});
