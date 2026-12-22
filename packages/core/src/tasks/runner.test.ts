import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { z } from 'zod';
import { aiCallLog, eq, profiles, taskInstances } from '@pace/db';
import { MockAdapter } from '../../../ai/src/mock';
import { Budget } from '../budget';
import { makeTestEnv, REPO_PROMPTS, type TestEnv } from '../testing';
import { TaskRunner } from './runner';
import { selftestTask } from './selftest';
import type { AiTask, TaskContext } from './types';

let env: TestEnv;
let adapter: MockAdapter;
let runner: TaskRunner;
const ctx = (): TaskContext => ({ profileId: env.profileId, ref: { kind: 'profile', id: env.profileId }, params: { nonce: 'abc' } });

/** A task whose result bumps the profile revision, so staleness and double-application are observable. */
const bumpTask: AiTask<{ nonce: string }, { echo: string; ready: boolean; note: string }> = {
  ...selftestTask,
  id: 'engine.selftest',
  getRevision: (db, c) => db.select({ r: profiles.revision }).from(profiles).where(eq(profiles.id, c.ref.id)).get()?.r ?? -1,
  onResult: (tx, c) => {
    const row = tx.select({ r: profiles.revision }).from(profiles).where(eq(profiles.id, c.ref.id)).get();
    tx.update(profiles).set({ revision: (row?.r ?? 0) + 1 }).where(eq(profiles.id, c.ref.id)).run();
  },
};
const revision = () => env.db.select({ r: profiles.revision }).from(profiles).where(eq(profiles.id, env.profileId)).get()!.r;
const instance = (id: string) => env.db.select().from(taskInstances).where(eq(taskInstances.id, id)).get()!;

beforeEach(() => {
  env = makeTestEnv();
  adapter = new MockAdapter();
  runner = new TaskRunner({ db: env.db, callLogsDir: env.callLogsDir, prompts: { dir: REPO_PROMPTS }, appName: 'PACE', getAdapter: () => adapter });
});
afterEach(() => env.close());

describe('TaskRunner', () => {
  it('runs a task end to end and logs the call', async () => {
    const out = await runner.run(selftestTask, ctx());
    expect(out.status).toBe('succeeded');
    if (out.status !== 'succeeded') return;
    expect(out.output.echo).toBe('abc');
    expect(instance(out.instanceId).status).toBe('succeeded');
    const calls = env.db.select().from(aiCallLog).all();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.status).toBe('ok');
    expect(calls[0]!.requestRef).toBeTruthy();
  });

  it('sends the envelope with the input and the input as the user message', async () => {
    await runner.run(selftestTask, ctx());
    const req = adapter.requests[0]!;
    const input = JSON.parse(req.inputJson);
    expect(input.nonce).toBe('abc');
    expect(input.envelope.task_id).toBe('engine.selftest');
    expect(input.envelope.input_revision).toBe(0);
    expect(input.envelope.instruction_language).toBe('English');
    expect(req.systemPrompt).toContain('The input JSON is the user message.');
    expect(req.systemPrompt).not.toContain('{{');
  });

  it('repairs invalid output by feeding the errors back', async () => {
    adapter.mode = 'invalid_once';
    const out = await runner.run(selftestTask, ctx());
    expect(out.status).toBe('succeeded');
    expect(adapter.requests).toHaveLength(2);
    const repair = JSON.parse(adapter.requests[1]!.inputJson).repair;
    expect(repair.validation_errors.length).toBeGreaterThan(0);
    expect(env.db.select().from(aiCallLog).all().map((c) => c.status)).toEqual(['invalid_output', 'ok']);
  });

  it('rejects output that stays invalid after 2 repair retries', async () => {
    adapter.mode = 'invalid_always';
    const out = await runner.run(bumpTask, ctx());
    expect(out.status).toBe('failed');
    expect(adapter.requests).toHaveLength(3);
    expect(revision()).toBe(0);
    expect(instance(out.instanceId).errors?.length).toBeGreaterThan(0);
  });

  it('rejects output that passes the schema but fails post-validation', async () => {
    const wrongEcho = new MockAdapter({ fixtures: { 'engine.selftest': () => ({ echo: 'nope', ready: true, note: '' }) } });
    adapter = wrongEcho;
    const out = await runner.run(selftestTask, ctx());
    expect(out.status).toBe('failed');
  });

  it('records the call and asks for no repair when a check of its own throws', async () => {
    const faulty: typeof selftestTask = { ...selftestTask, postValidate: () => { throw new Error('Invalid regular expression'); } };
    const out = await runner.run(faulty, ctx());
    expect(out.status).toBe('failed');
    expect(adapter.requests).toHaveLength(1);
    const calls = env.db.select().from(aiCallLog).all();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.status).toBe('invalid_output');
    expect(calls[0]!.error).toContain('A check inside the app failed');
    expect(calls[0]!.responseRef).toBeTruthy();
    expect(instance(out.instanceId).errors?.[0]).toContain('Invalid regular expression');
    // The call's slot was given back: the next run is not held up.
    expect((await runner.run(selftestTask, ctx())).status).toBe('succeeded');
  });

  it('applies a result once: a duplicate run with the same key is a no-op', async () => {
    const first = await runner.run(bumpTask, ctx(), { idempotencyKey: 'k1' });
    const second = await runner.run(bumpTask, ctx(), { idempotencyKey: 'k1' });
    expect(first.status).toBe('succeeded');
    expect(second.status).toBe('succeeded');
    if (second.status === 'succeeded') expect(second.replayed).toBe(true);
    expect(revision()).toBe(1);
    expect(adapter.requests).toHaveLength(1);
  });

  it('rejects a stale result when the resource changed during the call', async () => {
    adapter.delayMs = 30;
    const pending = runner.run(bumpTask, ctx());
    env.db.update(profiles).set({ revision: 7 }).where(eq(profiles.id, env.profileId)).run();
    const out = await pending;
    expect(out.status).toBe('stale');
    expect(revision()).toBe(7);
    expect(instance(out.instanceId).status).toBe('stale');
  });

  it('discards the result of a run cancelled during the call', async () => {
    adapter.delayMs = 50;
    const pending = runner.run(bumpTask, ctx(), { idempotencyKey: 'k2' });
    await new Promise((r) => setTimeout(r, 5));
    const id = env.db.select().from(taskInstances).where(eq(taskInstances.idempotencyKey, 'k2')).get()!.id;
    expect(runner.cancel(id)).toBe(true);
    const out = await pending;
    expect(out.status).toBe('cancelled');
    expect(revision()).toBe(0);
    expect(runner.cancel(id)).toBe(false);
  });

  it('does not cancel a finished run', async () => {
    const out = await runner.run(bumpTask, ctx());
    expect(runner.cancel(out.instanceId)).toBe(false);
    expect(instance(out.instanceId).status).toBe('succeeded');
  });

  it('reports a rate limit with its reset time and does not retry', async () => {
    adapter.mode = 'rate_limited';
    const out = await runner.run(selftestTask, ctx());
    expect(out.status).toBe('rate_limited');
    if (out.status === 'rate_limited') expect(out.resetsAt).toBeGreaterThan(0);
    expect(adapter.requests).toHaveLength(1);
    expect(env.db.select().from(aiCallLog).all()[0]!.status).toBe('rate_limited');
  });

  it('stops at the daily call cap', async () => {
    const capped = new TaskRunner({
      db: env.db,
      callLogsDir: env.callLogsDir,
      prompts: { dir: REPO_PROMPTS },
      appName: 'PACE',
      getAdapter: () => adapter,
      budget: new Budget(env.db, () => ({ dailyCalls: 1, dailyOutputTokens: 1_000_000 })),
    });
    expect((await capped.run(selftestTask, ctx())).status).toBe('succeeded');
    expect((await capped.run(selftestTask, ctx())).status).toBe('budget');
    expect(adapter.requests).toHaveLength(1);
  });

  it('marks runs interrupted by a restart as failed', async () => {
    adapter.delayMs = 40;
    const pending = runner.run(selftestTask, ctx());
    await new Promise((r) => setTimeout(r, 5));
    expect(runner.recoverInterrupted()).toBe(1);
    const out = await pending;
    expect(out.status).toBe('failed');
  });

  it('property: any mix of duplicate keys applies each key at most once', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom('a', 'b', 'c'), { minLength: 1, maxLength: 8 }), async (keys) => {
        const local = makeTestEnv();
        const localRunner = new TaskRunner({ db: local.db, callLogsDir: local.callLogsDir, prompts: { dir: REPO_PROMPTS }, appName: 'PACE', getAdapter: () => new MockAdapter() });
        const c: TaskContext = { profileId: local.profileId, ref: { kind: 'profile', id: local.profileId }, params: { nonce: 'abc' } };
        // Sequential runs: each success bumps the revision, so a later run always reads the fresh one.
        for (const k of keys) await localRunner.run(bumpTask, c, { idempotencyKey: k });
        const rev = local.db.select({ r: profiles.revision }).from(profiles).where(eq(profiles.id, local.profileId)).get()!.r;
        local.close();
        return rev === new Set(keys).size;
      }),
      { numRuns: 25 },
    );
  });
});

describe('selftest schema', () => {
  it('converts to a JSON Schema with an object root', () => {
    const schema = z.toJSONSchema(selftestTask.outputSchema) as { type?: string };
    expect(schema.type).toBe('object');
  });
});
