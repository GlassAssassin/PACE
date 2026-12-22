import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  DEFAULT_REMINDER,
  localClock,
  readReminder,
  reminderDecision,
  reminderMinutes,
  reminderWords,
  REMINDER_QUIET_MS,
  sampleReminderWords,
  sessionUnderWay,
  type ReminderInput,
} from './index';

// 21 November 2026, 18:30 in New York (UTC-5 in winter).
const NY = 'America/New_York';
const at = (hour: number, minute = 0, day = 21) => Date.UTC(2026, 10, day, hour + 5, minute);

const input = (over: Partial<ReminderInput> = {}): ReminderInput => ({
  settings: { enabled: true, time: '18:00' },
  now: at(18, 30),
  timezone: NY,
  settledDay: null,
  lastActionAt: null,
  windowFront: false,
  examRunning: false,
  reviewsDue: () => true,
  ...over,
});

describe('reminderMinutes', () => {
  it('reads a 24-hour time of day and nothing else', () => {
    expect(reminderMinutes('00:00')).toBe(0);
    expect(reminderMinutes('18:05')).toBe(18 * 60 + 5);
    expect(reminderMinutes('23:59')).toBe(23 * 60 + 59);
    for (const bad of ['24:00', '7:30', '18:60', '18.00', '', ' 18:00', '18:00 ', '6pm', null, undefined, 1800, {}]) expect(reminderMinutes(bad)).toBeNull();
  });
});

describe('readReminder', () => {
  it('is off by default', () => {
    expect(DEFAULT_REMINDER.enabled).toBe(false);
    expect(readReminder(undefined)).toEqual(DEFAULT_REMINDER);
    expect(readReminder(null)).toEqual(DEFAULT_REMINDER);
    expect(readReminder('on')).toEqual(DEFAULT_REMINDER);
  });

  it('reads a stored setting, and turns anything malformed off', () => {
    expect(readReminder({ enabled: true, time: '07:15' })).toEqual({ enabled: true, time: '07:15' });
    expect(readReminder({ enabled: false, time: '07:15' })).toEqual({ enabled: false, time: '07:15' });
    // Only a real `true` turns it on.
    expect(readReminder({ enabled: 'yes', time: '07:15' }).enabled).toBe(false);
    expect(readReminder({ enabled: 1, time: '07:15' }).enabled).toBe(false);
    // A time that cannot be read is not guessed at: the whole setting reads as off.
    expect(readReminder({ enabled: true, time: '25:00' })).toEqual(DEFAULT_REMINDER);
    expect(readReminder({ enabled: true })).toEqual(DEFAULT_REMINDER);
  });

  it('never hands back the shared default object', () => {
    const a = readReminder(undefined);
    a.enabled = true;
    expect(readReminder(undefined).enabled).toBe(false);
  });
});

describe('localClock', () => {
  it('gives the day and the minutes on the wall clock of the zone', () => {
    expect(localClock(at(18, 30), NY)).toEqual({ day: '2026-11-21', minutes: 18 * 60 + 30 });
    expect(localClock(Date.UTC(2026, 10, 21, 3, 15), NY)).toEqual({ day: '2026-11-20', minutes: 22 * 60 + 15 });
    expect(localClock(Date.UTC(2026, 10, 21, 23, 30), 'Asia/Tokyo')).toEqual({ day: '2026-11-22', minutes: 8 * 60 + 30 });
  });

  it('reads midnight as minute 0, not 24:00', () => {
    expect(localClock(Date.UTC(2026, 10, 21, 0, 0), 'UTC')).toEqual({ day: '2026-11-21', minutes: 0 });
    expect(localClock(at(0, 0), NY)).toEqual({ day: '2026-11-21', minutes: 0 });
  });

  it('falls back to UTC for a zone it does not know', () => {
    expect(localClock(Date.UTC(2026, 10, 21, 9, 5), 'Mars/Olympus')).toEqual({ day: '2026-11-21', minutes: 9 * 60 + 5 });
  });

  it('follows the clocks when they change', () => {
    // 8 March 2026: New York goes from UTC-5 to UTC-4 at 02:00.
    expect(localClock(Date.UTC(2026, 2, 8, 6, 30), NY).minutes).toBe(60 + 30);
    expect(localClock(Date.UTC(2026, 2, 8, 7, 30), NY).minutes).toBe(3 * 60 + 30);
  });
});

describe('sessionUnderWay', () => {
  it('is true while the window is in front or a timed exam runs', () => {
    expect(sessionUnderWay({ now: 0, lastActionAt: null, windowFront: true, examRunning: false })).toBe(true);
    expect(sessionUnderWay({ now: 0, lastActionAt: null, windowFront: false, examRunning: true })).toBe(true);
    expect(sessionUnderWay({ now: 0, lastActionAt: null, windowFront: false, examRunning: false })).toBe(false);
  });

  it('is true for ten minutes after the last thing the learner did', () => {
    const base = { windowFront: false, examRunning: false };
    expect(sessionUnderWay({ ...base, now: 1_000_000, lastActionAt: 1_000_000 })).toBe(true);
    expect(sessionUnderWay({ ...base, now: 1_000_000 + REMINDER_QUIET_MS - 1, lastActionAt: 1_000_000 })).toBe(true);
    expect(sessionUnderWay({ ...base, now: 1_000_000 + REMINDER_QUIET_MS, lastActionAt: 1_000_000 })).toBe(false);
  });
});

describe('reminderDecision', () => {
  it('does nothing while the reminder is off, and never asks about reviews', () => {
    const asked = { n: 0 };
    const due = () => (asked.n++, true);
    expect(reminderDecision(input({ settings: { enabled: false, time: '18:00' }, reviewsDue: due }))).toEqual({ action: 'none', why: 'off' });
    expect(reminderDecision(input({ settings: { enabled: true, time: 'soon' }, reviewsDue: due }))).toEqual({ action: 'none', why: 'off' });
    expect(asked.n).toBe(0);
  });

  it('does nothing before the chosen time, by the profile’s own clock', () => {
    expect(reminderDecision(input({ now: at(17, 59) }))).toEqual({ action: 'none', why: 'before_time' });
    expect(reminderDecision(input({ now: at(18, 0) }))).toEqual({ action: 'notify', day: '2026-11-21' });
    // The same moment is already past six in the evening in Tokyo and not yet in Los Angeles.
    expect(reminderDecision(input({ now: at(17, 59), timezone: 'Asia/Tokyo' })).action).toBe('none');
    expect(reminderDecision(input({ now: at(18, 30), timezone: 'America/Los_Angeles' }))).toEqual({ action: 'none', why: 'before_time' });
  });

  it('shows one when reviews are due, the time has come and nothing is under way', () => {
    expect(reminderDecision(input())).toEqual({ action: 'notify', day: '2026-11-21' });
  });

  it('settles the day without a reminder when nothing is due', () => {
    expect(reminderDecision(input({ reviewsDue: () => false }))).toEqual({ action: 'settle', why: 'nothing_due', day: '2026-11-21' });
  });

  it('does nothing more on a day that is settled, and starts again the next day', () => {
    const asked = { n: 0 };
    const due = () => (asked.n++, true);
    expect(reminderDecision(input({ settledDay: '2026-11-21', reviewsDue: due }))).toEqual({ action: 'none', why: 'settled' });
    expect(reminderDecision(input({ settledDay: '2026-11-21', now: at(23, 59), reviewsDue: due }))).toEqual({ action: 'none', why: 'settled' });
    expect(asked.n).toBe(0);
    // The next morning, before the time: nothing. At the time: a new decision.
    expect(reminderDecision(input({ settledDay: '2026-11-21', now: at(9, 0, 22) }))).toEqual({ action: 'none', why: 'before_time' });
    expect(reminderDecision(input({ settledDay: '2026-11-21', now: at(18, 0, 22) }))).toEqual({ action: 'notify', day: '2026-11-22' });
  });

  it('waits during a session, without settling the day and without asking about reviews', () => {
    const asked = { n: 0 };
    const due = () => (asked.n++, true);
    expect(reminderDecision(input({ windowFront: true, reviewsDue: due }))).toEqual({ action: 'wait', why: 'in_session' });
    expect(reminderDecision(input({ examRunning: true, reviewsDue: due }))).toEqual({ action: 'wait', why: 'in_session' });
    expect(reminderDecision(input({ lastActionAt: at(18, 25), reviewsDue: due }))).toEqual({ action: 'wait', why: 'in_session' });
    expect(asked.n).toBe(0);
    // Ten quiet minutes later it may be shown.
    expect(reminderDecision(input({ lastActionAt: at(18, 20), reviewsDue: due }))).toEqual({ action: 'notify', day: '2026-11-21' });
  });

  it('never shows two on one day, whatever happens in between (a day replayed minute by minute)', () => {
    fc.assert(
      fc.property(
        fc.record({
          time: fc.tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 })),
          // For each of the day's 1,440 minutes: is the window in front, did the learner act, are reviews due.
          front: fc.array(fc.boolean(), { minLength: 24, maxLength: 24 }),
          acts: fc.array(fc.integer({ min: 0, max: 1439 }), { maxLength: 12 }),
          dueFrom: fc.integer({ min: 0, max: 1600 }),
        }),
        ({ time, front, acts, dueFrom }) => {
          const settings = { enabled: true, time: `${String(time[0]).padStart(2, '0')}:${String(time[1]).padStart(2, '0')}` };
          const start = Date.UTC(2026, 10, 21);
          let settledDay: string | null = null;
          let lastActionAt: number | null = null;
          let shown = 0;
          for (let minute = 0; minute < 1440; minute++) {
            const now = start + minute * 60_000;
            if (acts.includes(minute)) lastActionAt = now;
            const windowFront = front[Math.floor(minute / 60)]!;
            const d = reminderDecision({ settings, now, timezone: 'UTC', settledDay, lastActionAt, windowFront, examRunning: false, reviewsDue: () => minute >= dueFrom });
            if (d.action === 'notify') {
              shown++;
              // Never before the chosen time, never with the window in front, never within ten minutes of an action, only with reviews due.
              expect(minute).toBeGreaterThanOrEqual(time[0] * 60 + time[1]);
              expect(windowFront).toBe(false);
              if (lastActionAt !== null) expect(now - lastActionAt).toBeGreaterThanOrEqual(REMINDER_QUIET_MS);
              expect(minute).toBeGreaterThanOrEqual(dueFrom);
            }
            if (d.action === 'notify' || d.action === 'settle') settledDay = d.day;
          }
          expect(shown).toBeLessThanOrEqual(1);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe('the words', () => {
  const all = [
    reminderWords({ appName: 'PACE' }),
    reminderWords({ appName: 'PACE', displayName: 'Sam', severalProfiles: true }),
    reminderWords({ appName: 'PACE', displayName: 'Sam', severalProfiles: false }),
    sampleReminderWords('PACE'),
  ];

  it('say that reviews are ready, and whose only when several people share the computer', () => {
    expect(all[0]).toEqual({ title: 'PACE', body: 'Your reviews are ready when you are.' });
    expect(all[1]).toEqual({ title: 'PACE', body: 'Sam, your reviews are ready when you are.' });
    expect(all[2]!.body).toBe('Your reviews are ready when you are.');
    // No name to give: the plain line.
    expect(reminderWords({ appName: 'PACE', displayName: '   ', severalProfiles: true }).body).toBe('Your reviews are ready when you are.');
  });

  it('carry no count, no streak and no pressure', () => {
    for (const words of all) {
      const text = `${words.title} ${words.body}`;
      expect(text).not.toMatch(/\d/);
      expect(text).not.toMatch(/streak|missed|overdue|behind|late|hurry|don.t forget|forget|lose|still|waiting|only|keep it up|today.s goal|%/i);
    }
  });

  it('keep a long name short and on one line', () => {
    const words = reminderWords({ appName: 'PACE', displayName: `A\nvery ${'long '.repeat(30)}name`, severalProfiles: true });
    expect(words.body).not.toContain('\n');
    expect(words.body.length).toBeLessThan(90);
  });
});
