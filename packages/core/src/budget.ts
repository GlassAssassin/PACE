import { aiCallLog, and, gte, inArray, type Db } from '@pace/db';

export interface Caps {
  dailyCalls: number;
  dailyOutputTokens: number;
}

export interface UsageToday {
  calls: number;
  outputTokens: number;
  inputTokens: number;
}

/** Start of the local calendar day containing `now`. */
export function startOfLocalDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The first moment of the next local calendar day. */
export function nextLocalDay(now: number): number {
  const d = new Date(startOfLocalDay(now));
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

/**
 * The daily usage budget (DECISIONS D13). On a subscription the limit is usage, not dollars,
 * so AI work is capped in calls and output tokens per local day.
 *
 * Allowance is reserved before a call is sent, so concurrent calls can't all pass the same check.
 * Three numbers add up to "calls spoken for today":
 *   - finished calls, read from the call log;
 *   - calls in flight, each holding one slot from `acquire()` until it is logged;
 *   - calls a running job still expects to make, held with `hold()`.
 * A job's own dispatch moves one unit from its hold to in-flight, so every single dispatch is
 * reserved, including repair retries.
 */
export class Budget {
  private inFlight = 0;
  private readonly holds = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly caps: () => Caps,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Calls finished today. A call that never started (Claude Code missing or signed out) used
   * nothing, and a call still being sent is counted as in flight instead.
   */
  usageToday(): UsageToday {
    const rows = this.db
      .select({ usage: aiCallLog.usage })
      .from(aiCallLog)
      .where(
        and(
          gte(aiCallLog.createdAt, startOfLocalDay(this.now())),
          inArray(aiCallLog.status, ['ok', 'invalid_output', 'adapter_error', 'rate_limited', 'cancelled']),
        ),
      )
      .all();
    let outputTokens = 0;
    let inputTokens = 0;
    for (const r of rows) {
      outputTokens += r.usage?.outputTokens ?? 0;
      inputTokens += r.usage?.inputTokens ?? 0;
    }
    return { calls: rows.length, outputTokens, inputTokens };
  }

  private held(): number {
    let total = 0;
    for (const n of this.holds.values()) total += n;
    return total;
  }

  private tokenCapReason(used: UsageToday): string | null {
    const cap = this.caps().dailyOutputTokens;
    return used.outputTokens >= cap ? `Daily cap of ${cap} output tokens reached.` : null;
  }

  /** Could `calls` more calls start today, counting what is already reserved? Reserves nothing. */
  check(calls = 1): { ok: boolean; reason?: string } {
    const used = this.usageToday();
    const caps = this.caps();
    if (used.calls + this.inFlight + this.held() + calls > caps.dailyCalls) {
      return { ok: false, reason: `Daily cap of ${caps.dailyCalls} AI calls reached.` };
    }
    const tokens = this.tokenCapReason(used);
    return tokens ? { ok: false, reason: tokens } : { ok: true };
  }

  /**
   * Reserves one call. Returns a release function (call it once the call is logged), or the
   * reason it was refused. Inside a job with held allowance, the slot comes out of that hold.
   */
  acquire(holdKey?: string): { release: () => void } | { refused: string } {
    const held = holdKey ? (this.holds.get(holdKey) ?? 0) : 0;
    if (holdKey && held > 0) {
      // Already counted in the hold, so only the token cap needs checking.
      const tokens = this.tokenCapReason(this.usageToday());
      if (tokens) return { refused: tokens };
      this.holds.set(holdKey, held - 1);
    } else {
      const allowed = this.check(1);
      if (!allowed.ok) return { refused: allowed.reason ?? 'Daily usage cap reached.' };
    }
    this.inFlight++;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.inFlight--;
      },
    };
  }

  /** Holds `calls` of today's allowance for a job. Returns false when there isn't enough left. */
  hold(key: string, calls: number): boolean {
    if (!this.check(calls).ok) return false;
    this.holds.set(key, calls);
    return true;
  }

  /** Gives back whatever a job still held. */
  drop(key: string): void {
    this.holds.delete(key);
  }
}
