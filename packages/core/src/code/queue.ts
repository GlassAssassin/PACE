// The verification queue for generated code (spec/10 §10.5; DECISIONS D12, §2.13).
//
// A lesson version that holds code is stored as `pending_verification`. It stays that way, and is
// served to nobody, until an open app window has run its code in the sandbox and the report says
// it is sound. The queue is the set of such versions; each carries its own queue state in
// `verification.code`, so there is no second table to keep in step.
//
// With no window open nothing happens: the version waits, and the job that wrote it is paused.
// Any window that opens later (for the same profile) takes the check, and the job carries on.
//
// A window takes a check for a lease of 60 seconds and renews it while it works. If the window
// closes, the lease runs out and the check is back in the queue. A check that has been taken three
// times with no verdict is given up as failed: whatever is in it keeps bringing the runner down.
import { and, asc, contentVersions, eq, inArray, lessons, skills, type CodeVerificationJson, type Db } from '@pace/db';
import type { LessonOutput } from '../lessons/schema';
import type { DbLike } from '../tasks/types';
import { codeCheckItems, decideCodeCheck, type CodeCheckItem, type CodeCheckReport } from './verify';

export const CODE_CHECK_LEASE_MS = 60_000;
export const CODE_CHECK_MAX_CLAIMS = 3;
/** Shown on the paused job while a lesson waits for a window. */
export const CODE_CHECK_WAITING = "Waiting to check this lesson's code. That happens in the app window, so keep one open.";
export const CODE_CHECK_GAVE_UP = `The lesson's code could not be run to the end in the app window (tried ${CODE_CHECK_MAX_CLAIMS} times).`;

export const newCodeVerification = (): CodeVerificationJson => ({ status: 'queued', claims: 0, claimedBy: null, leaseUntil: null, expected: {}, summary: [], reasons: [], decidedAt: null });

type VersionRow = typeof contentVersions.$inferSelect;

function setCode(db: DbLike, version: VersionRow, code: CodeVerificationJson, now: number, extra: Partial<Pick<VersionRow, 'status'>> & { rejected?: string } = {}): void {
  db.update(contentVersions)
    .set({
      ...(extra.status ? { status: extra.status } : {}),
      verification: { ...version.verification, code, ...(extra.rejected ? { rejected: extra.rejected } : {}) },
      updatedAt: now,
    })
    .where(eq(contentVersions.id, version.id))
    .run();
}

const fail = (db: DbLike, version: VersionRow, code: CodeVerificationJson, reasons: string[], now: number): void =>
  setCode(db, version, { ...code, status: 'failed', claimedBy: null, leaseUntil: null, reasons, decidedAt: now }, now, {
    status: 'rejected',
    rejected: `The lesson's code did not pass its check in the sandbox: ${reasons.join('; ')}`.slice(0, 4000),
  });

/** The profile's lesson versions still waiting for their code to be checked, oldest first. */
function pending(db: DbLike, profileId: string): VersionRow[] {
  const own = db.select({ id: skills.id }).from(skills).where(eq(skills.profileId, profileId)).all().map((s) => s.id);
  if (own.length === 0) return [];
  return db
    .select()
    .from(contentVersions)
    .where(and(eq(contentVersions.status, 'pending_verification'), eq(contentVersions.kind, 'lesson'), inArray(contentVersions.skillId, own)))
    .orderBy(asc(contentVersions.createdAt), asc(contentVersions.id))
    .all();
}

export const pendingCodeChecks = (db: Db, profileId: string): number => pending(db, profileId).length;

export interface ClaimedCodeCheck {
  /** The content version being checked. */
  id: string;
  leaseMs: number;
  items: CodeCheckItem[];
}

/** What `POST /api/code-checks/claim` answers: a check to run, or none, and how many are waiting. */
export interface CodeCheckClaimDto {
  check: ClaimedCodeCheck | null;
  waiting: number;
}

export interface ClaimOutcome {
  check: ClaimedCodeCheck | null;
  /** True when a waiting version was settled without a run (given up, or overtaken), so its job should be woken. */
  settled: boolean;
}

/**
 * Hands the oldest waiting check to a window, for a lease. A check another window holds is passed
 * over until its lease runs out.
 */
export function claimCodeCheck(db: Db, profileId: string, windowId: string, now: number): ClaimOutcome {
  return db.transaction((tx) => {
    let settled = false;
    for (const version of pending(tx, profileId)) {
      const code = version.verification.code ?? newCodeVerification();
      const lesson = tx.select({ run: lessons.run }).from(lessons).where(eq(lessons.id, version.ownerId)).get();
      // A newer writing of the lesson has started: this version will never be published, so it is not run.
      if (!lesson || lesson.run !== version.verification.run) {
        fail(tx, version, code, ['overtaken by a newer writing of the lesson'], now);
        settled = true;
        continue;
      }
      if (code.claimedBy && code.claimedBy !== windowId && (code.leaseUntil ?? 0) > now) continue;
      if (code.claims >= CODE_CHECK_MAX_CLAIMS) {
        fail(tx, version, code, [CODE_CHECK_GAVE_UP], now);
        settled = true;
        continue;
      }
      // The window that already holds it is handed the same check again; that is not a new try.
      const again = code.claimedBy === windowId && (code.leaseUntil ?? 0) > now;
      setCode(tx, version, { ...code, claims: again ? code.claims : code.claims + 1, claimedBy: windowId, leaseUntil: now + CODE_CHECK_LEASE_MS }, now);
      return { check: { id: version.id, leaseMs: CODE_CHECK_LEASE_MS, items: codeCheckItems(version.body as LessonOutput) }, settled };
    }
    return { check: null, settled };
  });
}

const held = (db: DbLike, versionId: string, windowId: string): { version: VersionRow; code: CodeVerificationJson } | null => {
  const version = db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get();
  const code = version?.verification.code;
  return version && code && version.status === 'pending_verification' && code.claimedBy === windowId ? { version, code } : null;
};

/** Extends a window's lease while it is still working. False when the check is no longer this window's. */
export function renewCodeCheck(db: Db, versionId: string, windowId: string, now: number): boolean {
  return db.transaction((tx) => {
    const mine = held(tx, versionId, windowId);
    // A lease that has run out cannot be extended: the check is already back in the queue for any window to take.
    if (!mine || (mine.code.leaseUntil ?? 0) <= now) return false;
    setCode(tx, mine.version, { ...mine.code, leaseUntil: now + CODE_CHECK_LEASE_MS }, now);
    return true;
  });
}

/** Gives a check back unrun: this window's sandbox would not start. It does not count against the content. */
export function releaseCodeCheck(db: Db, versionId: string, windowId: string, now: number): boolean {
  return db.transaction((tx) => {
    const mine = held(tx, versionId, windowId);
    if (!mine) return false;
    setCode(tx, mine.version, { ...mine.code, claims: Math.max(0, mine.code.claims - 1), claimedBy: null, leaseUntil: null }, now);
    return true;
  });
}

export type SubmitOutcome = 'passed' | 'failed' | 'undecided' | 'gone';

/**
 * Takes a window's report and decides. A report is taken from the window that last claimed the
 * check, even if its lease has since run out, as long as no other window has claimed it meanwhile:
 * the report is about this exact version, and running it all again would settle nothing new.
 * Passed: the version becomes `checked` and goes on to its
 * blind solve and review, like any other. Failed: it is rejected, with code's own reasons, and
 * can never be published. Undecided: it goes back in the queue.
 */
export function submitCodeCheck(db: Db, versionId: string, windowId: string, report: CodeCheckReport, now: number): SubmitOutcome {
  return db.transaction((tx) => {
    const mine = held(tx, versionId, windowId);
    if (!mine) return 'gone';
    const { version, code } = mine;
    const decision = decideCodeCheck(version.body as LessonOutput, report);
    if (decision.outcome === 'undecided') {
      // A runner that never started says nothing about the content, so the try is handed back.
      const claims = decision.blamesContent ? code.claims : Math.max(0, code.claims - 1);
      setCode(tx, version, { ...code, claims, claimedBy: null, leaseUntil: null }, now);
      return 'undecided';
    }
    if (decision.outcome === 'failed') {
      fail(tx, version, { ...code, summary: decision.summary }, decision.reasons, now);
      return 'failed';
    }
    setCode(tx, version, { ...code, status: 'passed', claimedBy: null, leaseUntil: null, expected: decision.expected, summary: decision.summary, reasons: [], decidedAt: now }, now, { status: 'checked' });
    return 'passed';
  });
}
