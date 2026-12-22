// Spaced repetition (spec/09 §9.8–9.9). ts-fsrs does the memory model; this file adds the app's
// own rules around it: ratings come from receipts, the first two reviews are capped so a new idea
// is met about three times in its first month, and due reviews are ranked by how much 30-day
// recall each one saves per minute.
import { createEmptyCard, fsrs, Rating, type Card, type FSRS, type Grade as FsrsGrade } from 'ts-fsrs';
import type { FsrsRating } from '@pace/db';

export const DAY_MS = 86_400_000;
/** The default chance of recall the schedule aims for. The `retention` trait will set it per learner. */
export const DEFAULT_RETENTION = 0.9;
/** First-month dose: the first review at most 3 days after encoding, the second at most 9 days after the first. */
export const DOSE_CAPS_DAYS: readonly number[] = [3, 9];
/** Recorded with every card, so a later change of scheduler can tell old states from new. */
export const SCHEDULER_ID = 'ts-fsrs-6.0.0/long-term';

/** A card's memory state, with dates as epoch milliseconds so it stores as plain JSON. */
export interface StoredCard {
  due: number;
  stability: number;
  difficulty: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  learning_steps: number;
  state: number;
  last_review: number | null;
}

export interface StoredLog {
  rating: number;
  state: number;
  due: number;
  stability: number;
  difficulty: number;
  scheduled_days: number;
  review: number;
}

const RATINGS: Record<FsrsRating, FsrsGrade> = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy };

/** The memory model's parameters: null for the scheduler's own, or a learner's fitted ones (`scheduling/fit.ts`). */
export type ScheduleParams = readonly number[] | null;

const schedulers = new Map<string, FSRS>();
/**
 * One scheduler per target retention and set of parameters. Fuzz is off so the same history always gives the same dates,
 * and the minute-scale learning steps are off: the lesson does the first learning, reviews are day-scale.
 */
export function scheduler(retention: number, w: ScheduleParams = null): FSRS {
  const key = `${retention}|${w ? w.join(',') : ''}`;
  let s = schedulers.get(key);
  if (!s) {
    s = fsrs({ request_retention: retention, enable_fuzz: false, enable_short_term: false, ...(w ? { w: [...w] } : {}) });
    // A learner's parameters change rarely; this only stops a long-running server from keeping every old set.
    if (schedulers.size >= 64) schedulers.clear();
    schedulers.set(key, s);
  }
  return s;
}

const toMs = (d: Date | string | number | undefined | null): number | null => (d === undefined || d === null ? null : new Date(d).getTime());

function store(card: Card): StoredCard {
  return {
    due: toMs(card.due)!,
    stability: card.stability,
    difficulty: card.difficulty,
    scheduled_days: card.scheduled_days,
    reps: card.reps,
    lapses: card.lapses,
    learning_steps: card.learning_steps,
    state: card.state,
    last_review: toMs(card.last_review),
  };
}

function load(card: StoredCard): Card {
  return { ...card, due: new Date(card.due), last_review: card.last_review === null ? undefined : new Date(card.last_review) } as Card;
}

function apply(card: Card, at: number, rating: FsrsRating, retention: number, w: ScheduleParams = null): { card: StoredCard; log: StoredLog } {
  const { card: next, log } = scheduler(retention, w).next(card, new Date(at), RATINGS[rating]);
  return {
    card: store(next),
    log: {
      rating: log.rating,
      state: log.state,
      due: toMs(log.due)!,
      stability: log.stability,
      difficulty: log.difficulty,
      scheduled_days: log.scheduled_days,
      review: toMs(log.review)!,
    },
  };
}

export interface Scheduled {
  card: StoredCard;
  log: StoredLog;
  /** When the review is actually due: the scheduler's date, or the dose cap if that is sooner. */
  dueAt: number;
  /** True when the dose cap, not the scheduler, set the date. Stability is untouched either way. */
  doseCapped: boolean;
}

/** `due = min(fsrsDue, last + cap)` for the first two reviews; the scheduler's own date after that. */
function withDose(card: StoredCard, log: StoredLog, at: number, reviewsDone: number): Scheduled {
  const cap = DOSE_CAPS_DAYS[reviewsDone];
  const capped = cap !== undefined && card.due > at + cap * DAY_MS;
  return { card, log, dueAt: capped ? at + cap! * DAY_MS : card.due, doseCapped: capped };
}

/** The card a node gets when it is first learned, rated by its first graded answer. */
export function firstSchedule(at: number, rating: FsrsRating, retention = DEFAULT_RETENTION, w: ScheduleParams = null): Scheduled {
  const { card, log } = apply(createEmptyCard(new Date(at)), at, rating, retention, w);
  return withDose(card, log, at, 0);
}

/** A card after a review. `reviewsDone` is how many reviews it had before this one. */
export function reviewSchedule(card: StoredCard, at: number, rating: FsrsRating, reviewsDone: number, retention = DEFAULT_RETENTION, w: ScheduleParams = null): Scheduled {
  const next = apply(load(card), at, rating, retention, w);
  return withDose(next.card, next.log, at, reviewsDone + 1);
}

/** The chance the learner recalls this now, from 0 to 1. */
export function recallAt(card: StoredCard, at: number, retention = DEFAULT_RETENTION, w: ScheduleParams = null): number {
  return scheduler(retention, w).retrievability(load(card), new Date(at));
}

export interface DueCard {
  id: string;
  /** Used to break ties: the lowest node comes first. */
  nodeKey: string;
  card: StoredCard;
  dueAt: number;
  /** The learner's measured minutes for this kind of item, once there are enough to trust. */
  measuredMinutes?: number;
  /**
   * How long this card is expected to take when it is not a typed recall: a sound question, a
   * drawing or an upload (`reviews/exercise.ts`). Used until the learner's own pace is measured.
   */
  expectedMinutes?: number;
}

export interface RankedCard {
  id: string;
  recallNow: number;
  /** 30-day recall gained by reviewing today rather than not at all. */
  saved: number;
  minutes: number;
  rank: number;
  /** Recall has fallen so far that this is closer to learning again than to a review. */
  relearn: boolean;
}

const HORIZON_DAYS = 30;
/** How long an item is expected to take when nothing has been measured yet (spec/09 §9.9). */
export const defaultMinutes = (recallNow: number): number => (recallNow >= 0.7 ? 0.6 : recallNow >= 0.3 ? 1.0 : 2.0);
const nodeNumber = (key: string): number => Number(key.replace(/\D/g, '')) || 0;

/**
 * Orders due cards by expected 30-day recall saved per expected minute. Cards whose recall is
 * below 0.10 are flagged and go last. Ties go to the most overdue, then the lowest node.
 */
export function rankDue(cards: readonly DueCard[], at: number, retention = DEFAULT_RETENTION, w: ScheduleParams = null): RankedCard[] {
  const horizon = at + HORIZON_DAYS * DAY_MS;
  const scored = cards.map((c) => {
    const recallNow = recallAt(c.card, at, retention, w);
    const skipped = recallAt(c.card, horizon, retention, w);
    // The review is simulated with a "good" rating, as the planner can't know how it will go.
    const reviewed = recallAt(apply(load(c.card), at, 'good', retention, w).card, horizon, retention, w);
    const minutes = c.measuredMinutes ?? c.expectedMinutes ?? defaultMinutes(recallNow);
    const saved = reviewed - skipped;
    return { card: c, ranked: { id: c.id, recallNow, saved, minutes, rank: saved / minutes, relearn: recallNow < 0.1 } };
  });
  return scored
    .sort(
      (a, b) =>
        Number(a.ranked.relearn) - Number(b.ranked.relearn) ||
        b.ranked.rank - a.ranked.rank ||
        a.card.dueAt - b.card.dueAt ||
        nodeNumber(a.card.nodeKey) - nodeNumber(b.card.nodeKey),
    )
    .map((s) => s.ranked);
}
