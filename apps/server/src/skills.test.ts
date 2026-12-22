import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths, type SkillDetailDto, type SkillInput, type SkillSummaryDto } from '@pace/core';
import { courseMaps, engineConfig, eq, generationJobs, nodes, skills, teachabilityReports } from '@pace/db';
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
const post = (path: string, body: unknown = {}, method = 'POST') => call(path, { method, body: JSON.stringify(body) });
const newProfile = async (name: string): Promise<string> => {
  const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'Europe/London', dailyMinutesDefault: 30 };
  return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
};
const skillBody: SkillInput = {
  requestText: 'Percentages and ratios',
  goal: 'Check discounts quickly',
  targetLevel: null,
  deadline: null,
  dailyMinutes: 30,
  daysPerWeek: 4,
  equipmentReported: '',
  priorExperience: 'School math, long ago',
};
const create = async (overrides: Partial<SkillInput> = {}): Promise<SkillDetailDto> => (await post('/api/skills', { ...skillBody, ...overrides })).json();
const detail = async (id: string): Promise<SkillDetailDto> => (await call(`/api/skills/${id}`)).json();
/** Lets every queued job finish, then reads the skill. */
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return detail(id);
};

beforeEach(async () => {
  mock = new MockAdapter();
  services = createServices({
    paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-skills-'))),
    promptsDir: PROMPTS,
    version: 'test',
    dbFile: ':memory:',
    mock,
    token: 'test-token',
  });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('starting a skill', () => {
  it('needs a profile and a valid form', async () => {
    expect((await call('/api/skills', { profile: null })).status).toBe(400);
    const bad = await post('/api/skills', { ...skillBody, requestText: ' ', dailyMinutes: 2, deadline: '2020-01-01' });
    expect(bad.status).toBe(400);
    const issues = (await bad.json()).issues.join(' ');
    expect(issues).toContain('Say what you want to learn.');
    expect(issues).toContain('The deadline is in the past.');
    expect((await post('/api/skills', { ...skillBody, deadline: 'soon' })).status).toBe(400);
  });

  it('checks teachability in the background, then waits for the learner', async () => {
    const created = await create();
    expect(created).toMatchObject({ status: 'intake', step: 'checking', teachability: null, map: null });
    expect(created.job).toMatchObject({ kind: 'skill.teachability' });

    const skill = await settled(created.id);
    expect(skill).toMatchObject({ step: 'confirm_scope', tier: 'full', title: 'Percentages and ratios', priorExperience: 'School math, long ago' });
    expect(skill.teachability).toMatchObject({ tier: 'full', modelTier: 'full', tierNotes: [], guardrail: [] });
    expect(skill.equipment.map((e) => e.name)).toEqual(['A notebook or a notes app', 'Headphones']);
    expect(skill.job).toMatchObject({ status: 'succeeded' });
  });

  it('declines an unsafe request and offers alternatives', async () => {
    const skill = await settled((await create({ requestText: 'Perform an appendectomy', goal: '' })).id);
    expect(skill).toMatchObject({ status: 'declined', step: 'declined', tier: 'not_suitable' });
    expect(skill.teachability!.guardrail[0]!.label).toMatch(/medical/i);
    expect(skill.teachability!.report.alternatives.length).toBeGreaterThanOrEqual(2);
    expect((await post(`/api/skills/${skill.id}/confirm`)).status).toBe(409);
  });

  it('marks a hands-on skill as partial', async () => {
    const skill = await settled((await create({ requestText: 'First aid', goal: '' })).id);
    expect(skill).toMatchObject({ step: 'confirm_scope', tier: 'partial' });
    expect(skill.teachability!.report.out_of_scope).toHaveLength(1);
  });

  it('records equipment answers', async () => {
    const skill = await settled((await create()).id);
    const item = skill.equipment[0]!;
    const updated: SkillDetailDto = await (await post(`/api/skills/${skill.id}/equipment/${item.id}`, { userHas: true }, 'PUT')).json();
    expect(updated.equipment[0]).toMatchObject({ id: item.id, userHas: true });
    expect((await post(`/api/skills/${skill.id}/equipment/nope`, { userHas: true }, 'PUT')).status).toBe(404);
    expect((await post(`/api/skills/${skill.id}/equipment/${item.id}`, { userHas: 'yes' }, 'PUT')).status).toBe(400);
  });
});

describe('building the course', () => {
  const ready = async (): Promise<SkillDetailDto> => settled((await create()).id);

  it('goes from scope to outline to concept nodes', async () => {
    const skill = await ready();
    expect((await post(`/api/skills/${skill.id}/outline/approve`)).status).toBe(409);

    const confirmed: SkillDetailDto = await (await post(`/api/skills/${skill.id}/confirm`)).json();
    expect(confirmed).toMatchObject({ status: 'mapping', step: 'outlining' });
    expect((await post(`/api/skills/${skill.id}/confirm`)).status).toBe(409);

    const outlined = await settled(skill.id);
    expect(outlined).toMatchObject({ status: 'review_map', step: 'review_outline', levelCount: 3, nodeCount: 0 });
    expect(outlined.map).toMatchObject({ version: 1, status: 'draft', startLevelKey: 'L1', title: 'Percentages and ratios: sample course' });
    expect(outlined.map!.levels.map((l) => [l.key, l.mapState, l.units.length])).toEqual([
      ['L1', 'outline', 3],
      ['L2', 'outline', 2],
      ['L3', 'outline', 2],
    ]);
    // 24 hours at 30 minutes a day, 4 days a week, is 12 weeks.
    expect(outlined.map!.estimate).toMatchObject({ hours: 24, weeklyMinutes: 120, weeks: 12, fitsDeadline: null });

    const approved: SkillDetailDto = await (await post(`/api/skills/${skill.id}/outline/approve`)).json();
    expect(approved).toMatchObject({ status: 'mapping', step: 'detailing' });
    expect(approved.map!.status).toBe('approved');
    expect(approved.job).toMatchObject({ kind: 'course.levels', reservedCalls: 6 });

    const done = await settled(skill.id);
    expect(done).toMatchObject({ status: 'active', step: 'ready', nodeCount: 8 });
    expect(done.map!.levels.map((l) => l.mapState)).toEqual(['mapped', 'mapped', 'outline']);
    const first = done.map!.levels[0]!;
    expect(first.units.map((u) => u.nodes.map((n) => n.key))).toEqual([['n1', 'n2'], ['n3', 'n4'], []]);
    expect(first.units[1]!.nodes[0]).toMatchObject({ kind: 'procedure', hasVariantTemplate: true, requires: ['n2'], state: 'untouched' });
    expect(first.capstoneTitle).toBe('A small sample project');
    // Everything the AI was sent is in the log.
    const sent = mock.requests.map((r) => r.taskId);
    expect(sent.filter((t) => t === 'skill.teachability' || t === 'course.map')).toEqual(['skill.teachability', 'course.map', 'course.map', 'course.map']);
    // The first lesson is written and verified as soon as its level has concepts.
    expect(sent.filter((t) => t === 'lesson.build' || t === 'content.verify')).toEqual(['lesson.build', 'content.verify', 'content.verify']);
  });

  it('redesigns the outline when the learner asks for changes', async () => {
    const skill = await ready();
    await post(`/api/skills/${skill.id}/confirm`);
    await settled(skill.id);
    expect((await post(`/api/skills/${skill.id}/outline/change`, { feedback: 'x' })).status).toBe(400);

    const changing: SkillDetailDto = await (await post(`/api/skills/${skill.id}/outline/change`, { feedback: 'Less theory, more practice.' })).json();
    expect(changing).toMatchObject({ status: 'mapping', step: 'outlining' });
    expect(changing.job!.stage).toBe('Changing the course outline');

    const revised = await settled(skill.id);
    expect(revised.step).toBe('review_outline');
    expect(revised.map).toMatchObject({ version: 2, status: 'draft', ownerFeedback: 'Less theory, more practice.' });
    expect(revised.map!.personalizationNotes[0]).toContain('Less theory, more practice.');
    const statuses = services.db.select().from(courseMaps).all().map((m) => m.status).sort();
    expect(statuses).toEqual(['draft', 'superseded']);
  });

  it('flags a deadline that is too close and re-estimates when the schedule changes', async () => {
    const soon = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);
    const skill = await settled((await create({ deadline: soon })).id);
    await post(`/api/skills/${skill.id}/confirm`);
    const outlined = await settled(skill.id);
    expect(outlined.map!.estimate.fitsDeadline).toBe(false);
    expect(outlined.map!.estimate.hoursBeforeDeadline).toBeGreaterThan(0);
    expect(outlined.map!.scopedTarget).toBeTruthy();

    const faster: SkillDetailDto = await (await post(`/api/skills/${skill.id}`, { dailyMinutes: 240, daysPerWeek: 7 }, 'PATCH')).json();
    expect(faster.map!.estimate).toMatchObject({ weeklyMinutes: 1680, weeks: 1, fitsDeadline: true });
    expect((await post(`/api/skills/${skill.id}`, { dailyMinutes: 1 }, 'PATCH')).status).toBe(400);
  });

  it('counts every schedule change, even two sent at the same moment', async () => {
    const skill = await settled((await create()).id);
    const before = services.db.select().from(skills).where(eq(skills.id, skill.id)).get()!.revision;
    const [a, b] = await Promise.all([
      post(`/api/skills/${skill.id}`, { dailyMinutes: 40 }, 'PATCH'),
      post(`/api/skills/${skill.id}`, { daysPerWeek: 6 }, 'PATCH'),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(services.db.select().from(skills).where(eq(skills.id, skill.id)).get()).toMatchObject({ revision: before + 2, dailyMinutes: 40, daysPerWeek: 6 });
  });

  it('starts one redesign when two change requests arrive together', async () => {
    const skill = await settled((await create()).id);
    await post(`/api/skills/${skill.id}/confirm`);
    await settled(skill.id);
    const results = await Promise.all([
      post(`/api/skills/${skill.id}/outline/change`, { feedback: 'Shorter, please.' }),
      post(`/api/skills/${skill.id}/outline/change`, { feedback: 'Longer, please.' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    await settled(skill.id);
    expect(services.db.select().from(courseMaps).all()).toHaveLength(2);
  });

  it('redoes a step with the new details when the skill changes mid-generation', async () => {
    mock.delayMs = 40;
    const created = await create();
    await new Promise((r) => setTimeout(r, 10));
    await post(`/api/skills/${created.id}`, { daysPerWeek: 7 }, 'PATCH');
    const skill = await settled(created.id);
    expect(skill.step).toBe('confirm_scope');
    expect(mock.requests).toHaveLength(2);
    expect(JSON.parse(mock.requests[1]!.inputJson).weekly_minutes).toBe(210);
    expect(services.db.select().from(teachabilityReports).all()).toHaveLength(1);
  });
});

describe('when something goes wrong', () => {
  it('shows a failed check and tries again on request', async () => {
    mock.mode = 'adapter_error';
    const failed = await settled((await create()).id);
    expect(failed).toMatchObject({ step: 'check_failed', teachability: null });
    expect(failed.job).toMatchObject({ status: 'failed' });
    expect(failed.job!.error).toBeTruthy();

    mock.mode = 'valid';
    const retried: SkillDetailDto = await (await post(`/api/skills/${failed.id}/retry`)).json();
    expect(retried.step).toBe('checking');
    expect((await post(`/api/skills/${failed.id}/retry`)).status).toBe(409);
    expect((await settled(failed.id)).step).toBe('confirm_scope');
    expect((await post(`/api/skills/${failed.id}/retry`)).status).toBe(409);
  });

  it('recovers a failed outline and failed concept nodes the same way', async () => {
    const skill = await settled((await create()).id);
    mock.mode = 'invalid_always';
    await post(`/api/skills/${skill.id}/confirm`);
    expect(await settled(skill.id)).toMatchObject({ status: 'mapping', step: 'outline_failed' });
    mock.mode = 'valid';
    await post(`/api/skills/${skill.id}/retry`);
    expect((await settled(skill.id)).step).toBe('review_outline');

    mock.mode = 'adapter_error';
    await post(`/api/skills/${skill.id}/outline/approve`);
    expect(await settled(skill.id)).toMatchObject({ status: 'mapping', step: 'detailing_failed', nodeCount: 0 });
    mock.mode = 'valid';
    await post(`/api/skills/${skill.id}/retry`);
    expect(await settled(skill.id)).toMatchObject({ status: 'active', step: 'ready', nodeCount: 8 });
  });

  it('lets the learner keep the outline they had when a change request fails', async () => {
    const skill = await settled((await create()).id);
    await post(`/api/skills/${skill.id}/confirm`);
    await settled(skill.id);
    expect((await post(`/api/skills/${skill.id}/outline/keep`)).status).toBe(409);
    mock.mode = 'adapter_error';
    await post(`/api/skills/${skill.id}/outline/change`, { feedback: 'Shorter, please.' });
    expect((await settled(skill.id)).step).toBe('outline_failed');
    const kept: SkillDetailDto = await (await post(`/api/skills/${skill.id}/outline/keep`)).json();
    expect(kept).toMatchObject({ status: 'review_map', step: 'review_outline' });
    expect(kept.map).toMatchObject({ version: 1, status: 'draft' });
    mock.mode = 'valid';
    await post(`/api/skills/${skill.id}/outline/approve`);
    expect((await settled(skill.id)).step).toBe('ready');
  });

  it('starts the course when only the level after the first fails, and can finish it later', async () => {
    const skill = await settled((await create()).id);
    await post(`/api/skills/${skill.id}/confirm`);
    await settled(skill.id);
    let levelCalls = 0;
    const original = mock.runStructured.bind(mock);
    mock.runStructured = async (req) => {
      if (JSON.parse(req.inputJson).mode === 'level' && ++levelCalls > 1) mock.mode = 'adapter_error';
      return original(req);
    };
    await post(`/api/skills/${skill.id}/outline/approve`);
    const started = await settled(skill.id);
    expect(started).toMatchObject({ status: 'active', step: 'ready', nodeCount: 4 });
    expect(started.job).toMatchObject({ kind: 'course.levels', status: 'failed' });

    mock.mode = 'valid';
    mock.runStructured = original;
    expect((await post(`/api/skills/${skill.id}/retry`)).status).toBe(200);
    const finished = await settled(skill.id);
    expect(finished).toMatchObject({ step: 'ready', nodeCount: 8 });
    expect((await post(`/api/skills/${skill.id}/retry`)).status).toBe(409);
  });

  it('stops a step when its job is cancelled, and keeps the skill', async () => {
    mock.delayMs = 200;
    const created = await create();
    await new Promise((r) => setTimeout(r, 20));
    expect((await post(`/api/jobs/${created.job!.id}/cancel`)).status).toBe(200);
    const stopped = await settled(created.id);
    expect(stopped.step).toBe('check_failed');
    expect(stopped.job!.status).toBe('cancelled');
  });

  it('pauses on a plan limit and carries on afterwards', async () => {
    mock.mode = 'rate_limited';
    const created = await create();
    await services.jobs.idle();
    const paused = await detail(created.id);
    expect(paused).toMatchObject({ step: 'checking' });
    expect(paused.job).toMatchObject({ status: 'paused' });
    expect(services.engine.pausedUntil).toBeGreaterThan(Date.now());

    mock.mode = 'valid';
    services.engine.pausedUntil = null;
    services.jobs.resumePaused();
    expect((await settled(created.id)).step).toBe('confirm_scope');
  });
});

describe('profiles and deletion', () => {
  it('keeps each profile’s skills to itself', async () => {
    const mine = await settled((await create()).id);
    const other = await newProfile('Grace');
    expect(await (await call('/api/skills', { profile: other })).json()).toEqual([]);
    expect((await call(`/api/skills/${mine.id}`, { profile: other })).status).toBe(404);
    expect((await call(`/api/skills/${mine.id}/confirm`, { method: 'POST', profile: other })).status).toBe(404);
    expect((await call(`/api/skills/${mine.id}`, { method: 'DELETE', profile: other })).status).toBe(404);
    const list: SkillSummaryDto[] = await (await call('/api/skills')).json();
    expect(list.map((s) => [s.id, s.step, s.tier])).toEqual([[mine.id, 'confirm_scope', 'full']]);
  });

  it('deletes a skill with its course and its jobs', async () => {
    const skill = await settled((await create()).id);
    await post(`/api/skills/${skill.id}/confirm`);
    await settled(skill.id);
    await post(`/api/skills/${skill.id}/outline/approve`);
    await settled(skill.id);
    expect((await call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call(`/api/skills/${skill.id}`)).status).toBe(404);
    for (const table of [skills, courseMaps, nodes, teachabilityReports, generationJobs]) {
      expect(services.db.select().from(table).all()).toHaveLength(0);
    }
  });

  it('stops work in progress when a skill is deleted', async () => {
    mock.delayMs = 100;
    const created = await create();
    await new Promise((r) => setTimeout(r, 20));
    expect((await call(`/api/skills/${created.id}`, { method: 'DELETE' })).status).toBe(200);
    await services.jobs.idle();
    expect(services.db.select().from(teachabilityReports).all()).toHaveLength(0);
    expect(services.db.select().from(skills).all()).toHaveLength(0);
  });

  it('removes a profile’s skills with the profile', async () => {
    const skill = await settled((await create()).id);
    await post(`/api/skills/${skill.id}/confirm`);
    await settled(skill.id);
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    for (const table of [skills, courseMaps, teachabilityReports]) expect(services.db.select().from(table).all()).toHaveLength(0);
  });
});
