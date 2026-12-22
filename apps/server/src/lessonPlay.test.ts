import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths, type LessonAction, type LessonOutput, type LessonPlayDto, type SkillDetailDto, type SkillInput, type StepView } from '@pace/core';
import { attempts, contentVersions, engineConfig, eq, lessonProgress, lessons, nodes, receipts } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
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
const skillBody: SkillInput = { requestText: 'Percentages and ratios', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
const newProfile = async (name: string): Promise<string> => {
  const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
  return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
};
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** A course whose first lesson is ready. With 60-minute sessions, les1 holds n1 and n2, and les2 holds n3 and n4. */
async function course(): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', skillBody)).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const act = async (lessonId: string, action: LessonAction): Promise<LooseResponse> => post(`/api/lessons/${lessonId}/act`, { action });
const current = (dto: LessonPlayDto): StepView => dto.view!.steps.at(-1)!;
const bodyOf = (lessonId: string): LessonOutput => {
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
};
/** Plays with the scripted learner until `stop` says so or the lesson ends. */
async function play(lessonId: string, dto: LessonPlayDto, stop: (v: StepView) => boolean = () => false): Promise<LessonPlayDto> {
  const body = bodyOf(lessonId);
  for (let i = 0; i < 300 && !dto.view!.completed && !stop(current(dto)); i++) {
    const res = await act(lessonId, botAction(current(dto), body));
    if (res.status !== 200) throw new Error(`${current(dto).type}: ${(await res.json()).error}`);
    dto = await res.json();
  }
  return dto;
}
const SECRETS = ['Demo mode: with the real AI engine', 'A complete answer states the idea', 'States the central idea correctly', 'That mixes up cause and effect', 'personalised'];

beforeEach(async () => {
  mock = new MockAdapter();
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-play-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('taking a lesson', () => {
  it('starts only a lesson that is ready, and gets the next one written meanwhile', async () => {
    const skill = await course();
    const [first, second] = skill.lessons;
    expect(await (await call(`/api/lessons/${first!.id}`)).json()).toMatchObject({ started: false, view: null, status: 'ready', skillTitle: 'Percentages and ratios' });
    expect((await post(`/api/lessons/${second!.id}/start`)).status).toBe(409);
    expect((await act(first!.id, { type: 'continue' })).status).toBe(409);

    const started: LessonPlayDto = await (await post(`/api/lessons/${first!.id}/start`)).json();
    expect(started).toMatchObject({ started: true, status: 'started' });
    expect(started.view).toMatchObject({ position: 0, completed: false, steps: [{ type: 'read', current: true }] });
    // Starting again changes nothing.
    expect((await (await post(`/api/lessons/${first!.id}/start`)).json()).view.steps).toHaveLength(1);
    expect(services.db.select().from(lessonProgress).all()).toHaveLength(1);

    expect((await settled(skill.id)).lessons[1]).toMatchObject({ status: 'ready' });
  });

  it('plays a lesson to the end: answers stored, verify items graded, receipts written', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    const seen = new Set<string>();
    const body = bodyOf(lessonId);
    for (let i = 0; i < 300 && !dto.view!.completed; i++) {
      const step = current(dto);
      seen.add(step.type);
      // Nothing protected is in a response until its item was answered rightly, told or graded.
      if ((step.type === 'exercise' && !step.attempts.some((a) => a.correct) && !step.told) || (step.type === 'verify' && step.phase !== 'graded')) {
        const sent = JSON.stringify(step);
        for (const secret of SECRETS) expect(sent, `${step.id}: ${secret}`).not.toContain(secret);
      }
      const res = await act(lessonId, botAction(step, body));
      expect(res.status, JSON.stringify(step).slice(0, 200)).toBe(200);
      dto = await res.json();
    }
    expect(dto).toMatchObject({ status: 'done', view: { completed: true } });
    expect([...seen].sort()).toEqual(['exercise', 'explain', 'predict', 'read', 'self_explain', 'verify']);

    const stored = services.db.select().from(attempts).all();
    expect(stored.map((a) => a.context).sort()).toEqual(['practice', 'practice', 'verify', 'verify']);
    expect(stored.filter((a) => a.context === 'verify').every((a) => a.confidence === 70)).toBe(true);
    const written = services.db.select().from(receipts).all();
    expect(written.map((r) => [r.nodeKey, r.kind, r.grade, r.rating]).sort()).toEqual([
      ['n1', 'encode', 'recalled', 'easy'],
      ['n2', 'encode', 'recalled', 'easy'],
    ]);
    const states = services.db.select({ key: nodes.nodeKey, state: nodes.state }).from(nodes).all();
    expect(states.filter((n) => n.state === 'learning').map((n) => n.key).sort()).toEqual(['n1', 'n2']);
    // The grader was called once per verify answer and never saw the lesson.
    const grading = mock.requests.filter((r) => r.taskId === 'answer.grade');
    expect(grading).toHaveLength(2);
    expect(grading.every((r) => !r.inputJson.includes('Read the question again'))).toBe(true);
    // The finished lesson can still be read back, in full.
    const again: LessonPlayDto = await (await call(`/api/lessons/${lessonId}`)).json();
    expect(again.view!.steps).toHaveLength(again.view!.total);
    expect((await act(lessonId, { type: 'continue' })).status).toBe(409);
  });

  it('takes a procedure up its ladder on fresh problems, then checks it on the lesson’s own instance', async () => {
    const skill = await course();
    await post(`/api/lessons/${skill.lessons[0]!.id}/start`);
    const lessonId = (await settled(skill.id)).lessons[1]!.id;
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, dto, (v) => v.type === 'ladder');
    expect(current(dto)).toMatchObject({ type: 'ladder', rung: 'L1', problem: null });
    dto = await play(lessonId, dto, (v) => v.type === 'verify');
    const ladder = dto.view!.steps.find((s) => s.type === 'ladder') as Extract<StepView, { type: 'ladder' }>;
    expect(ladder.results.map((r) => [r.rung, r.correct])).toEqual([
      ['L2', true],
      ['L3', true],
      ['L4', true],
    ]);
    const verify = current(dto) as Extract<StepView, { type: 'verify' }>;
    expect(verify.exercise.prompt_md).toBe('What is 35% of 80? Show each step.');
    dto = await play(lessonId, dto);
    expect(dto.view!.completed).toBe(true);

    const ladderAttempts = services.db.select().from(attempts).all().filter((a) => a.context === 'ladder');
    expect(ladderAttempts).toHaveLength(3);
    expect(ladderAttempts.every((a) => (a.variant as { prng: string }).prng === 'mulberry32-v1')).toBe(true);
    const procedure = services.db.select().from(receipts).all().find((r) => r.nodeKey === 'n3')!;
    expect(procedure).toMatchObject({ kind: 'encode', grade: 'recalled' });
    // The grader was told the result of code's own check of the number.
    const graded = mock.requests.filter((r) => r.taskId === 'answer.grade').map((r) => JSON.parse(r.inputJson).items[0]);
    expect(graded.find((i) => i.item.node_kind === 'procedure').tool_results[0]).toMatchObject({ tool: 'math_checker', equal: true });
  });

  it('keeps the answer and lets the learner ask again when grading cannot finish', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, dto, (v) => v.type === 'verify');
    dto = await (await act(lessonId, { type: 'answer', response: { type: 'free_recall', text: 'It means out of every hundred, because cent is a hundred.' } })).json();
    expect(current(dto)).toMatchObject({ phase: 'confidence', result: null });

    mock.mode = 'rate_limited';
    dto = await (await act(lessonId, { type: 'confidence', value: 90 })).json();
    expect(current(dto)).toMatchObject({ phase: 'grading', result: null, answer_md: null });
    expect((current(dto) as Extract<StepView, { type: 'verify' }>).gradingError).toContain('limit was reached');
    expect(services.engine.pausedUntil).toBeGreaterThan(Date.now());
    expect(services.db.select().from(receipts).all()).toHaveLength(0);
    expect(services.db.select().from(attempts).all().find((a) => a.context === 'verify')).toMatchObject({ confidence: 90 });

    mock.mode = 'valid';
    dto = await (await act(lessonId, { type: 'regrade' })).json();
    expect(current(dto)).toMatchObject({ phase: 'graded', result: { grade: 'recalled' }, gradingError: null });
    expect(services.db.select().from(receipts).all()).toHaveLength(1);
  });

  it('grades "I don’t know" as a miss without calling the AI', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
    dto = await play(lessonId, dto, (v) => v.type === 'verify');
    await act(lessonId, { type: 'answer', response: { type: 'free_recall', text: '' } });
    dto = await (await act(lessonId, { type: 'confidence', value: null })).json();
    expect(current(dto)).toMatchObject({ phase: 'graded', result: { grade: 'lapsed' }, explanation_md: expect.any(String) });
    expect(mock.requests.filter((r) => r.taskId === 'answer.grade')).toHaveLength(0);
    expect(services.db.select().from(receipts).all()[0]).toMatchObject({ grade: 'lapsed', rating: 'again', confidence: null, graderIdentity: 'code' });
  });

  it('refuses actions that are malformed or out of turn, and other profiles', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await post(`/api/lessons/${lessonId}/start`);
    expect((await post(`/api/lessons/${lessonId}/act`, { action: { type: 'nonsense' } })).status).toBe(400);
    expect((await post(`/api/lessons/${lessonId}/act`, { action: { type: 'confidence', value: 80 } })).status).toBe(400);
    const outOfTurn = await act(lessonId, { type: 'hint' });
    expect(outOfTurn.status).toBe(409);
    expect((await outOfTurn.json()).error).toContain('nothing to answer');

    const other = await newProfile('Grace');
    expect((await call(`/api/lessons/${lessonId}`, { profile: other })).status).toBe(404);
    expect((await call(`/api/lessons/${lessonId}/start`, { method: 'POST', profile: other })).status).toBe(404);
    expect((await call(`/api/lessons/${lessonId}/act`, { method: 'POST', profile: other, body: JSON.stringify({ action: { type: 'continue' } }) })).status).toBe(404);
    expect((await call('/api/lessons/nope')).status).toBe(404);
  });

  it('removes progress, attempts and receipts with the skill', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await play(lessonId, await (await post(`/api/lessons/${lessonId}/start`)).json());
    await services.jobs.idle();
    expect((await call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    for (const table of [lessonProgress, attempts, receipts]) expect(services.db.select().from(table).all()).toHaveLength(0);
  });
});
