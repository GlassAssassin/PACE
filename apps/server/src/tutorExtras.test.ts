// The tutor's extras: beside a review question, its remaining tools, and what it keeps.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { demoTutorReply, demoVerify, MockAdapter } from '@pace/ai';
import {
  addedCardKey,
  BLOCKED_REPLY,
  recentPerformance,
  resolvePaths,
  WIDGET_FIXTURES,
  type LessonAction,
  type LessonOutput,
  type LessonPlayDto,
  type ReviewAction,
  type ReviewPlayDto,
  type SkillDetailDto,
  type SkillInput,
  type StepView,
  type TutorAskDto,
  type TutorCardDto,
  type TutorEvent,
  type TutorThreadDto,
} from '@pace/core';
import { attempts, contentVersions, engineConfig, eq, generationJobs, lessonProgress, lessons, nodes, receipts, reviewCards, reviewSessions, tutorMessages, tutorNotes, tutorReviewItems, tutorThreads } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const DAY = 86_400_000;
const FULL = 'The idea holds because of the reason behind it.';
let services: Services;
let app: Hono;
let mock: MockAdapter;
let profileId: string;
/** When set, the tutor "model" says exactly this; otherwise the demo tutor answers. */
let say: ((message: string) => string) | null = null;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
type CardRow = typeof reviewCards.$inferSelect;
const call = (path: string, init: RequestInit & { profile?: string | null } = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  const profile = init.profile === undefined ? profileId : init.profile;
  if (profile) headers.set('x-pace-profile', profile);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}, profile?: string) => call(path, { method: 'POST', body: JSON.stringify(body), ...(profile ? { profile } : {}) });
const skillBody: SkillInput = { requestText: 'Percentages and ratios', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
const newProfile = async (name: string): Promise<string> => {
  const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
  return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
};
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** A course whose first lessons are ready. With 60-minute sessions, lesson 1 holds n1/n2 and lesson 2 holds n3/n4. */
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
/** Starts a lesson and plays it with the scripted learner until `stop` says so, or to its end. */
async function playTo(lessonId: string, stop: (v: StepView) => boolean = () => false): Promise<LessonPlayDto> {
  let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
  const body = bodyOf(lessonId);
  for (let i = 0; i < 300 && !dto.view!.completed && !stop(current(dto)); i++) {
    const res = await post(`/api/lessons/${lessonId}/act`, { action: botAction(current(dto), body) satisfies LessonAction });
    expect(res.status).toBe(200);
    dto = await res.json();
  }
  await services.jobs.idle();
  return dto;
}
interface Reply {
  status: number;
  events: TutorEvent[];
  text: string;
  cards: TutorCardDto[];
  ask: TutorAskDto | null;
  error?: string;
}
/** Sends one thing to the tutor at `base` (`/api/lessons/<id>` or `/api/reviews/<id>`) and reads the whole reply. */
async function tell(base: string, body: unknown, profile?: string): Promise<Reply> {
  const res = await post(`${base}/tutor`, body, profile);
  if (res.status !== 200) return { status: res.status, events: [], text: '', cards: [], ask: null, error: (await res.json()).error };
  const events = (await res.text()).split('\n').filter(Boolean).map((line) => JSON.parse(line) as TutorEvent);
  return {
    status: 200,
    events,
    text: events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join(''),
    cards: events.filter((e) => e.type === 'show').map((e) => (e as { card: TutorCardDto }).card),
    ask: (events.find((e) => e.type === 'ask') as { ask: TutorAskDto } | undefined)?.ask ?? null,
  };
}
const threadAt = async (base: string, profile?: string): Promise<TutorThreadDto> => (await call(`${base}/tutor`, profile ? { profile } : {})).json();
/** What the tutor was sent on its latest turn: the input, or a tool result. */
const lastSent = (): string => mock.chatMessages.at(-1)!;
const lastInput = (): any => JSON.parse(lastSent());
const tag = (name: string, args: unknown): string => `<tool name="${name}">${JSON.stringify(args)}</tool>`;
const lastTutorRow = () => services.db.select().from(tutorMessages).all().filter((m) => m.role === 'tutor').at(-1)!;

// ---- Review sittings ----
const advance = (days: number): void => {
  services.clock.offsetMs += days * DAY;
};
const item = (dto: ReviewPlayDto) => dto.view.current!;
const cardOf = (dto: ReviewPlayDto): CardRow => services.db.select().from(reviewCards).where(eq(reviewCards.id, item(dto).id.slice(0, item(dto).id.lastIndexOf('.')))).get()!;
const actReview = async (id: string, action: ReviewAction): Promise<ReviewPlayDto> => {
  const res = await post(`/api/reviews/${id}/act`, { action });
  expect(res.status).toBe(200);
  return res.json();
};
const percentage = (prompt: string): number => {
  const match = /^What is (\d+)% of (\d+)\?$/.exec(prompt);
  expect(match, prompt).not.toBeNull();
  return (Number(match![1]) * Number(match![2])) / 100;
};
const rightAnswer = (dto: ReviewPlayDto): string => (item(dto).input === 'number' ? String(percentage(item(dto).prompt_md)) : FULL);
/** Answers the question on screen and, on a first attempt, says how sure: it is graded when this returns. */
async function answerReview(dto: ReviewPlayDto, text = rightAnswer(dto)): Promise<ReviewPlayDto> {
  const first = item(dto).attemptNo === 1;
  dto = await actReview(dto.id, { type: 'answer', text });
  if (first) dto = await actReview(dto.id, { type: 'confidence', value: 70 });
  expect(item(dto).phase).toBe('graded');
  return dto;
}
/** Two finished lessons, their cards due, and a sitting under way. */
async function sitting(): Promise<{ dto: ReviewPlayDto; skill: SkillDetailDto }> {
  const skill = await course();
  await playTo(skill.lessons[0]!.id);
  const after = await settled(skill.id);
  if (after.lessons[1]) await playTo(after.lessons[1].id);
  advance(4);
  const res = await post('/api/reviews/start', { mode: 'deep', minutes: 60 });
  expect(res.status).toBe(201);
  return { dto: await res.json(), skill: await settled(skill.id) };
}
/** Everything a card keeps back until its answer is graded, as text that must not turn up anywhere. */
function secretsOf(card: CardRow): string[] {
  const body = services.db.select().from(contentVersions).where(eq(contentVersions.id, card.contentVersionId)).get()!.body as LessonOutput;
  const node = services.db.select().from(nodes).where(eq(nodes.nodeKey, card.nodeKey)).all().find((n) => n.skillId === card.skillId);
  const resolve = body.segments.find((s) => s.kind === 'resolve' && s.node_id === card.nodeKey);
  const review = body.review_items.find((r) => r.id === card.reviewItemId)!;
  const template = node?.practice?.variant_template ?? body.variant_templates.find((t) => t.node_id === card.nodeKey)?.template;
  return [node?.claim, resolve?.kind === 'resolve' ? resolve.content_md : null, resolve?.kind === 'resolve' ? resolve.memory_hook_md : null, ...review.rubric.map((r) => r.criterion), card.source === 'variant_template' ? template?.check_md : null].filter((x): x is string => !!x?.trim());
}

function boot(options: ConstructorParameters<typeof MockAdapter>[0] = {}): void {
  mock = new MockAdapter({ chat: (message) => (say ? say(message) : demoTutorReply(message)), ...options });
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-tutor-extras-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
}

beforeEach(async () => {
  say = null;
  boot();
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('the tutor beside a review question', () => {
  const PROTECTED_STATE = ['assistance', 'attempt_no', 'hints_shown', 'id', 'prompt_md', 'type'];

  it('is given the question and nothing else until the answer is graded, for recall questions and generated problems alike', async () => {
    let { dto } = await sitting();
    const kinds = new Set<string>();
    for (let i = 0; i < 12 && !dto.view.completed && kinds.size < 2; i++) {
      const secrets = secretsOf(cardOf(dto));
      expect(secrets.length).toBeGreaterThan(1);
      const base = `/api/reviews/${dto.id}`;
      if (!kinds.has(item(dto).input)) {
        kinds.add(item(dto).input);
        // Unanswered, then answered and waiting for "how sure": the same nothing each time.
        for (const phase of ['answer', 'confidence'] as const) {
          if (phase === 'confidence') dto = await actReview(dto.id, { type: 'answer', text: rightAnswer(dto) });
          expect(item(dto).phase).toBe(phase);
          const reply = await tell(base, phase === 'answer' ? { button: 'just_tell_me' } : { text: 'was that right?' });
          expect(reply.status).toBe(200);
          const input = lastInput();
          expect(Object.keys(input).sort()).toEqual(['button', 'exercise_state', 'feedback_condition', 'learner_message', 'lesson', 'misconceptions', 'notes', 'place', 'playbook', 'recent_attempts', 'scope', 'session']);
          expect(Object.keys(input.exercise_state).sort()).toEqual(PROTECTED_STATE);
          expect(input.exercise_state).toMatchObject({ assistance: 'after_grading', prompt_md: item(dto).prompt_md, hints_shown: [] });
          expect(Object.keys(input.lesson).sort()).toEqual(['alt_explanations', 'node', 'segment_kind', 'title']);
          expect(Object.keys(input.lesson.node).sort()).toEqual(['kind', 'title']);
          expect(input).toMatchObject({ place: 'review', lesson: { alt_explanations: [], segment_kind: 'review' }, misconceptions: [], recent_attempts: [] });
          // Neither the tutor's input nor anything the window is sent holds what the card keeps back.
          const window = await threadAt(base);
          expect(window).toMatchObject({ available: true, assistance: 'after_grading' });
          for (const secret of secrets) {
            expect(lastSent(), secret).not.toContain(secret);
            expect(JSON.stringify(window), secret).not.toContain(secret);
            expect(JSON.stringify(reply.events), secret).not.toContain(secret);
          }
        }
        dto = await actReview(dto.id, { type: 'confidence', value: 70 });
      } else {
        dto = await answerReview(dto);
      }
      dto = await actReview(dto.id, { type: 'continue' });
    }
    expect([...kinds].sort()).toEqual(['number', 'text']);
  });

  it('holds back a reply that states a generated problem’s answer, and one that restates a recall question’s idea', async () => {
    let { dto } = await sitting();
    const seen = new Set<string>();
    for (let i = 0; i < 12 && !dto.view.completed && seen.size < 2; i++) {
      const base = `/api/reviews/${dto.id}`;
      const kind = item(dto).input;
      if (!seen.has(kind)) {
        seen.add(kind);
        const leak = kind === 'number' ? `Easy. It comes to ${percentage(item(dto).prompt_md)}.` : secretsOf(cardOf(dto))[0]!;
        say = () => `Let me help.\n${leak}\nTry it yourself first.`;
        const reply = await tell(base, { text: 'please just give it to me' });
        expect(reply.text).toContain(BLOCKED_REPLY);
        expect(reply.text).not.toContain(leak);
        expect(reply.text).toContain('Try it yourself first.');
        expect(JSON.stringify(await threadAt(base))).not.toContain(leak);
        expect(lastTutorRow().leakBlocked).toBe(1);
        say = null;
      }
      dto = await actReview((await answerReview(dto)).id, { type: 'continue' });
    }
    expect([...seen].sort()).toEqual(['number', 'text']);
  });

  it('carries out no tool that could show, work out or keep an answer before the grade exists', async () => {
    const { dto } = await sitting();
    const base = `/api/reviews/${dto.id}`;
    const w = WIDGET_FIXTURES.contrast_toggle;
    say = () =>
      [
        'One moment.',
        tag('run_check', { kind: 'math', expression: '2+2' }),
        tag('run_check', { kind: 'music_theory', call: 'interval_between("C4", "G4")' }),
        tag('run_check', { kind: 'code', language: 'python', code: 'print(1)' }),
        tag('confidence_pick', {}),
        tag('show_widget', { widget: w.widget, params: w.params, prediction_gate: w.prediction_gate, explain_prompt: w.explain_prompt, retrieval_prompts: ['a?', 'b?'], text_alternative: w.text_alternative }),
        tag('play_notation', { notation: { clef: 'treble', key: 'C', meter: null, tempo: 90, events: [{ notes: ['C4'], duration: 'q' }] }, caption: 'One note.' }),
        tag('speak', { text: 'Listen to this.', language_code: 'en-US' }),
        tag('open_sandbox', { language: 'python', code: 'print(1)', instructions_md: 'Run it.' }),
        tag('add_review_item', { prompt_md: 'What is the idea here, in your own words?', rubric: [{ id: 'c1', criterion: 'States it', points: 1, core: true }] }),
        tag('save_note', { note: 'Asked for the answer early.' }),
        tag('mark_told', {}),
        'Have a go first.',
      ].join('\n');
    const reply = await tell(base, { text: 'help' });
    expect(reply.cards).toEqual([]);
    expect(reply.ask).toBeNull();
    expect(reply.events.filter((e) => e.type === 'tool')).toEqual([]);
    const row = lastTutorRow();
    expect(row.tools.map((t) => [t.name, t.ok])).toEqual([['run_check', false], ['run_check', false], ['run_check', false], ['confidence_pick', false], ['show_widget', false], ['play_notation', false], ['speak', false], ['open_sandbox', false], ['add_review_item', false], ['save_note', false], ['mark_told', false]]);
    for (const t of row.tools) expect(t.error).toMatch(/isn't allowed until the learner has answered/);
    expect(services.db.select().from(tutorNotes).all()).toEqual([]);
    expect(services.db.select().from(tutorReviewItems).all()).toEqual([]);
    // The model was not sent a result for any of them.
    expect(mock.chatMessages).toHaveLength(1);
  });

  it('may explain once the answer is graded, and is told the grade and the idea', async () => {
    let { dto } = await sitting();
    while (item(dto).input !== 'text') dto = await actReview((await answerReview(dto)).id, { type: 'continue' });
    const secrets = secretsOf(cardOf(dto));
    dto = await answerReview(dto, 'Half remembered.');
    const base = `/api/reviews/${dto.id}`;
    const reply = await tell(base, { button: 'explain_differently' });
    expect(reply.status).toBe(200);
    const input = lastInput();
    expect(input.exercise_state).toMatchObject({ assistance: 'open', learner_answer: 'Half remembered.', last_grade: item(dto).result!.grade, last_feedback_line: item(dto).result!.feedbackLine });
    expect(input.lesson.node.claim).toBe(secrets[0]);
    expect(await threadAt(base)).toMatchObject({ assistance: 'open', messages: [{ role: 'learner', button: 'explain_differently' }, { role: 'tutor' }] });
    // A graded question has nothing left to ask "how sure" about, and nothing to mark as told.
    say = () => `${tag('confidence_pick', {})}\n${tag('mark_told', {})}\nAnything else?`;
    const late = await tell(base, { text: 'ok' });
    expect(late.ask).toBeNull();
    expect(lastTutorRow().tools.map((t) => [t.name, t.ok, t.error])).toEqual([
      ['confidence_pick', false, expect.stringMatching(/already seen how this item went/)],
      ['mark_told', false, expect.stringMatching(/nothing to mark beside a review question/)],
    ]);
  });

  it('shows only what was said about the question on screen, and starts a fresh conversation for a question asked again', async () => {
    const opened = vi.spyOn(mock, 'openChat');
    let { dto } = await sitting();
    while (item(dto).input !== 'text') dto = await actReview((await answerReview(dto)).id, { type: 'continue' });
    const base = `/api/reviews/${dto.id}`;
    const card = cardOf(dto);
    const claim = secretsOf(card)[0]!;
    await tell(base, { text: 'what is this asking?' });
    // A miss: the idea is explained, and the question comes back later in this sitting.
    dto = await answerReview(dto, 'x');
    expect(item(dto).result).toMatchObject({ grade: 'lapsed', askAgain: true });
    say = (message) => `Here is the idea again: ${JSON.parse(message).lesson.node.claim}`;
    const explained = await tell(base, { text: 'explain it to me' });
    expect(explained.text).toContain(claim);
    // Before and after the grade it is one conversation: it had been told nothing it could not go on knowing.
    expect(opened).toHaveBeenCalledTimes(1);
    expect((await threadAt(base)).messages).toHaveLength(4);
    say = null;

    dto = await actReview(dto.id, { type: 'continue' });
    for (let i = 0; i < 6 && cardOf(dto).id !== card.id; i++) {
      // Nothing said about the missed question is on screen beside another one.
      expect((await threadAt(base)).messages).toEqual([]);
      dto = await actReview((await answerReview(dto)).id, { type: 'continue' });
    }
    expect(item(dto)).toMatchObject({ attemptNo: 2, phase: 'answer' });
    const again = await threadAt(base);
    expect(again).toMatchObject({ assistance: 'after_grading', messages: [] });
    expect(JSON.stringify(again)).not.toContain(claim);
    await tell(base, { text: 'remind me?' });
    // The conversation that explained the idea is not the one asked now.
    expect(opened.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(lastSent()).not.toContain(claim);
    expect(Object.keys(lastInput().exercise_state).sort()).toEqual(PROTECTED_STATE);
    expect((await threadAt(base)).messages).toHaveLength(2);
  });

  it('starts over for the question on screen only, belongs to one profile, and closes with the sitting', async () => {
    let { dto } = await sitting();
    const base = `/api/reviews/${dto.id}`;
    await tell(base, { text: 'what is this asking?' });
    const other = await newProfile('Grace');
    expect((await call(`${base}/tutor`, { profile: other })).status).toBe(404);
    expect((await tell(base, { text: 'hi' }, other)).status).toBe(404);
    expect((await call(`${base}/tutor`, { method: 'DELETE', profile: other })).status).toBe(404);
    expect((await threadAt(base)).messages).toHaveLength(2);

    dto = await actReview((await answerReview(dto)).id, { type: 'continue' });
    await tell(base, { text: 'and this one?' });
    expect((await (await call(`${base}/tutor`, { method: 'DELETE' })).json()).messages).toEqual([]);
    // What was said about the first question is still stored; only this question's conversation went.
    expect(services.db.select().from(tutorMessages).all()).toHaveLength(2);

    await post(`${base}/end`);
    expect(await threadAt(base)).toMatchObject({ available: false, messages: [], ask: null });
    expect(await tell(base, { text: 'still there?' })).toMatchObject({ status: 409, error: expect.stringMatching(/no review question on screen/) });
  });
});

describe('confidence_pick', () => {
  async function practice(): Promise<{ lessonId: string; base: string }> {
    const lessonId = (await course()).lessons[0]!.id;
    const dto = await playTo(lessonId, (v) => v.type === 'exercise');
    expect(current(dto)).toMatchObject({ type: 'exercise', attempts: [] });
    return { lessonId, base: `/api/lessons/${lessonId}` };
  }

  it('shows the picker, says nothing about the answer until a band is picked, and hands the pick to the model once', async () => {
    const { base } = await practice();
    const reply = await tell(base, { text: 'My answer is 30.' });
    expect(reply.ask).toEqual({ id: expect.any(String), kind: 'confidence' });
    expect(reply.text).toBe('Before I say anything about that, one question.\n');
    // The question is the last thing sent: by then the turn is stored, so a pick always has a turn to follow.
    expect(reply.events.at(-1)).toEqual({ type: 'ask', ask: reply.ask });
    expect(mock.chatMessages).toHaveLength(1);
    expect(await threadAt(base)).toMatchObject({ ask: reply.ask });

    // Nothing else can be said while the tutor waits, and only this question can be answered.
    expect(await tell(base, { text: 'well?' })).toMatchObject({ status: 409, error: expect.stringMatching(/Pick how sure you are first/) });
    expect(await tell(base, { button: 'just_tell_me' })).toMatchObject({ status: 409 });
    expect((await tell(base, { answer: { id: 'not-the-one', confidence: 70 } })).status).toBe(409);
    expect((await tell(base, { answer: { id: reply.ask!.id, confidence: 80 } })).status).toBe(400);
    expect((await tell(base, { answer: { id: reply.ask!.id, run: { status: 'ok', stdout: '1', stderr: '' } } })).status).toBe(400);
    expect((await tell(base, { answer: { id: reply.ask!.id, confidence: 70 }, text: 'and a message' })).status).toBe(400);
    expect(mock.chatMessages).toHaveLength(1);

    const picked = await tell(base, { answer: { id: reply.ask!.id, confidence: 70 } });
    expect(picked.status).toBe(200);
    expect(lastSent()).toBe('<tool_result name="confidence_pick">{"confidence":70}</tool_result>');
    expect(picked.text).toMatch(/thanks, that is noted/);
    const window = await threadAt(base);
    expect(window.ask).toBeNull();
    expect(window.messages.map((m) => [m.role, m.text.slice(0, 20)])).toEqual([['learner', 'My answer is 30.'], ['tutor', 'Before I say anythin'], ['learner', 'Pretty sure'], ['tutor', 'Demo tutor: thanks, ']]);

    // The same pick cannot be sent twice.
    expect(await tell(base, { answer: { id: reply.ask!.id, confidence: 25 } })).toMatchObject({ status: 409, error: expect.stringMatching(/not waiting for that/) });
    expect(mock.chatMessages).toHaveLength(2);
  });

  it('takes "skip" as an answer, and tells the model so', async () => {
    const { base } = await practice();
    const reply = await tell(base, { text: 'I think it is 30' });
    expect((await tell(base, { answer: { id: reply.ask!.id, confidence: null } })).status).toBe(200);
    expect(lastSent()).toBe('<tool_result name="confidence_pick">{"skipped":true}</tool_result>');
  });

  it('does not take a pick that comes late: after the app has judged the answer, after the step has moved on, or after a long wait', async () => {
    const { lessonId, base } = await practice();
    const first = await tell(base, { text: 'My answer is 30.' });
    // The learner answers in the lesson itself. Right or wrong is now on screen, so the pick would measure nothing.
    const dto: LessonPlayDto = await (await call(`/api/lessons/${lessonId}`)).json();
    await post(`/api/lessons/${lessonId}/act`, { action: botAction(current(dto), bodyOf(lessonId)) });
    expect((await threadAt(base)).ask).toBeNull();
    expect(await tell(base, { answer: { id: first.ask!.id, confidence: 90 } })).toMatchObject({ status: 409, error: expect.stringMatching(/too late/) });
    expect(mock.chatMessages).toHaveLength(1);
    // The model that was waiting is not asked anything more: the next message opens a new conversation.
    const opened = vi.spyOn(mock, 'openChat');
    expect((await tell(base, { text: 'what next?' })).status).toBe(200);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('lets a pick lapse after five minutes, and lets the learner carry on without it', async () => {
    const { base } = await practice();
    const reply = await tell(base, { text: 'My answer is 30.' });
    const thread = services.db.select().from(tutorThreads).all()[0]!;
    services.tutor.get(thread.id)!.ask!.at -= 6 * 60_000;
    expect((await threadAt(base)).ask).toBeNull();
    expect(await tell(base, { answer: { id: reply.ask!.id, confidence: 90 } })).toMatchObject({ status: 409, error: expect.stringMatching(/too late/) });
    expect((await tell(base, { text: 'never mind, how do I start?' })).status).toBe(200);
  });

  it('is refused when the reply, or an earlier one on this item, has already signaled how the answer did; and is asked once an item', async () => {
    const { base } = await practice();
    say = () => `That's right!\n${tag('confidence_pick', {})}\n`;
    const signalled = await tell(base, { text: 'My answer is 30.' });
    expect(signalled.ask).toBeNull();
    expect((await threadAt(base)).ask).toBeNull();
    expect(lastTutorRow().tools).toMatchObject([{ name: 'confidence_pick', ok: false, error: expect.stringMatching(/already signaled how the answer did/) }]);
    // The verdict stays said: a later, neutral reply cannot collect the confidence either.
    say = () => `One question first.\n${tag('confidence_pick', {})}\n`;
    expect((await tell(base, { text: 'and now?' })).ask).toBeNull();
    expect(lastTutorRow().tools).toMatchObject([{ ok: false, error: expect.stringMatching(/already signaled/) }]);
    // The model is told why on its next turn.
    say = null;
    await tell(base, { text: 'ok' });
    expect(lastInput().tool_errors.join(' ')).toMatch(/confidence_pick: you had already signaled/);

    // A clean item: one pick, then no second one.
    await call(`${base}/tutor`, { method: 'DELETE' });
    const asked = await tell(base, { text: 'My answer is 30.' });
    await tell(base, { answer: { id: asked.ask!.id, confidence: 50 } });
    say = () => `One more time.\n${tag('confidence_pick', {})}\n`;
    expect((await tell(base, { text: 'My answer is 31.' })).ask).toBeNull();
    expect(lastTutorRow().tools).toMatchObject([{ ok: false, error: expect.stringMatching(/already been asked how sure/) }]);
    // Naming some other item does not get round it either.
    await call(`${base}/tutor`, { method: 'DELETE' });
    say = () => `${tag('confidence_pick', { item_id: 'some-other-item' })}\n`;
    expect((await tell(base, { text: 'My answer is 30.' })).ask).toBeNull();
    expect(lastTutorRow().tools).toMatchObject([{ ok: false, error: expect.stringMatching(/not the item in front of the learner/) }]);
  });
});

describe('run_check for music and code', () => {
  async function open(): Promise<string> {
    const lessonId = (await course()).lessons[0]!.id;
    await playTo(lessonId, (v) => v.type === 'exercise');
    return `/api/lessons/${lessonId}`;
  }

  it('works out a music call with the app’s own theory code and gives the model the result', async () => {
    const base = await open();
    const reply = await tell(base, { text: 'what is the interval from C4 to G4?' });
    expect(reply.events.filter((e) => e.type === 'tool')).toEqual([{ type: 'tool', name: 'run_check', note: 'Checked: interval_between("C4", "G4") gives perfect fifth' }]);
    expect(lastSent()).toBe('<tool_result name="run_check">{"value":"perfect fifth"}</tool_result>');
    expect(reply.text).toContain('perfect fifth');
    // A call outside the whitelist is not evaluated; the model is told it failed.
    say = (message) => (message.startsWith('<tool_result') ? 'I could not work that out.' : `${tag('run_check', { kind: 'music_theory', call: 'require("fs")' })}\n`);
    await tell(base, { text: 'try this' });
    expect(lastSent()).toMatch(/^<tool_result name="run_check">\{"error":/);
  });

  it('sends a snippet to the window to run, and tells the model what it printed', async () => {
    const base = await open();
    const reply = await tell(base, { text: 'what does this print?\n```python\nprint(6 * 7)\n```' });
    expect(reply.ask).toEqual({ id: expect.any(String), kind: 'code', language: 'python', code: 'print(6 * 7)\n' });
    // The server ran nothing, and the model has been told nothing yet.
    expect(mock.chatMessages).toHaveLength(1);
    expect(reply.text).not.toMatch(/42/);
    expect(await tell(base, { text: 'and?' })).toMatchObject({ status: 409, error: expect.stringMatching(/waiting for the snippet to run/) });
    // What a window may report is a strict shape.
    for (const run of [{ status: 'ok', stdout: 'x'.repeat(4001), stderr: '' }, { status: 'passed', stdout: '', stderr: '' }, { status: 'ok', stdout: '42', stderr: '', tests: [] }]) {
      expect((await tell(base, { answer: { id: reply.ask!.id, run } })).status).toBe(400);
    }
    const ran = await tell(base, { answer: { id: reply.ask!.id, run: { status: 'ok', stdout: '42\n', stderr: '' } } });
    expect(ran.status).toBe(200);
    expect(lastSent()).toBe('<tool_result name="run_check">{"status":"ran","stdout":"42\\n"}</tool_result>');
    expect(ran.events[0]).toEqual({ type: 'tool', name: 'run_check', note: 'Ran the python snippet: it printed 42' });
    expect((await tell(base, { answer: { id: reply.ask!.id, run: { status: 'ok', stdout: '43', stderr: '' } } })).status).toBe(409);
    const window = await threadAt(base);
    expect(window.ask).toBeNull();
    // The run is the app's doing, not something the learner said: no learner message is recorded for it.
    expect(window.messages.map((m) => m.role)).toEqual(['learner', 'tutor', 'tutor']);
    expect(window.messages.at(-1)!.notes).toEqual(['Ran the python snippet: it printed 42']);
  });

  it('with no window to run it, waits; a window that cannot run it says so, and the model is told it knows nothing', async () => {
    const base = await open();
    const reply = await tell(base, { text: '```javascript\nconsole.log(1)\n```' });
    // No window has reported: the question is still there for the next one that opens, and nothing was claimed.
    expect((await threadAt(base)).ask).toEqual(reply.ask);
    expect(mock.chatMessages).toHaveLength(1);
    const failed = await tell(base, { answer: { id: reply.ask!.id, run: { status: 'unavailable', stdout: '', stderr: '' } } });
    expect(failed.status).toBe(200);
    expect(JSON.parse(/>(.*)<\/tool_result>$/.exec(lastSent())![1]!)).toEqual({ error: expect.stringMatching(/could not be run in this window.*nothing is known/) });
    expect(failed.events[0]).toMatchObject({ type: 'tool', note: 'The javascript snippet could not be run in this window.' });
  });
});

describe('show_widget and play_notation', () => {
  async function open(): Promise<string> {
    const lessonId = (await course()).lessons[0]!.id;
    await playTo(lessonId, (v) => v.type === 'exercise');
    return `/api/lessons/${lessonId}`;
  }
  const widgetCard = (cards: TutorCardDto[]) => cards.find((c) => c.kind === 'widget') as Extract<TutorCardDto, { kind: 'widget' }>;

  it('draws a catalog widget behind its question: nothing of it reaches the window before the learner has answered', async () => {
    const base = await open();
    const reply = await tell(base, { text: 'show me a widget for this' });
    const card = widgetCard(reply.cards);
    const w = WIDGET_FIXTURES.contrast_toggle;
    expect(card).toEqual({ kind: 'widget', id: expect.any(String), widget: 'contrast_toggle', prediction_gate: w.prediction_gate, prediction: null, view: null, text_alternative: null, explain_prompt: null, retrieval_prompts: [] });
    const before = JSON.stringify([reply.events, await threadAt(base)]);
    for (const row of w.params.rows) expect(before).not.toContain(row.b_md);
    expect(before).not.toContain(w.explain_prompt);

    // The widget's own inputs wait for the prediction too.
    expect((await post(`/api/tutor/widgets/${card.id}`, { input: { kind: 'guess', text: 'x' } })).status).toBe(409);
    const predicted = await post(`/api/tutor/widgets/${card.id}`, { prediction: 'The one who recalls.' });
    expect(predicted.status).toBe(200);
    expect(await predicted.json()).toMatchObject({ prediction: 'The one who recalls.', view: { widget: 'contrast_toggle', params: w.params }, text_alternative: w.text_alternative, explain_prompt: w.explain_prompt, retrieval_prompts: [expect.stringMatching(/Without looking/), expect.any(String)] });
    expect((await post(`/api/tutor/widgets/${card.id}`, { prediction: 'changed my mind' })).status).toBe(409);
    expect(widgetCard((await threadAt(base)).messages.at(-1)!.cards)).toMatchObject({ prediction: 'The one who recalls.', view: { widget: 'contrast_toggle' } });

    // Another profile can neither see the conversation nor use the widget.
    const other = await newProfile('Grace');
    expect((await post(`/api/tutor/widgets/${card.id}`, { prediction: 'mine now' }, other)).status).toBe(404);
    expect((await call(`${base}/tutor`, { profile: other })).status).toBe(404);
    expect((await post('/api/tutor/widgets/nothing.here', { prediction: 'x' })).status).toBe(404);
    expect((await post(`/api/tutor/widgets/${card.id}`, { prediction: 'x', extra: true })).status).toBe(400);
  });

  it('keeps a widget’s hidden parts on the server after the prediction, exactly as a lesson does', async () => {
    const base = await open();
    const plot = WIDGET_FIXTURES.predict_reveal_plot;
    const hidden = plot.params.points.filter((p) => !p.given);
    say = () => `Draw it first.\n${tag('show_widget', { widget: plot.widget, params: plot.params, prediction_gate: plot.prediction_gate, explain_prompt: plot.explain_prompt, retrieval_prompts: ['What shape was it?', 'Why?'], text_alternative: plot.text_alternative })}\n`;
    const card = widgetCard((await tell(base, { text: 'show me' })).cards);
    const predicted = await (await post(`/api/tutor/widgets/${card.id}`, { prediction: '' })).json();
    // "No idea yet" is an answer. The plot is drawn, with the points to predict still empty and the reveal still withheld.
    expect(predicted).toMatchObject({ prediction: '', view: { widget: 'predict_reveal_plot', yours: null, params: { reveal_md: null } } });
    expect(predicted.view.params.points.filter((p: { value: number | null }) => p.value === null)).toHaveLength(hidden.length);
    expect(JSON.stringify(predicted)).not.toContain(plot.params.reveal_md);
    expect((await post(`/api/tutor/widgets/${card.id}`, { input: { kind: 'order', order: ['a'] } })).status).toBe(409);
    const drawn = await (await post(`/api/tutor/widgets/${card.id}`, { input: { kind: 'values', values: hidden.map(() => plot.params.y.min) } })).json();
    expect(drawn.view.params).toMatchObject({ reveal_md: plot.params.reveal_md });
    expect(drawn.view.params.points.map((p: { value: number }) => p.value)).toEqual(plot.params.points.map((p) => p.value));
  });

  it('refuses a widget that fails a lesson’s checks, and a notation that cannot be drawn, and tells the model why', async () => {
    const base = await open();
    const w = WIDGET_FIXTURES.worked_example_stepper;
    const common = { explain_prompt: w.explain_prompt, retrieval_prompts: ['a?', 'b?'], text_alternative: w.text_alternative };
    say = () =>
      [
        'Here.',
        tag('show_widget', { widget: 'html_embed', params: { html: '<b>x</b>' }, prediction_gate: 'Guess?', ...common }),
        tag('show_widget', { widget: w.widget, params: w.params, prediction_gate: `Guess first: ${w.params.result_md}`, ...common }),
        tag('show_widget', { widget: w.widget, params: { ...w.params, steps: [] }, prediction_gate: w.prediction_gate, ...common }),
        tag('play_notation', { notation: { clef: 'treble', key: 'C', meter: '4/4', tempo: 90, events: [{ notes: ['C1'], duration: 'q' }] }, caption: 'Too low to draw.' }),
      ].join('\n');
    const reply = await tell(base, { text: 'show me' });
    expect(reply.cards).toEqual([]);
    const errors = lastTutorRow().tools.map((t) => [t.name, t.ok, t.error]);
    expect(errors).toEqual([
      ['show_widget', false, '"html_embed" is not in the widget catalog.'],
      ['show_widget', false, expect.stringMatching(/gives away/)],
      ['show_widget', false, expect.any(String)],
      ['play_notation', false, expect.any(String)],
    ]);
    say = null;
    await tell(base, { text: 'ok' });
    expect(lastInput().tool_errors).toHaveLength(4);
  });

  it('draws a notation from the app’s own schema, with its words and the notes to play', async () => {
    const base = await open();
    const reply = await tell(base, { text: 'play me a chord' });
    expect(reply.cards).toEqual([{ kind: 'notation', id: expect.any(String), caption: 'C, E and G one at a time, then together as a C major chord.', view: { tempo: 96, abc: expect.stringContaining('K:C'), description: expect.any(String), events: expect.any(Array) } }]);
    const card = reply.cards[0] as Extract<TutorCardDto, { kind: 'notation' }>;
    expect(card.view.events.map((e) => e.midi)).toEqual([[60], [64], [67], [60, 64, 67]]);
    expect((await threadAt(base)).messages.at(-1)!.cards).toEqual(reply.cards);
  });
});

describe('speak and open_sandbox', () => {
  async function open(): Promise<string> {
    const lessonId = (await course()).lessons[0]!.id;
    await playTo(lessonId, (v) => v.type === 'exercise');
    return `/api/lessons/${lessonId}`;
  }

  it('shows the words to hear and leaves the saying of them to the learner’s own window', async () => {
    const base = await open();
    const reply = await tell(base, { text: 'Can you say it aloud?' });
    expect(reply.cards).toEqual([{ kind: 'speech', id: expect.any(String), text: expect.any(String), language: 'en-US', rate: 0.9 }]);
    // Nothing is said, fetched or sent by the server: the card is all there is, and it comes back with the conversation.
    expect(reply.ask).toBeNull();
    expect((await threadAt(base)).messages.at(-1)!.cards).toEqual(reply.cards);
    expect(lastTutorRow().tools).toMatchObject([{ name: 'speak', ok: true, result: { id: (reply.cards[0] as { id: string }).id } }]);
  });

  it('sets out code to try, runs nothing itself, and sends the model no result', async () => {
    const base = await open();
    const sent = mock.chatMessages.length;
    const reply = await tell(base, { text: 'Give me something to try.' });
    expect(reply.cards).toEqual([{ kind: 'sandbox', id: expect.any(String), language: 'python', code: expect.stringContaining('print(total)'), instructions_md: expect.stringContaining('before') }]);
    // Not a question for the window, and not a tool that returns a result: the turn simply ended.
    expect(reply.ask).toBeNull();
    expect(mock.chatMessages).toHaveLength(sent + 1);
    expect((await threadAt(base)).messages.at(-1)!.cards).toEqual(reply.cards);
  });

  it('refuses a language tag that names no language, a rate out of range, and a language the sandbox does not run', async () => {
    const base = await open();
    say = () =>
      [
        tag('speak', { text: 'Hola', language_code: 'Spanish' }),
        tag('speak', { text: 'Hola', language_code: 'es', rate: 4 }),
        tag('open_sandbox', { language: 'sql', code: 'select 1', instructions_md: 'Run it.' }),
        tag('open_sandbox', { language: 'python', code: 'print(1)' }),
      ].join('\n');
    const reply = await tell(base, { text: 'go on' });
    expect(reply.cards).toEqual([]);
    expect(lastTutorRow().tools.map((t) => [t.name, t.ok])).toEqual([['speak', false], ['speak', false], ['open_sandbox', false], ['open_sandbox', false]]);
    say = null;
    await tell(base, { text: 'ok' });
    expect(lastInput().tool_errors).toHaveLength(4);
  });
});

describe('add_review_item', () => {
  const ADDED_PROMPT = /^From memory: what is the idea behind/;
  async function open(): Promise<{ lessonId: string; base: string; skillId: string }> {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await playTo(lessonId, (v) => v.type === 'exercise');
    return { lessonId, base: `/api/lessons/${lessonId}`, skillId: skill.id };
  }
  const items = () => services.db.select().from(tutorReviewItems).all();
  const addedCards = () => services.db.select().from(reviewCards).all().filter((c) => c.nodeKey.startsWith('added:'));

  it('schedules nothing until the question has passed an independent review', async () => {
    services.close();
    // Looks at the database at the moment the reviewer is asked: the question exists, its card does not.
    const during: { cards: number; status: string | undefined; versions: string[] }[] = [];
    boot({
      fixtures: {
        'content.verify': (input) => {
          if (input?.content_kind === 'review_item') {
            during.push({ cards: addedCards().length, status: items()[0]?.status, versions: services.db.select().from(contentVersions).all().filter((v) => v.kind === 'review_item').map((v) => v.status) });
            // The reviewer is handed the question, its rubric and the idea, and nothing about the learner's answers.
            expect(Object.keys(input).sort()).toEqual(expect.arrayContaining(['content', 'content_kind', 'mode', 'node']));
            expect(input.content.review_items).toMatchObject([{ id: 'added1', source: 'prompt', prompt_md: expect.stringMatching(ADDED_PROMPT) }]);
          }
          return demoVerify(input);
        },
      },
    });
    profileId = await newProfile('Ada');
    const { base, lessonId, skillId } = await open();
    const reply = await tell(base, { text: 'help me remember this' });
    expect(reply.cards).toEqual([{ kind: 'review_item', id: expect.any(String), prompt_md: expect.stringMatching(ADDED_PROMPT), status: 'checking', reason: null }]);
    await services.jobs.idle();
    expect(during).toEqual([{ cards: 0, status: 'checking', versions: ['checked'] }]);

    // It passed: now, and only now, it has a card. The card is its own; the concept's card and state are not touched.
    const [row] = items();
    expect(row).toMatchObject({ profileId, skillId, lessonId, status: 'scheduled', reason: null, cardId: expect.any(String) });
    expect(addedCards()).toMatchObject([{ id: row!.cardId, nodeKey: addedCardKey(row!.id), source: 'prompt', reviewItemId: 'added1', reviewsDone: 0, suspended: false }]);
    expect(addedCards()[0]!.dueAt).toBeLessThanOrEqual(services.now() + 3 * DAY);
    expect(services.db.select().from(contentVersions).all().filter((v) => v.kind === 'review_item').map((v) => v.status)).toEqual(['published']);
    expect((await threadAt(base)).messages.at(-1)!.cards).toMatchObject([{ kind: 'review_item', status: 'scheduled' }]);
    expect((await threadAt(base)).reviewItems).toMatchObject([{ id: row!.id, status: 'scheduled' }]);
    // Asking for the same question again is refused, with nothing new stored.
    await tell(base, { text: 'help me remember this' });
    expect(lastTutorRow().tools).toMatchObject([{ name: 'add_review_item', ok: false, error: expect.stringMatching(/already been added/) }]);
    expect(items()).toHaveLength(1);
  });

  it('never schedules a question the reviewer turns down, or one that could not be reviewed', async () => {
    services.close();
    let verdict: 'regenerate' | 'fix' = 'regenerate';
    boot({
      fixtures: {
        'content.verify': (input) =>
          input?.content_kind === 'review_item'
            ? { mode: 'review', verdict, resolutions: [], issues: [{ id: 'i1', target: 'review_item', target_id: 'added1', severity: 'major', type: 'factual_error', explanation: 'The question can be read two ways.', suggested_fix: '' }], patches: [], regenerate_reason: verdict === 'regenerate' ? 'It asks for something the idea does not cover.' : null, checked_summary: 'One question.', warnings: [] }
            : demoVerify(input),
      },
    });
    profileId = await newProfile('Ada');
    const { base } = await open();
    await tell(base, { text: 'help me remember this' });
    await services.jobs.idle();
    expect(items()).toMatchObject([{ status: 'rejected', reason: 'It asks for something the idea does not cover.', cardId: null }]);
    // A reviewer who wants changes has not passed it either: nobody rewrites the learner's question behind their back.
    verdict = 'fix';
    await tell(base, { text: 'i want to remember that' });
    await services.jobs.idle();
    expect(items().map((i) => [i.status, i.reason])).toEqual([['rejected', 'It asks for something the idea does not cover.'], ['rejected', 'The question can be read two ways.']]);
    // And a review that cannot be made is not a pass.
    mock.mode = 'adapter_error';
    await tell(base, { text: 'add this to my reviews' });
    await services.jobs.idle();
    mock.mode = 'valid';
    expect(items().at(-1)).toMatchObject({ status: 'rejected', reason: expect.stringMatching(/could not be checked/), cardId: null });
    expect(addedCards()).toEqual([]);
    expect(services.db.select().from(contentVersions).all().filter((v) => v.kind === 'review_item').map((v) => v.status)).toEqual(['rejected', 'rejected', 'rejected']);
    expect((await threadAt(base)).reviewItems.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected']);
  });

  it('refuses a question code can already see is wrong: not this idea, no core criterion, its own answer in it', async () => {
    const { base } = await open();
    const rubric = [{ id: 'c1', criterion: 'Says that a percentage is a number of parts in every hundred', points: 2, core: true }];
    say = () =>
      [
        'Sure.',
        tag('add_review_item', { node_id: 'some-other-node', prompt_md: 'What is a percentage, in your own words?', rubric }),
        tag('add_review_item', { prompt_md: 'What is a percentage, in your own words?', rubric: rubric.map((r) => ({ ...r, core: false })) }),
        tag('add_review_item', { prompt_md: 'Why is it true that a percentage is a number of parts in every hundred?', rubric }),
      ].join('\n');
    const reply = await tell(base, { text: 'help me remember this' });
    expect(reply.cards).toEqual([]);
    expect(lastTutorRow().tools.map((t) => t.error)).toEqual([expect.stringMatching(/not the idea in front of the learner/), expect.stringMatching(/exactly one criterion must be core/), expect.stringMatching(/gives its own answer away/)]);
    await services.jobs.idle();
    expect(items()).toEqual([]);
    expect(services.db.select().from(contentVersions).all().filter((v) => v.kind === 'review_item')).toEqual([]);
  });

  it('is asked in a later sitting like any review, moves only its own card, and can be taken away', async () => {
    const { base, lessonId, skillId } = await open();
    await tell(base, { text: 'help me remember this' });
    await services.jobs.idle();
    const [added] = items();
    const mine = addedCards()[0]!;
    await playTo(lessonId);
    const nodeBefore = services.db.select().from(nodes).all().find((n) => n.skillId === skillId && n.nodeKey === added!.nodeKey)!;
    const ownCard = () => services.db.select().from(reviewCards).all().find((c) => c.skillId === skillId && c.nodeKey === added!.nodeKey);
    const ownBefore = ownCard();

    advance(4);
    let dto: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'deep', minutes: 60 })).json();
    for (let i = 0; i < 10 && cardOf(dto).id !== mine.id; i++) dto = await actReview((await answerReview(dto)).id, { type: 'continue' });
    expect(item(dto)).toMatchObject({ input: 'text', phase: 'answer', prompt_md: expect.stringMatching(ADDED_PROMPT), nodeTitle: nodeBefore.title });
    // Beside it the tutor is as closed as beside any review question: it is not given the rubric the tutor itself once wrote.
    await tell(`/api/reviews/${dto.id}`, { text: 'what counts as a full answer?' });
    expect(lastSent()).not.toContain('States the idea in their own words');
    expect(lastInput().exercise_state.assistance).toBe('after_grading');

    dto = await answerReview(dto, FULL);
    expect(item(dto).result).toMatchObject({ grade: 'recalled', nextDueAt: expect.any(Number) });
    const after = services.db.select().from(reviewCards).where(eq(reviewCards.id, mine.id)).get()!;
    expect(after.reviewsDone).toBe(1);
    expect(after.dueAt).toBeGreaterThan(mine.dueAt);
    // The concept it is about: same state, same card, no receipt filed under it by this answer.
    expect(services.db.select().from(nodes).where(eq(nodes.id, nodeBefore.id)).get()!.state).toBe(nodeBefore.state);
    expect(ownCard()).toEqual(ownBefore);
    expect(services.db.select().from(receipts).all().filter((r) => r.nodeKey === addedCardKey(added!.id)).map((r) => r.kind)).toEqual(['review']);
    // Nor is it evidence about the plan: the replanner is told about concepts only.
    expect(recentPerformance(services.db, skillId, services.now()).map((p) => p.node_id).filter((k) => k.startsWith('added:'))).toEqual([]);
    expect(recentPerformance(services.db, skillId, services.now()).length).toBeGreaterThan(0);

    // Taking it away removes its card. It had been answered, so the question is kept for that answer's sake, out of sight.
    expect((await call(`/api/tutor/review-items/${added!.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(addedCards()).toEqual([]);
    expect(items()).toMatchObject([{ id: added!.id, status: 'removed', cardId: null }]);
    expect((await threadAt(base)).reviewItems).toEqual([]);
    expect((await call(`/api/tutor/review-items/${added!.id}`, { method: 'DELETE' })).status).toBe(404);
    expect(services.db.select().from(attempts).all().filter((a) => a.nodeKey === addedCardKey(added!.id))).toHaveLength(1);
  });

  it('can be reported like any review card: it is set aside, and no lesson is rewritten on its account', async () => {
    const { base, lessonId } = await open();
    await tell(base, { text: 'help me remember this' });
    await services.jobs.idle();
    const mine = addedCards()[0]!;
    await playTo(lessonId);
    advance(4);
    let dto: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'deep', minutes: 60 })).json();
    for (let i = 0; i < 10 && cardOf(dto).id !== mine.id; i++) dto = await actReview((await answerReview(dto)).id, { type: 'continue' });
    const res = await post(`/api/reviews/${dto.id}/report`, { reason: 'unclear', note: '', includeAnswer: false });
    expect(res.status).toBe(201);
    await services.jobs.idle();
    expect(addedCards()).toMatchObject([{ id: mine.id, suspended: true }]);
    expect(services.db.select().from(generationJobs).all().filter((j) => j.kind === 'lesson.rewrite')).toEqual([]);
    // Set aside, it is not asked again; the learner can still take it away for good.
    expect((await call(`/api/tutor/review-items/${items()[0]!.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(addedCards()).toEqual([]);
  });

  it('is deleted outright when it was never answered, and belongs to one profile', async () => {
    const { base } = await open();
    await tell(base, { text: 'help me remember this' });
    await services.jobs.idle();
    const [added] = items();
    const other = await newProfile('Grace');
    // Another profile does not see it in its own tutor panel, cannot remove it, and never has its card planned.
    expect((await call(`/api/tutor/review-items/${added!.id}`, { method: 'DELETE', profile: other })).status).toBe(404);
    const theirs = await (await post('/api/skills', skillBody, other)).json();
    await services.jobs.idle();
    await post(`/api/skills/${theirs.id}/confirm`, {}, other);
    await services.jobs.idle();
    await post(`/api/skills/${theirs.id}/outline/approve`, {}, other);
    await services.jobs.idle();
    const theirLesson = (await (await call(`/api/skills/${theirs.id}`, { profile: other })).json()).lessons[0].id;
    await post(`/api/lessons/${theirLesson}/start`, {}, other);
    expect(await threadAt(`/api/lessons/${theirLesson}`, other)).toMatchObject({ reviewItems: [], notes: [] });
    advance(4);
    expect((await post('/api/reviews/start', { mode: 'deep', minutes: 60 }, other)).status).toBe(409);
    expect(items()).toHaveLength(1);

    expect((await call(`/api/tutor/review-items/${added!.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(items()).toEqual([]);
    expect(addedCards()).toEqual([]);
    expect(services.db.select().from(contentVersions).all().filter((v) => v.kind === 'review_item')).toEqual([]);
    expect((await threadAt(base)).messages.at(-1)!.cards).toMatchObject([{ kind: 'review_item', status: 'removed' }]);
  });
});

describe('tutor notes', () => {
  async function open(): Promise<{ lessonId: string; base: string; skillId: string }> {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await playTo(lessonId, (v) => v.type === 'exercise');
    return { lessonId, base: `/api/lessons/${lessonId}`, skillId: skill.id };
  }
  const notes = () => services.db.select().from(tutorNotes).all();

  it('keeps a note the learner can read, gives it back to the tutor on later turns, and deletes it on request', async () => {
    const { base, skillId } = await open();
    const reply = await tell(base, { text: 'Please note that I like an example before the rule.' });
    expect(reply.events.filter((e) => e.type === 'tool')).toEqual([{ type: 'tool', name: 'save_note', note: expect.stringMatching(/^Noted for next time: “The learner said: Please note that I like an example/) }]);
    expect(notes()).toMatchObject([{ profileId, skillId, text: 'The learner said: Please note that I like an example before the rule.' }]);
    const window = await threadAt(base);
    expect(window.notes).toEqual([{ id: notes()[0]!.id, text: notes()[0]!.text, skillTitle: expect.any(String), createdAt: expect.any(Number) }]);
    // The note written on this turn was not in this turn's input; it is in the next one's.
    expect(lastInput().notes).toEqual([]);
    await tell(base, { text: 'how do I start?' });
    expect(lastInput().notes).toEqual([notes()[0]!.text]);

    expect((await call(`/api/tutor/notes/${window.notes[0]!.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(notes()).toEqual([]);
    expect((await threadAt(base)).notes).toEqual([]);
    await tell(base, { text: 'and then?' });
    expect(lastInput().notes).toEqual([]);
    expect((await call(`/api/tutor/notes/${window.notes[0]!.id}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('keeps at most 50 for a profile: the oldest make room', async () => {
    const { base, skillId } = await open();
    const t0 = services.now() - 100_000;
    for (let i = 0; i < 50; i++) services.db.insert(tutorNotes).values({ id: `note${String(i).padStart(2, '0')}`, createdAt: t0 + i, updatedAt: t0 + i, profileId, skillId, text: `Note number ${i}` }).run();
    await tell(base, { text: 'Keep in mind that I only have ten minutes a day.' });
    expect(notes()).toHaveLength(50);
    expect(notes().map((n) => n.id)).not.toContain('note00');
    expect(notes().map((n) => n.id)).toContain('note01');
    expect((await threadAt(base)).notes[0]!.text).toMatch(/ten minutes a day/);
    // Twenty go into a turn, newest first.
    await tell(base, { text: 'ok' });
    expect(lastInput().notes).toHaveLength(20);
    expect(lastInput().notes[0]).toMatch(/ten minutes a day/);
  });

  it('is private to its profile: another profile neither sees a note nor can delete it', async () => {
    const { base } = await open();
    await tell(base, { text: 'Note that I am revising for a test on Friday.' });
    const id = notes()[0]!.id;
    const other = await newProfile('Grace');
    expect((await call(`/api/tutor/notes/${id}`, { method: 'DELETE', profile: other })).status).toBe(404);
    expect((await call(`${base}/tutor`, { profile: other })).status).toBe(404);
    expect(notes()).toHaveLength(1);
    // Their own tutor is told nothing of it.
    const theirs = await (await post('/api/skills', skillBody, other)).json();
    for (const step of ['confirm', 'outline/approve']) {
      await services.jobs.idle();
      await post(`/api/skills/${theirs.id}/${step}`, {}, other);
    }
    await services.jobs.idle();
    const theirLesson = (await (await call(`/api/skills/${theirs.id}`, { profile: other })).json()).lessons[0].id;
    await post(`/api/lessons/${theirLesson}/start`, {}, other);
    expect((await tell(`/api/lessons/${theirLesson}`, { text: 'hello' }, other)).status).toBe(200);
    expect(lastInput().notes).toEqual([]);
    expect(lastSent()).not.toContain('revising for a test');
    expect((await threadAt(`/api/lessons/${theirLesson}`, other)).notes).toEqual([]);
  });

  it('never carries an answer into a step the learner must try first: such a note is left out of the input and its words are hidden', async () => {
    const { lessonId, base, skillId } = await open();
    const dto = await playTo(lessonId, (v) => v.type === 'verify');
    const step = current(dto) as Extract<StepView, { type: 'verify' }>;
    const exercise = bodyOf(lessonId).exercises.find((e) => e.id === step.exercise.id)!;
    const key = exercise.type === 'mcq' ? exercise.options.find((o) => o.id === exercise.answer.option_ids[0])!.text_md : exercise.explanation_md;
    const leaky = `The answer to the check is ${key}`;
    const at = services.now();
    services.db.insert(tutorNotes).values({ id: 'leaky', createdAt: at, updatedAt: at, profileId, skillId, text: leaky }).run();
    services.db.insert(tutorNotes).values({ id: 'plain', createdAt: at - 1000, updatedAt: at - 1000, profileId, skillId, text: 'Likes short answers.' }).run();
    const window = await threadAt(base);
    expect(window.assistance).toBe('after_grading');
    expect(window.notes.map((n) => [n.id, n.text])).toEqual([['leaky', null], ['plain', 'Likes short answers.']]);
    expect(JSON.stringify(window)).not.toContain(leaky);
    await tell(base, { text: 'what is this asking?' });
    expect(lastInput().notes).toEqual(['Likes short answers.']);
    expect(lastSent()).not.toContain(leaky);
    // It can still be deleted while its words are hidden.
    expect((await call('/api/tutor/notes/leaky', { method: 'DELETE' })).status).toBe(200);
  });
});

describe('a step the learner has left, and what was said before a step they must try first', () => {
  const w = WIDGET_FIXTURES.contrast_toggle;
  const widgetTag = () => tag('show_widget', { widget: w.widget, params: w.params, prediction_gate: w.prediction_gate, explain_prompt: w.explain_prompt, retrieval_prompts: ['a?', 'b?'], text_alternative: w.text_alternative });

  it('carries out no tool, and shows no more of the reply, once the learner has moved to another step', async () => {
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
        return ['Here is the whole idea, spelled out.', widgetTag(), tag('save_note', { note: 'Wanted the idea spelled out.' }), tag('play_notation', { notation: { clef: 'treble', key: 'C', meter: null, tempo: 90, events: [{ notes: ['C4'], duration: 'q' }] }, caption: 'One note.' }), tag('run_check', { kind: 'code', language: 'python', code: 'print(1)' }), tag('add_review_item', { prompt_md: 'What is the idea here, in your own words?', rubric: [{ id: 'c1', criterion: 'States it', points: 1, core: true }] }), 'And that is all of it.'].join('\n');
      },
    });
    profileId = await newProfile('Ada');
    const id = (await course()).lessons[0]!.id;
    await playTo(id, (v) => v.type === 'exercise');
    lessonId = id;
    const reply = await tell(`/api/lessons/${id}`, { text: 'explain it all' });
    expect(moved).toBe(true);
    expect(reply.text).toBe('');
    expect(reply.cards).toEqual([]);
    expect(reply.ask).toBeNull();
    const row = lastTutorRow();
    expect(row.text).toBe('');
    expect(row.tools.map((t) => [t.name, t.ok, t.error])).toEqual(['show_widget', 'save_note', 'play_notation', 'run_check', 'add_review_item'].map((name) => [name, false, 'the learner has moved on from that step, so it was not carried out.']));
    expect(services.db.select().from(tutorNotes).all()).toEqual([]);
    expect(services.db.select().from(tutorReviewItems).all()).toEqual([]);
  });

  it('does the same beside a review question the learner has left', async () => {
    const { dto } = await sitting();
    let graded = dto;
    while (item(graded).input !== 'text') graded = await actReview((await answerReview(graded)).id, { type: 'continue' });
    graded = await answerReview(graded, FULL);
    const before = item(graded).id;
    let moved = false;
    say = () => {
      // The learner presses Continue: the next question is on screen, unanswered, while this reply is still coming.
      const row = services.db.select().from(reviewSessions).where(eq(reviewSessions.id, graded.id)).get()!;
      const state = row.state as { index: number };
      if (!moved) services.db.update(reviewSessions).set({ state: { ...row.state, index: state.index + 1 } }).where(eq(reviewSessions.id, row.id)).run();
      moved = true;
      return `The idea, in full: it is the reason behind the rule.\n${widgetTag()}\nAnd so on.`;
    };
    const reply = await tell(`/api/reviews/${graded.id}`, { text: 'explain that one' });
    expect(reply.text).toBe('');
    expect(reply.cards).toEqual([]);
    const now: ReviewPlayDto = await (await call(`/api/reviews/${graded.id}`)).json();
    expect(item(now).id).not.toBe(before);
    expect(item(now).phase).toBe('answer');
    expect((await threadAt(`/api/reviews/${graded.id}`)).messages).toEqual([]);
    expect(lastTutorRow().tools).toMatchObject([{ name: 'show_widget', ok: false, error: expect.stringMatching(/moved on from that step/) }]);
  });

  it('hides an earlier reply, note, widget and rejection reason that would give away a step the learner must try first, and brings them back after', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const base = `/api/lessons/${lessonId}`;
    await playTo(lessonId, (v) => v.type === 'exercise');
    // On an open step: a widget is drawn and used, and a plain reply is given.
    const card = (await tell(base, { text: 'show me a widget for this' })).cards[0] as Extract<TutorCardDto, { kind: 'widget' }>;
    expect((await post(`/api/tutor/widgets/${card.id}`, { prediction: 'a guess' })).status).toBe(200);
    await tell(base, { text: 'how do I start?' });

    const dto = await playTo(lessonId, (v) => v.type === 'verify');
    const step = current(dto) as Extract<StepView, { type: 'verify' }>;
    const exercise = bodyOf(lessonId).exercises.find((e) => e.id === step.exercise.id)!;
    const key = exercise.type === 'mcq' ? exercise.options.find((o) => o.id === exercise.answer.option_ids[0])!.text_md : exercise.explanation_md;
    const leaky = `The answer to the check is ${key}`;
    // As if the tutor had said, noted and been told this on the earlier, open step.
    const thread = services.db.select().from(tutorThreads).all()[0]!;
    const at = services.now();
    services.db.insert(tutorMessages).values({ id: 'zleak', createdAt: at, updatedAt: at, threadId: thread.id, skillId: skill.id, role: 'tutor', text: leaky, button: null, stepId: 'an-earlier-step', assistance: 'open', tools: [], notes: [leaky, 'A break of about 5 minutes might help.'], leakBlocked: 0, ended: 'done' }).run();
    services.db.insert(tutorReviewItems).values({ id: 'turned-down', createdAt: at, updatedAt: at, profileId, skillId: skill.id, nodeKey: 'n1', lessonId, promptMd: 'What is the idea here, in your own words?', rubric: [], status: 'rejected', reason: leaky, cardId: null }).run();

    const hidden = await threadAt(base);
    expect(hidden.assistance).toBe('after_grading');
    expect(JSON.stringify(hidden)).not.toContain(leaky);
    expect(hidden.messages.at(-1)).toMatchObject({ id: 'zleak', text: expect.stringMatching(/^Hidden for now/), notes: ['A break of about 5 minutes might help.'], cards: [] });
    // A reply that gives nothing away stays; the widget drawn earlier is out of sight and cannot be used.
    expect(hidden.messages.some((m) => m.text.includes('tell me what you have tried so far'))).toBe(true);
    expect(hidden.messages.flatMap((m) => m.cards)).toEqual([]);
    expect(JSON.stringify(hidden)).not.toContain(w.params.rows[0]!.b_md);
    expect(await (await post(`/api/tutor/widgets/${card.id}`, { input: { kind: 'guess', text: 'x' } })).json()).toEqual({ error: 'This opens again once you have answered the question on screen.' });
    expect(hidden.reviewItems).toMatchObject([{ id: 'turned-down', status: 'rejected', reason: null, prompt_md: 'What is the idea here, in your own words?' }]);

    // Answered and graded: all of it is back.
    await playTo(lessonId, (v) => v.type === 'verify' && v.result !== null);
    const back = await threadAt(base);
    expect(back.assistance).toBe('open');
    expect(back.messages.at(-1)).toMatchObject({ id: 'zleak', text: leaky, notes: [leaky, 'A break of about 5 minutes might help.'] });
    expect(back.messages.flatMap((m) => m.cards)).toMatchObject([{ kind: 'widget', id: card.id, prediction: 'a guess', view: { widget: 'contrast_toggle' } }]);
    expect(back.reviewItems).toMatchObject([{ id: 'turned-down', reason: leaky }]);
  });

  it('counts a note the app put under the reply as something the learner has read: a verdict there refuses the pick', async () => {
    const lessonId = (await course()).lessons[0]!.id;
    const base = `/api/lessons/${lessonId}`;
    await playTo(lessonId, (v) => v.type === 'exercise');
    say = () => `${tag('save_note', { note: 'Your answer is correct.' })}\n${tag('confidence_pick', {})}\n`;
    const reply = await tell(base, { text: 'My answer is 30.' });
    expect(reply.events.filter((e) => e.type === 'tool')).toEqual([{ type: 'tool', name: 'save_note', note: 'Noted for next time: “Your answer is correct.”' }]);
    expect(reply.ask).toBeNull();
    expect(lastTutorRow().tools.map((t) => [t.name, t.ok])).toEqual([['save_note', true], ['confidence_pick', false]]);
    // And on a later turn: the note is stored with that reply, and still counts.
    say = () => `One question first.\n${tag('confidence_pick', {})}\n`;
    expect((await tell(base, { text: 'so?' })).ask).toBeNull();
    expect(lastTutorRow().tools).toMatchObject([{ ok: false, error: expect.stringMatching(/already signaled/) }]);
  });
});

describe('a reply under way when the learner moves on', () => {
  it('stops being shown at once, not a moment later', async () => {
    const lessonId = (await course()).lessons[0]!.id;
    await playTo(lessonId, (v) => v.type === 'exercise');
    const whole = Array.from({ length: 40 }, (_, i) => `Part ${i + 1} of the whole idea.`).join(' ');
    say = () => whole;
    // The reply arrives a few characters at a time, over a second or more, and is read here as it comes.
    mock.delayMs = 10;
    const res = (await post(`/api/lessons/${lessonId}/tutor`, { text: 'explain it all' })) as unknown as Response;
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let raw = '';
    const more = async (): Promise<boolean> => {
      const { value, done } = await reader.read();
      if (value) raw += decoder.decode(value, { stream: true });
      return !done;
    };
    const events = (): TutorEvent[] => raw.slice(0, raw.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((line) => JSON.parse(line) as TutorEvent);
    const shown = (): string => events().filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('');
    while (shown().length < 30 && (await more()));
    // The learner presses Continue part-way through.
    const row = services.db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lessonId)).get()!;
    services.db.update(lessonProgress).set({ stepIndex: row.stepIndex + 1 }).where(eq(lessonProgress.id, row.id)).run();
    const atMove = shown().length;
    while (await more());
    mock.delayMs = 0;
    expect(atMove).toBeGreaterThanOrEqual(30);
    expect(events().at(-1)).toEqual({ type: 'done' });
    // Nothing more is shown after the move, bar a piece that was already on its way.
    expect(shown().length - atMove).toBeLessThanOrEqual(14);
    expect(whole.startsWith(shown())).toBe(true);
    expect(lastTutorRow().text).toBe(shown());
  });

  it('counts what a snippet printed as something the learner has read: a verdict there refuses the pick', async () => {
    const lessonId = (await course()).lessons[0]!.id;
    const base = `/api/lessons/${lessonId}`;
    await playTo(lessonId, (v) => v.type === 'exercise');
    say = (message) => (message.startsWith('<tool_result') ? `One question first.\n${tag('confidence_pick', {})}\n` : `${tag('run_check', { kind: 'code', language: 'python', code: 'print("Your answer is correct")' })}\n`);
    const asked = await tell(base, { text: 'My answer is 30. Check it with code.' });
    expect(asked.ask).toMatchObject({ kind: 'code' });
    const ran = await tell(base, { answer: { id: asked.ask!.id, run: { status: 'ok', stdout: 'Your answer is correct\n', stderr: '' } } });
    expect(ran.events[0]).toEqual({ type: 'tool', name: 'run_check', note: 'Ran the python snippet: it printed Your answer is correct' });
    expect(ran.ask).toBeNull();
    expect(lastTutorRow().tools).toMatchObject([{ name: 'confidence_pick', ok: false, error: expect.stringMatching(/already signaled how the answer did/) }]);
  });
});
