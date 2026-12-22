import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths, type PromptDetailDto, type PromptSummaryDto } from '@pace/core';
import { aiCallLog, engineConfig, eq } from '@pace/db';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let app: Hono;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const put = (file: string, text: string) => call(`/api/prompts/${file}`, { method: 'PUT', body: JSON.stringify({ text }) });

beforeEach(() => {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-prompts-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
});
afterEach(() => services.close());

describe('the prompt editor', () => {
  it('lists the shipped prompts with the task each one drives', async () => {
    const list: PromptSummaryDto[] = await (await call('/api/prompts')).json();
    expect(list.length).toBeGreaterThanOrEqual(14);
    expect(list.every((p) => !p.edited)).toBe(true);
    expect(list.find((p) => p.file === '12_answer_grader.md')).toMatchObject({ task: 'answer.grade', title: expect.stringContaining('Grader') });
    expect(list.find((p) => p.file === '00_shared_principles.md')).toMatchObject({ task: null });
  });

  it('saves an edit beside the shipped prompt, uses it, and puts the shipped one back on reset', async () => {
    const file = 'dev_selftest.md';
    const before: PromptDetailDto = await (await call(`/api/prompts/${file}`)).json();
    expect(before).toMatchObject({ file, edited: false });
    expect(before.current).toBe(before.shipped);

    const edited = `${before.shipped}\n\nAlways answer briefly.\n`;
    const saved = await put(file, edited);
    expect(saved.status).toBe(200);
    const after: PromptDetailDto = await saved.json();
    expect(after).toMatchObject({ edited: true, current: edited, shipped: before.shipped });
    expect(after.version).not.toBe(before.version);
    // The edit is a file in the data folder; the shipped prompt is untouched.
    expect(readFileSync(join(services.paths.promptOverrides, file), 'utf8')).toBe(edited);
    expect(readFileSync(join(PROMPTS, file), 'utf8')).toBe(before.shipped);
    expect((await (await call('/api/prompts')).json()).find((p: PromptSummaryDto) => p.file === file)).toMatchObject({ edited: true });

    // The next AI call of that task is made with the edited prompt, and records its version.
    await call('/api/engine/selftest', { method: 'POST' });
    const logged = services.db.select().from(aiCallLog).all().at(-1)!;
    expect(logged.promptVersion).toBe(after.version);

    const reset = await call(`/api/prompts/${file}`, { method: 'DELETE' });
    expect(await reset.json()).toMatchObject({ edited: false, current: before.shipped, version: before.version });
    expect(existsSync(join(services.paths.promptOverrides, file))).toBe(false);
  });

  it('saving the shipped text again removes the edit', async () => {
    const file = 'dev_selftest.md';
    const before: PromptDetailDto = await (await call(`/api/prompts/${file}`)).json();
    await put(file, `${before.shipped}\nextra`);
    expect(await (await put(file, before.shipped)).json()).toMatchObject({ edited: false });
    expect(existsSync(join(services.paths.promptOverrides, file))).toBe(false);
  });

  it('refuses an edit that drops a marker the app fills in, an empty one, and anything that is not a shipped prompt', async () => {
    const file = '12_answer_grader.md';
    const before: PromptDetailDto = await (await call(`/api/prompts/${file}`)).json();
    const broken = await put(file, before.shipped.replaceAll('{{input_json}}', ''));
    expect(broken.status).toBe(400);
    expect((await broken.json()).error).toContain('{{input_json}}');
    expect((await put(file, '')).status).toBe(400);
    expect((await (await call(`/api/prompts/${file}`)).json()).edited).toBe(false);
    for (const name of ['nope.md', '..%2F..%2Fpackage.json', 'engine-state.json', '%2e%2e%2fREADME.md']) {
      expect((await call(`/api/prompts/${name}`)).status, name).toBe(404);
      expect((await put(name, 'x')).status, name).toBe(404);
      expect((await call(`/api/prompts/${name}`, { method: 'DELETE' })).status, name).toBe(404);
    }
  });
});
