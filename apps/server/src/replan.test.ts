import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter, demoReplan } from '@pace/ai';
import { courseShape, resolvePaths, type LessonOutput, type LessonPlayDto, type ReplanDto, type ReviewPlayDto, type SkillDetailDto, type SkillInput } from '@pace/core';
import { attempts, contentVersions, engineConfig, eq, lessons, nodes, receipts, replans, reviewCards, skills } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const DAY = 86_400_000;
const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
const FULL = 'The idea holds because of the reason behind it.';
let services: Services;
let app: Hono;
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
/** With 60-minute sessions, lesson 1 holds n1/n2 and lesson 2 holds n3/n4. */
async function course(dailyMinutes = 60): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', { ...skillBody, dailyMinutes })).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const bodyOf = (lessonId: string): LessonOutput => {
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
};
async function finish(lessonId: string): Promise<void> {
  let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
  const body = bodyOf(lessonId);
  for (let i = 0; i < 300 && !dto.view!.completed; i++) dto = await (await post(`/api/lessons/${lessonId}/act`, { action: botAction(dto.view!.steps.at(-1)!, body) })).json();
  expect(dto.view!.completed).toBe(true);
  await services.jobs.idle();
}
/** Every lesson in the order the learner meets it. */
const lessonRows = () => courseShape(services.db, services.db.select().from(skills).get()!.id).lessons;
const nodeOf = (key: string) => services.db.select().from(nodes).where(eq(nodes.nodeKey, key)).get()!;
const plan = async (skillId: string): Promise<ReplanDto | null> => (await call(`/api/skills/${skillId}/replan`)).json();
/** Asks for a plan check and waits for the proposal. */
async function ask(skillId: string, request?: string): Promise<ReplanDto> {
  const res = await post(`/api/skills/${skillId}/replan`, request ? { request } : {});
  expect(res.status).toBe(201);
  await services.jobs.idle();
  return (await plan(skillId))!;
}
const decide = (skillId: string, dto: ReplanDto, index: number, decision: 'accept' | 'decline') => post(`/api/skills/${skillId}/replan/${dto.id}/actions/${index}`, { decision });
const answer = (skillId: string, dto: ReplanDto, text: string | null) =>
  post(`/api/skills/${skillId}/replan/${dto.id}/actions/0/answer`, text === null ? { itemId: dto.actions[0]!.proof!.current!.id, idk: true } : { itemId: dto.actions[0]!.proof!.current!.id, response: { type: 'free_recall', text } });

function boot(fixtures?: ConstructorParameters<typeof MockAdapter>[0]): void {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-replan-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(fixtures), token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
}

beforeEach(async () => {
  boot();
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('replanning', () => {
  it('skips a topic only after its proof questions are passed, and takes it out of the lessons to come', async () => {
    const skill = await course();
    const before = lessonRows();
    expect(before[0]!.nodeKeys).toEqual(['n1', 'n2']);
    let dto = await ask(skill.id, 'I already know the first part, can I skip it?');
    expect(dto).toMatchObject({ status: 'proposed', trigger: 'request', actions: [{ kind: 'skip_with_proof', state: 'pending', proof: null }] });
    expect(dto.actions[0]!.title).toContain('if you can answer 2 questions');
    expect(dto.message).not.toBe('');

    // Agreeing starts the questions. Nothing is skipped yet, and no key or rubric is sent.
    dto = await (await decide(skill.id, dto, 0, 'accept')).json();
    expect(dto.actions[0]).toMatchObject({ state: 'proving', proof: { total: 2, answered: 0, awaitingGrade: false } });
    expect(JSON.stringify(dto)).not.toContain('A complete answer states');
    expect(JSON.stringify(dto)).not.toContain('criterion');
    expect(nodeOf('n1').state).toBe('untouched');
    // An answer for a question that is not on screen is refused.
    expect((await post(`/api/skills/${skill.id}/replan/${dto.id}/actions/0/answer`, { itemId: 'p2', response: { type: 'free_recall', text: FULL } })).status).toBe(409);

    dto = await (await answer(skill.id, dto, FULL)).json();
    expect(dto.actions[0]).toMatchObject({ state: 'proving', proof: { answered: 1 } });
    dto = await (await answer(skill.id, dto, FULL)).json();
    expect(dto).toMatchObject({ status: 'closed', actions: [{ state: 'applied', proof: { answered: 2, current: null } }] });

    // The topic is out of the plan, and the lesson that held it is written again without it.
    expect(nodeOf('n1')).toMatchObject({ state: 'retired', retired: { reason: 'skipped_with_proof' } });
    await services.jobs.idle();
    const after = lessonRows();
    expect(after.map((l) => l.nodeKeys)).toEqual([['n2'], ...before.slice(1).map((l) => l.nodeKeys)]);
    expect(after[0]).toMatchObject({ id: before[0]!.id, status: 'ready' });
    expect(bodyOf(after[0]!.id).segments.every((seg) => seg.node_id !== 'n1')).toBe(true);
    // Passing left real receipts, but no review card and no mastery: the topic was never taught here.
    const proof = services.db.select().from(receipts).all().filter((r) => r.kind === 'pretest');
    expect(proof.map((r) => [r.nodeKey, r.grade])).toEqual([['n1', 'recalled'], ['n1', 'recalled']]);
    expect(services.db.select().from(attempts).all().every((a) => a.context === 'proof')).toBe(true);
    expect(services.db.select().from(reviewCards).all()).toEqual([]);
    // It is no longer something that can be changed.
    expect((await ask(skill.id, 'skip more')).actions[0]!.title).toContain(nodeOf('n2').title);
  });

  it('takes a written lesson out whole when its only topic is skipped, content and all, and the profile can still be exported and brought back', async () => {
    const skill = await course();
    const first = lessonRows()[0]!;
    // The first lesson is written and holds one topic only.
    services.db.update(lessons).set({ nodeKeys: ['n1'] }).where(eq(lessons.id, first.id)).run();
    expect(services.db.select().from(contentVersions).all().some((v) => v.ownerId === first.id)).toBe(true);
    let dto = await ask(skill.id, 'I already know the first part, can I skip it?');
    dto = await (await decide(skill.id, dto, 0, 'accept')).json();
    dto = await (await answer(skill.id, dto, FULL)).json();
    dto = await (await answer(skill.id, dto, FULL)).json();
    expect(dto.status).toBe('closed');
    await services.jobs.idle();
    // The lesson is gone, and so is everything that was written for it: content with no lesson behind it would
    // make the export a file that cannot be read back in.
    expect(lessonRows().some((l) => l.id === first.id)).toBe(false);
    expect(services.db.select().from(contentVersions).all().some((v) => v.ownerId === first.id)).toBe(false);
    const file = ((await (await call(`/api/profiles/${profileId}/export`)).json()) as { json: unknown }).json;
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    const back = await post('/api/profiles/import', file);
    expect([back.status, back.status === 201 ? null : await back.json()]).toEqual([201, null]);
  });

  it('keeps a topic when a proof question is missed, and lets the learner stop the questions', async () => {
    const skill = await course();
    let dto = await ask(skill.id, 'skip ahead');
    dto = await (await decide(skill.id, dto, 0, 'accept')).json();
    dto = await (await answer(skill.id, dto, FULL)).json();
    dto = await (await answer(skill.id, dto, null)).json();
    expect(dto).toMatchObject({ status: 'closed', actions: [{ state: 'proof_failed' }] });
    expect(nodeOf('n1').state).toBe('untouched');
    expect(lessonRows()[0]!.nodeKeys).toEqual(['n1', 'n2']);

    dto = await ask(skill.id, 'skip ahead');
    dto = await (await decide(skill.id, dto, 0, 'accept')).json();
    dto = await (await decide(skill.id, dto, 0, 'decline')).json();
    expect(dto).toMatchObject({ status: 'closed', actions: [{ state: 'declined' }] });
    expect((await answer(skill.id, { ...dto, actions: [{ ...dto.actions[0]!, proof: { ...dto.actions[0]!.proof!, current: { id: 'p1' } as any } }] }, FULL)).status).toBe(409);
    expect(nodeOf('n1').state).toBe('untouched');
  });

  it('lets the learner stop when a proof answer could not be checked', async () => {
    const skill = await course();
    let dto = await ask(skill.id, 'skip ahead');
    dto = await (await decide(skill.id, dto, 0, 'accept')).json();
    // Today's limit on AI calls is used up, so the answer is stored but not graded.
    services.db.update(engineConfig).set({ dailyCallCap: 1 }).where(eq(engineConfig.id, 'default')).run();
    dto = await (await answer(skill.id, dto, FULL)).json();
    expect(dto.actions[0]).toMatchObject({ state: 'proving', proof: { answered: 0, awaitingGrade: true, error: expect.stringContaining('limit on AI calls') } });
    expect(services.db.select().from(attempts).all()).toHaveLength(1);
    // Checking again fails the same way, and stopping is still possible.
    dto = await (await post(`/api/skills/${skill.id}/replan/${dto.id}/actions/0/regrade`)).json();
    expect(dto.actions[0]!.proof!.error).not.toBeNull();
    dto = await (await decide(skill.id, dto, 0, 'decline')).json();
    expect(dto).toMatchObject({ status: 'closed', actions: [{ state: 'declined' }] });
    expect(nodeOf('n1').state).toBe('untouched');
  });

  it('adds a short lesson before the next one when an idea keeps being missed in review', async () => {
    const skill = await course();
    await finish(skill.lessons[0]!.id);
    // Finishing the unit looked at the plan by itself, and found nothing to change.
    const auto = services.db.select().from(replans).all();
    const unitDone = lessonRows().filter((l) => l.unitId === lessonRows()[0]!.unitId).every((l) => l.status === 'done');
    expect(auto.map((r) => [r.trigger, r.status])).toEqual(unitDone ? [['unit_done', 'nothing']] : []);

    // Two sittings, a day apart, missing everything.
    for (const days of [3.01, 1.01]) {
      services.clock.offsetMs += days * DAY;
      let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).json();
      for (let i = 0; i < 20 && sitting.view.current; i++) {
        const phase = sitting.view.current.phase;
        const action = phase === 'answer' ? { type: 'answer', text: '' } : phase === 'confidence' ? { type: 'confidence', value: 25 } : { type: 'continue' };
        sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action })).json();
      }
    }
    const before = lessonRows();
    const next = before.find((l) => l.status !== 'done')!;
    let dto = await ask(skill.id);
    expect(dto).toMatchObject({ status: 'proposed', actions: [{ kind: 'insert_remediation', state: 'pending' }] });
    expect(dto.actions[0]!.evidence[0]).toMatch(/2 misses in the last 4 reviews/);
    dto = await (await decide(skill.id, dto, 0, 'accept')).json();
    expect(dto).toMatchObject({ status: 'closed', actions: [{ state: 'applied' }] });
    await services.jobs.idle();

    const after = lessonRows();
    const added = after.find((l) => l.purpose === 'remediation')!;
    expect(after).toHaveLength(before.length + 1);
    // It comes straight before the lesson that was next, which is itself untouched.
    expect(after.filter((l) => l.levelId === next.levelId).map((l) => l.id).indexOf(added.id)).toBe(after.filter((l) => l.levelId === next.levelId).map((l) => l.id).indexOf(next.id) - 1);
    expect(after.find((l) => l.id === next.id)).toMatchObject({ nodeKeys: next.nodeKeys, status: next.status });
    // The new concept has a real ID, sits before the concept it leads up to, and requires the one that was missed.
    const node = nodeOf(added.nodeKeys[0]!);
    expect(node.nodeKey).toMatch(/^n\d+$/);
    expect(node).toMatchObject({ unitId: nodeOf(next.nodeKeys[0]!).unitId, state: 'untouched', misconceptionsAddressed: ['sample_mix_up'] });
    expect(node.order).toBeLessThan(nodeOf(next.nodeKeys[0]!).order);
    expect(['n1', 'n2']).toContain(node.edges.requires[0]);
    // The extra lesson is written and checked like any other.
    expect(added.status).toBe('ready');
    expect(bodyOf(added.id).segments.some((seg) => seg.node_id === node.nodeKey)).toBe(true);
    // The lesson already finished was left alone.
    expect(after.find((l) => l.id === before[0]!.id)).toMatchObject({ status: 'done', nodeKeys: before[0]!.nodeKeys });
  });

  it('changes the pace only when the learner agrees, and one check at a time', async () => {
    const skill = await course();
    let dto = await ask(skill.id, 'Can we go slower?');
    expect(dto.actions[0]).toMatchObject({ kind: 'adjust_pacing', title: 'Plan for 4 lessons a week' });
    expect((await post(`/api/skills/${skill.id}/replan`, {})).status).toBe(409);
    // Today points at a suggestion that is waiting, and stops once it is decided.
    expect((await (await call('/api/today')).json()).planChecks).toEqual([{ skillId: skill.id, skillTitle: skill.title }]);
    expect(services.db.select().from(skills).get()!.daysPerWeek).toBe(5);
    dto = await (await decide(skill.id, dto, 0, 'decline')).json();
    expect(dto).toMatchObject({ status: 'closed', actions: [{ state: 'declined' }] });
    expect(services.db.select().from(skills).get()!.daysPerWeek).toBe(5);
    expect((await decide(skill.id, dto, 0, 'accept')).status).toBe(409);
    expect((await (await call('/api/today')).json()).planChecks).toEqual([]);

    dto = await ask(skill.id, 'slower please');
    dto = await (await decide(skill.id, dto, 0, 'accept')).json();
    expect(dto.actions[0]!.state).toBe('applied');
    expect(services.db.select().from(skills).get()!.daysPerWeek).toBe(4);
    // Nothing to change is a normal answer, and is said plainly.
    expect(await ask(skill.id)).toMatchObject({ status: 'nothing', actions: [], noChange: [expect.any(String)] });
    // Another profile sees none of it.
    const other = await newProfile('Grace');
    expect((await call(`/api/skills/${skill.id}/replan`, { profile: other })).status).toBe(404);
    expect((await call(`/api/skills/${skill.id}/replan`, { method: 'POST', profile: other, body: '{}' })).status).toBe(404);
  });

  it('covers a run of topics in fewer lessons, and reorders within a unit, when asked to', async () => {
    services.close();
    let reply: (input: any) => unknown = demoReplan;
    boot({ fixtures: { 'course.replan': (input: any) => reply(input) } });
    profileId = await newProfile('Ada');
    // Short sessions: one concept to a lesson, so a unit has several lessons to merge.
    const skill = await course(10);
    const before = lessonRows();
    const unit = before[0]!.unitId;
    const inUnit = before.filter((l) => l.unitId === unit);
    const keys = inUnit.flatMap((l) => l.nodeKeys);
    expect(inUnit.length).toBeGreaterThan(1);

    reply = () => ({ actions: [{ action: 'compress', node_ids: keys, target_lessons: 1, reason: 'Strong start.', evidence: ['learner_request: asked to go faster'] }], no_change_reasons: [], learner_message_md: 'One lesson instead of two.', warnings: [] });
    let dto = await ask(skill.id, 'faster');
    expect(dto.actions[0]).toMatchObject({ kind: 'compress', state: 'pending' });
    expect(dto.actions[0]!.title).toContain('in one lesson');
    dto = await (await decide(skill.id, dto, 0, 'accept')).json();
    expect(dto.actions[0]!.state).toBe('applied');
    await services.jobs.idle();
    const after = lessonRows();
    const merged = after.filter((l) => l.unitId === unit);
    expect(merged).toHaveLength(1);
    expect([...merged[0]!.nodeKeys].sort()).toEqual([...keys].sort());
    // Prerequisites still come first, and the merged lesson is written and published.
    merged[0]!.nodeKeys.forEach((k, i) => expect(nodeOf(k).edges.requires.every((r) => !merged[0]!.nodeKeys.includes(r) || merged[0]!.nodeKeys.indexOf(r) < i)).toBe(true));
    expect(merged[0]!.status).toBe('ready');
    expect(after).toHaveLength(before.length - inUnit.length + 1);
    // The lessons it replaced are gone, and so are their drafts.
    for (const l of inUnit) expect(services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, l.id)).all().every((v) => v.status === 'superseded')).toBe(true);

    // The same proposal again no longer fits: there is nothing left to merge.
    expect(await ask(skill.id, 'faster')).toMatchObject({ status: 'failed' });
  });

  it('merges and reorders only lessons that have not been started', async () => {
    services.close();
    let reply: (input: any) => unknown = demoReplan;
    boot({ fixtures: { 'course.replan': (input: any) => reply(input) } });
    profileId = await newProfile('Ada');
    const skill = await course();
    await post(`/api/lessons/${skill.lessons[0]!.id}/start`);
    await services.jobs.idle();
    const before = lessonRows();
    const second = before[1]!;
    expect(second.nodeKeys.length).toBeGreaterThan(1);
    const unitKey = (await settled(skill.id)).map!.levels.flatMap((l) => l.units ?? []).find((u: any) => (u.nodes ?? []).some((n: any) => n.key === second.nodeKeys[0]))?.key;

    // A started lesson's concepts are not on offer: a proposal that touches one is sent back, and in the end refused.
    reply = () => ({ actions: [{ action: 'compress', node_ids: before[0]!.nodeKeys, target_lessons: 1, reason: 'Strong start.', evidence: ['n1: 2 of 2 first tries'] }], no_change_reasons: [], learner_message_md: 'Shorter.', warnings: [] });
    expect(await ask(skill.id)).toMatchObject({ status: 'failed', error: expect.stringContaining('couldn\'t be finished') });

    // Reversing the order of the next lesson's concepts, where no prerequisite forbids it.
    const reversed = [...second.nodeKeys].reverse();
    const allowed = !reversed.some((k, i) => nodeOf(k).edges.requires.some((r) => reversed.indexOf(r) > i));
    if (unitKey && allowed && lessonRows().filter((l) => l.unitId === second.unitId && l.status !== 'started').length === 1) {
      reply = () => ({ actions: [{ action: 'reorder', unit_id: unitKey, node_order: reversed, reason: 'Easier first.', evidence: ['learner_request'] }], no_change_reasons: [], learner_message_md: 'A different order.', warnings: [] });
      let dto = await ask(skill.id);
      expect(dto.actions[0]).toMatchObject({ kind: 'reorder', state: 'pending' });
      dto = await (await decide(skill.id, dto, 0, 'accept')).json();
      expect(dto.actions[0]!.state).toBe('applied');
      expect(lessonRows().find((l) => l.id === second.id)!.nodeKeys).toEqual(reversed);
      expect(nodeOf(reversed[0]!).order).toBeLessThan(nodeOf(reversed[1]!).order);
    }
    // The lesson under way is exactly as it was.
    expect(lessonRows().find((l) => l.id === before[0]!.id)).toMatchObject({ status: 'started', nodeKeys: before[0]!.nodeKeys, currentVersionId: before[0]!.currentVersionId });
  });
});
