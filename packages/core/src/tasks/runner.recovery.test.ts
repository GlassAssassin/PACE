// Recovery and safety rules for the task runner: retrying under the same key, cancellation from
// outside, the daily cap under concurrency, and a profile deleted while its call is in flight.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aiCallLog, eq, profiles, taskInstances } from '@pace/db';
import { MockAdapter } from '../../../ai/src/mock';
import { Budget } from '../budget';
import { AdapterError, type ProviderAdapter } from '../provider';
import { makeTestEnv, REPO_PROMPTS, type TestEnv } from '../testing';
import { TaskRunner } from './runner';
import { selftestTask } from './selftest';
import type { AiTask, TaskContext } from './types';

let env: TestEnv;
let adapter: MockAdapter;
const ctx = (): TaskContext => ({ profileId: env.profileId, ref: { kind: 'profile', id: env.profileId }, params: { nonce: 'abc' } });
const makeRunner = (a: ProviderAdapter = adapter, budget?: Budget) =>
  new TaskRunner({ db: env.db, callLogsDir: env.callLogsDir, prompts: { dir: REPO_PROMPTS }, appName: 'PACE', getAdapter: () => a, budget });
const bumpTask: AiTask<{ nonce: string }, { echo: string; ready: boolean; note: string }> = {
  ...selftestTask,
  getRevision: (db, c) => db.select({ r: profiles.revision }).from(profiles).where(eq(profiles.id, c.ref.id)).get()?.r ?? -1,
  onResult: (tx, c) => {
    const row = tx.select({ r: profiles.revision }).from(profiles).where(eq(profiles.id, c.ref.id)).get();
    tx.update(profiles).set({ revision: (row?.r ?? 0) + 1 }).where(eq(profiles.id, c.ref.id)).run();
  },
};
const revision = () => env.db.select({ r: profiles.revision }).from(profiles).where(eq(profiles.id, env.profileId)).get()?.r;
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  env = makeTestEnv();
  adapter = new MockAdapter();
});
afterEach(() => env.close());

describe('retrying under the same idempotency key', () => {
  it('retries a failed run, then applies its result exactly once', async () => {
    const runner = makeRunner();
    adapter.mode = 'adapter_error';
    const first = await runner.run(bumpTask, ctx(), { idempotencyKey: 'k' });
    expect(first.status).toBe('failed');

    adapter.mode = 'valid';
    const second = await runner.run(bumpTask, ctx(), { idempotencyKey: 'k' });
    expect(second).toMatchObject({ status: 'succeeded', replayed: false, instanceId: first.instanceId });

    const third = await runner.run(bumpTask, ctx(), { idempotencyKey: 'k' });
    expect(third).toMatchObject({ status: 'succeeded', replayed: true });
    expect(revision()).toBe(1);
    expect(env.db.select().from(taskInstances).all()).toHaveLength(1);
  });

  it('lets a run interrupted by a restart be retried', async () => {
    const runner = makeRunner();
    adapter.delayMs = 40;
    const pending = runner.run(bumpTask, ctx(), { idempotencyKey: 'job:0' });
    await tick(5);
    runner.recoverInterrupted();
    expect((await pending).status).toBe('failed');

    adapter.delayMs = 0;
    const retried = await runner.run(bumpTask, ctx(), { idempotencyKey: 'job:0' });
    expect(retried.status).toBe('succeeded');
    expect(revision()).toBe(1);
  });

  it('refuses a second run while the first is still in progress', async () => {
    const runner = makeRunner();
    adapter.delayMs = 30;
    const pending = runner.run(bumpTask, ctx(), { idempotencyKey: 'k' });
    await tick(5);
    expect((await runner.run(bumpTask, ctx(), { idempotencyKey: 'k' })).status).toBe('in_progress');
    expect((await pending).status).toBe('succeeded');
    expect(revision()).toBe(1);
  });
});

describe('cancellation from outside', () => {
  it('cancels the run and discards its result when the caller’s signal aborts', async () => {
    const runner = makeRunner();
    // Long enough that a busy computer cannot finish the call before the abort (it did once at 60 ms).
    adapter.delayMs = 400;
    const controller = new AbortController();
    const pending = runner.run(bumpTask, ctx(), { signal: controller.signal });
    await tick(5);
    controller.abort();
    const out = await pending;
    expect(out.status).toBe('cancelled');
    expect(revision()).toBe(0);
  });

  it('does not start a call when the signal is already aborted', async () => {
    const runner = makeRunner();
    const controller = new AbortController();
    controller.abort();
    expect((await runner.run(bumpTask, ctx(), { signal: controller.signal })).status).toBe('cancelled');
    expect(adapter.requests).toHaveLength(0);
  });
});

describe('the daily cap', () => {
  it('holds under concurrency: two runs can’t both take the last call', async () => {
    adapter.delayMs = 30;
    const runner = makeRunner(adapter, new Budget(env.db, () => ({ dailyCalls: 1, dailyOutputTokens: 1e9 })));
    const [a, b] = await Promise.all([runner.run(selftestTask, ctx()), runner.run(selftestTask, ctx())]);
    expect([a.status, b.status].sort()).toEqual(['budget', 'succeeded']);
    expect(adapter.requests).toHaveLength(1);
  });

  it('does not count a call that never started, but counts every dispatched one', async () => {
    const budget = new Budget(env.db, () => ({ dailyCalls: 100, dailyOutputTokens: 1e9 }));
    const notInstalled: ProviderAdapter = {
      id: 'claude_code',
      status: async () => ({ ready: false, state: 'not_installed', detail: '' }),
      runStructured: async () => {
        throw new AdapterError('not_installed', 'Claude Code was not found on this computer.');
      },
      openChat: () => {
        throw new Error('unused');
      },
    };
    await makeRunner(notInstalled, budget).run(selftestTask, ctx());
    expect(env.db.select().from(aiCallLog).all()[0]!.status).toBe('not_started');
    expect(budget.usageToday().calls).toBe(0);

    adapter.mode = 'adapter_error';
    await makeRunner(adapter, budget).run(selftestTask, ctx());
    expect(budget.usageToday().calls).toBe(1);
  });
});

describe('a job’s calls and the cap', () => {
  it('makes repair retries inside a job draw their own allowance', async () => {
    const budget = new Budget(env.db, () => ({ dailyCalls: 1, dailyOutputTokens: 1e9 }));
    expect(budget.hold('job-1', 1)).toBe(true);
    adapter.mode = 'invalid_always';
    const out = await makeRunner(adapter, budget).run(selftestTask, ctx(), { jobId: 'job-1' });
    expect(out.status).toBe('budget');
    expect(adapter.requests).toHaveLength(1);
  });
});

describe('the call log', () => {
  it('has a row for a call from the moment it is sent', async () => {
    const runner = makeRunner();
    adapter.delayMs = 40;
    const pending = runner.run(selftestTask, ctx());
    await tick(10);
    const during = env.db.select().from(aiCallLog).all();
    expect(during).toHaveLength(1);
    expect(during[0]).toMatchObject({ status: 'sending' });
    expect(during[0]!.requestRef).toBeTruthy();
    await pending;
    expect(env.db.select().from(aiCallLog).all()[0]).toMatchObject({ status: 'ok' });
  });

  it('closes calls left "sending" by a restart', async () => {
    const runner = makeRunner();
    adapter.delayMs = 40;
    const pending = runner.run(selftestTask, ctx());
    await tick(10);
    runner.recoverInterrupted();
    expect(env.db.select().from(aiCallLog).all()[0]).toMatchObject({ status: 'adapter_error', error: 'Interrupted by an app restart.' });
    await pending;
  });

  it('keeps the usage of a call that failed after the model had answered', async () => {
    const answeredThenCancelled: ProviderAdapter = {
      id: 'claude_code',
      status: async () => ({ ready: true, state: 'ready', detail: '' }),
      runStructured: async () => {
        const err = new AdapterError('cancelled', 'Cancelled.');
        err.usage = { inputTokens: 40, outputTokens: 7 };
        throw err;
      },
      openChat: () => {
        throw new Error('unused');
      },
    };
    const budget = new Budget(env.db, () => ({ dailyCalls: 10, dailyOutputTokens: 1e9 }));
    await makeRunner(answeredThenCancelled, budget).run(selftestTask, ctx());
    expect(env.db.select().from(aiCallLog).all()[0]).toMatchObject({ status: 'cancelled', usage: { inputTokens: 40, outputTokens: 7 } });
    expect(budget.usageToday()).toMatchObject({ calls: 1, outputTokens: 7 });
  });
});

describe('retrying while the previous attempt is still stopping', () => {
  it('is refused until that attempt has settled, then works', async () => {
    const runner = makeRunner();
    adapter.delayMs = 60;
    const first = runner.run(bumpTask, ctx(), { idempotencyKey: 'k' });
    await tick(5);
    const id = env.db.select().from(taskInstances).where(eq(taskInstances.idempotencyKey, 'k')).get()!.id;
    runner.cancel(id);

    const tooSoon = await runner.run(bumpTask, ctx(), { idempotencyKey: 'k' });
    expect(tooSoon).toMatchObject({ status: 'in_progress', errors: ['The previous attempt is still stopping.'] });
    expect((await first).status).toBe('cancelled');

    adapter.delayMs = 0;
    const retried = await runner.run(bumpTask, ctx(), { idempotencyKey: 'k' });
    expect(retried.status).toBe('succeeded');
    expect(revision()).toBe(1);
  });
});

describe('a profile deleted while its call is in flight', () => {
  it('leaves no call log and applies nothing', async () => {
    const runner = makeRunner();
    adapter.delayMs = 40;
    const pending = runner.run(bumpTask, ctx());
    await tick(5);
    // What the server does on deletion: cancel, then remove every row for the profile.
    for (const t of env.db.select().from(taskInstances).all()) runner.cancel(t.id);
    env.db.delete(aiCallLog).where(eq(aiCallLog.profileId, env.profileId)).run();
    env.db.delete(taskInstances).where(eq(taskInstances.profileId, env.profileId)).run();
    env.db.delete(profiles).where(eq(profiles.id, env.profileId)).run();

    const out = await pending;
    expect(out.status).not.toBe('succeeded');
    expect(env.db.select().from(aiCallLog).all()).toHaveLength(0);
    expect(env.db.select().from(taskInstances).all()).toHaveLength(0);
  });

  it('refuses new work for a profile that no longer exists', async () => {
    const runner = makeRunner();
    const out = await runner.run(selftestTask, { profileId: 'gone', ref: { kind: 'profile', id: 'gone' } });
    expect(out.status).toBe('failed');
    expect(adapter.requests).toHaveLength(0);
    expect(env.db.select().from(taskInstances).all()).toHaveLength(0);
  });
});
