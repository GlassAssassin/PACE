// Test support for the schedule fit. Not exported from the package index.
//
// A simulated learner whose memory follows the scheduler's own model with different starting
// values: `stabilityFactor` under 1 forgets new ideas faster than the standard timing expects,
// over 1 slower, and exactly 1 is a learner the standard timing already fits.
import { createEmptyCard, type Card, type Grade as FsrsGrade } from 'ts-fsrs';
import { eq, receipts, reviewCards, reviewLogs, stamp, type Db, type FsrsRating } from '@pace/db';
import { createRng } from '../random';
import { DEFAULT_PARAMS, type CardHistory } from './fit';
import { DAY_MS, DEFAULT_RETENTION, firstSchedule, reviewSchedule, scheduler, SCHEDULER_ID, type ScheduleParams } from './fsrs';

export interface SimulatedLearner {
  seed: string;
  /** Days of study. New cards are learned every day and reviews are done when they fall due, up to the last day. */
  days: number;
  /** New cards learned per day. */
  perDay?: number;
  /** The learner's true starting stabilities, as a multiple of the standard ones. */
  stabilityFactor: number;
  /** How much more (over 1) or less (under 1) each successful review strengthens this learner's memory than the standard model expects. */
  growthFactor?: number;
  /** The parameters the app books this learner's reviews with (null: the standard ones). */
  inUse?: ScheduleParams;
}

const NUMBER: Record<FsrsRating, number> = { again: 1, hard: 2, good: 3, easy: 4 };

/** The memory a learner really has: the standard model with its four starting values scaled, and its growth after a success scaled. */
export const trueParams = (stabilityFactor: number, growthFactor = 1): number[] =>
  DEFAULT_PARAMS.map((p, i) => (i < 4 ? p * stabilityFactor : i === 8 ? p + Math.log(growthFactor) : p));

export function simulateHistories(learner: SimulatedLearner): CardHistory[] {
  const rng = createRng(`fit-simulation-v2:${learner.seed}`);
  const truth = scheduler(DEFAULT_RETENTION, trueParams(learner.stabilityFactor, learner.growthFactor ?? 1));
  const perDay = learner.perDay ?? 3;
  const end = learner.days * DAY_MS;
  const histories: CardHistory[] = [];
  for (let c = 0; c < learner.days * perDay; c++) {
    const learnedAt = Math.floor(c / perDay) * DAY_MS + rng.int(0, 3_600_000);
    const draw = rng.next();
    const firstRating: FsrsRating = draw < 0.12 ? 'again' : draw < 0.27 ? 'hard' : draw < 0.9 ? 'good' : 'easy';
    let booked = firstSchedule(learnedAt, firstRating, DEFAULT_RETENTION, learner.inUse ?? null);
    let real: Card = truth.next(createEmptyCard(new Date(learnedAt)), new Date(learnedAt), NUMBER[firstRating] as FsrsGrade).card;
    const reviews: { at: number; rating: FsrsRating }[] = [];
    for (let k = 0; ; k++) {
      // The learner comes back on the due day or up to two days late.
      const at = booked.dueAt + rng.int(0, 2) * DAY_MS + rng.int(0, 3_600_000);
      if (at > end) break;
      const remembered = rng.next() < truth.retrievability(real, new Date(at));
      const how = rng.next();
      const rating: FsrsRating = !remembered ? 'again' : how < 0.12 ? 'hard' : how < 0.9 ? 'good' : 'easy';
      reviews.push({ at, rating });
      booked = reviewSchedule(booked.card, at, rating, k, DEFAULT_RETENTION, learner.inUse ?? null);
      real = truth.next(real, new Date(at), NUMBER[rating] as FsrsGrade).card;
    }
    histories.push({ learnedAt, firstRating, reviews });
  }
  return histories;
}

/** One receipt as grading would have written it, with only the fields the fit and the profile rules read set to anything real. */
export function seedReceipt(db: Db, r: { profileId: string; skillId: string; nodeKey: string; at: number; kind: 'encode' | 'review'; rating: FsrsRating | null; key: string; grade?: 'recalled' | 'partial' | 'lapsed' | 'ungradable'; attemptNo?: number }): typeof receipts.$inferSelect {
  const meta = stamp(r.at);
  const grade = r.grade ?? (r.rating === 'again' ? 'lapsed' : r.rating === 'hard' ? 'partial' : 'recalled');
  db.insert(receipts)
    .values({
      ...meta,
      idempotencyKey: `seed:${r.skillId}:${r.nodeKey}:${r.key}`,
      profileId: r.profileId,
      skillId: r.skillId,
      attemptId: `seed-attempt-${r.nodeKey}-${r.key}`,
      nodeKey: r.nodeKey,
      contentVersionId: 'seed-version',
      itemId: 'r1',
      kind: r.kind,
      production: 'seeded',
      confidence: null,
      grade,
      modelGrade: grade,
      rating: r.rating,
      score: grade === 'recalled' ? 1 : grade === 'partial' ? 0.5 : 0,
      errorClass: null,
      criteria: [],
      misconceptions: [],
      rubricNotes: '',
      probeGap: [],
      feedbackLine: '',
      ungradableReason: null,
      graderIdentity: 'seed',
      flags: [],
      attemptNo: r.attemptNo ?? 1,
    })
    .run();
  return db.select().from(receipts).where(eq(receipts.id, meta.id)).get()!;
}

/** Writes histories into a database the way lessons and reviews would have: an `encode` receipt, a card and its review logs. */
export function seedHistories(db: Db, profileId: string, skillId: string, histories: readonly CardHistory[], firstNode = 1): void {
  histories.forEach((h, i) => {
    const nodeKey = `n${firstNode + i}`;
    seedReceipt(db, { profileId, skillId, nodeKey, at: h.learnedAt, kind: 'encode', rating: h.firstRating, key: '0' });
    let booked = firstSchedule(h.learnedAt, h.firstRating);
    const card = stamp(h.learnedAt);
    db.insert(reviewCards)
      .values({ ...card, profileId, skillId, nodeKey, contentVersionId: 'seed-version', reviewItemId: 'r1', source: 'prompt', fsrs: booked.card, dueAt: booked.dueAt, reviewsDone: h.reviews.length, scheduler: SCHEDULER_ID })
      .run();
    h.reviews.forEach((r, k) => {
      const receipt = seedReceipt(db, { profileId, skillId, nodeKey, at: r.at, kind: 'review', rating: r.rating, key: String(k + 1) });
      booked = reviewSchedule(booked.card, r.at, r.rating, k);
      db.insert(reviewLogs)
        .values({ ...stamp(r.at), cardId: card.id, skillId, receiptId: receipt.id, rating: r.rating, log: booked.log, reviewedAt: r.at, doseCapped: booked.doseCapped, measuredMs: null })
        .run();
    });
  });
}
