// The bookkeeping around a schedule fit (`fit.ts`): a learner's review history as the optimizer
// wants it, which parameters are in use, when a fit is due, and what is stored when one is done.
import { adaptations, and, asc, desc, eq, fsrsParams, inArray, receipts, reviewCards, reviewLogs, stamp, type Tx } from '@pace/db';
import { proposeChange, withdrawProposal } from '../profile/adaptations';
import type { DbLike } from '../tasks/types';
import { fitDue, fitItems, runFit, type CardHistory, type FitOutcome, type ScheduleFitter } from './fit';
import type { ScheduleParams } from './fsrs';

export type FitRow = typeof fsrsParams.$inferSelect;

/** How an applied fit is named in the adaptation log. */
export const fitValue = (fitId: string): string => `fit:${fitId}`;
export const STANDARD_TIMING = 'standard';

/** Every card a learner has, with how it was first rated and each scheduled review since. */
export function cardHistories(db: DbLike, profileId: string): CardHistory[] {
  const cards = db.select({ id: reviewCards.id, skillId: reviewCards.skillId, nodeKey: reviewCards.nodeKey, createdAt: reviewCards.createdAt }).from(reviewCards).where(eq(reviewCards.profileId, profileId)).all();
  if (!cards.length) return [];
  // A card is made by the first rated answer on its idea in a lesson; that answer's rating is the card's first.
  const firsts = new Map<string, { at: number; rating: NonNullable<(typeof receipts.$inferSelect)['rating']> }>();
  for (const r of db
    .select({ skillId: receipts.skillId, nodeKey: receipts.nodeKey, rating: receipts.rating, createdAt: receipts.createdAt })
    .from(receipts)
    .where(and(eq(receipts.profileId, profileId), eq(receipts.kind, 'encode')))
    .orderBy(asc(receipts.createdAt), asc(receipts.id))
    .all()) {
    const key = `${r.skillId}:${r.nodeKey}`;
    if (r.rating && !firsts.has(key)) firsts.set(key, { at: r.createdAt, rating: r.rating });
  }
  const logs = db
    .select({ cardId: reviewLogs.cardId, rating: reviewLogs.rating, reviewedAt: reviewLogs.reviewedAt })
    .from(reviewLogs)
    .where(inArray(reviewLogs.cardId, cards.map((c) => c.id)))
    .orderBy(asc(reviewLogs.reviewedAt), asc(reviewLogs.id))
    .all();
  const byCard = new Map<string, { at: number; rating: (typeof logs)[number]['rating'] }[]>();
  for (const l of logs) byCard.set(l.cardId, [...(byCard.get(l.cardId) ?? []), { at: l.reviewedAt, rating: l.rating }]);
  const out: CardHistory[] = [];
  for (const c of cards) {
    const first = firsts.get(`${c.skillId}:${c.nodeKey}`);
    if (first) out.push({ learnedAt: first.at, firstRating: first.rating, reviews: byCard.get(c.id) ?? [] });
  }
  return out;
}

/** How many of a learner's reviews a fit could use. */
export const usableReviews = (db: DbLike, profileId: string): number => fitItems(cardHistories(db, profileId)).length;

export function latestFit(db: DbLike, profileId: string): FitRow | undefined {
  return db.select().from(fsrsParams).where(eq(fsrsParams.profileId, profileId)).orderBy(desc(fsrsParams.createdAt), desc(fsrsParams.id)).get();
}

/** The fit the learner has applied and not undone, if any. */
export function fitInEffect(db: DbLike, profileId: string): FitRow | undefined {
  const applied = db
    .select({ toValue: adaptations.toValue })
    .from(adaptations)
    .where(and(eq(adaptations.profileId, profileId), eq(adaptations.field, 'review_timing'), eq(adaptations.status, 'applied')))
    .orderBy(desc(adaptations.decidedAt), desc(adaptations.id))
    .get();
  if (!applied?.toValue.startsWith('fit:')) return undefined;
  return db.select().from(fsrsParams).where(and(eq(fsrsParams.profileId, profileId), eq(fsrsParams.id, applied.toValue.slice(4)))).get();
}

/** The parameters this learner's reviews are booked with: their applied fit, or null for the scheduler's own. */
export function scheduleParams(db: DbLike, profileId: string): ScheduleParams {
  return fitInEffect(db, profileId)?.params ?? null;
}

export function fitIsDue(db: DbLike, profileId: string, now: number): boolean {
  const last = latestFit(db, profileId);
  return fitDue(usableReviews(db, profileId), last ? { nUsable: last.nUsable, at: last.createdAt } : null, now);
}

/**
 * In the learner's words: what a passed fit rests on. No loss figures, no comparison with anyone.
 * `against` is what the fit was judged against: the standard timing, or a fit the learner already applied.
 */
export function fitLine(outcome: Pick<FitOutcome, 'nUsable' | 'tier' | 'holdout'>, against: 'standard' | 'in_use' = 'standard'): string {
  const scope = outcome.tier === 'full' ? 'how quickly things fade for you and how much each review helps' : 'how well new ideas stick for you at first';
  const than = against === 'standard' ? 'the standard timing did' : 'the timing you use now did';
  return `From ${outcome.nUsable} of your reviews, the app worked out ${scope}, and that predicted your ${outcome.holdout.test} most recent reviews better than ${than}.`;
}

/**
 * Stores a judged fit. One that passed is offered to the learner as a change they can apply, decline
 * or later undo; nothing about their reviews changes until they apply it.
 */
export function saveFit(tx: Tx, profileId: string, outcome: FitOutcome, now: number): FitRow {
  const meta = stamp(now);
  tx.insert(fsrsParams)
    .values({ ...meta, profileId, params: outcome.params, tier: outcome.tier, nUsable: outcome.nUsable, lossBefore: outcome.lossBefore, lossAfter: outcome.lossAfter, holdout: outcome.holdout, status: outcome.status })
    .run();
  if (outcome.status === 'passed') {
    const inEffect = fitInEffect(tx, profileId);
    proposeChange(tx, profileId, { field: 'review_timing', from: inEffect ? fitValue(inEffect.id) : STANDARD_TIMING, to: fitValue(meta.id), basis: { kind: 'schedule_fit', line: fitLine(outcome, inEffect ? 'in_use' : 'standard') } }, now);
  } else {
    // More reviews, and a fit no longer beats what is in use: an earlier suggestion still waiting is out of date.
    withdrawProposal(tx, profileId, 'review_timing');
  }
  return tx.select().from(fsrsParams).where(eq(fsrsParams.id, meta.id)).get()!;
}

/**
 * Works a fit out when one is due and stores it. `tx` runs the write; the optimizer runs outside
 * any transaction. Returns the stored row, or null when nothing was due or there was too little.
 */
export async function fitSchedule(db: DbLike, write: <T>(fn: (tx: Tx) => T) => T, profileId: string, fitter: ScheduleFitter, now: number): Promise<FitRow | null> {
  if (!fitIsDue(db, profileId, now)) return null;
  const histories = cardHistories(db, profileId);
  // What the fit is judged against. The optimizer takes a while, and the learner may apply or undo a fit meanwhile.
  const judgedAgainst = fitInEffect(db, profileId)?.id ?? null;
  const outcome = await runFit(histories, scheduleParams(db, profileId), fitter);
  if (!outcome) return null;
  return write((tx) => {
    // Another run may have finished while this one was working. One that covered as many reviews, or more,
    // stands: an older result must never replace or take back what a newer one offered.
    const last = latestFit(tx, profileId);
    if (last && last.nUsable >= outcome.nUsable) return last;
    // The timing in use changed under this run, so its verdict is about something no longer in use. Nothing is
    // stored; a fit is still due and the next review starts one against the right baseline.
    if ((fitInEffect(tx, profileId)?.id ?? null) !== judgedAgainst) return null;
    return saveFit(tx, profileId, outcome, now);
  });
}
