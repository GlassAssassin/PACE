import { afterEach, describe, expect, it } from 'vitest';
import { makeTestEnv, type TestEnv } from '../testing';
import { JobRunner } from './runner';

let env: TestEnv;
afterEach(() => env.close());

describe('JobRunner.stop', () => {
  it('ends background work at shutdown without touching a closed database', async () => {
    env = makeTestEnv();
    const jobs = new JobRunner({ db: env.db, concurrency: () => 1 });
    let release: () => void = () => {};
    let aborted = false;
    jobs.register('slow', async (ctx) => {
      ctx.signal.addEventListener('abort', () => (aborted = true));
      await new Promise<void>((resolve) => (release = resolve));
      // What a real handler does next: touch the database, which by now has closed.
      ctx.setStage('After the wait', 50);
      ctx.checkpoint();
    });
    const first = jobs.enqueue({ kind: 'slow', profileId: env.profileId, ref: { kind: 'test', id: '1' } });
    const second = jobs.enqueue({ kind: 'slow', profileId: env.profileId, ref: { kind: 'test', id: '2' } });
    await new Promise((r) => setTimeout(r, 10));
    expect(jobs.get(first.id)?.status).toBe('running');

    const idle = jobs.idle();
    jobs.stop();
    await idle; // Anything waiting for the runner is let go.
    expect(aborted).toBe(true);
    // The rows stay as they were, so the next start can resume them.
    expect(jobs.get(first.id)?.status).toBe('running');
    expect(jobs.get(second.id)?.status).toBe('queued');

    const errors: unknown[] = [];
    const onError = (e: unknown) => errors.push(e);
    process.on('unhandledRejection', onError);
    release();
    await new Promise((r) => setTimeout(r, 20));
    process.off('unhandledRejection', onError);
    expect(errors).toEqual([]);
    expect(jobs.get(second.id)?.status).toBe('queued');
  });
});
