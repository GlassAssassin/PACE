// How long a level exam lasts, and what the clock means (prompt 09, rule 7: "the app adds them up
// and adjusts for accommodations such as extended time"). Plain arithmetic: nothing here reads a
// clock by itself, and no model decides how long anyone gets. The server holds the start and the
// deadline; the browser only shows what the server says.
import type { ExamPolicyJson, ExamTimingJson } from '@pace/db';

/**
 * The questions' planned minutes are estimates of a typical answer, so the time allowed is one and
 * a half times their total: enough to think, and still a limit.
 */
export const EXAM_TIME_SLACK = 1.5;
/** No sitting is shorter than this, however small the exam. */
export const EXAM_MIN_MINUTES = 5;
/** "Extra time on anything timed": half as long again, the usual arrangement. */
export const EXTENDED_TIME_FACTOR = 1.5;
/**
 * An answer already on its way when the time ends is still taken for this long after the deadline.
 * It covers the trip from the browser to the server and the last save of what was being typed;
 * it is not shown as time left.
 */
export const EXAM_GRACE_MS = 15_000;

const MINUTE_MS = 60_000;
/** Guards a round-up against floating-point noise: 18.000000001 minutes is 18, not 19. */
const EPSILON = 1e-9;
const ceilMinutes = (minutes: number): number => Math.ceil(minutes - EPSILON);

export interface ExamTimeInput {
  /** The learner has "extra time on anything timed" switched on. */
  extendedTime?: boolean;
  /** The sitting has no clock at all. Nothing in this build sets it; a sitting from before exams were timed is read this way. */
  untimed?: boolean;
}

/**
 * The time allowed for one sitting, or null for a sitting with no clock.
 * - The planned minutes are the questions' `est_minutes`, added up by code.
 * - Standard time is the planned minutes times `EXAM_TIME_SLACK`, rounded up to a whole minute,
 *   never under `EXAM_MIN_MINUTES` and never over the policy's `max_total_minutes`.
 * - Extra time multiplies the standard time by `EXTENDED_TIME_FACTOR`, rounded up to a whole
 *   minute. It is applied after the policy's cap, so it may go past it: the cap limits how long an
 *   exam is planned to be, never how long an accommodation may make it.
 * Every rounding goes up: a part of a minute is never taken from the learner.
 */
export function examTimeAllowed(items: readonly { est_minutes: number }[], policy: Pick<ExamPolicyJson, 'max_total_minutes' | 'max_pauses' | 'max_pause_minutes'>, learner: ExamTimeInput = {}): ExamTimingJson | null {
  if (learner.untimed) return null;
  const planned = items.reduce((sum, item) => sum + (Number.isFinite(item.est_minutes) && item.est_minutes > 0 ? item.est_minutes : 0), 0);
  const cap = Math.max(EXAM_MIN_MINUTES, Math.floor(policy.max_total_minutes));
  const standard = Math.min(cap, Math.max(EXAM_MIN_MINUTES, ceilMinutes(planned * EXAM_TIME_SLACK)));
  const extended = learner.extendedTime === true;
  return {
    planned_minutes: Math.round(planned * 100) / 100,
    standard_minutes: standard,
    allowed_minutes: extended ? ceilMinutes(standard * EXTENDED_TIME_FACTOR) : standard,
    extended_time: extended,
    grace_ms: EXAM_GRACE_MS,
    ...pauseAllowance(policy, extended),
  };
}

/**
 * The pauses one sitting may have, fixed when it starts like the time allowed. The number of
 * pauses is the policy's. Their total length is the policy's minutes, and half as long again
 * (rounded up) with extra time: "extra time on anything timed" covers a timed pause too. A policy
 * with no pause rule, or with either figure at zero, gives no pause at all.
 */
function pauseAllowance(policy: Pick<ExamPolicyJson, 'max_pauses' | 'max_pause_minutes'>, extended: boolean): Required<Pick<ExamTimingJson, 'max_pauses' | 'pause_minutes'>> {
  const whole = (n: number | undefined): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
  const times = whole(policy.max_pauses);
  const minutes = whole(policy.max_pause_minutes);
  if (times === 0 || minutes === 0) return { max_pauses: 0, pause_minutes: 0 };
  return { max_pauses: times, pause_minutes: extended ? ceilMinutes(minutes * EXTENDED_TIME_FACTOR) : minutes };
}

/** When the time allowed ends, for a sitting that started at `startedAt`. Null when it has no clock. */
export const examDeadline = (startedAt: number, timing: Pick<ExamTimingJson, 'allowed_minutes'> | null): number | null => (timing ? startedAt + timing.allowed_minutes * MINUTE_MS : null);

/** Time left on the clock, never below zero. Null for a sitting with no clock. The grace is not part of it. */
export const examTimeLeft = (deadlineAt: number | null, now: number): number | null => (deadlineAt === null ? null : Math.max(0, deadlineAt - now));

/** The time allowed has ended. From here the sitting may be handed in as it stands. */
export const examTimeIsUp = (deadlineAt: number | null, now: number): boolean => deadlineAt !== null && now >= deadlineAt;

/**
 * An answer arriving now is too late to be taken: the deadline and the grace have both passed.
 * An answer that arrives exactly at the end of the grace is still taken.
 */
export const examAnswerIsLate = (deadlineAt: number | null, now: number, graceMs: number = EXAM_GRACE_MS): boolean => deadlineAt !== null && now > deadlineAt + graceMs;

// ---- Pausing ----
// A pause stops the clock: the deadline moves on by exactly as long as the pause lasted. All of it
// is arithmetic on four stored figures, so the server's deadline, the countdown, the hand-in sweep
// and the extra-time accommodation cannot disagree about a paused sitting: they all read the same
// settled state.

/** The part of a sitting's row that says where its clock stands. */
export interface ExamClockState {
  /** When the time allowed ends, as it stands now. It is moved on each time a pause ends. Null: no clock. */
  deadlineAt: number | null;
  /** When the pause under way began. Null while the clock is running. */
  pausedAt: number | null;
  /** How many pauses have begun, counting one under way. */
  pauseCount: number;
  /** How long the pauses that have ended lasted in all, in milliseconds. */
  pausedMs: number;
}

/** What one sitting may use: how many pauses, and how long in all. Both zero for a sitting with no pause. */
export interface ExamPauseLimits {
  maxPauses: number;
  allowanceMs: number;
}

/** The pause limits fixed when a sitting started. A sitting from before pauses existed, or with no clock, has none. */
export function examPauseLimits(timing: Pick<ExamTimingJson, 'max_pauses' | 'pause_minutes'> | null | undefined): ExamPauseLimits {
  return { maxPauses: Math.max(0, timing?.max_pauses ?? 0), allowanceMs: Math.max(0, timing?.pause_minutes ?? 0) * MINUTE_MS };
}

/**
 * The clock as it really stands at `now`. A pause that has used up the pause time that was left
 * when it began is over: it ended by itself at that moment, the clock started again there, and the
 * deadline moved on by the length of the pause. Anything else is returned unchanged. Every reader
 * settles first, so a pause nobody ended is never open-ended.
 */
export function settleExamClock(state: ExamClockState, limits: ExamPauseLimits, now: number): ExamClockState {
  if (state.pausedAt === null || state.deadlineAt === null) return state;
  const budget = Math.max(0, limits.allowanceMs - state.pausedMs);
  if (now < state.pausedAt + budget) return state;
  return { deadlineAt: state.deadlineAt + budget, pausedAt: null, pauseCount: state.pauseCount, pausedMs: state.pausedMs + budget };
}

/** Why a pause cannot start now. */
export type ExamPauseRefusal = 'untimed' | 'paused' | 'time_up' | 'none_left';

/** Why a pause cannot start at `now`, or null when it can. */
export function examPauseRefusal(state: ExamClockState, limits: ExamPauseLimits, now: number): ExamPauseRefusal | null {
  const settled = settleExamClock(state, limits, now);
  if (settled.deadlineAt === null) return 'untimed';
  if (settled.pausedAt !== null) return 'paused';
  if (now >= settled.deadlineAt) return 'time_up';
  if (settled.pauseCount >= limits.maxPauses || settled.pausedMs >= limits.allowanceMs) return 'none_left';
  return null;
}

/** Starts a pause at `now`. The settled state is returned unchanged when a pause cannot start (see `examPauseRefusal`). */
export function pauseExamClock(state: ExamClockState, limits: ExamPauseLimits, now: number): ExamClockState {
  const settled = settleExamClock(state, limits, now);
  if (examPauseRefusal(settled, limits, now) !== null) return settled;
  return { ...settled, pausedAt: now, pauseCount: settled.pauseCount + 1 };
}

/**
 * Ends the pause under way at `now`: the deadline moves on by as long as the pause lasted, so the
 * time left is exactly what it was when the pause began. A sitting that is not paused (or whose
 * pause already ended by itself) is returned as it stands.
 */
export function resumeExamClock(state: ExamClockState, limits: ExamPauseLimits, now: number): ExamClockState {
  const settled = settleExamClock(state, limits, now);
  if (settled.pausedAt === null || settled.deadlineAt === null) return settled;
  const lasted = Math.max(0, now - settled.pausedAt);
  return { deadlineAt: settled.deadlineAt + lasted, pausedAt: null, pauseCount: settled.pauseCount, pausedMs: settled.pausedMs + lasted };
}

/** What the clock reads at `now`: for the screen, Today and the sweep. */
export interface ExamClockReading {
  /** The settled state: what the sitting's row should hold. */
  state: ExamClockState;
  paused: boolean;
  /** Time left on the exam's clock. It stands still while paused. Null for a sitting with no clock. */
  remainingMs: number | null;
  /** Pause time not yet used. While paused it runs down; at zero the clock starts again by itself. */
  pauseLeftMs: number;
  /** Pauses not yet begun. */
  pausesLeft: number;
  /** A pause could start now. */
  canPause: boolean;
  /** How long the sitting has been paused in all so far, counting a pause under way. */
  pausedMs: number;
}

export function readExamClock(state: ExamClockState, limits: ExamPauseLimits, now: number): ExamClockReading {
  const settled = settleExamClock(state, limits, now);
  const under = settled.pausedAt === null ? 0 : Math.max(0, now - settled.pausedAt);
  return {
    state: settled,
    paused: settled.pausedAt !== null,
    // While paused the clock reads what it read when the pause began.
    remainingMs: examTimeLeft(settled.deadlineAt, settled.pausedAt ?? now),
    pauseLeftMs: Math.max(0, limits.allowanceMs - settled.pausedMs - under),
    pausesLeft: Math.max(0, limits.maxPauses - settled.pauseCount),
    canPause: examPauseRefusal(settled, limits, now) === null,
    pausedMs: settled.pausedMs + under,
  };
}

/** A length of time in whole minutes, in words: "18 minutes", "1 minute". */
export const minutesInWords = (minutes: number): string => `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;

/**
 * Time left, in words, for the screen. Whole minutes, cut rather than rounded up, so the screen
 * never promises a minute that isn't there; the last minute is said as such.
 */
export function timeLeftInWords(remainingMs: number): string {
  if (remainingMs <= 0) return 'The time is up';
  if (remainingMs < MINUTE_MS) return 'Less than a minute left';
  const minutes = Math.floor(remainingMs / MINUTE_MS);
  return `About ${minutesInWords(minutes)} left`;
}

/** How often and how long a sitting was paused, in words for the result. Empty when it never was. */
export function pausedInWords(count: number, pausedMs: number): string {
  if (count <= 0) return '';
  const minutes = Math.round(pausedMs / MINUTE_MS);
  const times = count === 1 ? 'once' : count === 2 ? 'twice' : `${count} times`;
  return `You paused ${times}, for ${minutes < 1 ? 'less than a minute' : `about ${minutesInWords(minutes)}`} in all. The clock stood still meanwhile.`;
}

/** Pause time left, in words, cut not rounded: "About 7 minutes of pause left". */
export function pauseLeftInWords(pauseLeftMs: number): string {
  if (pauseLeftMs < MINUTE_MS) return 'Less than a minute of pause left';
  return `About ${minutesInWords(Math.floor(pauseLeftMs / MINUTE_MS))} of pause left`;
}

/** What a sitting's pauses are, said before the start and on the clock: "twice, for up to 10 minutes in all". */
export function pauseRuleInWords(maxPauses: number, pauseMinutes: number): string {
  const times = maxPauses === 1 ? 'once' : maxPauses === 2 ? 'twice' : `${maxPauses} times`;
  return `${times}, for up to ${minutesInWords(pauseMinutes)} in all`;
}

export type ExamAnnouncement = 'half' | 'five' | 'one' | 'up';

/**
 * The few fixed points at which the time left is said aloud (a polite live region), as time left
 * in milliseconds: half the time gone, five minutes left, one minute left, and time up. Half-time
 * is dropped when it falls within a minute of another point; five minutes is dropped when the
 * whole sitting is no longer than ten. So nobody is told twice in quick succession.
 */
export function examAnnouncementPoints(allowedMs: number): { at: number; kind: ExamAnnouncement }[] {
  const points: { at: number; kind: ExamAnnouncement }[] = [];
  const half = allowedMs / 2;
  const five = 5 * MINUTE_MS;
  const withFive = allowedMs > 10 * MINUTE_MS;
  if (half > 2 * MINUTE_MS && (!withFive || Math.abs(half - five) >= MINUTE_MS)) points.push({ at: half, kind: 'half' });
  if (withFive) points.push({ at: five, kind: 'five' });
  if (allowedMs > MINUTE_MS) points.push({ at: MINUTE_MS, kind: 'one' });
  points.push({ at: 0, kind: 'up' });
  return points.sort((a, b) => b.at - a.at);
}

/**
 * What to say now, if the clock has just passed one of its fixed points: time left went from
 * `beforeMs` to `nowMs`. Opening the page part-way through says nothing about points already
 * passed. When several were passed at once (the page was asleep), only the latest is said.
 */
export function examAnnouncement(allowedMs: number, beforeMs: number, nowMs: number): { kind: ExamAnnouncement; text: string } | null {
  const crossed = examAnnouncementPoints(allowedMs).filter((p) => beforeMs > p.at && nowMs <= p.at);
  const last = crossed.at(-1);
  if (!last) return null;
  const text =
    last.kind === 'half'
      ? `Half the time has gone. ${timeLeftInWords(last.at)}.`
      : last.kind === 'five'
        ? 'Five minutes left.'
        : last.kind === 'one'
          ? 'One minute left. When the time ends, what you have typed is handed in as it stands.'
          : 'The time is up. Your exam is being handed in as it stands.';
  return { kind: last.kind, text };
}
