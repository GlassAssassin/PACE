import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths, type PlacementDto, type SkillDetailDto, type SkillInput } from '@pace/core';
import { attempts, contentVersions, courseMaps, engineConfig, eq, nodes, placementSessions, receipts, reviewCards } from '@pace/db';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const FULL = 'I already know this because of the reason behind it.';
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
const skillBody: SkillInput = { requestText: 'Percentages and ratios', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
const newProfile = async (name: string): Promise<string> => {
  const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
  return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
};
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** A skill whose outline is approved with "find my level first". The demo outline has levels L1 to L3 and three strands. */
async function placing(): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', skillBody)).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  const approved = await post(`/api/skills/${created.id}/outline/approve`, { placement: true });
  expect(approved.status).toBe(200);
  return approved.json();
}
const placement = async (id: string): Promise<PlacementDto> => (await call(`/api/skills/${id}/placement`)).json();
/** Rates every statement of the given levels "yes", and waits for the questions. */
async function rate(id: string, yes: string[] = []): Promise<PlacementDto> {
  const p = await placement(id);
  const ratings = Object.fromEntries(p.checklist.filter((l) => yes.includes(l.levelKey)).flatMap((l) => l.statements.map((s) => [s.id, 'yes'])));
  const res = await post(`/api/skills/${id}/placement/ratings`, { ratings });
  expect(res.status).toBe(200);
  await services.jobs.idle();
  return placement(id);
}
/** Answers the question on screen: fully when `knows` says so for its level, otherwise "I don't know". */
async function answer(id: string, p: PlacementDto, knows: (levelName: string) => boolean): Promise<PlacementDto> {
  const q = p.question!;
  const said = !knows(q.levelName) ? { idk: true } : { response: q.exercise.type === 'short_answer' ? { type: 'short_answer', text: 'ready' } : { type: 'free_recall', text: FULL } };
  // Every answer names the question it is for.
  const body = { itemId: q.exercise.id, ...said };
  const res = await post(`/api/skills/${id}/placement/answer`, body);
  expect(res.status, JSON.stringify(q).slice(0, 200)).toBe(200);
  return res.json();
}
/** Walks to the end. Returns the placement once its write-up is in. */
async function walk(id: string, p: PlacementDto, knows: (levelName: string) => boolean): Promise<PlacementDto> {
  for (let i = 0; i < 30 && p.status === 'walking'; i++) p = await answer(id, p, knows);
  await services.jobs.idle();
  return placement(id);
}
const session = (skillId: string) => services.db.select().from(placementSessions).where(eq(placementSessions.skillId, skillId)).get()!;
const SECRETS = ['model_answer_md', 'canonical', '"rubric"', 'explanation_md', 'A complete answer states the idea', '"outcome"', 'States the central idea correctly'];

beforeEach(async () => {
  mock = new MockAdapter();
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-placement-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('placement', () => {
  it('starts with the checklist, and maps nothing until the starting level is known', async () => {
    const skill = await placing();
    expect(skill).toMatchObject({ step: 'placement', status: 'placement', lessons: [] });
    expect(skill.map).toMatchObject({ status: 'approved' });
    const p = await placement(skill.id);
    expect(p).toMatchObject({ status: 'checklist', question: null, result: null, summary: null, asked: 0 });
    expect(p.checklist.map((l) => [l.levelKey, l.statements.length])).toEqual([['L1', 3], ['L2', 3], ['L3', 3]]);
    expect(p.checklist[0]!.statements[0]).toEqual({ id: 'L1#0', text: 'I can explain the main ideas of foundations.' });
    await services.jobs.idle();
    expect(services.db.select().from(nodes).all()).toHaveLength(0);
    // Answering is not possible before the checklist.
    expect((await post(`/api/skills/${skill.id}/placement/answer`, { itemId: 'x', idk: true })).status).toBe(409);
  });

  it('writes one checked question per cell in reach, and never sends a key', async () => {
    const skill = await placing();
    const p = await rate(skill.id);
    expect(p).toMatchObject({ status: 'walking', asked: 0, question: { number: 1, levelName: 'Foundations', strandLabel: 'Key ideas' } });
    // The guessed level's questions are one batch, so the walk can open early; the rest are another.
    const versions = services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, session(skill.id).id)).all().sort((a, b) => a.version - b.version);
    expect(versions.map((v) => [v.kind, v.status])).toEqual([['placement', 'published'], ['placement', 'published']]);
    const targetsOf = (v: (typeof versions)[number]) => (v.body as { items: { target_id: string }[] }).items.map((i) => i.target_id);
    expect(targetsOf(versions[0]!)).toEqual(['L1:ideas', 'L1:methods', 'L1:terms']);
    expect(targetsOf(versions[1]!).sort()).toEqual(['L2:ideas', 'L2:methods', 'L2:terms', 'L3:ideas', 'L3:methods', 'L3:terms']);
    expect(session(skill.id).contentVersionId).toBe(versions[0]!.id);
    const items = versions.flatMap((v) => (v.body as { items: { exercise: { hints: unknown[]; node_id: unknown } }[] }).items);
    expect(items.every((i) => i.exercise.hints.length === 0 && i.exercise.node_id === null)).toBe(true);
    // Each batch is written by one call and answered blind by another.
    expect(mock.requests.filter((r) => r.taskId === 'placement.items')).toHaveLength(2);
    expect(mock.requests.filter((r) => r.taskId === 'content.verify')).toHaveLength(2);
    for (const v of versions) expect(v.verification.solve?.comparison.filter((x) => x.agreement === 'mismatch')).toEqual([]);
    for (const secret of SECRETS) expect(JSON.stringify(p), secret).not.toContain(secret);
  });

  it('opens the walk as soon as the first questions are checked, and waits rather than ending when more are coming', async () => {
    // Every reply takes a moment, so the second batch is still being written when the first is answered.
    mock = new MockAdapter({ delayMs: 120 });
    services.close();
    services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-placement-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
    services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
    app = createApp({ launchSecret: null, services, port: PORT });
    profileId = await newProfile('Ada');

    const skill = await placing();
    expect((await post(`/api/skills/${skill.id}/placement/ratings`, { ratings: {} })).status).toBe(200);
    // Wait for the first batch only.
    let p = await placement(skill.id);
    for (let i = 0; i < 200 && p.status === 'preparing'; i++) {
      await new Promise((r) => setTimeout(r, 20));
      p = await placement(skill.id);
    }
    expect(p).toMatchObject({ status: 'walking', question: { levelName: 'Foundations' }, waitingForQuestions: false });
    expect(mock.requests.filter((r) => r.taskId === 'placement.items').length).toBeLessThanOrEqual(2);
    // All three first-level questions are known; the next ones belong to a batch still on its way.
    for (let i = 0; i < 3; i++) p = await answer(skill.id, p, () => true);
    if (p.status === 'walking' && !p.question) expect(p).toMatchObject({ waitingForQuestions: true, result: null });
    await services.jobs.idle();
    p = await placement(skill.id);
    // The walk carries on with the second level instead of having ended early.
    expect(p).toMatchObject({ status: 'walking', asked: 3, waitingForQuestions: false, question: { levelName: 'Building up' } });
  });

  it('ends the walk when the questions it was waiting for turn out not to be askable', async () => {
    // The blind solver contradicts every typed answer above the first level.
    mock = new MockAdapter({
      delayMs: 60,
      fixtures: {
        'content.verify': (input: any) => ({
          mode: 'solve', verdict: null, issues: [], patches: [], regenerate_reason: null, warnings: [], checked_summary: 'Solved.',
          resolutions: input.solve_items.map((item: any) => ({ item_id: item.item_id, my_answer_md: item.type !== 'short_answer' ? 'An answer in words.' : /Foundations/.test(item.prompt_md) ? 'ready' : 'something else', confidence: 'high' })),
        }),
      },
    });
    services.close();
    services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-placement-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
    services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
    app = createApp({ launchSecret: null, services, port: PORT });
    profileId = await newProfile('Ada');

    const skill = await placing();
    await post(`/api/skills/${skill.id}/placement/ratings`, { ratings: {} });
    let p = await placement(skill.id);
    for (let i = 0; i < 200 && p.status === 'preparing'; i++) {
      await new Promise((r) => setTimeout(r, 20));
      p = await placement(skill.id);
    }
    for (let i = 0; i < 3 && p.question; i++) p = await answer(skill.id, p, () => true);
    await services.jobs.idle();
    // "Key ideas" and "Terms" have no question at the second level (their typed keys were contradicted),
    // so only "Methods" goes on; reading the placement is enough to move a waiting walk along.
    p = await placement(skill.id);
    expect(p).toMatchObject({ status: 'walking', question: { strandLabel: 'Methods', levelName: 'Building up' } });
    p = await walk(skill.id, p, () => false);
    expect(p.result!.strands.map((s) => [s.strand, s.status, s.levelName])).toEqual([['ideas', 'not_enough_evidence', 'Building up'], ['methods', 'placed', 'Building up'], ['terms', 'not_enough_evidence', 'Building up']]);
    // The two unsettled strands sit at the starting level, not below it, so the start itself is firm.
    expect(p.result).toMatchObject({ startLevelKey: 'L2', provisional: false });
  });

  it('drops a question whose key a blind solver contradicts', async () => {
    mock = new MockAdapter({
      fixtures: {
        'content.verify': (input: any) => ({
          mode: 'solve',
          verdict: null,
          issues: [],
          patches: [],
          regenerate_reason: null,
          warnings: [],
          checked_summary: 'Solved.',
          // Disagrees on every typed answer of the first level.
          resolutions: input.solve_items.map((item: any) => ({ item_id: item.item_id, my_answer_md: item.type === 'short_answer' && /Foundations/.test(item.prompt_md) ? 'something else' : item.type === 'short_answer' ? 'ready' : 'An answer in words.', confidence: 'high' })),
        }),
      },
    });
    services.close();
    services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-placement-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
    services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
    app = createApp({ launchSecret: null, services, port: PORT });
    profileId = await newProfile('Ada');

    const skill = await placing();
    const p = await rate(skill.id);
    const version = services.db.select().from(contentVersions).where(eq(contentVersions.id, session(skill.id).contentVersionId!)).get()!;
    const targets = (version.body as { items: { target_id: string }[] }).items.map((i) => i.target_id);
    // "Key ideas" and "Terms" at the first level were typed answers; both are gone.
    expect(targets).not.toContain('L1:ideas');
    expect(targets).not.toContain('L1:terms');
    expect(targets).toContain('L1:methods');
    expect(version.verification.rejected).toMatch(/Dropped 2 question/);
    // The walk asks what it can; strands with no question at the starting level are left untested.
    expect(p.question).toMatchObject({ strandLabel: 'Methods', levelName: 'Foundations' });
  });

  it('places a learner who knows the first level: bracketed in two questions per strand, with receipts and no credit', async () => {
    const skill = await placing();
    let p = await rate(skill.id);
    const seen: string[] = [];
    for (let i = 0; i < 30 && p.status === 'walking'; i++) {
      seen.push(`${p.question!.strandLabel}@${p.question!.levelName}`);
      // Nothing about right or wrong, and no key, is in any reply during the walk.
      for (const secret of SECRETS) expect(JSON.stringify(p), secret).not.toContain(secret);
      p = await answer(skill.id, p, (level) => level === 'Foundations');
    }
    // Round the strands in turn: each is asked at the guess, then one level up.
    expect(seen).toEqual(['Key ideas@Foundations', 'Methods@Foundations', 'Terms@Foundations', 'Key ideas@Building up', 'Methods@Building up', 'Terms@Building up']);
    expect(p).toMatchObject({ status: 'summarizing', question: null, asked: 6, result: { startLevelKey: 'L2', startLevelName: 'Building up', provisional: false, stoppedEarly: false, lowerLevel: { key: 'L1' } } });
    expect(p.result!.strands.map((s) => [s.strand, s.status, s.levelName])).toEqual([['ideas', 'placed', 'Building up'], ['methods', 'placed', 'Building up'], ['terms', 'placed', 'Building up']]);

    await services.jobs.idle();
    p = await placement(skill.id);
    expect(p).toMatchObject({ status: 'done', summary: { message_md: expect.stringContaining('L2') } });
    expect(p.summary!.strandNotes.map((n) => n.label)).toEqual(['Key ideas', 'Methods', 'Terms']);

    // Every answer left a `pretest` receipt against its cell. No node, card or mastery came of it.
    const written = services.db.select().from(receipts).all();
    expect(written.map((r) => [r.kind, r.nodeKey, r.grade]).sort()).toEqual(
      [['pretest', 'L1:ideas', 'recalled'], ['pretest', 'L1:methods', 'recalled'], ['pretest', 'L1:terms', 'recalled'], ['pretest', 'L2:ideas', 'lapsed'], ['pretest', 'L2:methods', 'lapsed'], ['pretest', 'L2:terms', 'lapsed']].sort(),
    );
    expect(services.db.select().from(attempts).all().every((a) => a.context === 'placement')).toBe(true);
    expect(services.db.select().from(reviewCards).all()).toHaveLength(0);
    expect(services.db.select().from(nodes).all()).toHaveLength(0);
    // Typed answers were marked by code; answers in words went to the blind grader, except "I don't know".
    expect(written.filter((r) => r.graderIdentity === 'code').map((r) => r.nodeKey).sort()).toEqual(['L1:ideas', 'L1:terms', 'L2:ideas', 'L2:methods', 'L2:terms']);
    expect(mock.requests.filter((r) => r.taskId === 'answer.grade')).toHaveLength(1);

    // Accepting the result maps the course from that level, and the first lesson there is written.
    const started = await post(`/api/skills/${skill.id}/placement/start`, { choice: 'placed' });
    expect(started.status).toBe(200);
    const ready = await settled(skill.id);
    expect(ready).toMatchObject({ step: 'ready', map: { startLevelKey: 'L2' } });
    expect(ready.map!.levels.map((l) => [l.key, l.mapState])).toEqual([['L1', 'outline'], ['L2', 'mapped'], ['L3', 'mapped']]);
    expect(ready.lessons[0]).toMatchObject({ levelKey: 'L2', status: 'ready' });
    expect(session(skill.id)).toMatchObject({ status: 'done' });
    expect((await call(`/api/skills/${skill.id}/placement`)).status).toBe(200);
    expect((await post(`/api/skills/${skill.id}/placement/start`, { choice: 'placed' })).status).toBe(404);
  });

  it('reaches the floor with "I don\'t know" everywhere, and the ceiling from a high guess', async () => {
    const low = await placing();
    let p = await walk(low.id, await rate(low.id), () => false);
    expect(p.result).toMatchObject({ startLevelKey: 'L1', provisional: false, lowerLevel: null });
    expect(p.result!.strands.map((s) => s.status)).toEqual(['floor', 'floor', 'floor']);
    expect(p.asked).toBe(3);
    expect(services.db.select().from(receipts).all().every((r) => r.grade === 'lapsed' && r.rating !== undefined)).toBe(true);

    profileId = await newProfile('Grace');
    const high = await placing();
    // "Yes" to the first two levels starts the walk at the third.
    p = await rate(high.id, ['L1', 'L2']);
    expect(session(high.id).guess).toBe(2);
    expect(p.question).toMatchObject({ levelName: 'Using it' });
    p = await walk(high.id, p, () => true);
    expect(p.result).toMatchObject({ startLevelKey: 'L3', provisional: false });
    expect(p.result!.strands.map((s) => s.status)).toEqual(['ceiling', 'ceiling', 'ceiling']);
    expect(p.summary!.selfAssessmentNote).toEqual(expect.any(String));
  });

  it('lets the learner start lower or from the beginning instead', async () => {
    for (const [choice, start] of [['lower', 'L1'], ['zero', 'L1']] as const) {
      profileId = await newProfile(`Learner ${choice}`);
      const skill = await placing();
      await walk(skill.id, await rate(skill.id), (level) => level === 'Foundations');
      expect((await post(`/api/skills/${skill.id}/placement/start`, { choice: 'nonsense' })).status).toBe(400);
      expect((await post(`/api/skills/${skill.id}/placement/start`, { choice })).status).toBe(200);
      expect(await settled(skill.id)).toMatchObject({ step: 'ready', map: { startLevelKey: start } });
    }
  });

  it('can be stopped early: the result rests on what was shown, and says so', async () => {
    const skill = await placing();
    let p = await rate(skill.id);
    p = await answer(skill.id, p, () => true);
    expect(p).toMatchObject({ status: 'walking', asked: 1 });
    const stopped = await post(`/api/skills/${skill.id}/placement/stop`);
    expect(stopped.status).toBe(200);
    p = await stopped.json();
    expect(p).toMatchObject({ status: 'summarizing', result: { stoppedEarly: true, provisional: true, startLevelKey: 'L2' } });
    expect(p.result!.strands.map((s) => [s.strand, s.status, s.levelName])).toEqual([['ideas', 'not_enough_evidence', 'Building up'], ['methods', 'not_tested', null], ['terms', 'not_tested', null]]);
    await services.jobs.idle();
    expect(await placement(skill.id)).toMatchObject({ status: 'done', summary: { selfAssessmentNote: null } });
    // The course can already be started while the write-up is being written, and afterwards.
    expect((await post(`/api/skills/${skill.id}/placement/start`, { choice: 'placed' })).status).toBe(200);
  });

  it('can be skipped at any point before the result, starting where the outline suggests', async () => {
    const skill = await placing();
    await rate(skill.id);
    const skipped = await post(`/api/skills/${skill.id}/placement/skip`);
    expect(skipped.status).toBe(200);
    expect(await skipped.json()).toMatchObject({ status: 'mapping' });
    expect(await settled(skill.id)).toMatchObject({ step: 'ready', map: { startLevelKey: 'L1' } });
    // Nothing is left on offer once placement is over.
    expect(session(skill.id)).toMatchObject({ status: 'skipped', offeredCell: null, pending: null });
    expect(services.db.select().from(receipts).all()).toHaveLength(0);
    expect((await post(`/api/skills/${skill.id}/placement/skip`)).status).toBe(404);
  });

  it('keeps an answer that could not be checked, and checks it again on request', async () => {
    const skill = await placing();
    let p = await rate(skill.id);
    // The second question is answered in words, so it needs the grader.
    p = await answer(skill.id, p, () => true);
    expect(p.question!.exercise.type).toBe('free_recall');
    mock.mode = 'rate_limited';
    p = await (await post(`/api/skills/${skill.id}/placement/answer`, { itemId: p.question!.exercise.id, response: { type: 'free_recall', text: FULL } })).json();
    expect(p).toMatchObject({ status: 'walking', asked: 1, awaitingGrade: true, pendingError: expect.stringContaining('limit was reached') });
    expect(services.db.select().from(attempts).all()).toHaveLength(2);
    expect(services.db.select().from(receipts).all()).toHaveLength(1);
    // The same question stays on screen, and a second answer is refused.
    expect(p.question).toMatchObject({ number: 2, strandLabel: 'Methods' });
    expect((await post(`/api/skills/${skill.id}/placement/answer`, { itemId: p.question!.exercise.id, idk: true })).status).toBe(409);
    mock.mode = 'valid';
    p = await (await post(`/api/skills/${skill.id}/placement/regrade`)).json();
    expect(p).toMatchObject({ asked: 2, awaitingGrade: false, pendingError: null, question: { number: 3, strandLabel: 'Terms' } });
    expect(services.db.select().from(attempts).all()).toHaveLength(2);
    expect(services.db.select().from(receipts).all()).toHaveLength(2);
  });

  it('refuses an answer of the wrong kind, and hides one profile\'s placement from another', async () => {
    const skill = await placing();
    await rate(skill.id);
    const shown = (await placement(skill.id)).question!.exercise.id;
    expect((await post(`/api/skills/${skill.id}/placement/answer`, { itemId: shown, response: { type: 'mcq', option_ids: ['a'] } })).status).toBe(400);
    expect((await post(`/api/skills/${skill.id}/placement/answer`, { itemId: shown })).status).toBe(400);
    expect((await post(`/api/skills/${skill.id}/placement/answer`, { idk: true })).status).toBe(400);
    const other = await newProfile('Grace');
    expect((await call(`/api/skills/${skill.id}/placement`, { profile: other })).status).toBe(404);
    expect((await call(`/api/skills/${skill.id}/placement/answer`, { method: 'POST', profile: other, body: JSON.stringify({ idk: true }) })).status).toBe(404);
    expect(services.db.select().from(attempts).all()).toHaveLength(0);
  });

  it('marks an answer against the question that was on screen, and refuses a repeated or stale one', async () => {
    const skill = await placing();
    let p = await rate(skill.id);
    const first = p.question!;
    expect(first).toMatchObject({ strandLabel: 'Key ideas', levelName: 'Foundations' });
    expect(session(skill.id).offeredCell).toBe('L1:ideas');

    // The same answer sent twice (a double click): the second is refused, not aimed at the next question.
    const once = await post(`/api/skills/${skill.id}/placement/answer`, { itemId: first.exercise.id, response: { type: 'short_answer', text: 'ready' } });
    expect(once.status).toBe(200);
    const twice = await post(`/api/skills/${skill.id}/placement/answer`, { itemId: first.exercise.id, response: { type: 'short_answer', text: 'ready' } });
    expect(twice.status).toBe(409);
    expect(services.db.select().from(attempts).all()).toHaveLength(1);
    expect(services.db.select().from(receipts).all().map((r) => r.nodeKey)).toEqual(['L1:ideas']);

    // The question on screen stays the one being asked, even if the walk's own order would now differ
    // (as it can when more questions arrive while one is being read).
    p = await placement(skill.id);
    expect(p.question).toMatchObject({ strandLabel: 'Methods' });
    services.db.update(placementSessions).set({ offeredCell: 'L1:terms' }).where(eq(placementSessions.skillId, skill.id)).run();
    const methods = p.question!.exercise.id;
    p = await placement(skill.id);
    expect(p.question).toMatchObject({ strandLabel: 'Terms', levelName: 'Foundations' });
    expect((await post(`/api/skills/${skill.id}/placement/answer`, { itemId: methods, idk: true })).status).toBe(409);
    const answered = await post(`/api/skills/${skill.id}/placement/answer`, { itemId: p.question!.exercise.id, idk: true });
    expect(answered.status).toBe(200);
    expect(session(skill.id).answers.map((a) => [a.cellId, a.outcome])).toEqual([['L1:ideas', 'shown'], ['L1:terms', 'idk']]);
    // An offered cell that is no longer askable is replaced rather than left on screen.
    services.db.update(placementSessions).set({ offeredCell: 'L1:ideas' }).where(eq(placementSessions.skillId, skill.id)).run();
    expect((await placement(skill.id)).question).toMatchObject({ strandLabel: 'Methods', levelName: 'Foundations' });
  });

  it('skipping says where the course will start, and starts there', async () => {
    const skill = await placing();
    expect(await placement(skill.id)).toMatchObject({ suggestedStart: { key: 'L1', name: 'Foundations' } });
    // An outline that suggests a later start is honored by a skip, exactly as when approving without placement.
    const map = services.db.select().from(courseMaps).all().find((m) => m.skillId === skill.id && m.status === 'approved')!;
    services.db.update(courseMaps).set({ outline: { ...map.outline, start_level_id: 'L2' }, startLevelKey: 'L2' }).where(eq(courseMaps.id, map.id)).run();
    expect(await placement(skill.id)).toMatchObject({ suggestedStart: { key: 'L2', name: 'Building up' } });
    expect((await post(`/api/skills/${skill.id}/placement/skip`)).status).toBe(200);
    expect(await settled(skill.id)).toMatchObject({ step: 'ready', map: { startLevelKey: 'L2' } });
  });

  it('keeps one level mapped ahead: starting a lesson in a level has the next level written', async () => {
    const created: SkillDetailDto = await (await post('/api/skills', skillBody)).json();
    await settled(created.id);
    await post(`/api/skills/${created.id}/confirm`);
    await settled(created.id);
    await post(`/api/skills/${created.id}/outline/approve`);
    let skill = await settled(created.id);
    const states = (s: SkillDetailDto) => s.map!.levels.map((l) => [l.key, l.mapState]);
    expect(states(skill)).toEqual([['L1', 'mapped'], ['L2', 'mapped'], ['L3', 'outline']]);
    // Working in the first level changes nothing: the level after it is already mapped.
    expect((await post(`/api/lessons/${skill.lessons[0]!.id}/start`)).status).toBe(200);
    skill = await settled(created.id);
    expect(states(skill)).toEqual([['L1', 'mapped'], ['L2', 'mapped'], ['L3', 'outline']]);
    // The first lesson of the second level is written, then started: the third level follows.
    const second = skill.lessons.find((l) => l.levelKey === 'L2')!;
    expect((await post(`/api/skills/${created.id}/lessons/${second.id}/generate`)).status).toBe(200);
    await settled(created.id);
    expect((await post(`/api/lessons/${second.id}/start`)).status).toBe(200);
    skill = await settled(created.id);
    expect(states(skill)).toEqual([['L1', 'mapped'], ['L2', 'mapped'], ['L3', 'mapped']]);
    expect(skill.lessons.some((l) => l.levelKey === 'L3')).toBe(true);
    expect(skill.step).toBe('ready');
  });

  it('approving without placement works as before, and a one-level course has nothing to place', async () => {
    const created: SkillDetailDto = await (await post('/api/skills', skillBody)).json();
    await settled(created.id);
    await post(`/api/skills/${created.id}/confirm`);
    await settled(created.id);
    await post(`/api/skills/${created.id}/outline/approve`);
    expect(await settled(created.id)).toMatchObject({ step: 'ready', map: { startLevelKey: 'L1' } });
    expect(services.db.select().from(placementSessions).all()).toHaveLength(0);
    expect(services.db.select().from(courseMaps).all().filter((m) => m.status === 'approved')).toHaveLength(1);
  });
});
