// What a receipt sets in motion (spec/09 §9.7–9.8): the first graded answer on a node gives it a
// review card, every review reschedules that card, and the node's state is worked out again from
// all of its receipts. Nothing else can schedule a review or grant mastery.
import { recordExperimentOutcome } from '../profile/experimentStore';
import { recordSessionLook } from '../profile/sessionShapeStore';
import { scheduleParams } from '../scheduling/fitStore';
import { and, asc, attempts, contentVersions, eq, lessons, nodes, profiles, receipts, reviewCards, reviewLogs, stamp, type Tx } from '@pace/db';
import { pickReviewItem, reviewItemsOf, type PickedReviewItem } from '../lessons/reviewItem';
import type { LessonOutput } from '../lessons/schema';
import { evaluateMastery } from '../mastery/policy';
import { isCheckCard, teachAfterAll } from '../placement/pretestStore';
import { DEFAULT_RETENTION, DOSE_CAPS_DAYS, firstSchedule, reviewSchedule, SCHEDULER_ID } from '../scheduling/fsrs';

type ReceiptRow = typeof receipts.$inferSelect;
export type CardRow = typeof reviewCards.$inferSelect;

/**
 * The review item a node's card will ask, and the lesson version it is in. A lesson rewritten after a report
 * (while the learner was still taking the earlier version) supplies the question; otherwise the version answered.
 */
function reviewItemFor(tx: Tx, receipt: ReceiptRow): (PickedReviewItem & { versionId: string }) | null {
  const version = tx.select().from(contentVersions).where(eq(contentVersions.id, receipt.contentVersionId)).get();
  const lesson = version ? tx.select({ current: lessons.currentVersionId }).from(lessons).where(eq(lessons.id, version.ownerId)).get() : undefined;
  const current = lesson?.current && lesson.current !== version?.id ? tx.select().from(contentVersions).where(eq(contentVersions.id, lesson.current)).get() : undefined;
  for (const candidate of [current, version]) {
    const item = candidate ? pickReviewItem(candidate.body as LessonOutput, receipt.nodeKey) : null;
    if (candidate && item) return { ...item, versionId: candidate.id };
  }
  return null;
}

/** The first graded answer on a node creates its card; the first review is at most 3 days away. */
function ensureCard(tx: Tx, receipt: ReceiptRow): void {
  if (!receipt.rating) return;
  const existing = tx.select({ id: reviewCards.id, contentVersionId: reviewCards.contentVersionId }).from(reviewCards).where(and(eq(reviewCards.skillId, receipt.skillId), eq(reviewCards.nodeKey, receipt.nodeKey))).get();
  // A card that a unit's quick check started belongs to a concept that had no lesson. Now it has had one
  // (a review overturned the check's answer), so its card starts again from this lesson, like any other.
  const fromCheck = !!existing && isCheckCard(tx, existing);
  const item = existing && !fromCheck ? null : reviewItemFor(tx, receipt);
  if (!item) return;
  if (existing) tx.delete(reviewCards).where(eq(reviewCards.id, existing.id)).run();
  // Booked with the learner's own timing where they have applied a fit, the standard timing otherwise.
  const scheduled = firstSchedule(receipt.createdAt, receipt.rating, DEFAULT_RETENTION, scheduleParams(tx, receipt.profileId));
  tx.insert(reviewCards)
    .values({
      ...stamp(receipt.createdAt),
      profileId: receipt.profileId,
      skillId: receipt.skillId,
      nodeKey: receipt.nodeKey,
      contentVersionId: item.versionId,
      reviewItemId: item.id,
      source: item.source,
      fsrs: scheduled.card,
      dueAt: scheduled.dueAt,
      scheduler: SCHEDULER_ID,
    })
    .run();
}

/**
 * What a card asks next, once it has had `reviewsDone` reviews. Only a node with both a typed item and one that
 * asks a sound-input or picture exercise takes turns (`pickReviewItem`); every other card keeps the item it has.
 */
function nextItem(tx: Tx, card: CardRow, reviewsDone: number): { reviewItemId: string; source: CardRow['source'] } | Record<string, never> {
  const body = tx.select().from(contentVersions).where(eq(contentVersions.id, card.contentVersionId)).get()?.body as LessonOutput | undefined;
  const { typed, sameForm } = reviewItemsOf(body, card.nodeKey);
  if (!typed || !sameForm) return {};
  const next = pickReviewItem(body, card.nodeKey, reviewsDone);
  return next && next.id !== card.reviewItemId ? { reviewItemId: next.id, source: next.source } : {};
}

/** A review receipt reschedules its card, once. An ungradable result has no rating and changes nothing. */
function scheduleReview(tx: Tx, receipt: ReceiptRow): void {
  if (!receipt.rating) return;
  const card = tx.select().from(reviewCards).where(and(eq(reviewCards.skillId, receipt.skillId), eq(reviewCards.nodeKey, receipt.nodeKey))).get();
  if (!card || tx.select({ id: reviewLogs.id }).from(reviewLogs).where(eq(reviewLogs.receiptId, receipt.id)).get()) return;
  // The light schedule (spec/09 §9.4, item 8): a card that a unit's quick check started gets its first review within
  // 3 days like any card, and after that only the scheduler's own dates. The second early review is not booked.
  const pastDose = isCheckCard(tx, card) ? DOSE_CAPS_DAYS.length : 0;
  const scheduled = reviewSchedule(card.fsrs, receipt.createdAt, receipt.rating, card.reviewsDone + pastDose, DEFAULT_RETENTION, scheduleParams(tx, receipt.profileId));
  tx.update(reviewCards)
    .set({ fsrs: scheduled.card, dueAt: scheduled.dueAt, reviewsDone: card.reviewsDone + 1, ...nextItem(tx, card, card.reviewsDone + 1), updatedAt: receipt.createdAt })
    .where(eq(reviewCards.id, card.id))
    .run();
  tx.insert(reviewLogs)
    .values({
      ...stamp(receipt.createdAt),
      cardId: card.id,
      skillId: receipt.skillId,
      receiptId: receipt.id,
      rating: receipt.rating,
      log: scheduled.log,
      reviewedAt: receipt.createdAt,
      doseCapped: scheduled.doseCapped,
      // How long the learner took, for the planner's minutes once enough are measured.
      measuredMs: tx.select({ ms: attempts.timeMs }).from(attempts).where(eq(attempts.id, receipt.attemptId)).get()?.ms ?? null,
    })
    .run();
}

/** Works out a node's state again from every receipt it has. A retired node is left alone. */
export function refreshMastery(tx: Tx, skillId: string, nodeKey: string, timezone: string, now: number): void {
  const node = tx.select().from(nodes).where(and(eq(nodes.skillId, skillId), eq(nodes.nodeKey, nodeKey))).get();
  if (!node || node.state === 'retired') return;
  const rows = tx.select().from(receipts).where(and(eq(receipts.skillId, skillId), eq(receipts.nodeKey, nodeKey))).orderBy(asc(receipts.createdAt)).all();
  // An answer nobody could grade, or a placement question, does not start a node.
  if (!rows.some((r) => r.grade !== 'ungradable' && r.kind !== 'pretest' && r.kind !== 'audit' && r.kind !== 'probe')) return;
  const result = evaluateMastery(
    node.masteryPolicy,
    rows.map((r) => ({ id: r.id, kind: r.kind, grade: r.grade, score: r.score, hintsUsed: r.hintsUsed, told: r.told, createdAt: r.createdAt })),
    timezone,
  );
  if (result.state !== node.state) tx.update(nodes).set({ state: result.state, updatedAt: now }).where(eq(nodes.id, node.id)).run();
}

/** Call inside the transaction that wrote a receipt. */
export function afterReceipt(tx: Tx, receipt: ReceiptRow): void {
  if (receipt.kind === 'encode') ensureCard(tx, receipt);
  if (receipt.kind === 'review') scheduleReview(tx, receipt);
  if (receipt.kind === 'review') {
    const card = tx.select({ contentVersionId: reviewCards.contentVersionId }).from(reviewCards).where(and(eq(reviewCards.skillId, receipt.skillId), eq(reviewCards.nodeKey, receipt.nodeKey))).get();
    // A personal experiment measures the first review after a lesson. A review of a card that a quick check started
    // comes before any lesson (even when one has since been planned), so it is never an experiment's outcome.
    if (!card || !isCheckCard(tx, card)) recordExperimentOutcome(tx, receipt);
    // A concept that a quick check found already known, and whose review then did not go fully right, is taught after all.
    teachAfterAll(tx, receipt);
  }
  // What the app notices about session length must never cost the learner a graded answer: the look runs
  // in a savepoint of its own, and a failure there leaves the receipt and everything above as written.
  try {
    tx.transaction((inner) => recordSessionLook(inner, receipt));
  } catch {
    // Nothing was stored. The look is due again at the next answer.
  }
  const timezone = tx.select({ tz: profiles.timezone }).from(profiles).where(eq(profiles.id, receipt.profileId)).get()?.tz ?? 'UTC';
  refreshMastery(tx, receipt.skillId, receipt.nodeKey, timezone, receipt.createdAt);
}
