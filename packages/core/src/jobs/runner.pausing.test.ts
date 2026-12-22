// Pausing rules for the job runner: a closed dispatch gate, a handler that pauses itself, and the
// usage budget shared between concurrent jobs.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aiCallLog, generationJobs, stamp } from '@pace/db';
import { Budget } from '../budget';
import { makeTestEnv, type TestEnv } from '../testing';
import { JobPaused, JobRunner } from './runner';

let env: TestEnv;
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const enqueue = (runner: JobRunner, kind: string, reservedCalls = 1) =>
  runner.enqueue({ kind, profileId: env.profileId, ref: { kind: 'profile', id: env.profileId }, reservedCalls });

beforeEach(() => {
  env = makeTestEnv();
});
afterEach(() => env.close());

describe('JobRunner pausing', () => {
  it('starts nothing while the gate is closed, including jobs queued afterwards', async () => {
    let blocked: string | null = 'Claude usage limit reached.';
    const runner = new JobRunner({ db: env.db, concurrency: () => 2, gate: () => blocked });
    let ran = 0;
    runner.register('demo', async () => {
      ran++;
    });
    const first = enqueue(runner, 'demo');
    const second = enqueue(runner, 'demo');
    await runner.idle();
    expect(ran).toBe(0);
    expect(runner.get(first.id)).toMatchObject({ status: 'paused', error: 'Claude usage limit reached.' });
    expect(runner.get(second.id)!.status).toBe('paused');

    blocked = null;
    expect(runner.resumePaused()).toBe(2);
    await runner.idle();
    expect(ran).toBe(2);
    expect(runner.get(first.id)!.status).toBe('succeeded');
  });

  it('pauses a job whose handler hits a limit, and runs it again on resume', async () => {
    const runner = new JobRunner({ db: env.db, concurrency: () => 1 });
    let attempts = 0;
    runner.register('limited', async () => {
      attempts++;
      if (attempts === 1) throw new JobPaused('Claude usage limit reached.');
    });
    const job = enqueue(runner, 'limited');
    await runner.idle();
    expect(runner.get(job.id)).toMatchObject({ status: 'paused', error: 'Claude usage limit reached.' });

    runner.resumePaused();
    await runner.idle();
    expect(attempts).toBe(2);
    expect(runner.get(job.id)!.status).toBe('succeeded');
  });

  it('never lets two jobs hold the same remaining allowance', async () => {
    const budget = new Budget(env.db, () => ({ dailyCalls: 3, dailyOutputTokens: 1e9 }));
    const runner = new JobRunner({ db: env.db, concurrency: () => 2, budget });
    runner.register('two-calls', async () => {
      await tick(15);
    });
    const a = enqueue(runner, 'two-calls', 2);
    const b = enqueue(runner, 'two-calls', 2);
    await runner.idle();
    const statuses = [runner.get(a.id)!.status, runner.get(b.id)!.status].sort();
    expect(statuses).toEqual(['paused', 'succeeded']);
  });

  it('holds only the calls a resumed job still has to make', async () => {
    // One of the job's three calls was already made and logged before the restart.
    env.db.insert(aiCallLog).values({ ...stamp(), taskId: 't', adapter: 'mock', promptVersion: 'v', attempt: 0, status: 'ok' }).run();
    const meta = stamp();
    env.db
      .insert(generationJobs)
      .values({ ...meta, profileId: env.profileId, kind: 'three', refKind: 'profile', refId: env.profileId, params: {}, priority: 3, stage: 'Round 2', progress: 33, status: 'running', reservedCalls: 3, usedCalls: 1 })
      .run();
    const budget = new Budget(env.db, () => ({ dailyCalls: 3, dailyOutputTokens: 1e9 }));
    const runner = new JobRunner({ db: env.db, concurrency: () => 1, budget });
    runner.register('three', async () => {});
    runner.resumePending();
    await runner.idle();
    expect(runner.get(meta.id)!.status).toBe('succeeded');
  });

  it('releases a job’s held allowance when it ends', async () => {
    const budget = new Budget(env.db, () => ({ dailyCalls: 2, dailyOutputTokens: 1e9 }));
    const runner = new JobRunner({ db: env.db, concurrency: () => 1, budget });
    runner.register('none', async () => {});
    enqueue(runner, 'none', 2);
    await runner.idle();
    expect(budget.check(2).ok).toBe(true);
  });
});

describe('a job that makes no AI call', () => {
  it('starts at once: past a closed gate, a used-up budget and a queue that is full', async () => {
    env.db.insert(aiCallLog).values({ ...stamp(), taskId: 't', adapter: 'mock', promptVersion: 'v', attempt: 0, status: 'ok' }).run();
    const budget = new Budget(env.db, () => ({ dailyCalls: 1, dailyOutputTokens: 0 }));
    const runner = new JobRunner({ db: env.db, concurrency: () => 1, budget, gate: () => 'Claude usage limit reached.' });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const ran: string[] = [];
    runner.register('slow', async () => {
      ran.push('slow');
      await held;
    });
    runner.register('code-only', async () => {
      ran.push('code-only');
    });
    // The one place is taken by a job that will not finish yet (it holds no call either, so it could start).
    const slow = enqueue(runner, 'slow', 0);
    const paid = enqueue(runner, 'code-only', 1);
    const free = enqueue(runner, 'code-only', 0);
    await tick();
    // The job with a call to make waits for the place. The one with none ran, although the only place was taken.
    expect(runner.get(paid.id)!.status).toBe('queued');
    expect(runner.get(free.id)).toMatchObject({ status: 'succeeded', reservedCalls: 0, usedCalls: 0 });
    expect(ran).toEqual(['slow', 'code-only']);
    release();
    await runner.idle();
    expect(runner.get(slow.id)!.status).toBe('succeeded');
    // With the place free, the job that needs a call meets the closed gate and the used-up day, and waits.
    expect(runner.get(paid.id)).toMatchObject({ status: 'paused', error: 'Claude usage limit reached.' });
    expect(ran).toEqual(['slow', 'code-only']);
    expect(budget.check(1).ok).toBe(false);
  });

  it('holds nothing of the day’s allowance, and a job with a call to make still holds at least one', async () => {
    const budget = new Budget(env.db, () => ({ dailyCalls: 1, dailyOutputTokens: 1e9 }));
    const runner = new JobRunner({ db: env.db, concurrency: () => 3, budget });
    const seen: boolean[] = [];
    runner.register('look', async () => {
      // While this job runs, is a call still free for somebody else?
      seen.push(budget.check(1).ok);
      await tick(10);
    });
    enqueue(runner, 'look', 0);
    await runner.idle();
    enqueue(runner, 'look', 1);
    await runner.idle();
    expect(seen).toEqual([true, false]);
  });

  it('is picked up again after a restart like any other job', async () => {
    const meta = stamp();
    env.db.insert(generationJobs).values({ ...meta, profileId: env.profileId, kind: 'code-only', refKind: 'profile', refId: env.profileId, params: {}, priority: 0, stage: 'Starting', progress: 0, status: 'running', reservedCalls: 0, usedCalls: 0 }).run();
    const runner = new JobRunner({ db: env.db, concurrency: () => 1, gate: () => 'Claude usage limit reached.' });
    let ran = 0;
    runner.register('code-only', async () => {
      ran++;
    });
    expect(runner.resumePending()).toBe(1);
    await runner.idle();
    expect(ran).toBe(1);
    expect(runner.get(meta.id)!.status).toBe('succeeded');
  });
});
