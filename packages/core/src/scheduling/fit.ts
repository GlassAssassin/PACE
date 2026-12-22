// Fitting the review schedule to one learner (spec/09 §9.8; DECISIONS §2.14, `retention`).
//
// The scheduler starts every learner on the same memory model. Once a learner has enough reviews
// of their own, the official optimizer is run on the earlier 80% of them and the result is judged
// on the last 20%, which it never saw. A fit that predicts those held-out reviews no better than
// what is in use is kept as "computed and refused". A fit that passes is only ever offered: the
// learner applies it (spec/07 §7.8).
//
// This file is the arithmetic and the rules. The optimizer itself is native code and is handed in
// by the server (`ScheduleFitter`); the loss is worked out here, by replaying each review through
// the same scheduler the app books reviews with.
import { createEmptyCard, default_w, type Grade as FsrsGrade } from 'ts-fsrs';
import type { FsrsRating } from '@pace/db';
import { DAY_MS, DEFAULT_RETENTION, scheduler } from './fsrs';

/**
 * The spec's test is "log loss on held-out reviews improves". On a few dozen held-out reviews that
 * is a coin toss: in simulation it offered a change, sooner or later, to 85% of learners whose
 * timing was already right. So two things are asked on top, both tuned by that simulation
 * (docs/SCHEDULE_FIT_SIMULATION.md): the mean improvement must be `judgeStandardErrors` standard
 * errors above zero, and at least `minHeldOutForgotten` of the held-out reviews must have been
 * forgotten (when nearly all were remembered, any model that expects a little more remembering looks
 * better on every one of them, and the standard error says nothing).
 */
export const FIT_RULES = {
  /** Usable reviews before any fit is tried (DECISIONS §2.14). */
  minUsable: 64,
  /** Under this many, only the four starting values are the learner's own (the plugin's floor, kept). */
  fullFitAt: 400,
  /** The last share of reviews, by time, kept back from the fit and used to judge it. */
  holdout: 0.2,
  minImprovement: 0.0001,
  judgeStandardErrors: 3,
  minHeldOutForgotten: 3,
  /** Fit again after this many new usable reviews, or this many days with at least one new review. */
  refitEveryReviews: 100,
  refitEveryDays: 30,
} as const;

/** The scheduler's own parameters, which every learner starts on. */
export const DEFAULT_PARAMS: readonly number[] = default_w;
/** The first four parameters are the starting stabilities, one per first rating. */
const STARTING_VALUES = 4;

export type FitTier = 'starting_stability' | 'full';

/** What happened on one card: how it was first rated when learned, then each scheduled review. */
export interface CardHistory {
  learnedAt: number;
  firstRating: FsrsRating;
  reviews: readonly { at: number; rating: FsrsRating }[];
}

/** One review to predict, with everything that came before it on the same card. */
export interface FitItem {
  /** 1 again, 2 hard, 3 good, 4 easy. The last is the review being predicted. */
  ratings: number[];
  /** Whole days since the review before; 0 for the first. */
  deltas: number[];
  /** When the predicted review happened. */
  at: number;
}

const RATING_NUMBER: Record<FsrsRating, number> = { again: 1, hard: 2, good: 3, easy: 4 };

/**
 * Every usable review of a learner, oldest first. A review is usable when it came at least one
 * whole day after the one before it: the model has nothing to say about a same-day repeat.
 */
export function fitItems(histories: readonly CardHistory[]): FitItem[] {
  const items: FitItem[] = [];
  for (const h of histories) {
    const reviews = [...h.reviews].sort((a, b) => a.at - b.at);
    const ratings = [RATING_NUMBER[h.firstRating]];
    const deltas = [0];
    let last = h.learnedAt;
    for (const r of reviews) {
      const days = Math.max(0, Math.floor((r.at - last) / DAY_MS));
      ratings.push(RATING_NUMBER[r.rating]);
      deltas.push(days);
      last = r.at;
      if (days >= 1) items.push({ ratings: [...ratings], deltas: [...deltas], at: r.at });
    }
  }
  return items.sort((a, b) => a.at - b.at);
}

/** Which kind of fit this many usable reviews allow; null when there are too few for any. */
export function tierFor(usable: number): FitTier | null {
  return usable < FIT_RULES.minUsable ? null : usable < FIT_RULES.fullFitAt ? 'starting_stability' : 'full';
}

/** A time split: the newest reviews are held out, never a random sample (that would leak the future into the fit). */
export function splitByTime(items: readonly FitItem[], holdout: number = FIT_RULES.holdout): { train: FitItem[]; test: FitItem[] } {
  const sorted = [...items].sort((a, b) => a.at - b.at);
  const kept = sorted.length < 2 ? 0 : Math.min(sorted.length - 1, Math.max(1, Math.floor(sorted.length * holdout)));
  return { train: sorted.slice(0, sorted.length - kept), test: sorted.slice(sorted.length - kept) };
}

function checkParams(params: readonly number[]): void {
  if (params.length !== DEFAULT_PARAMS.length || params.some((p) => !Number.isFinite(p))) throw new RangeError(`A schedule needs ${DEFAULT_PARAMS.length} finite parameters.`);
}

/** The parameters a tier would put in use: the defaults with only the starting values replaced, or all of them. */
export function candidateParams(tier: FitTier, fitted: readonly number[]): number[] {
  checkParams(fitted);
  return tier === 'full' ? [...fitted] : DEFAULT_PARAMS.map((p, i) => (i < STARTING_VALUES ? fitted[i]! : p));
}

const EPSILON = 1e-6;

/**
 * How badly these parameters predicted each review: −ln(the chance the model gave to what happened).
 * A review counts as remembered unless it was rated "again". Each card is replayed from the start.
 */
export function reviewLosses(params: readonly number[], items: readonly FitItem[]): number[] {
  checkParams(params);
  const model = scheduler(DEFAULT_RETENTION, params);
  return items.map((item) => {
    let at = 0;
    let card = createEmptyCard(new Date(at));
    const last = item.ratings.length - 1;
    for (let i = 0; i < last; i++) {
      at += item.deltas[i]! * DAY_MS;
      card = model.next(card, new Date(at), item.ratings[i] as FsrsGrade).card;
    }
    at += item.deltas[last]! * DAY_MS;
    const predicted = Math.min(1 - EPSILON, Math.max(EPSILON, model.retrievability(card, new Date(at))));
    return item.ratings[last]! > 1 ? -Math.log(predicted) : -Math.log(1 - predicted);
  });
}

const mean = (values: readonly number[]): number => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);

export function logLoss(params: readonly number[], items: readonly FitItem[]): number {
  return mean(reviewLosses(params, items));
}

/** The mean improvement of `after` over `before` on the same reviews, and how many standard errors it is above zero. */
export function lossGain(before: readonly number[], after: readonly number[]): { gain: number; standardErrors: number } {
  if (before.length !== after.length) throw new RangeError('Both sets of losses must be for the same reviews.');
  if (before.length < 2) return { gain: 0, standardErrors: 0 };
  const gains = before.map((b, i) => b - after[i]!);
  const gain = mean(gains);
  const spread = Math.sqrt(gains.reduce((sum, g) => sum + (g - gain) ** 2, 0) / (gains.length - 1));
  return { gain, standardErrors: spread === 0 ? (gain > 0 ? Number.POSITIVE_INFINITY : 0) : gain / (spread / Math.sqrt(gains.length)) };
}

/**
 * Is `after` better than `before` on the same reviews, by more than chance? Each review is its own
 * pair, so the question is whether the mean of the paired differences is clear of zero.
 */
export function judgeLosses(before: readonly number[], after: readonly number[], rules: { minImprovement: number; judgeStandardErrors: number } = FIT_RULES): boolean {
  const { gain, standardErrors } = lossGain(before, after);
  return gain > rules.minImprovement && standardErrors >= rules.judgeStandardErrors;
}

/** How many of these reviews were forgotten (rated "again"). */
export const forgottenCount = (items: readonly FitItem[]): number => items.filter((item) => item.ratings.at(-1) === 1).length;

/** The optimizer, supplied by the server. It must be deterministic for the same reviews. */
export interface ScheduleFitter {
  fit(train: readonly FitItem[]): Promise<number[]>;
}

export interface FitOutcome {
  params: number[];
  tier: FitTier;
  nUsable: number;
  lossBefore: number;
  lossAfter: number;
  holdout: { train: number; test: number; from: number; to: number };
  status: 'passed' | 'refused';
}

/**
 * One fit, judged. `inUse` is what the learner's reviews are booked with now: a fit has to beat
 * that, not the defaults. Null when there are too few usable reviews to try.
 */
export async function runFit(histories: readonly CardHistory[], inUse: readonly number[] | null, fitter: ScheduleFitter): Promise<FitOutcome | null> {
  const items = fitItems(histories);
  const allowed = tierFor(items.length);
  if (!allowed) return null;
  const { train, test } = splitByTime(items);
  const fitted = await fitter.fit(train);
  const before = reviewLosses(inUse ?? DEFAULT_PARAMS, test);
  // With enough reviews both kinds are judged, and the one that predicts the held-out reviews better stands.
  // The simpler is listed first, so it also stands when the two predict equally well.
  const tiers: FitTier[] = allowed === 'full' ? ['starting_stability', 'full'] : ['starting_stability'];
  const best = tiers
    .map((tier) => {
      const params = candidateParams(tier, fitted);
      const losses = reviewLosses(params, test);
      return { tier, params, losses, loss: mean(losses) };
    })
    .sort((a, b) => a.loss - b.loss)[0]!;
  const round = (n: number): number => Math.round(n * 1e6) / 1e6;
  return {
    params: best.params,
    tier: best.tier,
    nUsable: items.length,
    lossBefore: round(mean(before)),
    lossAfter: round(best.loss),
    holdout: { train: train.length, test: test.length, from: test[0]!.at, to: test.at(-1)!.at },
    status: forgottenCount(test) >= FIT_RULES.minHeldOutForgotten && judgeLosses(before, best.losses) ? 'passed' : 'refused',
  };
}

/** Whether a fit should be worked out now, given the last one (if any). */
export function fitDue(usable: number, last: { nUsable: number; at: number } | null, now: number): boolean {
  if (usable < FIT_RULES.minUsable) return false;
  if (!last) return true;
  const fresh = usable - last.nUsable;
  return fresh >= FIT_RULES.refitEveryReviews || (fresh > 0 && now - last.at >= FIT_RULES.refitEveryDays * DAY_MS);
}
