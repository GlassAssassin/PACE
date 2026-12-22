import { describe, expect, it } from 'vitest';
import { CHECK_RULES, checkBlocked, type CheckFacts } from './checks';

const DAY = 86_400_000;
const NOW = Date.parse('2030-03-01T12:00:00.000Z');
const facts = (over: Partial<CheckFacts> = {}): CheckFacts => ({ mode: 'standard', focusProfile: false, calibration: 'early_hint', unrated: CHECK_RULES.unratedMin, history: [], now: NOW, ...over });
const started = (daysAgo: number, today = false) => ({ traitId: 'calibration' as const, outcome: 'started' as const, at: NOW - daysAgo * DAY, today });
const skipped = (daysAgo: number, today = false) => ({ traitId: 'calibration' as const, outcome: 'skipped' as const, at: NOW - daysAgo * DAY, today });

describe('"Need more information" checks', () => {
  it('is offered when the learner keeps passing up the "how sure" pick and calibration has not settled', () => {
    expect(checkBlocked(facts())).toBeNull();
    expect(checkBlocked(facts({ mode: 'deep', calibration: 'unknown' }))).toBeNull();
  });

  it('is never offered without a profile, in a Quick session, with the Focus profile, or once the trait is settled', () => {
    expect(checkBlocked(facts({ calibration: null }))).toBe('no_profile');
    expect(checkBlocked(facts({ mode: 'quick' }))).toBe('quick_session');
    expect(checkBlocked(facts({ focusProfile: true }))).toBe('focus_profile');
    expect(checkBlocked(facts({ calibration: 'settled' }))).toBe('settled');
  });

  it('leaves alone a learner whose ordinary reviews are settling it', () => {
    expect(checkBlocked(facts({ unrated: CHECK_RULES.unratedMin - 1 }))).toBe('still_settling');
  });

  it('comes at most once a day and three times in seven days', () => {
    expect(checkBlocked(facts({ history: [started(0, true)] }))).toBe('one_a_day');
    expect(checkBlocked(facts({ history: [skipped(0, true)] }))).toBe('one_a_day');
    expect(checkBlocked(facts({ history: [started(1), started(3), started(6)] }))).toBe('three_a_week');
    expect(checkBlocked(facts({ history: [started(1), started(3), started(7.5)] }))).toBeNull();
  });

  it('stays away for seven days after a skip', () => {
    expect(checkBlocked(facts({ history: [skipped(6.9)] }))).toBe('skipped');
    expect(checkBlocked(facts({ history: [skipped(7.1)] }))).toBeNull();
  });
});
