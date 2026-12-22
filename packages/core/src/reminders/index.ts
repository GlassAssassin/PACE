// The daily reminder (Phase 6, Part 6a): the rule for when one may be shown, and its words.
//
// Only the installed app can show one, because only it can stay running. This file decides; it shows
// nothing and reads no clock of its own. The rule, in order:
//
//   1. Off by default. Nothing happens for a profile that has not turned it on.
//   2. Nothing before the time of day the learner chose, by the clock of the profile's own timezone.
//   3. One decision a day. Once a day is settled (a reminder was shown, or there was nothing to remind
//      about), nothing more happens until the next day.
//   4. Never during a session that is under way. The rule waits, and looks again later.
//   5. Only when reviews are due. If none are due at the first quiet moment after the chosen time, the
//      day is settled without a reminder: one that turned up hours later would be a surprise.
//
// The words carry no count, no streak, nothing about what was missed and nothing about what the
// reviews are on (spec/00-overview §14, "No gamification").

/** A profile's reminder setting, as it is stored in the profile's settings. */
export interface ReminderSettings {
  enabled: boolean;
  /** The time of day, "HH:MM" on a 24-hour clock, in the profile's timezone. */
  time: string;
}

export const DEFAULT_REMINDER: ReminderSettings = { enabled: false, time: '18:00' };

/** How long after the learner's last action in the app a session still counts as under way. */
export const REMINDER_QUIET_MS = 10 * 60_000;

/** How often the installed app asks whether a reminder is due. */
export const REMINDER_POLL_MS = 20_000;

/** Minutes after midnight for "HH:MM", or null when the text is not a time of day. */
export function reminderMinutes(time: unknown): number | null {
  if (typeof time !== 'string') return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Reads a stored setting. Anything that is not a well-formed setting reads as the default: off. */
export function readReminder(stored: unknown): ReminderSettings {
  if (!stored || typeof stored !== 'object') return { ...DEFAULT_REMINDER };
  const { enabled, time } = stored as Record<string, unknown>;
  if (reminderMinutes(time) === null) return { ...DEFAULT_REMINDER };
  return { enabled: enabled === true, time: time as string };
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function clockFormatter(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone);
  if (!f) {
    const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
    try {
      f = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: timezone });
    } catch {
      // An unknown zone reads as UTC, as the rest of the app does (`localDay`).
      f = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: 'UTC' });
    }
    formatters.set(timezone, f);
  }
  return f;
}

/** The calendar day and the minutes after midnight, on the wall clock of an IANA timezone. */
export function localClock(now: number, timezone: string): { day: string; minutes: number } {
  const parts = clockFormatter(timezone).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)!.value;
  return { day: `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`, minutes: (Number(part('hour')) % 24) * 60 + Number(part('minute')) };
}

export interface ReminderInput {
  settings: ReminderSettings;
  /** The current time, epoch milliseconds. */
  now: number;
  /** The profile's timezone. */
  timezone: string;
  /** The local day that was last settled for this profile ("YYYY-MM-DD"), or null. */
  settledDay: string | null;
  /** When the learner last did something in the app as this profile (epoch milliseconds), or null. */
  lastActionAt: number | null;
  /** The app's window is in front of the learner right now. */
  windowFront: boolean;
  /** A timed exam of this profile is running. */
  examRunning: boolean;
  /** Whether reviews are due now. Asked only when everything else allows a reminder, because it is the costly part. */
  reviewsDue: () => boolean;
}

export type ReminderDecision =
  /** Do nothing now; nothing is recorded. */
  | { action: 'none'; why: 'off' | 'before_time' | 'settled' }
  /** A session is under way: look again later, the same day. */
  | { action: 'wait'; why: 'in_session' }
  /** Nothing to remind about: the day is settled without a reminder. */
  | { action: 'settle'; why: 'nothing_due'; day: string }
  /** Show the reminder and settle the day. */
  | { action: 'notify'; day: string };

/** Is a session under way? The window is in front, a timed exam is running, or the learner did something a moment ago. */
export function sessionUnderWay(input: Pick<ReminderInput, 'now' | 'lastActionAt' | 'windowFront' | 'examRunning'>): boolean {
  if (input.windowFront || input.examRunning) return true;
  return input.lastActionAt !== null && input.now - input.lastActionAt < REMINDER_QUIET_MS;
}

/** What to do about one profile's reminder right now. */
export function reminderDecision(input: ReminderInput): ReminderDecision {
  const at = reminderMinutes(input.settings.time);
  if (!input.settings.enabled || at === null) return { action: 'none', why: 'off' };
  const clock = localClock(input.now, input.timezone);
  if (clock.minutes < at) return { action: 'none', why: 'before_time' };
  if (input.settledDay === clock.day) return { action: 'none', why: 'settled' };
  if (sessionUnderWay(input)) return { action: 'wait', why: 'in_session' };
  return input.reviewsDue() ? { action: 'notify', day: clock.day } : { action: 'settle', why: 'nothing_due', day: clock.day };
}

export interface ReminderWords {
  title: string;
  body: string;
}

/**
 * The words of a reminder. The name is added only when several profiles share the computer, so it is
 * clear whose reminder it is; it is cut short, and it is the only thing about the learner the words hold.
 */
export function reminderWords(opts: { appName: string; displayName?: string | null; severalProfiles?: boolean }): ReminderWords {
  const name = (opts.displayName ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const body = opts.severalProfiles && name ? `${name}, your reviews are ready when you are.` : 'Your reviews are ready when you are.';
  return { title: opts.appName, body };
}

/** The words of the sample the learner can ask for, to see what a reminder looks like. */
export function sampleReminderWords(appName: string): ReminderWords {
  return { title: appName, body: 'This is what a reminder looks like. A real one says: your reviews are ready when you are.' };
}

/** The settings page's view of reminders. */
export interface DesktopSettingsDto {
  /** True only in the installed app, which can stay running and show a reminder. */
  installed: boolean;
  reminder: ReminderSettings;
  /** Keep running in the background when the window is closed. One setting for the whole app, not per profile. */
  keepRunning: boolean;
}

/** What the installed app's shell is told each time it asks. It holds nothing about what anyone is learning. */
export interface DesktopPollDto {
  keepRunning: boolean;
  notify: (ReminderWords & { kind: 'reminder' | 'sample' }) | null;
}
