import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths } from '@pace/core';
import { aiCallLog, engineConfig, eq } from '@pace/db';
import { createApp, launchProof } from './app';
import { createServices, purgeOldCallBodies, type Services } from './services';

// Keys are sealed by Windows PowerShell, which the app gives 30 seconds to answer; on a busy computer it can need many of them.
vi.setConfig({ testTimeout: 90_000 });

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let app: Hono;
let mock: MockAdapter;

/** A Response whose JSON body is loosely typed, which keeps the assertions readable. */
type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit & { token?: string | null; host?: string; origin?: string } = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', init.host ?? `127.0.0.1:${PORT}`);
  if (init.origin) headers.set('origin', init.origin);
  if (init.token !== null) headers.set('x-pace-token', init.token ?? services.token);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const profileBody = { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'Europe/London', dailyMinutesDefault: 45 };

beforeEach(() => {
  mock = new MockAdapter();
  services = createServices({
    paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-server-'))),
    promptsDir: PROMPTS,
    version: 'test',
    dbFile: ':memory:',
    mock,
    token: 'test-token',
  });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
});
afterEach(() => services.close());

describe('before an engine is chosen', () => {
  it('a new installation has none: nothing is run, the status says so, and a choice is kept', async () => {
    const fresh = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-server-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
    try {
      expect(fresh.config().adapter).toBe('none');
      expect(fresh.getAdapter().id).toBe('none');
      app = createApp({ launchSecret: null, services: fresh, port: PORT });
      const engine = await (await call('/api/engine?refresh=1')).json();
      expect(engine.status).toMatchObject({ ready: false, state: 'not_chosen' });
      // A task ends with the reason, and is not a call to anything.
      const test = await (await call('/api/engine/selftest', { method: 'POST', body: '{}' })).json();
      expect(test.status).toBe('failed');
      expect(test.errors.join(' ')).toContain('No AI engine is chosen yet');
      expect(fresh.db.select().from(aiCallLog).all().map((c) => [c.adapter, c.status])).toEqual([['none', 'not_started']]);
      const replies = [];
      for await (const e of fresh.getAdapter().openChat({ tier: 'standard', systemPrompt: 'x' }).send('hello')) replies.push(e.type);
      expect(replies).toEqual(['error']);
      const chosen = await (await call('/api/engine/config', { method: 'PUT', body: JSON.stringify({ ...engine.config, adapter: 'mock' }) })).json();
      expect(chosen.status.ready).toBe(true);
      expect(fresh.config().adapter).toBe('mock');
    } finally {
      fresh.close();
    }
  });
});

describe('what the engine settings accept', () => {
  it('runs only Claude Code, only from this computer, and passes only plain model names', async () => {
    const before = (await (await call('/api/engine')).json()).config;
    const put = (change: object) => call('/api/engine/config', { method: 'PUT', body: JSON.stringify({ ...before, ...change }) });
    for (const claudePath of ['\\\\attacker\\share\\claude.exe', '//attacker/share/claude.exe', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tools\\claude.exe.bat']) {
      expect((await put({ claudePath })).status, claudePath).toBe(400);
    }
    for (const alias of ['--dangerously-skip-permissions', '-x', 'opus --tools Bash', '']) {
      expect((await put({ tierMap: { ...before.tierMap, deep: alias } })).status, alias).toBe(400);
    }
    expect((await put({ claudePath: 'C:\\Users\\someone\\.local\\bin\\claude.exe', tierMap: { deep: 'opus', standard: 'claude-sonnet-4-5', fast: 'claude-haiku-4-5[1m]' } })).status).toBe(200);
    expect((await (await call('/api/engine')).json()).config.claudePath).toBe('C:\\Users\\someone\\.local\\bin\\claude.exe');
  });

  it('takes an API engine only with a safe service address and plain model names', async () => {
    const before = (await (await call('/api/engine')).json()).config;
    const put = (apiEngines: object) => call('/api/engine/config', { method: 'PUT', body: JSON.stringify({ ...before, adapter: 'openai_compatible', apiEngines: { ...before.apiEngines, ...apiEngines } }) });
    for (const openaiBaseUrl of ['http://api.example.com/v1', 'https://user:pw@api.example.com/v1', 'https://api.example.com/v1?x=1', 'file:///C:/x', 'javascript:alert(1)']) {
      expect((await put({ openaiBaseUrl })).status, openaiBaseUrl).toBe(400);
    }
    for (const model of ['has space', '"quoted"', '-flag', 'x'.repeat(130)]) {
      expect((await put({ openaiModels: { deep: model, standard: '', fast: '' } })).status, model).toBe(400);
    }
    const ok = await put({ openaiBaseUrl: 'http://localhost:11434/v1/', openaiModels: { deep: 'llama3.1:70b', standard: 'meta-llama/llama-3.1-8b', fast: 'qwen2.5:7b' }, openaiImages: true });
    expect(ok.status).toBe(200);
    const saved = (await ok.json()).config;
    expect(saved.adapter).toBe('openai_compatible');
    expect(saved.apiEngines.openaiBaseUrl).toBe('http://localhost:11434/v1');
    expect(saved.apiEngines.openaiModels.standard).toBe('meta-llama/llama-3.1-8b');
    // A save without the API settings (an older page) leaves them as they were.
    const { apiEngines: _omit, ...older } = saved;
    expect((await call('/api/engine/config', { method: 'PUT', body: JSON.stringify({ ...older, adapter: 'mock' }) })).status).toBe(200);
    expect((await (await call('/api/engine')).json()).config.apiEngines.openaiBaseUrl).toBe('http://localhost:11434/v1');
  });

  it('binds a service key to the address it was saved for, and asks for one', async () => {
    const key = 'sk-test-bound-to-one-service-0123456789';
    const body = (address: string | null) => JSON.stringify({ engine: 'openai_compatible', key, address });
    expect((await call('/api/engine/key', { method: 'PUT', body: body(null) })).status).toBe(400);
    expect((await call('/api/engine/key', { method: 'PUT', body: body('http://api.example.com/v1') })).status).toBe(400);
    expect((await call('/api/engine/key', { method: 'PUT', body: body('https://api.example.com/v1') })).status).toBe(200);
    expect(await services.keys.get('openai_compatible', 'https://api.example.com')).toBe(key);
    expect(await services.keys.get('openai_compatible', 'https://elsewhere.example.net')).toBeNull();
    services.keys.clear('openai_compatible');
  });

  it('stores a key without ever sending it back, and removes it', async () => {
    const key = 'sk-ant-test-never-echoed-0123456789';
    const set = await call('/api/engine/key', { method: 'PUT', body: JSON.stringify({ engine: 'anthropic_api', key }) });
    expect(set.status).toBe(200);
    expect(set.headers.get('cache-control')).toBe('no-store');
    const after = await set.json();
    expect(after.keys.anthropic_api).toBe(true);
    expect(JSON.stringify(after)).not.toContain(key);
    expect(JSON.stringify(await (await call('/api/engine')).json())).not.toContain(key);
    expect(await services.keys.get('anthropic_api')).toBe(key);
    for (const bad of [{ engine: 'claude_code', key }, { engine: 'anthropic_api', key: 'short' }, { engine: 'anthropic_api', key: 'has a space in it' }]) {
      expect((await call('/api/engine/key', { method: 'PUT', body: JSON.stringify(bad) })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await call('/api/engine/key', { method: 'PUT', body: JSON.stringify({ engine: 'anthropic_api', key: 'sk-ant-test-never-echoed-0123456789' }), token: null })).status).toBe(401);
    const removed = await (await call('/api/engine/key', { method: 'PUT', body: JSON.stringify({ engine: 'anthropic_api', key: null }) })).json();
    expect(removed.keys.anthropic_api).toBe(false);
    expect(await services.keys.get('anthropic_api')).toBeNull();
  });
});

describe('what the engine status says about the last call', () => {
  const logged = (status: 'ok' | 'not_started' | 'adapter_error', at: number, adapter = 'claude_code') =>
    services.db.insert(aiCallLog).values({ id: `call-${at}`, createdAt: at, updatedAt: at, taskInstanceId: null, profileId: null, taskId: 'lesson.build', adapter, model: null, promptVersion: 'p', attempt: 1, requestRef: null, responseRef: null, status, error: null, durationMs: 0, usage: null }).run();
  const refused = async (): Promise<number | null> => (await (await call('/api/engine')).json()).lastCallRefused;

  it('says when Claude Code would not take a call this server made, and nothing in Demo mode', async () => {
    expect(await refused()).toBeNull();
    // Demo mode: a call is made and taken. It says nothing about Claude Code.
    expect((await call('/api/engine/selftest', { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await refused()).toBeNull();
    // Claude Code at a path where there is no program: the call cannot be started at all.
    const before = (await (await call('/api/engine')).json()).config;
    expect((await call('/api/engine/config', { method: 'PUT', body: JSON.stringify({ ...before, adapter: 'claude_code', claudePath: join(tmpdir(), 'pace-no-such-folder', 'claude.exe') }) })).status).toBe(200);
    const t = services.now();
    await call('/api/engine/selftest', { method: 'POST', body: '{}' });
    expect(services.db.select().from(aiCallLog).all().at(-1)!.status).toBe('not_started');
    expect(await refused()).toBeGreaterThanOrEqual(t);
  });

  it('is never read from the call log, which also holds the history a restored profile brought with it', async () => {
    const t = services.now();
    logged('not_started', t - 86_400_000);
    logged('not_started', t - 1);
    logged('not_started', t + 365 * 86_400_000);
    services.clock.offsetMs += 60_000;
    expect(await refused()).toBeNull();
  });
});

describe('request guards', () => {
  it('answers health checks', async () => {
    const res = await call('/health', { token: null });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, app: 'PACE' });
  });

  it('rejects an unexpected Host header (DNS rebinding)', async () => {
    expect((await call('/api/profiles', { host: 'evil.example:5317' })).status).toBe(403);
  });

  it('rejects another site’s Origin', async () => {
    expect((await call('/api/profiles', { origin: 'https://evil.example' })).status).toBe(403);
    expect((await call('/api/session', { origin: 'https://evil.example', token: null })).status).toBe(403);
    const crossSite = await call('/api/session', { token: null, headers: { 'sec-fetch-site': 'cross-site' } });
    expect(crossSite.status).toBe(403);
  });

  it('requires the session token on API calls', async () => {
    expect((await call('/api/profiles', { token: null })).status).toBe(401);
    expect((await call('/api/profiles', { token: 'wrong' })).status).toBe(401);
    const session = await (await call('/api/session', { token: null })).json();
    expect(session.token).toBe('test-token');
    expect((await call('/api/profiles', { token: session.token })).status).toBe(200);
  });
});

describe('profiles', () => {
  it('creates, lists, edits and validates profiles', async () => {
    const created = await call('/api/profiles', { method: 'POST', body: JSON.stringify(profileBody) });
    expect(created.status).toBe(201);
    const profile = await created.json();
    expect(profile.displayName).toBe('Ada');
    expect(await (await call('/api/profiles')).json()).toHaveLength(1);

    const patched = await call(`/api/profiles/${profile.id}`, { method: 'PATCH', body: JSON.stringify({ dailyMinutesDefault: 20 }) });
    expect((await patched.json()).dailyMinutesDefault).toBe(20);

    const bad = await call('/api/profiles', { method: 'POST', body: JSON.stringify({ ...profileBody, displayName: '' }) });
    expect(bad.status).toBe(400);
  });

  it('deleting a profile removes its calls, runs and log bodies', async () => {
    const profile = await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(profileBody) })).json();
    await call('/api/engine/selftest', { method: 'POST', headers: { 'x-pace-profile': profile.id } });
    expect(services.db.select().from(aiCallLog).all()).toHaveLength(1);
    expect(readdirSync(services.paths.callLogs).length).toBeGreaterThan(0);

    expect((await call(`/api/profiles/${profile.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(services.db.select().from(aiCallLog).all()).toHaveLength(0);
    expect(readdirSync(services.paths.callLogs)).toHaveLength(0);
    expect(await (await call('/api/profiles')).json()).toHaveLength(0);
  });
});

describe('profile scoping', () => {
  it('shows a profile only its own calls and jobs, plus engine-level ones', async () => {
    const ada = await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(profileBody) })).json();
    const grace = await (await call('/api/profiles', { method: 'POST', body: JSON.stringify({ ...profileBody, displayName: 'Grace' }) })).json();
    await call('/api/engine/selftest', { method: 'POST', headers: { 'x-pace-profile': ada.id } });
    await call('/api/engine/selftest', { method: 'POST' });
    const job = await (await call('/api/jobs/engine-check', { method: 'POST', body: JSON.stringify({ rounds: 1 }), headers: { 'x-pace-profile': ada.id } })).json();
    await services.jobs.idle();

    const adaCalls = await (await call('/api/calls', { headers: { 'x-pace-profile': ada.id } })).json();
    const graceCalls = await (await call('/api/calls', { headers: { 'x-pace-profile': grace.id } })).json();
    expect(adaCalls).toHaveLength(3);
    expect(graceCalls).toHaveLength(1);

    const adaOnly = adaCalls.find((c: { id: string }) => !graceCalls.some((g: { id: string }) => g.id === c.id));
    expect((await call(`/api/calls/${adaOnly.id}`, { headers: { 'x-pace-profile': grace.id } })).status).toBe(404);
    expect((await call(`/api/calls/${adaOnly.id}`, { headers: { 'x-pace-profile': ada.id } })).status).toBe(200);

    expect(await (await call('/api/jobs', { headers: { 'x-pace-profile': grace.id } })).json()).toHaveLength(0);
    expect(await (await call('/api/jobs', { headers: { 'x-pace-profile': ada.id } })).json()).toHaveLength(1);
    expect((await call(`/api/jobs/${job.id}/cancel`, { method: 'POST', headers: { 'x-pace-profile': grace.id } })).status).toBe(404);
  });

  it('ignores a profile ID that does not exist', async () => {
    await call('/api/engine/selftest', { method: 'POST', headers: { 'x-pace-profile': 'not-a-real-profile' } });
    expect(services.db.select().from(aiCallLog).all()[0]!.profileId).toBeNull();
  });
});

describe('engine', () => {
  it('runs the self-test through the mock engine and shows it in "What was sent"', async () => {
    const res = await (await call('/api/engine/selftest', { method: 'POST' })).json();
    expect(res.status).toBe('succeeded');
    expect(res.output.ready).toBe(true);

    const calls = await (await call('/api/calls')).json();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ taskId: 'engine.selftest', adapter: 'mock', status: 'ok' });

    const detail = await (await call(`/api/calls/${calls[0].id}`)).json();
    expect(detail.request.system).toContain('Engine self-test');
    expect(detail.request.input.envelope.task_id).toBe('engine.selftest');
    expect(detail.response.ready).toBe(true);

    const usage = await (await call('/api/usage')).json();
    expect(usage[0].calls).toBe(1);
    expect(usage[0].byTask['engine.selftest'].calls).toBe(1);
  });

  it('reports a plan limit instead of failing silently', async () => {
    mock.mode = 'rate_limited';
    const res = await (await call('/api/engine/selftest', { method: 'POST' })).json();
    expect(res.status).toBe('rate_limited');
    expect(res.resetsAt).toBeGreaterThan(0);
  });

  it('reads and validates engine settings', async () => {
    const status = await (await call('/api/engine')).json();
    expect(status.config.adapter).toBe('mock');
    expect(status.status.ready).toBe(true);
    const bad = await call('/api/engine/config', { method: 'PUT', body: JSON.stringify({ ...status.config, concurrency: 99 }) });
    expect(bad.status).toBe(400);
    const ok = await call('/api/engine/config', { method: 'PUT', body: JSON.stringify({ ...status.config, dailyCallCap: 10 }) });
    expect((await ok.json()).config.dailyCallCap).toBe(10);
  });

  it('runs a background engine check to completion', async () => {
    const job = await (await call('/api/jobs/engine-check', { method: 'POST', body: JSON.stringify({ rounds: 2 }) })).json();
    await services.jobs.idle();
    const jobs = await (await call('/api/jobs')).json();
    expect(jobs.find((j: { id: string }) => j.id === job.id)).toMatchObject({ status: 'succeeded', usedCalls: 2, progress: 100 });
  });
});

describe('log retention', () => {
  it('removes call bodies past the retention window but keeps the metadata', async () => {
    await call('/api/engine/selftest', { method: 'POST' });
    const row = services.db.select().from(aiCallLog).all()[0]!;
    expect(existsSync(join(services.paths.callLogs, `${row.requestRef}.json`))).toBe(true);
    const removed = purgeOldCallBodies(services.db, services.paths.callLogs, 30, Date.now() + 31 * 86_400_000);
    expect(removed).toBe(2);
    const after = services.db.select().from(aiCallLog).all()[0]!;
    expect(after.requestRef).toBeNull();
    expect(after.usage?.outputTokens).toBeGreaterThan(0);
  });
});

describe('the session token goes only to a window PACE opened (M1)', () => {
  const SECRET = 'a1'.repeat(32);
  let gated: Hono;
  const ask = (path: string, headers: Record<string, string> = {}) =>
    Promise.resolve(gated.request(`http://127.0.0.1:${PORT}${path}`, { headers: { host: `127.0.0.1:${PORT}`, ...headers } })) as Promise<LooseResponse>;
  beforeEach(() => {
    gated = createApp({ services, port: PORT, launchSecret: SECRET });
  });

  it('refuses the token to a request that shows no proof, whatever its Host says', async () => {
    const res = await ask('/api/session');
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('not_launched');
    expect(JSON.stringify(await (await ask('/api/session')).json())).not.toContain(services.token);
  });

  it('sends the window on with a proof in the fragment, sets no cookie, and gives the token to that proof', async () => {
    expect((await ask('/launch?k=wrong')).status).toBe(403);
    expect((await ask('/launch')).status).toBe(403);
    const launched = await ask(`/launch?k=${SECRET}`);
    expect(launched.status).toBe(303);
    // No cookie: a cookie on 127.0.0.1 would also go to every other port on this computer.
    expect(launched.headers.get('set-cookie')).toBeNull();
    const location = launched.headers.get('location') ?? '';
    expect(location).toMatch(/^\/#pace-launch=[a-f0-9]{64}$/);
    const proof = location.split('=')[1]!;
    // The proof shows the secret was known without being it.
    expect(proof).not.toBe(SECRET);
    expect(proof).toBe(launchProof(SECRET));
    const session = await ask('/api/session', { 'x-pace-launch-proof': proof });
    expect(session.status).toBe(200);
    expect((await session.json()).token).toBe(services.token);
    expect((await ask('/api/session', { 'x-pace-launch-proof': '0'.repeat(64) })).status).toBe(401);
    // The proof is a header, not a cookie: a cookie holding it is not enough.
    expect((await ask('/api/session', { cookie: `pace_launch_${PORT}=${proof}` })).status).toBe(401);
  });

  it('gives the token to a program that shows the secret itself (the installed app’s reminder check)', async () => {
    expect((await ask('/api/session', { 'x-pace-launch': SECRET })).status).toBe(200);
    expect((await ask('/api/session', { 'x-pace-launch': 'b2'.repeat(32) })).status).toBe(401);
  });

  it('will not start with a missing or weak secret: only an explicit null opens the gate', () => {
    for (const bad of ['', 'not-hex-at-all', 'ab', undefined]) {
      expect(() => createApp({ services, port: PORT, launchSecret: bad as unknown as string }), String(bad)).toThrow(/launch secret/);
    }
    expect(() => createApp({ services, port: PORT, launchSecret: null })).not.toThrow();
  });

  it('keeps the other guards in front of /launch', async () => {
    expect((await ask(`/launch?k=${SECRET}`, { host: `evil.example:${PORT}` })).status).toBe(403);
    expect((await ask(`/launch?k=${SECRET}`, { 'x-forwarded-for': '100.64.0.9' })).status).toBe(403);
  });
});
