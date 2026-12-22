import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { demoVerify, MockAdapter } from '@pace/ai';
import { resolvePaths, type SkillDetailDto, type SkillInput } from '@pace/core';
import { contentVersions, engineConfig, eq, generationJobs, lessons } from '@pace/db';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let app: Hono;
let mock: MockAdapter;
let profileId: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit & { profile?: string | null } = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  const profile = init.profile === undefined ? profileId : init.profile;
  if (profile) headers.set('x-pace-profile', profile);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', body: JSON.stringify(body) });
const skillBody: SkillInput = { requestText: 'Percentages and ratios', goal: '', targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** A skill taken all the way to an approved, mapped course. */
async function course(): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', skillBody)).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const start = (mode?: MockAdapter['mode'], fixtures?: ConstructorParameters<typeof MockAdapter>[0]) => {
  mock = new MockAdapter(fixtures);
  if (mode) mock.mode = mode;
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-lessons-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
};
const newProfile = async (name: string): Promise<string> => {
  const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
  return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
};

beforeEach(async () => {
  start();
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('lessons', () => {
  it('plans the lessons of each mapped level and writes the first one straight away', async () => {
    const skill = await course();
    expect(skill.lessons.map((l) => [l.key, l.levelKey, l.unitKey, l.nodeKeys, l.status])).toEqual([
      ['les1', 'L1', 'U1', ['n1', 'n2'], 'ready'],
      ['les2', 'L1', 'U2', ['n3'], 'queued'],
      ['les3', 'L1', 'U2', ['n4'], 'queued'],
      ['les4', 'L2', 'U1', ['n5', 'n6'], 'queued'],
      ['les5', 'L2', 'U2', ['n7'], 'queued'],
      ['les6', 'L2', 'U2', ['n8'], 'queued'],
    ]);
    const first = skill.lessons[0]!;
    expect(first.title).toMatch(/^Sample lesson/);
    expect(first.nodeTitles).toHaveLength(2);
    expect(first.estMinutes).toBe(21.5);
    expect(first.job).toMatchObject({ kind: 'lesson.generate', status: 'succeeded' });
    expect(first.contents).toEqual({ steps: 15, practiceItems: 4, reviewItems: 2, correctionsApplied: 0 });
    // The summary never carries the lesson's content or its keys.
    expect(JSON.stringify(skill.lessons)).not.toContain('model_answer');
    expect(mock.requests.map((r) => r.taskId).filter((t) => t !== 'course.map' && t !== 'skill.teachability')).toEqual(['lesson.build', 'content.verify', 'content.verify']);
  });

  it('writes another lesson on request, once', async () => {
    const skill = await course();
    const second = skill.lessons[1]!;
    const started: SkillDetailDto = await (await post(`/api/skills/${skill.id}/lessons/${second.id}/generate`)).json();
    expect(started.lessons[1]).toMatchObject({ status: 'generating' });
    expect(started.lessons[1]!.job).toMatchObject({ kind: 'lesson.generate' });
    expect((await post(`/api/skills/${skill.id}/lessons/${second.id}/generate`)).status).toBe(409);
    const done = await settled(skill.id);
    expect(done.lessons[1]).toMatchObject({ status: 'ready', failure: null });
    expect((await post(`/api/skills/${skill.id}/lessons/${second.id}/generate`)).status).toBe(409);
    expect((await post(`/api/skills/${skill.id}/lessons/nope/generate`)).status).toBe(404);
  });

  it('shows how many corrections the independent review made', async () => {
    services.close();
    let reviews = 0;
    start(undefined, {
      fixtures: {
        'content.verify': (input) => {
          if (input.mode === 'solve' || ++reviews > 1) return demoVerify(input);
          const target = input.content.exercises[0];
          return {
            ...(demoVerify(input) as object),
            verdict: 'fix',
            issues: [{ id: 'i1', target: 'exercise', target_id: target.id, severity: 'major', type: 'ambiguity', explanation: 'The question can be read two ways.', suggested_fix: '' }],
            patches: [{ issue_id: 'i1', target: 'exercise', id: target.id, field: 'prompt_md', value_json: '"Which one statement is right?"' }],
          };
        },
      },
    });
    profileId = await newProfile('Ada');
    const skill = await course();
    expect(skill.lessons[0]).toMatchObject({ status: 'ready' });
    expect(skill.lessons[0]!.contents).toMatchObject({ correctionsApplied: 1 });
    expect(services.db.select().from(contentVersions).all().map((v) => v.status).sort()).toEqual(['published', 'superseded']);
  });

  it('reports a lesson that could not be verified, and lets the learner try again', async () => {
    services.close();
    let failing = true;
    start(undefined, {
      fixtures: {
        'content.verify': (input) =>
          input.mode === 'solve' || !failing ? demoVerify(input) : { ...(demoVerify(input) as object), verdict: 'regenerate', regenerate_reason: 'The explanations are wrong throughout.' },
      },
    });
    profileId = await newProfile('Ada');
    const skill = await course();
    const first = skill.lessons[0]!;
    expect(first.status).toBe('queued');
    expect(first.failure).toContain("didn't pass its independent check, twice");
    expect(first.job).toMatchObject({ status: 'failed' });
    // What the reviewer wrote may quote the lesson, so none of it reaches the page.
    expect(JSON.stringify(skill)).not.toContain('The explanations are wrong throughout.');
    expect(first.contents).toBeNull();
    // The course itself is still fine.
    expect(skill.step).toBe('ready');

    failing = false;
    await post(`/api/skills/${skill.id}/lessons/${first.id}/generate`);
    expect((await settled(skill.id)).lessons[0]).toMatchObject({ status: 'ready', failure: null });
  });

  it('reports a lesson that could not be written in fixed words, never the lesson’s own text', async () => {
    const skill = await course();
    mock.mode = 'invalid_always';
    await post(`/api/skills/${skill.id}/lessons/${skill.lessons[1]!.id}/generate`);
    const failed = (await settled(skill.id)).lessons[1]!;
    expect(failed).toMatchObject({ status: 'queued' });
    expect(failed.failure).toMatch(/^The lesson couldn't be written this time\./);
    expect(failed.job!.error).toBe(failed.failure);
  });

  it('stops a lesson when its job is cancelled, and can start it again', async () => {
    const skill = await course();
    const second = skill.lessons[1]!;
    mock.delayMs = 150;
    const started: SkillDetailDto = await (await post(`/api/skills/${skill.id}/lessons/${second.id}/generate`)).json();
    await new Promise((r) => setTimeout(r, 30));
    await post(`/api/jobs/${started.lessons[1]!.job!.id}/cancel`);
    const stopped = await settled(skill.id);
    expect(stopped.lessons[1]).toMatchObject({ status: 'queued', failure: 'Stopped before it was finished.' });
    mock.delayMs = 0;
    await post(`/api/skills/${skill.id}/lessons/${second.id}/generate`);
    expect((await settled(skill.id)).lessons[1]!.status).toBe('ready');
  });

  it('pauses on a plan limit and finishes afterwards', async () => {
    const skill = await course();
    mock.mode = 'rate_limited';
    await post(`/api/skills/${skill.id}/lessons/${skill.lessons[1]!.id}/generate`);
    await services.jobs.idle();
    const paused: SkillDetailDto = await (await call(`/api/skills/${skill.id}`)).json();
    expect(paused.lessons[1]).toMatchObject({ status: 'generating' });
    expect(paused.lessons[1]!.job).toMatchObject({ status: 'paused' });
    mock.mode = 'valid';
    services.engine.pausedUntil = null;
    services.jobs.resumePaused();
    expect((await settled(skill.id)).lessons[1]!.status).toBe('ready');
  });

  it('can restart a lesson that was left half-written with no job behind it', async () => {
    const skill = await course();
    const second = skill.lessons[1]!;
    services.db.update(lessons).set({ status: 'generating' }).where(eq(lessons.id, second.id)).run();
    expect((await post(`/api/skills/${skill.id}/lessons/${second.id}/generate`)).status).toBe(200);
    expect((await settled(skill.id)).lessons[1]!.status).toBe('ready');
  });

  it('keeps lessons to their own profile and removes them with the skill', async () => {
    const skill = await course();
    const other = await newProfile('Grace');
    expect((await call(`/api/skills/${skill.id}/lessons/${skill.lessons[1]!.id}/generate`, { method: 'POST', profile: other })).status).toBe(404);

    mock.delayMs = 100;
    await post(`/api/skills/${skill.id}/lessons/${skill.lessons[1]!.id}/generate`);
    await new Promise((r) => setTimeout(r, 20));
    expect((await call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    await services.jobs.idle();
    for (const table of [lessons, contentVersions, generationJobs]) expect(services.db.select().from(table).all()).toHaveLength(0);
  });
});
