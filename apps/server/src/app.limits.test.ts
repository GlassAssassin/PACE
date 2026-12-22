// Server behavior around plan limits, job cancellation and log retention.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths } from '@pace/core';
import { aiCallLog, engineConfig, eq, generationJobs, taskInstances } from '@pace/db';
import { createApp } from './app';
import { createServices, purgeOldCallBodies, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let app: Hono;
let mock: MockAdapter;
let home: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', 'test-token');
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const start = () => {
  services = createServices({ paths: resolvePaths(home), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
};
const jobById = async (id: string) => (await (await call('/api/jobs')).json()).find((j: { id: string }) => j.id === id);
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'pace-limits-'));
  mock = new MockAdapter();
  start();
});
afterEach(() => services.close());

describe('cancelling a job', () => {
  it('stops its in-flight AI call and never commits the result', async () => {
    mock.delayMs = 150;
    const job = await (await call('/api/jobs/engine-check', { method: 'POST', body: JSON.stringify({ rounds: 3 }) })).json();
    await tick(30);
    expect((await (await call(`/api/jobs/${job.id}/cancel`, { method: 'POST' })).json()).ok).toBe(true);
    await services.jobs.idle();

    expect((await jobById(job.id)).status).toBe('cancelled');
    expect(mock.requests).toHaveLength(1);
    const instances = services.db.select().from(taskInstances).all();
    expect(instances.map((i) => i.status)).toEqual(['cancelled']);
  });
});

describe('a plan limit', () => {
  it('pauses the job instead of failing it, blocks new jobs, and resumes both later', async () => {
    mock.mode = 'rate_limited';
    const first = await (await call('/api/jobs/engine-check', { method: 'POST', body: JSON.stringify({ rounds: 2 }) })).json();
    await services.jobs.idle();
    expect((await jobById(first.id)).status).toBe('paused');
    expect(services.engine.pausedUntil).toBeGreaterThan(Date.now());
    expect(JSON.parse(readFileSync(join(home, 'engine-state.json'), 'utf8')).pausedUntil).toBe(services.engine.pausedUntil);

    // A job queued during the pause must not start.
    const callsBefore = mock.requests.length;
    const second = await (await call('/api/jobs/engine-check', { method: 'POST', body: JSON.stringify({ rounds: 1 }) })).json();
    await services.jobs.idle();
    expect((await jobById(second.id)).status).toBe('paused');
    expect(mock.requests).toHaveLength(callsBefore);

    // The limit resets.
    mock.mode = 'valid';
    services.engine.pausedUntil = null;
    services.jobs.resumePaused();
    await services.jobs.idle();
    expect((await jobById(first.id)).status).toBe('succeeded');
    expect((await jobById(second.id)).status).toBe('succeeded');
  });

  it('is remembered across a restart', async () => {
    services.pauseForRateLimit(Math.floor(Date.now() / 1000) + 3600);
    const until = services.engine.pausedUntil;
    services.close();
    start();
    expect(services.engine.pausedUntil).toBe(until);
    const job = await (await call('/api/jobs/engine-check', { method: 'POST', body: JSON.stringify({ rounds: 1 }) })).json();
    await services.jobs.idle();
    expect((await jobById(job.id)).status).toBe('paused');
    expect(mock.requests).toHaveLength(0);
  });
});

describe('a job interrupted by a restart', () => {
  it('resumes and finishes, replaying the rounds that were already done', async () => {
    const job = await (await call('/api/jobs/engine-check', { method: 'POST', body: JSON.stringify({ rounds: 3 }) })).json();
    await services.jobs.idle();
    // Simulate a crash during round 3: the job was running and that round's task never finished.
    const third = services.db.select().from(taskInstances).all().find((t) => t.idempotencyKey === `${job.id}:2`)!;
    services.db.update(taskInstances).set({ status: 'running', output: null }).where(eq(taskInstances.id, third.id)).run();
    services.db.update(generationJobs).set({ status: 'running', progress: 66 }).where(eq(generationJobs.id, job.id)).run();
    const callsBefore = mock.requests.length;

    services.tasks.recoverInterrupted();
    services.jobs.resumePending();
    await services.jobs.idle();
    expect((await jobById(job.id)).status).toBe('succeeded');
    expect(mock.requests).toHaveLength(callsBefore + 1);
  });
});

describe('log clean-up during a call', () => {
  it('never removes the request body of a call that is still in flight', async () => {
    mock.delayMs = 120;
    const pending = call('/api/engine/selftest', { method: 'POST' });
    await tick(30);
    const during = services.db.select().from(aiCallLog).all()[0]!;
    expect(during.status).toBe('sending');
    expect(purgeOldCallBodies(services.db, services.paths.callLogs, 30)).toBe(0);
    expect(existsSync(join(services.paths.callLogs, `${during.requestRef}.json`))).toBe(true);

    await pending;
    const after = services.db.select().from(aiCallLog).all()[0]!;
    expect(after.status).toBe('ok');
    expect(existsSync(join(services.paths.callLogs, `${after.requestRef}.json`))).toBe(true);
    expect(existsSync(join(services.paths.callLogs, `${after.responseRef}.json`))).toBe(true);
  });
});

describe('log retention on read', () => {
  it('never serves a call body older than 30 days, even before the files are swept', async () => {
    await call('/api/engine/selftest', { method: 'POST' });
    const row = services.db.select().from(aiCallLog).all()[0]!;
    expect((await (await call(`/api/calls/${row.id}`)).json()).request).not.toBeNull();

    services.db.update(aiCallLog).set({ createdAt: Date.now() - 31 * 86_400_000 }).where(eq(aiCallLog.id, row.id)).run();
    expect(existsSync(join(services.paths.callLogs, `${row.requestRef}.json`))).toBe(true);
    const detail = await (await call(`/api/calls/${row.id}`)).json();
    expect(detail.request).toBeNull();
    expect(detail.response).toBeNull();
  });
});
