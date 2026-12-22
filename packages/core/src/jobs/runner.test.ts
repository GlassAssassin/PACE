import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aiCallLog, generationJobs, stamp } from '@pace/db';
import { Budget } from '../budget';
import { makeTestEnv, type TestEnv } from '../testing';
import { JobRunner, type JobRow } from './runner';

let env: TestEnv;
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const enqueue = (runner: JobRunner, kind: string, extra: Partial<Parameters<JobRunner['enqueue']>[0]> = {}) =>
  runner.enqueue({ kind, profileId: env.profileId, ref: { kind: 'profile', id: env.profileId }, ...extra });

beforeEach(() => {
  env = makeTestEnv();
});
afterEach(() => env.close());

describe('JobRunner', () => {
  it('runs a job through its stages and reports progress', async () => {
    const runner = new JobRunner({ db: env.db, concurrency: () => 2 });
    const seen: string[] = [];
    runner.onChange((j: JobRow) => seen.push(`${j.status}:${j.stage}:${j.progress}`));
    runner.register('demo', async (ctx) => {
      ctx.setStage('Step one', 40);
      ctx.checkpoint();
      ctx.countCall();
      ctx.setStage('Step two', 80);
    });
    const job = enqueue(runner, 'demo');
    await runner.idle();
    const done = runner.get(job.id)!;
    expect(done.status).toBe('succeeded');
    expect(done.progress).toBe(100);
    expect(done.usedCalls).toBe(1);
    expect(seen).toContain('running:Step one:40');
    expect(seen.at(-1)).toBe('succeeded:Done:100');
  });

  it('never runs more jobs at once than the concurrency limit', async () => {
    const runner = new JobRunner({ db: env.db, concurrency: () => 2 });
    let active = 0;
    let peak = 0;
    runner.register('slow', async () => {
      active++;
      peak = Math.max(peak, active);
      await tick(15);
      active--;
    });
    for (let i = 0; i < 5; i++) enqueue(runner, 'slow');
    await runner.idle();
    expect(peak).toBe(2);
    expect(env.db.select().from(generationJobs).all().every((j) => j.status === 'succeeded')).toBe(true);
  });

  it('runs higher-priority jobs first', async () => {
    const runner = new JobRunner({ db: env.db, concurrency: () => 1 });
    const order: string[] = [];
    runner.register('p', async (ctx) => {
      order.push(String(ctx.job.params.name));
      await tick(2);
    });
    enqueue(runner, 'p', { params: { name: 'first-started' }, priority: 3 });
    enqueue(runner, 'p', { params: { name: 'background' }, priority: 3 });
    enqueue(runner, 'p', { params: { name: 'learner-waiting' }, priority: 0 });
    await runner.idle();
    expect(order).toEqual(['first-started', 'learner-waiting', 'background']);
  });

  it('cancels a running job at its next checkpoint', async () => {
    const runner = new JobRunner({ db: env.db, concurrency: () => 1 });
    let reachedEnd = false;
    runner.register('long', async (ctx) => {
      ctx.setStage('Working', 10);
      await tick(20);
      ctx.checkpoint();
      reachedEnd = true;
    });
    const job = enqueue(runner, 'long');
    await tick(5);
    expect(runner.cancel(job.id)).toBe(true);
    await runner.idle();
    expect(runner.get(job.id)!.status).toBe('cancelled');
    expect(reachedEnd).toBe(false);
  });

  it('cancels a queued job without running it', async () => {
    const runner = new JobRunner({ db: env.db, concurrency: () => 1 });
    let ran = 0;
    runner.register('x', async () => {
      ran++;
      await tick(10);
    });
    enqueue(runner, 'x');
    const second = enqueue(runner, 'x');
    runner.cancel(second.id);
    await runner.idle();
    expect(ran).toBe(1);
    expect(runner.get(second.id)!.status).toBe('cancelled');
  });

  it('records a failure with its message', async () => {
    const runner = new JobRunner({ db: env.db, concurrency: () => 1 });
    runner.register('bad', async () => {
      throw new Error('boom');
    });
    const job = enqueue(runner, 'bad');
    await runner.idle();
    expect(runner.get(job.id)).toMatchObject({ status: 'failed', error: 'boom' });
  });

  it('resumes jobs that were running when the app stopped', async () => {
    const meta = stamp();
    env.db
      .insert(generationJobs)
      .values({ ...meta, profileId: env.profileId, kind: 'demo', refKind: 'profile', refId: env.profileId, params: {}, priority: 3, stage: 'Half way', progress: 50, status: 'running', reservedCalls: 1, usedCalls: 0 })
      .run();
    const runner = new JobRunner({ db: env.db, concurrency: () => 1 });
    runner.register('demo', async () => {});
    expect(runner.resumePending()).toBe(1);
    await runner.idle();
    expect(runner.get(meta.id)!.status).toBe('succeeded');
  });

  it('pauses a job that would exceed the daily budget, and resumes it later', async () => {
    env.db.insert(aiCallLog).values({ ...stamp(), taskId: 't', adapter: 'mock', promptVersion: 'v', attempt: 0, status: 'ok' }).run();
    let cap = 1;
    const runner = new JobRunner({ db: env.db, concurrency: () => 1, budget: new Budget(env.db, () => ({ dailyCalls: cap, dailyOutputTokens: 1e9 })) });
    runner.register('demo', async () => {});
    const job = enqueue(runner, 'demo', { reservedCalls: 2 });
    await runner.idle();
    expect(runner.get(job.id)!.status).toBe('paused');
    cap = 10;
    expect(runner.resumePaused()).toBe(1);
    await runner.idle();
    expect(runner.get(job.id)!.status).toBe('succeeded');
  });
});
