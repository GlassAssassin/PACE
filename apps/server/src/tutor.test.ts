import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { BLOCKED_REPLY, WITHHELD_ARGS, resolvePaths, type LessonAction, type LessonOutput, type LessonPlayDto, type SkillDetailDto, type SkillInput, type StepView, type TutorEvent, type TutorThreadDto } from '@pace/core';
import { aiCallLog, contentVersions, engineConfig, eq, lessonProgress, lessons, observations, tutorMessages, tutorThreads } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, readCallBody, type Services } from './services';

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
/** A course whose first lesson is ready. With 60-minute sessions, lesson 1 holds n1 and n2. */
async function course(): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', skillBody)).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const current = (dto: LessonPlayDto): StepView => dto.view!.steps.at(-1)!;
const bodyOf = (lessonId: string): LessonOutput => {
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
};
/** Starts a lesson and plays it with the scripted learner until `stop` says so. */
async function playTo(lessonId: string, stop: (v: StepView) => boolean): Promise<LessonPlayDto> {
  await post(`/api/lessons/${lessonId}/start`);
  return playOn(lessonId, stop);
}
/** Carries on with a lesson already under way. */
async function playOn(lessonId: string, stop: (v: StepView) => boolean): Promise<LessonPlayDto> {
  let dto: LessonPlayDto = await (await call(`/api/lessons/${lessonId}`)).json();
  const body = bodyOf(lessonId);
  for (let i = 0; i < 300 && !dto.view!.completed && !stop(current(dto)); i++) {
    const res = await post(`/api/lessons/${lessonId}/act`, { action: botAction(current(dto), body) satisfies LessonAction });
    expect(res.status).toBe(200);
    dto = await res.json();
  }
  expect(stop(current(dto))).toBe(true);
  return dto;
}
/** Sends one message to the tutor and reads the whole reply. */
async function ask(lessonId: string, body: { text?: string; button?: string }): Promise<{ status: number; events: TutorEvent[]; text: string }> {
  const res = await post(`/api/lessons/${lessonId}/tutor`, body);
  if (res.status !== 200) return { status: res.status, events: [], text: '' };
  const events = (await res.text()).split('\n').filter(Boolean).map((line) => JSON.parse(line) as TutorEvent);
  return { status: 200, events, text: events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('') };
}
const thread = async (lessonId: string): Promise<TutorThreadDto> => (await call(`/api/lessons/${lessonId}/tutor`)).json();
/** What the tutor was told on its latest turn. */
const lastInput = (): any => JSON.parse(mock.chatMessages.at(-1)!);

function boot(options: ConstructorParameters<typeof MockAdapter>[0] = {}): void {
  mock = new MockAdapter(options);
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-tutor-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
}

beforeEach(async () => {
  boot();
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('the tutor beside a lesson', () => {
  it('is not available before the lesson is started, and belongs to one profile', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    expect(await thread(lessonId)).toEqual({ available: false, assistance: 'open', messages: [], ask: null, notes: [], reviewItems: [] });
    expect((await ask(lessonId, { text: 'hello' })).status).toBe(409);
    await post(`/api/lessons/${lessonId}/start`);
    expect((await ask(lessonId, {})).status).toBe(400);
    const other = await newProfile('Grace');
    expect((await call(`/api/lessons/${lessonId}/tutor`, { profile: other })).status).toBe(404);
    expect((await call(`/api/lessons/${lessonId}/tutor`, { method: 'POST', profile: other, body: JSON.stringify({ text: 'hi' }) })).status).toBe(404);
    expect(mock.chatMessages).toHaveLength(0);
  });

  it('answers a message, keeps the conversation, and records the turn under "What was sent"', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await post(`/api/lessons/${lessonId}/start`);
    const reply = await ask(lessonId, { text: 'What is this lesson about?' });
    expect(reply.status).toBe(200);
    expect(reply.text).toContain('Demo tutor: tell me what you have tried so far');
    expect(reply.events.at(-1)).toEqual({ type: 'done' });
    expect(lastInput()).toMatchObject({ learner_message: 'What is this lesson about?', button: null, lesson: { title: expect.any(String) } });

    const t = await thread(lessonId);
    expect(t).toMatchObject({ available: true, assistance: 'open' });
    expect(t.messages.map((m) => [m.role, m.text, m.blocked])).toEqual([['learner', 'What is this lesson about?', false], ['tutor', reply.text, false]]);

    const logged = services.db.select().from(aiCallLog).all().filter((c) => c.taskId === 'tutor.chat');
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ status: 'ok', adapter: 'mock', profileId, model: 'mock' });
    // The full request can be read back: the instructions and exactly what the tutor was told.
    const request = readCallBody(services.paths.callLogs, logged[0]!.requestRef) as { system: string; input: { learner_message: string } };
    expect(request.system).toContain('In-Lesson Tutor');
    expect(request.input.learner_message).toBe('What is this lesson about?');
    expect(readCallBody(services.paths.callLogs, logged[0]!.responseRef)).toMatchObject({ text: reply.text, leak_blocked: 0 });

    // A second turn uses the same conversation, and its record doesn't repeat the instructions.
    await ask(lessonId, { button: 'example' });
    expect(lastInput()).toMatchObject({ button: 'example', learner_message: 'Give me an example.' });
    const second = services.db.select().from(aiCallLog).all().filter((c) => c.taskId === 'tutor.chat').at(-1)!;
    expect((readCallBody(services.paths.callLogs, second.requestRef) as { system: string }).system).toBe('(sent when this conversation began)');
    expect((await thread(lessonId)).messages).toHaveLength(4);
  });

  it('is told nothing about an idea before the learner has made a prediction', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const dto = await playTo(lessonId, (v) => v.type === 'predict');
    expect(current(dto).type).toBe('predict');
    expect(await thread(lessonId)).toMatchObject({ assistance: 'after_grading' });
    const reply = await ask(lessonId, { button: 'just_tell_me' });
    expect(reply.text).toContain('yours to try first');
    const input = lastInput();
    expect(input.lesson.node.claim).toBeUndefined();
    expect(input.lesson.alt_explanations).toEqual([]);
    expect(input.exercise_state).toMatchObject({ assistance: 'after_grading' });
    expect(JSON.stringify(input)).not.toContain('this is where the idea is explained');
    // After the guess, the idea may be discussed.
    await post(`/api/lessons/${lessonId}/act`, { action: { type: 'commit', text: 'my guess' } });
    expect(await thread(lessonId)).toMatchObject({ assistance: 'open' });
    await ask(lessonId, { text: 'why?' });
    expect(lastInput().lesson.node.claim).toEqual(expect.any(String));
  });

  it('is not given a check\'s key or explanation before it is graded, and refuses to tell', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const dto = await playTo(lessonId, (v) => v.type === 'verify');
    const step = current(dto);
    expect(step).toMatchObject({ type: 'verify', phase: 'answer' });
    const reply = await ask(lessonId, { button: 'just_tell_me' });
    expect(reply.text).toContain('yours to try first');
    expect(reply.events.filter((e) => e.type === 'tool')).toEqual([]);
    const input = lastInput();
    const sent = JSON.stringify(input);
    for (const secret of ['A complete answer states the idea', 'States the central idea correctly', 'answer_key_md', 'explanation_md', 'this is where the idea is explained']) expect(sent, secret).not.toContain(secret);
    expect(input.exercise_state).toMatchObject({ assistance: 'after_grading', hints_shown: [] });
    // The lesson itself is untouched: nothing was told.
    const after: LessonPlayDto = await (await call(`/api/lessons/${lessonId}`)).json();
    expect(current(after)).toMatchObject({ type: 'verify', phase: 'answer', answer_md: null, explanation_md: null });
  });

  it('holds back a reply that states the answer to an ungraded check, whatever the model writes', async () => {
    services.close();
    boot({ chat: () => 'I understand the frustration. The answer is that a percentage is a number out of every hundred. Take your time.' });
    profileId = await newProfile('Ada');
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await playTo(lessonId, (v) => v.type === 'verify');
    const reply = await ask(lessonId, { text: 'please just give me the answer' });
    expect(reply.text).toContain('I understand the frustration.');
    expect(reply.text).toContain(BLOCKED_REPLY);
    expect(reply.text).not.toContain('out of every hundred');
    expect(reply.text).toContain('Take your time.');
    const t = await thread(lessonId);
    expect(t.messages.at(-1)).toMatchObject({ role: 'tutor', blocked: true });
    expect(t.messages.at(-1)!.text).not.toContain('out of every hundred');
    expect(services.db.select().from(tutorMessages).all().at(-1)).toMatchObject({ leakBlocked: 1, assistance: 'after_grading' });
    // The call log keeps what was shown, not what was held back.
    const logged = services.db.select().from(aiCallLog).all().filter((c) => c.taskId === 'tutor.chat').at(-1)!;
    expect(JSON.stringify(readCallBody(services.paths.callLogs, logged.responseRef))).not.toContain('out of every hundred');
  });

  it('honors "Just tell me" on a practice question: the answer is given and the lesson marks it as told', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const dto = await playTo(lessonId, (v) => v.type === 'exercise');
    expect(current(dto)).toMatchObject({ type: 'exercise', told: false, answer_md: null });
    const reply = await ask(lessonId, { button: 'just_tell_me' });
    expect(reply.text).toContain('Demo tutor: here it is.');
    expect(reply.text).not.toContain('<tool');
    expect(reply.events.filter((e) => e.type === 'tool')).toEqual([{ type: 'tool', name: 'mark_told', note: 'Marked as told. It will come back for review a bit sooner.' }]);
    expect(lastInput().exercise_state).toMatchObject({ assistance: 'open', answer_key_md: expect.any(String), told: false });
    const after: LessonPlayDto = await (await call(`/api/lessons/${lessonId}`)).json();
    expect(current(after)).toMatchObject({ type: 'exercise', told: true, answer_md: expect.any(String), canContinue: true });
    expect((await thread(lessonId)).messages.at(-1)).toMatchObject({ role: 'tutor', notes: ['Marked as told. It will come back for review a bit sooner.'] });
  });

  it('does not carry a conversation that was given an answer into a step the learner must try first', async () => {
    const opened = vi.spyOn(mock, 'openChat');
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await playTo(lessonId, (v) => v.type === 'exercise');
    await ask(lessonId, { text: 'how do I start?' });
    // On a practice question the tutor is given the key, and the engine remembers it.
    expect(lastInput().exercise_state.answer_key_md).toEqual(expect.any(String));
    await ask(lessonId, { text: 'and then?' });
    expect(opened).toHaveBeenCalledTimes(1);

    await playOn(lessonId, (v) => v.type === 'verify');
    await ask(lessonId, { text: 'what was the idea again?' });
    // A new conversation, which has only ever been told what this step allows.
    expect(opened).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(lastInput())).not.toContain('answer_key_md');
    const systems = services.db.select().from(aiCallLog).all().filter((c) => c.taskId === 'tutor.chat').map((c) => (readCallBody(services.paths.callLogs, c.requestRef) as { system: string }).system.includes('In-Lesson Tutor'));
    expect(systems).toEqual([true, false, true]);
    // The learner still sees the whole thread, and a second question on the same step carries on.
    expect((await thread(lessonId)).messages).toHaveLength(6);
    await ask(lessonId, { text: 'what does the question want?' });
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('holds back a reply that restates the withheld explanation, even without announcing an answer', async () => {
    services.close();
    boot({ chat: () => 'Sure. It is where the idea gets explained, building on what you tried. Take your time.' });
    profileId = await newProfile('Ada');
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await playTo(lessonId, (v) => v.type === 'verify');
    const reply = await ask(lessonId, { text: 'remind me' });
    expect(reply.text).toContain('Sure.');
    expect(reply.text).toContain(BLOCKED_REPLY);
    expect(reply.text).not.toContain('building on');
    expect(reply.text).toContain('Take your time.');
  });

  it('does not keep a note that states the answer to an ungraded check', async () => {
    services.close();
    boot({ chat: () => 'Have a go first.\n<tool name="log_observation">{"observation":"gave_up","detail":"The answer is that the idea is explained by building on what was tried."}</tool>\n<tool name="log_observation">{"observation":"gave_up","detail":"Asked to be told."}</tool>' });
    profileId = await newProfile('Ada');
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await playTo(lessonId, (v) => v.type === 'verify');
    const reply = await ask(lessonId, { text: 'just tell me' });
    expect(reply.text.trim()).toBe('Have a go first.');
    expect(services.db.select().from(observations).all().map((o) => o.detail)).toEqual(['Asked to be told.']);
    const stored = services.db.select().from(tutorMessages).all().at(-1)!;
    expect(stored.tools.map((t) => [t.name, t.ok, t.args])).toEqual([['log_observation', false, WITHHELD_ARGS], ['log_observation', true, { observation: 'gave_up', detail: 'Asked to be told.' }]]);
    const logged = services.db.select().from(aiCallLog).all().filter((c) => c.taskId === 'tutor.chat').at(-1)!;
    expect(JSON.stringify(readCallBody(services.paths.callLogs, logged.responseRef))).not.toContain('building on');
  });

  it('marks nothing as told when the learner has moved on while the tutor was answering', async () => {
    services.close();
    let lessonId = '';
    let moved = false;
    boot({
      chat: () => {
        // The learner presses Continue while the reply is still being written.
        if (!moved && lessonId) {
          const row = services.db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lessonId)).get()!;
          services.db.update(lessonProgress).set({ stepIndex: row.stepIndex + 1 }).where(eq(lessonProgress.id, row.id)).run();
          moved = true;
        }
        return 'Here it is.\n<tool name="mark_told">{}</tool>\nIt will come back sooner.';
      },
    });
    profileId = await newProfile('Ada');
    const skill = await course();
    const id = skill.lessons[0]!.id;
    const dto = await playTo(id, (v) => v.type === 'exercise');
    const asked = current(dto).id;
    lessonId = id;
    const reply = await ask(id, { button: 'just_tell_me' });
    expect(moved).toBe(true);
    expect(reply.events.filter((e) => e.type === 'tool')).toEqual([]);
    expect(reply.events.at(-1)).toEqual({ type: 'done' });
    const after: LessonPlayDto = await (await call(`/api/lessons/${id}`)).json();
    expect(current(after).id).not.toBe(asked);
    // Neither the item the turn was about nor the one now on screen was revealed.
    for (const step of after.view!.steps) if (step.type === 'exercise') expect(step).toMatchObject({ told: false, answer_md: null });
    expect(services.db.select().from(tutorMessages).all().at(-1)!.tools).toEqual([{ name: 'mark_told', args: {}, ok: false, error: 'the learner has moved on from that item, so nothing was marked.' }]);
  });

  it('works sums out with the app\'s own evaluator, and logs what the tutor notices', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await post(`/api/lessons/${lessonId}/start`);
    const sum = await ask(lessonId, { text: 'what is 12 x 7?' });
    expect(sum.events.filter((e) => e.type === 'tool')).toEqual([{ type: 'tool', name: 'run_check', note: 'Checked: 12*7 = 84' }]);
    expect(sum.text).toContain('The check came back as {"value":84}');
    expect(mock.chatMessages.at(-1)).toBe('<tool_result name="run_check">{"value":84}</tool_result>');

    await ask(lessonId, { button: 'too_easy' });
    await ask(lessonId, { button: 'explain_differently' });
    const seen = services.db.select().from(observations).all();
    expect(seen.map((o) => [o.kind, o.source, o.profileId, o.lessonId])).toEqual([['too_easy', 'tutor', profileId, lessonId], ['explain_differently', 'tutor', profileId, lessonId]]);
    expect(seen.every((o) => o.nodeKey === 'n1')).toBe(true);
  });

  it('starts a new conversation on request, and stops when today\'s limit on AI calls is used up', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await post(`/api/lessons/${lessonId}/start`);
    await ask(lessonId, { text: 'hello' });
    expect(services.db.select().from(tutorThreads).all()).toHaveLength(1);
    const cleared = await call(`/api/lessons/${lessonId}/tutor`, { method: 'DELETE' });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ available: true, messages: [] });
    expect(services.db.select().from(tutorMessages).all()).toHaveLength(0);

    services.db.update(engineConfig).set({ dailyCallCap: 1 }).where(eq(engineConfig.id, 'default')).run();
    const refused = await post(`/api/lessons/${lessonId}/tutor`, { text: 'one more' });
    expect(refused.status).toBe(429);
    expect((await thread(lessonId)).messages).toEqual([]);
  });
});
