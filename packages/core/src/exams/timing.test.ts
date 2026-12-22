import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  EXAM_GRACE_MS,
  EXAM_MIN_MINUTES,
  examAnnouncement,
  examAnnouncementPoints,
  examAnswerIsLate,
  examDeadline,
  examPauseLimits,
  examPauseRefusal,
  examTimeAllowed,
  examTimeIsUp,
  examTimeLeft,
  minutesInWords,
  pausedInWords,
  pauseExamClock,
  pauseLeftInWords,
  pauseRuleInWords,
  readExamClock,
  resumeExamClock,
  settleExamClock,
  timeLeftInWords,
  type ExamClockState,
  type ExamPauseLimits,
} from './timing';

const MIN = 60_000;
const policy = { max_total_minutes: 45 };
const items = (...minutes: number[]) => minutes.map((est_minutes) => ({ est_minutes }));

describe('the time allowed for an exam', () => {
  it('is one and a half times the planned minutes when there is no accommodation', () => {
    expect(examTimeAllowed(items(3, 3, 3, 1), policy)).toEqual({ planned_minutes: 10, standard_minutes: 15, allowed_minutes: 15, extended_time: false, grace_ms: EXAM_GRACE_MS, max_pauses: 0, pause_minutes: 0 });
    expect(examTimeAllowed(items(4, 4, 4), policy)?.allowed_minutes).toBe(18);
  });

  it('rounds a part of a minute up, never down', () => {
    // 7 planned minutes is 10.5 allowed: the learner gets 11.
    expect(examTimeAllowed(items(3, 3, 1), policy)?.allowed_minutes).toBe(11);
    // 2.5 planned minutes each: 7.5 planned, 11.25 allowed, so 12.
    expect(examTimeAllowed(items(2.5, 2.5, 2.5), policy)).toMatchObject({ planned_minutes: 7.5, allowed_minutes: 12 });
    // A whole number of minutes stays as it is, whatever floating point makes of the sum.
    expect(examTimeAllowed(items(0.1, 0.2, 3.7, 4), policy)?.allowed_minutes).toBe(12);
    expect(examTimeAllowed(items(1.1, 1.1, 1.1, 0.7), policy)?.allowed_minutes).toBe(6);
  });

  it('gives extra time as half as long again, rounded up', () => {
    expect(examTimeAllowed(items(3, 3, 3, 1), policy, { extendedTime: true })).toEqual({ planned_minutes: 10, standard_minutes: 15, allowed_minutes: 23, extended_time: true, grace_ms: EXAM_GRACE_MS, max_pauses: 0, pause_minutes: 0 });
    expect(examTimeAllowed(items(4, 4, 4), policy, { extendedTime: true })?.allowed_minutes).toBe(27);
    // Extra time is always more than the standard time.
    for (const planned of [1, 2, 3.4, 7, 12, 29, 30, 44]) {
      const standard = examTimeAllowed(items(planned), policy)!;
      const extended = examTimeAllowed(items(planned), policy, { extendedTime: true })!;
      expect(extended.standard_minutes).toBe(standard.allowed_minutes);
      expect(extended.allowed_minutes).toBeGreaterThan(standard.allowed_minutes);
      expect(extended.allowed_minutes).toBe(Math.ceil(standard.allowed_minutes * 1.5));
    }
  });

  it('has no clock when the sitting is untimed, whatever else is set', () => {
    expect(examTimeAllowed(items(3, 3), policy, { untimed: true })).toBeNull();
    expect(examTimeAllowed(items(3, 3), policy, { untimed: true, extendedTime: true })).toBeNull();
    expect(examDeadline(1_000, null)).toBeNull();
    expect(examTimeLeft(null, 5_000)).toBeNull();
    expect(examTimeIsUp(null, Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(examAnswerIsLate(null, Number.MAX_SAFE_INTEGER)).toBe(false);
  });

  it('never goes under the shortest sitting, even for an exam with one item', () => {
    expect(examTimeAllowed(items(1), policy)).toMatchObject({ planned_minutes: 1, standard_minutes: EXAM_MIN_MINUTES, allowed_minutes: EXAM_MIN_MINUTES });
    expect(examTimeAllowed(items(1), policy, { extendedTime: true })?.allowed_minutes).toBe(8);
    expect(examTimeAllowed(items(4), policy)?.allowed_minutes).toBe(6);
    // Nothing planned at all, or a nonsense estimate, still gives the shortest sitting.
    expect(examTimeAllowed([], policy)?.allowed_minutes).toBe(EXAM_MIN_MINUTES);
    expect(examTimeAllowed(items(-3, Number.NaN), policy)).toMatchObject({ planned_minutes: 0, allowed_minutes: EXAM_MIN_MINUTES });
  });

  it("stops the standard time at the policy's limit, and lets extra time go past it", () => {
    expect(examTimeAllowed(items(20, 20), policy)).toMatchObject({ planned_minutes: 40, standard_minutes: 45, allowed_minutes: 45 });
    expect(examTimeAllowed(items(30), policy)?.allowed_minutes).toBe(45);
    expect(examTimeAllowed(items(20, 20), policy, { extendedTime: true })).toMatchObject({ standard_minutes: 45, allowed_minutes: 68 });
    expect(examTimeAllowed(items(10, 10), { max_total_minutes: 20 })?.allowed_minutes).toBe(20);
    // A policy limit below the shortest sitting does not shorten it.
    expect(examTimeAllowed(items(2), { max_total_minutes: 3 })?.allowed_minutes).toBe(EXAM_MIN_MINUTES);
  });
});

describe('the deadline and the grace', () => {
  const start = 1_700_000_000_000;
  const timing = examTimeAllowed(items(4, 4, 4), policy)!;
  const deadline = examDeadline(start, timing)!;

  it('puts the deadline the time allowed after the start', () => {
    expect(deadline).toBe(start + 18 * MIN);
    expect(examTimeLeft(deadline, start)).toBe(18 * MIN);
    expect(examTimeLeft(deadline, start + 7 * MIN + 30_000)).toBe(10 * MIN + 30_000);
    // Never below zero, and the grace is no part of the time left.
    expect(examTimeLeft(deadline, deadline)).toBe(0);
    expect(examTimeLeft(deadline, deadline + 5_000)).toBe(0);
  });

  it('says the time is up from the deadline on, and not a moment before', () => {
    expect(examTimeIsUp(deadline, deadline - 1)).toBe(false);
    expect(examTimeIsUp(deadline, deadline)).toBe(true);
    expect(examTimeIsUp(deadline, deadline + 1)).toBe(true);
  });

  it('takes an answer up to the end of the grace, and refuses it one millisecond later', () => {
    expect(examAnswerIsLate(deadline, deadline - 1)).toBe(false);
    expect(examAnswerIsLate(deadline, deadline)).toBe(false);
    expect(examAnswerIsLate(deadline, deadline + EXAM_GRACE_MS - 1)).toBe(false);
    expect(examAnswerIsLate(deadline, deadline + EXAM_GRACE_MS)).toBe(false);
    expect(examAnswerIsLate(deadline, deadline + EXAM_GRACE_MS + 1)).toBe(true);
    // The grace a sitting was started with is the one that counts.
    expect(examAnswerIsLate(deadline, deadline + 1, 0)).toBe(true);
    expect(examAnswerIsLate(deadline, deadline, 0)).toBe(false);
  });
});

describe('the time left, in words', () => {
  it('cuts to whole minutes and names the last one', () => {
    expect(timeLeftInWords(18 * MIN)).toBe('About 18 minutes left');
    expect(timeLeftInWords(18 * MIN - 1)).toBe('About 17 minutes left');
    expect(timeLeftInWords(MIN)).toBe('About 1 minute left');
    expect(timeLeftInWords(MIN - 1)).toBe('Less than a minute left');
    expect(timeLeftInWords(1)).toBe('Less than a minute left');
    expect(timeLeftInWords(0)).toBe('The time is up');
    expect(minutesInWords(1)).toBe('1 minute');
    expect(minutesInWords(27)).toBe('27 minutes');
  });

  it('is said aloud at a few fixed points only', () => {
    expect(examAnnouncementPoints(18 * MIN).map((p) => p.kind)).toEqual(['half', 'five', 'one', 'up']);
    // Half-time five and a half minutes from the end would be said seconds before "five minutes left".
    expect(examAnnouncementPoints(11 * MIN).map((p) => p.kind)).toEqual(['five', 'one', 'up']);
    // A ten-minute sitting's half-time is its five-minute point: said once.
    expect(examAnnouncementPoints(10 * MIN).map((p) => p.kind)).toEqual(['half', 'one', 'up']);
    expect(examAnnouncementPoints(5 * MIN).map((p) => p.kind)).toEqual(['half', 'one', 'up']);
  });

  it('speaks when a point is passed, once, and stays quiet otherwise', () => {
    const allowed = 18 * MIN;
    expect(examAnnouncement(allowed, 18 * MIN, 17 * MIN)).toBeNull();
    expect(examAnnouncement(allowed, 9 * MIN + 500, 9 * MIN - 500)).toEqual({ kind: 'half', text: 'Half the time has gone. About 9 minutes left.' });
    // The same point is not passed twice.
    expect(examAnnouncement(allowed, 9 * MIN - 500, 9 * MIN - 1500)).toBeNull();
    expect(examAnnouncement(allowed, 5 * MIN + 1, 5 * MIN)?.kind).toBe('five');
    expect(examAnnouncement(allowed, MIN + 1, MIN - 1)?.text).toContain('One minute left');
    expect(examAnnouncement(allowed, 900, 0)?.kind).toBe('up');
    // Opening the page with four minutes left says nothing about half-time or five minutes.
    expect(examAnnouncement(allowed, 4 * MIN, 4 * MIN - 1000)).toBeNull();
    // A page that slept through several points says only the latest.
    expect(examAnnouncement(allowed, 12 * MIN, 30_000)?.kind).toBe('one');
    expect(examAnnouncement(allowed, 12 * MIN, 0)?.kind).toBe('up');
  });
});

describe('how much pause a sitting may have', () => {
  const rule = { max_total_minutes: 45, max_pauses: 2, max_pause_minutes: 10 };

  it('takes the number of pauses and their total length from the policy', () => {
    expect(examTimeAllowed(items(3, 3, 3, 1), rule)).toMatchObject({ allowed_minutes: 15, max_pauses: 2, pause_minutes: 10 });
    expect(examPauseLimits(examTimeAllowed(items(3, 3, 3, 1), rule))).toEqual({ maxPauses: 2, allowanceMs: 10 * MIN });
  });

  it('gives half as much pause time again with extra time, rounded up, and no more pauses', () => {
    expect(examTimeAllowed(items(3, 3, 3, 1), rule, { extendedTime: true })).toMatchObject({ allowed_minutes: 23, max_pauses: 2, pause_minutes: 15 });
    // Seven minutes becomes ten and a half, so eleven: a part of a minute is never taken away.
    expect(examTimeAllowed(items(3), { ...rule, max_pause_minutes: 7 }, { extendedTime: true })).toMatchObject({ pause_minutes: 11 });
  });

  it('gives no pause when the policy has no rule for one, or either figure is nothing', () => {
    expect(examTimeAllowed(items(3), { max_total_minutes: 45 })).toMatchObject({ max_pauses: 0, pause_minutes: 0 });
    expect(examTimeAllowed(items(3), { ...rule, max_pauses: 0 })).toMatchObject({ max_pauses: 0, pause_minutes: 0 });
    expect(examTimeAllowed(items(3), { ...rule, max_pause_minutes: 0 }, { extendedTime: true })).toMatchObject({ max_pauses: 0, pause_minutes: 0 });
    expect(examTimeAllowed(items(3), { ...rule, max_pauses: Number.NaN, max_pause_minutes: -4 })).toMatchObject({ max_pauses: 0, pause_minutes: 0 });
    // A sitting started before pauses existed stored no rule; one with no clock has no timing at all.
    expect(examPauseLimits({})).toEqual({ maxPauses: 0, allowanceMs: 0 });
    expect(examPauseLimits(null)).toEqual({ maxPauses: 0, allowanceMs: 0 });
  });
});

describe('a paused clock', () => {
  /** A fifteen-minute sitting that started at zero, with two pauses and ten minutes of pause in all. */
  const START = 1_000_000;
  const at = (minutes: number) => START + minutes * MIN;
  const limits: ExamPauseLimits = { maxPauses: 2, allowanceMs: 10 * MIN };
  const fresh: ExamClockState = { deadlineAt: at(15), pausedAt: null, pauseCount: 0, pausedMs: 0 };

  it('stands still while paused and starts again with exactly the time that was left', () => {
    const paused = pauseExamClock(fresh, limits, at(5));
    expect(paused).toEqual({ deadlineAt: at(15), pausedAt: at(5), pauseCount: 1, pausedMs: 0 });
    // Three minutes into the pause: ten minutes on the exam's clock, as when it began; seven of pause left.
    expect(readExamClock(paused, limits, at(8))).toMatchObject({ paused: true, remainingMs: 10 * MIN, pauseLeftMs: 7 * MIN, pausesLeft: 1, canPause: false, pausedMs: 3 * MIN });
    const resumed = resumeExamClock(paused, limits, at(8));
    expect(resumed).toEqual({ deadlineAt: at(18), pausedAt: null, pauseCount: 1, pausedMs: 3 * MIN });
    expect(readExamClock(resumed, limits, at(8))).toMatchObject({ paused: false, remainingMs: 10 * MIN, pauseLeftMs: 7 * MIN, pausesLeft: 1, canPause: true, pausedMs: 3 * MIN });
    // From there the clock runs as any other.
    expect(readExamClock(resumed, limits, at(12)).remainingMs).toBe(6 * MIN);
    expect(examTimeIsUp(resumed.deadlineAt, at(18))).toBe(true);
    expect(examAnswerIsLate(resumed.deadlineAt, at(18) + EXAM_GRACE_MS)).toBe(false);
    expect(examAnswerIsLate(resumed.deadlineAt, at(18) + EXAM_GRACE_MS + 1)).toBe(true);
  });

  it('is not over when its first deadline passes during a pause', () => {
    const paused = pauseExamClock(fresh, limits, at(14));
    // Five minutes later the first deadline and its grace are behind, and one minute is still on the clock.
    const reading = readExamClock(paused, limits, at(19));
    expect(reading).toMatchObject({ paused: true, remainingMs: MIN, pauseLeftMs: 5 * MIN });
    expect(reading.state).toEqual(paused);
    const resumed = resumeExamClock(paused, limits, at(19));
    expect(resumed.deadlineAt).toBe(at(20));
    expect(examTimeIsUp(resumed.deadlineAt, at(19))).toBe(false);
    expect(readExamClock(resumed, limits, at(19)).remainingMs).toBe(MIN);
  });

  it('moves a deadline that includes extra time by the pause, and the pause has its own extra time', () => {
    const timing = examTimeAllowed(items(3, 3, 3, 1), { max_total_minutes: 45, max_pauses: 2, max_pause_minutes: 10 }, { extendedTime: true })!;
    const extra = examPauseLimits(timing);
    expect(extra).toEqual({ maxPauses: 2, allowanceMs: 15 * MIN });
    const state: ExamClockState = { deadlineAt: examDeadline(START, timing), pausedAt: null, pauseCount: 0, pausedMs: 0 };
    expect(state.deadlineAt).toBe(at(23));
    // Twelve minutes of pause: past the ten a learner without extra time would have.
    const resumed = resumeExamClock(pauseExamClock(state, extra, at(20)), extra, at(32));
    expect(resumed).toEqual({ deadlineAt: at(35), pausedAt: null, pauseCount: 1, pausedMs: 12 * MIN });
    expect(readExamClock(resumed, extra, at(32))).toMatchObject({ remainingMs: 3 * MIN, pauseLeftMs: 3 * MIN, canPause: true });
  });

  it('ends a pause that reaches its limit, at the limit: the clock starts again by itself', () => {
    const paused = pauseExamClock(fresh, limits, at(5));
    // One millisecond short of ten minutes it is still paused.
    expect(settleExamClock(paused, limits, at(15) - 1)).toBe(paused);
    expect(readExamClock(paused, limits, at(15) - 1)).toMatchObject({ paused: true, remainingMs: 10 * MIN, pauseLeftMs: 1 });
    // At ten minutes it is over, whoever looks and whenever: the deadline moved by ten minutes, not by how long nobody looked.
    const over = { deadlineAt: at(25), pausedAt: null, pauseCount: 1, pausedMs: 10 * MIN };
    expect(settleExamClock(paused, limits, at(15))).toEqual(over);
    expect(settleExamClock(paused, limits, at(19))).toEqual(over);
    expect(settleExamClock(paused, limits, at(15) + 3 * 86_400_000)).toEqual(over);
    // Four minutes after the limit, four minutes of the exam's time have gone.
    expect(readExamClock(paused, limits, at(19))).toMatchObject({ paused: false, remainingMs: 6 * MIN, pauseLeftMs: 0, canPause: false, pausedMs: 10 * MIN });
    // "Carry on" from a page that still showed the pause adds nothing.
    expect(resumeExamClock(paused, limits, at(19))).toEqual(over);
    // Settling a settled clock, a running one, or one with no deadline changes nothing.
    expect(settleExamClock(over, limits, at(40))).toBe(over);
    expect(settleExamClock(fresh, limits, at(40))).toBe(fresh);
    const untimed: ExamClockState = { deadlineAt: null, pausedAt: null, pauseCount: 0, pausedMs: 0 };
    expect(settleExamClock(untimed, limits, at(40))).toBe(untimed);
  });

  it('gives a second pause only what is left of the pause time', () => {
    const once = resumeExamClock(pauseExamClock(fresh, limits, at(2)), limits, at(9));
    expect(once).toEqual({ deadlineAt: at(22), pausedAt: null, pauseCount: 1, pausedMs: 7 * MIN });
    const twice = pauseExamClock(once, limits, at(10));
    expect(twice).toMatchObject({ pausedAt: at(10), pauseCount: 2 });
    expect(readExamClock(twice, limits, at(12))).toMatchObject({ paused: true, remainingMs: 12 * MIN, pauseLeftMs: MIN, pausesLeft: 0 });
    // Three minutes were left, so it ends by itself at the thirteenth minute.
    expect(settleExamClock(twice, limits, at(13))).toEqual({ deadlineAt: at(25), pausedAt: null, pauseCount: 2, pausedMs: 10 * MIN });
  });

  it('refuses a pause that is not there to be had, and counts nothing for it', () => {
    expect(examPauseRefusal(fresh, limits, at(5))).toBeNull();
    // No clock, already paused, the time up, both pauses taken, the pause time used, and a sitting with no pause at all.
    expect(examPauseRefusal({ ...fresh, deadlineAt: null }, limits, at(5))).toBe('untimed');
    const paused = pauseExamClock(fresh, limits, at(5));
    expect(examPauseRefusal(paused, limits, at(6))).toBe('paused');
    expect(pauseExamClock(paused, limits, at(6))).toBe(paused);
    expect(examPauseRefusal(fresh, limits, at(15) - 1)).toBeNull();
    expect(examPauseRefusal(fresh, limits, at(15))).toBe('time_up');
    expect(pauseExamClock(fresh, limits, at(15))).toBe(fresh);
    expect(examPauseRefusal({ ...fresh, pauseCount: 2, pausedMs: 2 * MIN, deadlineAt: at(17) }, limits, at(5))).toBe('none_left');
    expect(examPauseRefusal({ ...fresh, pauseCount: 1, pausedMs: 10 * MIN, deadlineAt: at(25) }, limits, at(5))).toBe('none_left');
    expect(examPauseRefusal(fresh, { maxPauses: 0, allowanceMs: 0 }, at(5))).toBe('none_left');
    // A pause whose limit has passed is over, so the next one is judged on what is left: here, nothing.
    expect(examPauseRefusal(paused, limits, at(16))).toBe('none_left');
    // Resuming a clock that is not paused changes nothing.
    expect(resumeExamClock(fresh, limits, at(5))).toBe(fresh);
  });

  it('never loses or adds time, whatever is paused, resumed or left alone, and whenever it is looked at', () => {
    const step = fc.record({ wait: fc.integer({ min: 0, max: 9 * MIN }), act: fc.constantFrom('pause', 'resume', 'look', 'nothing') });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 14 }), fc.constantFrom(limits, { maxPauses: 1, allowanceMs: 4 * MIN }, { maxPauses: 3, allowanceMs: 15 * MIN }, { maxPauses: 0, allowanceMs: 0 }), (steps, lim) => {
        let state = fresh;
        let now = START;
        for (const s of steps) {
          const before = readExamClock(state, lim, now);
          now += s.wait;
          const after = readExamClock(state, lim, now);
          // Time not spent paused is exam time: what is left is the time allowed, less the time since the start that was not a pause.
          expect(after.remainingMs).toBe(Math.max(0, at(15) - now + after.pausedMs));
          // Time left never grows, and pause time used never shrinks or passes its limit.
          expect(after.remainingMs!).toBeLessThanOrEqual(before.remainingMs!);
          expect(after.pausedMs).toBeGreaterThanOrEqual(before.pausedMs);
          expect(after.pausedMs).toBeLessThanOrEqual(lim.allowanceMs);
          expect(after.pauseLeftMs).toBe(lim.allowanceMs - after.pausedMs);
          if (s.act === 'pause') state = pauseExamClock(state, lim, now);
          else if (s.act === 'resume') state = resumeExamClock(state, lim, now);
          else if (s.act === 'look') state = settleExamClock(state, lim, now);
          const then = readExamClock(state, lim, now);
          // Pausing, carrying on or merely looking never changes what the clock reads at that moment.
          expect(then.remainingMs).toBe(after.remainingMs);
          expect(then.pausedMs).toBe(after.pausedMs);
          expect(state.pauseCount).toBeLessThanOrEqual(lim.maxPauses);
          // The stored deadline has moved by exactly the pauses that have ended.
          expect(then.state.deadlineAt).toBe(at(15) + then.state.pausedMs);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('says a pause in plain words', () => {
    expect(pauseRuleInWords(2, 10)).toBe('twice, for up to 10 minutes in all');
    expect(pauseRuleInWords(1, 1)).toBe('once, for up to 1 minute in all');
    expect(pauseRuleInWords(3, 15)).toBe('3 times, for up to 15 minutes in all');
    expect(pauseLeftInWords(7 * MIN + 59_000)).toBe('About 7 minutes of pause left');
    expect(pauseLeftInWords(MIN)).toBe('About 1 minute of pause left');
    expect(pauseLeftInWords(MIN - 1)).toBe('Less than a minute of pause left');
    expect(pauseLeftInWords(0)).toBe('Less than a minute of pause left');
    expect(pausedInWords(0, 0)).toBe('');
    expect(pausedInWords(1, 20_000)).toBe('You paused once, for less than a minute in all. The clock stood still meanwhile.');
    expect(pausedInWords(1, 3 * MIN)).toBe('You paused once, for about 3 minutes in all. The clock stood still meanwhile.');
    expect(pausedInWords(2, 10 * MIN)).toBe('You paused twice, for about 10 minutes in all. The clock stood still meanwhile.');
    expect(pausedInWords(3, 90_000)).toBe('You paused 3 times, for about 2 minutes in all. The clock stood still meanwhile.');
  });
});
