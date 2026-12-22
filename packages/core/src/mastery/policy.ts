import type { Grade, MasteryPolicyJson, ReceiptKind } from '@pace/db';

/** The parts of a receipt that mastery depends on. */
export interface MasteryReceipt {
  id: string;
  kind: ReceiptKind;
  grade: Grade;
  score: number;
  hintsUsed: number;
  told: boolean;
  createdAt: number;
}

export type MasteryState = 'learning' | 'mastered' | 'decaying';

export interface MasteryResult {
  state: MasteryState;
  /** When the node last became mastered, or null while learning or decaying. */
  masteredAt: number | null;
  /** When the lapse being recovered from happened, or null. */
  lapseAt: number | null;
  /** Qualifying receipt IDs in the current phase, oldest first. */
  counted: string[];
  /** Distinct local days of the counted receipts, oldest first. */
  days: string[];
  /** What the learner still needs; empty when mastered. */
  missing: string[];
}

function dayFormatter(timezone: string): Intl.DateTimeFormat {
  const options: Intl.DateTimeFormatOptions = {
    timeZone: timezone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  };
  try {
    return new Intl.DateTimeFormat('en-CA', options);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { ...options, timeZone: 'UTC' });
  }
}

function formatDay(ms: number, formatter: Intl.DateTimeFormat): string {
  const parts = formatter.formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)!.value;
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
}

/** The local calendar day in an IANA timezone, falling back to UTC for an unknown zone. */
export function localDay(ms: number, timezone: string): string {
  return formatDay(ms, dayFormatter(timezone));
}

/** Whole calendar days from a to b, independent of daylight-saving changes. */
export function daysBetween(a: string, b: string): number {
  return (Date.parse(`${b}T00:00:00.000Z`) - Date.parse(`${a}T00:00:00.000Z`)) / 86_400_000;
}

function qualifies(policy: MasteryPolicyJson, receipt: MasteryReceipt): boolean {
  return policy.eligible_kinds.includes(receipt.kind)
    && receipt.grade !== 'ungradable'
    && receipt.score >= policy.min_score
    && (policy.count_hinted_attempts || (receipt.hintsUsed === 0 && !receipt.told));
}

/** Replays the receipt history; only evidence from the current phase can grant mastery. */
export function evaluateMastery(policy: MasteryPolicyJson, receipts: readonly MasteryReceipt[], timezone: string): MasteryResult {
  const ordered = [...receipts].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const formatter = dayFormatter(timezone);
  // The clock starts at the first lesson check that could be graded, right or wrong. One that
  // could not be graded taught nothing measurable, so it starts nothing.
  const encode = ordered.find((receipt) => receipt.kind === 'encode' && receipt.grade !== 'ungradable');
  let anchorDay = encode ? formatDay(encode.createdAt, formatter) : null;
  let state: MasteryState = 'learning';
  let masteredAt: number | null = null;
  let lapseAt: number | null = null;
  let counted: string[] = [];
  const days = new Set<string>();
  let delayed = false;
  let performance = false;

  for (const receipt of ordered) {
    // A missed review starts recovery only from mastery, and never counts as success.
    if (receipt.kind === 'review' && receipt.grade === 'lapsed') {
      if (state === 'mastered') {
        state = 'decaying';
        masteredAt = null;
        lapseAt = receipt.createdAt;
        anchorDay = formatDay(receipt.createdAt, formatter);
        counted = [];
        days.clear();
        delayed = false;
        performance = false;
      }
      continue;
    }
    // Freeze a completed phase until a lapse starts the next one.
    if (state === 'mastered' || !qualifies(policy, receipt)) continue;

    const day = formatDay(receipt.createdAt, formatter);
    anchorDay ??= day;
    counted.push(receipt.id);
    days.add(day);
    delayed ||= daysBetween(anchorDay, day) >= policy.min_delay_days;
    performance ||= receipt.kind === 'exam';
    if (days.size >= policy.min_separate_days && delayed && (!policy.performance_required || performance)) {
      state = 'mastered';
      masteredAt = receipt.createdAt;
      lapseAt = null;
    }
  }

  const missing: string[] = [];
  if (state !== 'mastered') {
    if (counted.length === 0) {
      missing.push('A successful answer.');
    } else if (days.size < policy.min_separate_days) {
      const remaining = policy.min_separate_days - days.size;
      missing.push(`A successful answer on ${remaining} more separate ${remaining === 1 ? 'day' : 'days'}.`);
    }
    if (!delayed) {
      missing.push(`A successful answer at least ${policy.min_delay_days} days after ${state === 'decaying' ? 'the miss' : 'first learning it'}.`);
    }
    if (policy.performance_required && !performance) missing.push('A performance task.');
  }

  return { state, masteredAt, lapseAt, counted, days: [...days].sort(), missing };
}
