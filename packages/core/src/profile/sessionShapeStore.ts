// The bookkeeping around the session-shape rule (`sessionShape.ts`; DECISIONS §2.14): a learner's
// graded answers with their times, the verdict stored at each look, and the suggestion that
// follows a fade. Nothing here changes how long a session is: a shorter one is only ever offered.
import { and, desc, eq, inArray, learnerProfiles, receipts, sessionReadings, stamp, type Tx } from '@pace/db';
import type { DbLike } from '../tasks/types';
import { appliedValue, proposeChange, withdrawProposal } from './adaptations';
import { isLook, proposedSessionMinutes, readSessionShape, SESSION_RULES, sessionShapeLine, sittingsFrom, type SessionShapeReadout, type TimedAnswer } from './sessionShape';

type ReceiptRow = typeof receipts.$inferSelect;

const OUTCOME: Record<string, 0 | 0.5 | 1> = { recalled: 1, partial: 0.5, lapsed: 0 };

/** Every first answer of a learner that was graded, in lessons and reviews, with when it was given. */
export function timedAnswers(db: DbLike, profileId: string): TimedAnswer[] {
  return db
    .select({ grade: receipts.grade, createdAt: receipts.createdAt, attemptNo: receipts.attemptNo })
    .from(receipts)
    .where(and(eq(receipts.profileId, profileId), inArray(receipts.kind, ['encode', 'review'])))
    .all()
    .filter((r) => r.attemptNo === 1 && OUTCOME[r.grade] !== undefined)
    .map((r) => ({ at: r.createdAt, outcome: OUTCOME[r.grade]! }));
}

/** How many sittings count so far. */
export const sittingCount = (db: DbLike, profileId: string): number => sittingsFrom(timedAnswers(db, profileId)).length;

/** The verdict from the newest look, if there has been one. */
export function latestReading(db: DbLike, profileId: string): SessionShapeReadout | undefined {
  const row = db.select().from(sessionReadings).where(eq(sessionReadings.profileId, profileId)).orderBy(desc(sessionReadings.sittings)).get();
  return row ? (row.readout as SessionShapeReadout) : undefined;
}

/** The session length the learner has applied from a suggestion, in minutes, or null when they have applied none. */
export function appliedSessionMinutes(db: DbLike, profileId: string): number | null {
  const value = appliedValue(db, profileId, 'session_minutes');
  return value && /^\d+$/.test(value) ? Number(value) : null;
}

/** What the learner said, as the profile holds it: the length their sessions are planned at before any suggestion. */
function statedSessionMinutes(db: DbLike, profileId: string): number | null {
  const row = db.select({ traits: learnerProfiles.traits }).from(learnerProfiles).where(eq(learnerProfiles.profileId, profileId)).orderBy(desc(learnerProfiles.version)).get();
  return Number(row?.traits.session_shape.value.session_minutes ?? 0) || null;
}

/** The session length in effect: an applied suggestion, else what the learner said, else null (no profile yet). */
export function sessionMinutesInEffect(db: DbLike, profileId: string): number | null {
  return appliedSessionMinutes(db, profileId) ?? statedSessionMinutes(db, profileId);
}

/**
 * Call inside the transaction that wrote a receipt. A verdict is worked out at a look (10 finished
 * sittings, then each doubling), once, over the sittings that are over: the one this answer belongs
 * to is still going on and is left out. A fade found there becomes a suggestion.
 */
export function recordSessionLook(tx: Tx, receipt: ReceiptRow): void {
  if ((receipt.kind !== 'encode' && receipt.kind !== 'review') || receipt.attemptNo !== 1 || OUTCOME[receipt.grade] === undefined) return;
  const answers = timedAnswers(tx, receipt.profileId).sort((a, b) => b.at - a.at);
  // Walk back from this answer to where the sitting it belongs to began.
  const gap = SESSION_RULES.gapMinutes * 60_000;
  let started = receipt.createdAt;
  for (const a of answers) {
    if (a.at > started) continue;
    if (started - a.at > gap) break;
    started = a.at;
  }
  const finished = answers.filter((a) => a.at < started);
  const sittings = sittingsFrom(finished).length;
  if (!isLook(sittings)) return;
  if (tx.select({ id: sessionReadings.id }).from(sessionReadings).where(and(eq(sessionReadings.profileId, receipt.profileId), eq(sessionReadings.sittings, sittings))).get()) return;
  const readout = readSessionShape(finished, `session-shape-v1:${receipt.profileId}:${sittings}`);
  tx.insert(sessionReadings).values({ ...stamp(receipt.createdAt), profileId: receipt.profileId, sittings, readout }).run();
  const current = sessionMinutesInEffect(tx, receipt.profileId);
  // Without a profile there is no "How you learn" page to offer anything on; the reading is kept for when there is.
  const shorter = current === null ? null : proposedSessionMinutes(readout, current);
  if (shorter === null) {
    // A later look that no longer shows a fade (or shows one no shorter than the session in use) takes back a suggestion still waiting.
    withdrawProposal(tx, receipt.profileId, 'session_minutes');
    return;
  }
  const applied = appliedSessionMinutes(tx, receipt.profileId);
  proposeChange(tx, receipt.profileId, { field: 'session_minutes', from: applied === null ? 'as_stated' : String(applied), to: String(shorter), basis: { kind: 'session_shape', line: sessionShapeLine(readout) } }, receipt.createdAt);
}
