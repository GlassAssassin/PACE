import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aiCallLog, stamp, type CallStatus } from '@pace/db';
import { Budget, nextLocalDay, startOfLocalDay } from './budget';
import { makeTestEnv, type TestEnv } from './testing';

let env: TestEnv;
const log = (status: CallStatus, outputTokens = 10, createdAt = Date.now()) =>
  env.db
    .insert(aiCallLog)
    .values({ ...stamp(createdAt), taskId: 't', adapter: 'mock', promptVersion: 'v', attempt: 0, status, usage: { inputTokens: 5, outputTokens } })
    .run();
const ok = (slot: { release: () => void } | { refused: string }) => 'release' in slot;

beforeEach(() => {
  env = makeTestEnv();
});
afterEach(() => env.close());

describe('Budget', () => {
  it('counts every finished call today, but not calls that never started, calls in flight, or yesterday’s', () => {
    const budget = new Budget(env.db, () => ({ dailyCalls: 10, dailyOutputTokens: 1e9 }));
    for (const s of ['ok', 'invalid_output', 'adapter_error', 'rate_limited', 'cancelled'] as const) log(s);
    log('not_started');
    log('sending');
    log('ok', 10, Date.now() - 36 * 3_600_000);
    expect(budget.usageToday()).toEqual({ calls: 5, outputTokens: 50, inputTokens: 25 });
  });

  it('counts in-flight calls against the cap until they are released', () => {
    const budget = new Budget(env.db, () => ({ dailyCalls: 2, dailyOutputTokens: 1e9 }));
    const a = budget.acquire();
    const b = budget.acquire();
    expect(ok(a) && ok(b)).toBe(true);
    expect(budget.acquire()).toEqual({ refused: 'Daily cap of 2 AI calls reached.' });
    if ('release' in a) {
      a.release();
      a.release();
    }
    expect(ok(budget.acquire())).toBe(true);
  });

  it('counts a job’s hold against everyone else', () => {
    const budget = new Budget(env.db, () => ({ dailyCalls: 3, dailyOutputTokens: 1e9 }));
    expect(budget.hold('job-a', 2)).toBe(true);
    expect(budget.hold('job-b', 2)).toBe(false);
    expect(ok(budget.acquire())).toBe(true);
    expect(ok(budget.acquire())).toBe(false);
    budget.drop('job-a');
    expect(budget.check(2).ok).toBe(true);
  });

  it('reserves every single dispatch inside a job, so repair retries can’t exceed the cap', () => {
    const budget = new Budget(env.db, () => ({ dailyCalls: 1, dailyOutputTokens: 1e9 }));
    expect(budget.hold('job', 1)).toBe(true);
    const first = budget.acquire('job');
    expect(ok(first)).toBe(true);
    // The hold is used up. A second dispatch in the same job (a repair retry) needs its own allowance.
    expect(ok(budget.acquire('job'))).toBe(false);
    if ('release' in first) first.release();
    log('ok');
    expect(ok(budget.acquire('job'))).toBe(false);
  });

  it('stops at the output-token cap, including for a job with held calls', () => {
    const budget = new Budget(env.db, () => ({ dailyCalls: 100, dailyOutputTokens: 50 }));
    expect(budget.hold('job', 3)).toBe(true);
    log('ok', 60);
    expect(budget.check().reason).toContain('output tokens');
    expect(budget.acquire('job')).toEqual({ refused: 'Daily cap of 50 output tokens reached.' });
    expect(budget.acquire()).toEqual({ refused: 'Daily cap of 50 output tokens reached.' });
  });

  it('finds the next local midnight', () => {
    const now = Date.now();
    const next = nextLocalDay(now);
    expect(next).toBeGreaterThan(now);
    expect(next - startOfLocalDay(now)).toBeGreaterThanOrEqual(23 * 3_600_000);
    expect(new Date(next).getHours()).toBe(0);
    expect(new Date(next).getMinutes()).toBe(0);
  });
});
