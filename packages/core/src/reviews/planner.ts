// Choosing today's reviews (spec/09 §9.9). Deterministic code: the same cards at the same moment
// always give the same plan. The learner sees a capped set, never the whole overdue pile.
import type { SessionMode } from '@pace/db';
import { DAY_MS, rankDue, type DueCard, type RankedCard, type ScheduleParams } from '../scheduling/fsrs';

export type ReviewScope = 'capped' | 'catch_up';

export const QUICK_ITEMS = 5;
export const STANDARD_ITEMS = 12;
/** The day length the Standard cap is written for; other lengths scale it. */
export const STANDARD_MINUTES = 20;
const MAX_ITEMS = 40;
/** Away this long, or this many times over the cap, and the plan opens with "nothing's owed". */
export const AWAY_DAYS = 7;
export const BACKLOG_FACTOR = 2;
/** A learner needs this many timed reviews of a kind before their own pace replaces the default. */
export const MIN_MEASURED = 5;

/** How many reviews a sitting offers: Quick 5, Standard 12 for a 20-minute day, scaled by today's minutes. */
export function reviewCap(mode: SessionMode, minutes: number): number {
  const m = Number.isFinite(minutes) && minutes > 0 ? minutes : STANDARD_MINUTES;
  if (mode === 'quick') return Math.max(2, Math.min(QUICK_ITEMS, Math.round(m)));
  return Math.max(3, Math.min(MAX_ITEMS, Math.round((STANDARD_ITEMS * m) / STANDARD_MINUTES)));
}

/** The middle value of the learner's measured review times, in minutes, once there are enough. */
export function medianMinutes(measuredMs: readonly number[]): number | undefined {
  const usable = measuredMs.filter((ms) => Number.isFinite(ms) && ms > 0).sort((a, b) => a - b);
  if (usable.length < MIN_MEASURED) return undefined;
  const mid = Math.floor(usable.length / 2);
  const median = usable.length % 2 ? usable[mid]! : (usable[mid - 1]! + usable[mid]!) / 2;
  return Math.max(0.1, median / 60_000);
}

export interface PlanCard extends DueCard {
  skillId: string;
  /** True when grading this card's answer takes an AI call that is sent a picture (a drawing or an upload judged as an image). */
  imageCall?: boolean;
}

export interface ReviewPlan {
  /** The cards for this sitting, mixed across skills. */
  cardIds: string[];
  /** Expected minutes for those cards. */
  minutes: number;
  /** True when more is due than the sitting holds. Deliberately not a number. */
  more: boolean;
  /** True after a week away, or when far more is due than a sitting holds. */
  welcomeBack: boolean;
  /** The average chance of recalling what is due now; null when nothing is due. */
  averageRecall: number | null;
  /**
   * True when a picture card is due and was left out because no AI call is left today to judge it.
   * It is simply still due. Deliberately not a number.
   */
  heldForCalls: boolean;
}

/** Mixes skills so two cards from one skill are not adjacent when another skill has one to offer. Rank order holds inside each skill. */
function interleave<T extends { skillId: string }>(ranked: readonly T[]): T[] {
  const queues = new Map<string, T[]>();
  for (const c of ranked) queues.set(c.skillId, [...(queues.get(c.skillId) ?? []), c]);
  const out: T[] = [];
  let last: string | null = null;
  while (out.length < ranked.length) {
    // The best-ranked card still waiting, skipping the skill just shown when there is a choice.
    const heads = [...queues.values()].filter((q) => q.length > 0).map((q) => q[0]!);
    const pick = heads.filter((h) => h.skillId !== last).sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b))[0] ?? heads[0]!;
    queues.get(pick.skillId)!.shift();
    out.push(pick);
    last = pick.skillId;
  }
  return out;
}

/**
 * Picks the due cards worth the most 30-day recall per minute, up to the cap.
 * `lastActiveAt` is the learner's last answer of any kind; null when there has been none.
 */
export function planReviews(
  cards: readonly PlanCard[],
  at: number,
  opts: {
    cap: number;
    scope?: ReviewScope;
    lastActiveAt: number | null;
    retention?: number;
    params?: ScheduleParams;
    /** How many more pictures could be judged today, under the daily limit on AI calls. Left out, there is no limit. */
    imageCalls?: number;
  },
): ReviewPlan {
  const due = cards.filter((c) => c.dueAt <= at);
  const ranked: RankedCard[] = rankDue(due, at, opts.retention, opts.params ?? null);
  const byId = new Map(due.map((c) => [c.id, c]));
  const limit = opts.scope === 'catch_up' ? Math.min(MAX_ITEMS, opts.cap * BACKLOG_FACTOR) : opts.cap;
  // A card whose answer is a picture is offered only while a call is left to judge it; the best-ranked ones get the calls.
  let calls = opts.imageCalls ?? Number.POSITIVE_INFINITY;
  const offered = ranked.filter((r) => !byId.get(r.id)!.imageCall || calls-- > 0);
  const chosen = offered.slice(0, limit);
  const daysAway = opts.lastActiveAt === null ? 0 : (at - opts.lastActiveAt) / DAY_MS;
  return {
    cardIds: interleave(chosen.map((r) => ({ id: r.id, skillId: byId.get(r.id)!.skillId }))).map((c) => c.id),
    minutes: chosen.reduce((sum, r) => sum + r.minutes, 0),
    more: offered.length > chosen.length,
    heldForCalls: offered.length < ranked.length,
    welcomeBack: due.length > 0 && (daysAway >= AWAY_DAYS || due.length > BACKLOG_FACTOR * opts.cap),
    averageRecall: ranked.length ? ranked.reduce((sum, r) => sum + r.recallNow, 0) / ranked.length : null,
  };
}

/**
 * A milestone in how long a memory holds, said once as it is crossed (spec/09 §9.9). Most reviews
 * get no line at all. Stability is in days.
 */
export function growthLine(before: number, after: number): string | null {
  const marks: [number, string][] = [
    [365, 'about a year'],
    [90, 'about three months'],
    [30, 'about a month'],
    [7, 'about a week'],
  ];
  for (const [days, label] of marks) if (before < days && after >= days) return `That now holds for ${label}.`;
  return null;
}
