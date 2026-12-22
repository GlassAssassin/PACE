import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths, type LessonOutput, type LessonPlayDto, type ReviewAction, type ReviewPlayDto, type ReviewStartInput, type SkillDetailDto, type SkillInput, type TodayDto } from '@pace/core';
import { attempts, contentVersions, engineConfig, eq, lessons, nodes, receipts, reviewCards, reviewLogs, reviewSessions } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const DAY = 86_400_000;
const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
const FULL = 'The idea holds because of the reason behind it.';
const START: ReviewStartInput = { mode: 'standard', minutes: 20 };
let services: Services;
let app: Hono;
let mock: MockAdapter;
let profileId: string;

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
async function course(): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', skillBody)).json();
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
/** Finish through the lesson routes so cards come from real encode receipts. */
async function play(lessonId: string): Promise<void> {
  const started = await post(`/api/lessons/${lessonId}/start`);
  expect(started.status).toBe(200);
  let dto: LessonPlayDto = await started.json();
  const body = bodyOf(lessonId);
  for (let i = 0; i < 300 && !dto.view!.completed; i++) {
    const step = dto.view!.steps.at(-1)!;
    const res = await post(`/api/lessons/${lessonId}/act`, { action: botAction(step, body) });
    expect(res.status, step.type).toBe(200);
    dto = await res.json();
  }
  expect(dto).toMatchObject({ status: 'done', view: { completed: true } });
  await services.jobs.idle();
}
const advance = (days: number): void => { services.clock.offsetMs += days * DAY; };
const moveTo = (at: number): void => advance((at - services.now()) / DAY);
const cards = () => services.db.select().from(reviewCards).all();
const cardById = (id: string): CardRow => services.db.select().from(reviewCards).where(eq(reviewCards.id, id)).get()!;
const item = (dto: ReviewPlayDto) => dto.view.current!;
const cardOf = (dto: ReviewPlayDto): CardRow => cardById(item(dto).id.slice(0, item(dto).id.lastIndexOf('.')));
const today = async (query = ''): Promise<TodayDto> => {
  const res = await call(`/api/today${query}`);
  expect(res.status).toBe(200);
  return res.json();
};
const act = (id: string, action: ReviewAction, timeMs?: number) => post(`/api/reviews/${id}/act`, { action, timeMs });
async function start(): Promise<ReviewPlayDto> {
  const res = await post('/api/reviews/start', START);
  expect(res.status).toBe(201);
  return res.json();
}
async function answer(dto: ReviewPlayDto, text = FULL, timeMs?: number): Promise<ReviewPlayDto> {
  const attemptNo = item(dto).attemptNo;
  const res = await act(dto.id, { type: 'answer', text }, timeMs);
  expect(res.status).toBe(200);
  dto = await res.json();
  if (attemptNo === 1) {
    expect(item(dto)).toMatchObject({ phase: 'confidence', result: null });
    const graded = await act(dto.id, { type: 'confidence', value: 90 });
    expect(graded.status).toBe(200);
    dto = await graded.json();
  }
  expect(item(dto).phase).toBe('graded');
  return dto;
}
async function next(dto: ReviewPlayDto): Promise<ReviewPlayDto> {
  const res = await act(dto.id, { type: 'continue' });
  expect(res.status).toBe(200);
  return res.json();
}
const percentage = (prompt: string): number => {
  const match = /^What is (\d+)% of (\d+)\?$/.exec(prompt);
  expect(match, prompt).not.toBeNull();
  return Number(match![1]) * Number(match![2]) / 100;
};
/** Review intervening cards without assuming the planner's rank order. */
async function reach(dto: ReviewPlayDto, cardId: string): Promise<ReviewPlayDto> {
  for (let i = 0; i < 40 && !dto.view.completed && cardOf(dto).id !== cardId; i++) {
    dto = await next(await answer(dto, item(dto).input === 'number' ? String(percentage(item(dto).prompt_md)) : FULL));
  }
  expect(dto.view.completed).toBe(false);
  expect(cardOf(dto).id).toBe(cardId);
  return dto;
}
const resolveOf = (card: CardRow) => {
  const body = services.db.select().from(contentVersions).where(eq(contentVersions.id, card.contentVersionId)).get()!.body as LessonOutput;
  const resolve = body.segments.find((s) => s.kind === 'resolve' && s.node_id === card.nodeKey);
  if (!resolve || resolve.kind !== 'resolve') throw new Error(`No explanation for ${card.nodeKey}`);
  return resolve;
};
function expectHidden(dto: ReviewPlayDto): void {
  const resolve = resolveOf(cardOf(dto));
  expect(item(dto)).toMatchObject({ result: null, reteach_md: null, memory_hook_md: null });
  const sent = JSON.stringify(dto);
  expect(sent).not.toContain(resolve.content_md);
  if (resolve.memory_hook_md) expect(sent).not.toContain(resolve.memory_hook_md);
}

beforeEach(async () => {
  mock = new MockAdapter();
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-reviews-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  // Pin the injectable route clock; only its offset changes during a test.
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = await newProfile('Ada');
});

afterEach(() => services.close());

describe('reviews and Today with simulated time', () => {
  it('creates one card per encoded lesson node and offers nothing before it is due', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    const written = services.db.select().from(receipts).all();
    const stored = cards();
    expect(written.map((r) => [r.nodeKey, r.kind, r.grade]).sort()).toEqual([
      ['n1', 'encode', 'recalled'], ['n2', 'encode', 'recalled'],
    ]);
    expect(stored.map((c) => c.nodeKey).sort()).toEqual(skill.lessons[0]!.nodeKeys.slice().sort());
    expect(stored).toHaveLength(2);
    for (const card of stored) {
      const receipt = written.find((r) => r.nodeKey === card.nodeKey)!;
      expect(card).toMatchObject({ profileId, skillId: skill.id, reviewsDone: 0, suspended: false });
      expect(card.dueAt).toBeGreaterThan(receipt.createdAt);
      expect(card.dueAt).toBeLessThanOrEqual(receipt.createdAt + 3 * DAY);
    }
    expect((await today()).reviews).toMatchObject({ count: 0, hasCards: true, nextDueAt: Math.min(...stored.map((c) => c.dueAt)), session: null });
    expect((await post('/api/reviews/start', START)).status).toBe(409);
    expect(services.db.select().from(reviewSessions).all()).toHaveLength(0);
  });

  it('offers exactly the due cards just after, but not just before, the first due date', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    const earliest = Math.min(...cards().map((c) => c.dueAt));
    moveTo(earliest - 1);
    expect((await today()).reviews).toMatchObject({ count: 0, nextDueAt: earliest });
    expect((await post('/api/reviews/start', START)).status).toBe(409);
    moveTo(earliest + 1);
    const due = cards().filter((c) => c.dueAt <= services.now());
    expect((await today()).reviews).toMatchObject({ count: due.length, nextDueAt: null });
    const dto = await start();
    expect(dto).toMatchObject({ ended: false, view: { total: due.length, current: { phase: 'answer', result: null } } });
    const row = services.db.select().from(reviewSessions).where(eq(reviewSessions.id, dto.id)).get()!;
    expect(row.cardIds.slice().sort()).toEqual(due.map((c) => c.id).sort());
    expect(await (await call(`/api/reviews/${dto.id}`)).json()).toEqual(dto);
  });

  it('keeps explanations and the fact memory hook out of every ungraded response', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    advance(3);
    let dto = await start();
    const seen: string[] = [];
    while (!dto.view.completed) {
      seen.push(cardOf(dto).nodeKey);
      expectHidden(dto);
      expectHidden(await (await call(`/api/reviews/${dto.id}`)).json());
      const res = await act(dto.id, { type: 'answer', text: FULL });
      expect(res.status).toBe(200);
      dto = await res.json();
      expect(item(dto).phase).toBe('confidence');
      expectHidden(dto);
      expectHidden(await (await call(`/api/reviews/${dto.id}`)).json());
      const graded = await act(dto.id, { type: 'confidence', value: 70 });
      expect(graded.status).toBe(200);
      dto = await graded.json();
      expect(item(dto).phase).toBe('graded');
      dto = await next(dto);
    }
    expect(seen.sort()).toEqual(['n1', 'n2']);
    expect(resolveOf(cards().find((c) => c.nodeKey === 'n2')!).memory_hook_md).toEqual(expect.any(String));
  });

  it('writes a rated review receipt and measured log, and moves the card within the second dose cap', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    advance(3);
    let dto = await start();
    const before = cardOf(dto);
    dto = await answer(dto, FULL, 43_210);
    const written = services.db.select().from(receipts).all().filter((r) => r.kind === 'review');
    expect(written).toHaveLength(1);
    const receipt = written[0]!;
    expect(receipt).toMatchObject({ nodeKey: before.nodeKey, kind: 'review', grade: 'recalled', rating: 'easy', confidence: 90, attemptNo: 1, createdAt: services.now() });
    expect(services.db.select().from(attempts).where(eq(attempts.id, receipt.attemptId)).get()).toMatchObject({ context: 'review', lessonId: null, timeMs: 43_210, response: { text: FULL }, confidence: 90 });
    const after = cardById(before.id);
    expect(after.reviewsDone).toBe(1);
    expect(after.dueAt).toBeGreaterThan(before.dueAt);
    expect(after.dueAt).toBeGreaterThan(receipt.createdAt);
    expect(after.dueAt).toBeLessThanOrEqual(receipt.createdAt + 9 * DAY);
    expect(services.db.select().from(reviewLogs).where(eq(reviewLogs.cardId, before.id)).all()).toMatchObject([
      { receiptId: receipt.id, measuredMs: 43_210, reviewedAt: receipt.createdAt, rating: receipt.rating },
    ]);
    expect(services.db.select().from(reviewLogs).all()).toHaveLength(1);
    expect(item(dto).result).toMatchObject({ grade: 'recalled', nextDueAt: after.dueAt });
    expect((await (await call(`/api/reviews/${dto.id}`)).json()).view.current.result.nextDueAt).toBe(after.dueAt);
  });

  it('grants mastery from a delayed recalled receipt and decays it after a later missed review', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    const states = () => services.db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all();
    expect(states().filter((n) => ['n1', 'n2'].includes(n.nodeKey)).map((n) => n.state)).toEqual(['learning', 'learning']);
    const untouched = states().filter((n) => ['n3', 'n4'].includes(n.nodeKey));
    expect(untouched).toHaveLength(2);
    expect(untouched.every((n) => !['learning', 'mastered'].includes(n.state))).toBe(true);
    expect(services.db.select().from(receipts).all().every((r) => !['n3', 'n4'].includes(r.nodeKey))).toBe(true);
    advance(3);
    const dto = await start();
    const card = cardOf(dto);
    // Becoming due or starting a session cannot grant mastery.
    expect(states().find((n) => n.nodeKey === card.nodeKey)!.state).toBe('learning');
    await answer(dto);
    expect(states().find((n) => n.nodeKey === card.nodeKey)!.state).toBe('mastered');
    await post(`/api/reviews/${dto.id}/end`);
    moveTo(cardById(card.id).dueAt + 1);
    const later = await reach(await start(), card.id);
    expect(states().find((n) => n.nodeKey === card.nodeKey)!.state).toBe('mastered');
    await answer(later, '');
    expect(states().find((n) => n.nodeKey === card.nodeKey)!.state).toBe('decaying');
    expect(services.db.select().from(receipts).all().filter((r) => r.nodeKey === card.nodeKey).map((r) => [r.kind, r.grade])).toEqual([
      ['encode', 'recalled'], ['review', 'recalled'], ['review', 'lapsed'],
    ]);
    expect(states().filter((n) => ['n3', 'n4'].includes(n.nodeKey))).toEqual(untouched);
  });

  it('re-asks a missed recall card after another item without rescheduling its relearn receipt', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    advance(3);
    let dto = await start();
    const card = cardOf(dto);
    const total = dto.view.total;
    dto = await answer(dto, '');
    expect(item(dto)).toMatchObject({ phase: 'graded', reteach_md: resolveOf(card).content_md, result: { grade: 'lapsed', askAgain: true } });
    expect(dto.view.total).toBe(total + 1);
    const missed = cardById(card.id);
    expect(missed.reviewsDone).toBe(1);
    dto = await next(dto);
    expect(cardOf(dto).id).not.toBe(card.id);
    dto = await next(await answer(dto));
    expect(cardOf(dto).id).toBe(card.id);
    expect(item(dto)).toMatchObject({ attemptNo: 2, phase: 'answer', result: null });
    const res = await act(dto.id, { type: 'answer', text: FULL });
    expect(res.status).toBe(200);
    dto = await res.json();
    expect(item(dto)).toMatchObject({ phase: 'graded', attemptNo: 2, result: { grade: 'recalled', askAgain: false, nextDueAt: null } });
    const written = services.db.select().from(receipts).all().filter((r) => r.nodeKey === card.nodeKey);
    expect(written.map((r) => [r.kind, r.grade, r.rating, r.attemptNo])).toEqual([
      ['encode', 'recalled', 'easy', 1], ['review', 'lapsed', 'again', 1], ['relearn', 'recalled', null, 2],
    ]);
    expect(cardById(card.id)).toEqual(missed);
    expect(services.db.select().from(reviewLogs).where(eq(reviewLogs.cardId, card.id)).all()).toHaveLength(1);
    dto = await next(dto);
    expect(dto).toMatchObject({ ended: true, view: { completed: true, summary: { reviewed: 2, recalled: 1, missed: 1 } } });
  });

  it.each([true, false])('grades a generated percentage problem in code (correct: %s)', async (correct) => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    await play(skill.lessons[1]!.id);
    const card = cards().find((c) => c.nodeKey === 'n3')!;
    expect(card.source).toBe('variant_template');
    advance(3);
    let dto = await reach(await start(), card.id);
    expect(item(dto)).toMatchObject({ input: 'number', phase: 'answer', result: null });
    const key = percentage(item(dto).prompt_md);
    const total = dto.view.total;
    const calls = mock.requests.filter((r) => r.taskId === 'answer.grade').length;
    dto = await answer(dto, String(correct ? key : key + 1));
    expect(item(dto).result).toMatchObject({ grade: correct ? 'recalled' : 'lapsed', answer_md: String(key), askAgain: false });
    expect(dto.view.total).toBe(total);
    expect(mock.requests.filter((r) => r.taskId === 'answer.grade')).toHaveLength(calls);
    const written = services.db.select().from(receipts).all().filter((r) => r.nodeKey === 'n3' && r.kind === 'review');
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ graderIdentity: 'code', grade: correct ? 'recalled' : 'lapsed', rating: correct ? 'easy' : 'again' });
    expect(services.db.select().from(attempts).where(eq(attempts.id, written[0]!.attemptId)).get()).toMatchObject({ context: 'review', response: { type: 'worked_problem', final: String(correct ? key : key + 1) }, result: { numeric: { correct, key } } });
  });

  it('resumes the same open session and refuses actions after explicitly ending it', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    advance(3);
    const dto = await start();
    const again = await post('/api/reviews/start', START);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(dto);
    expect(services.db.select().from(reviewSessions).all()).toHaveLength(1);
    expect((await today()).reviews.session).toEqual({ id: dto.id, position: 0, total: 2 });
    const ended = await post(`/api/reviews/${dto.id}/end`);
    expect(ended.status).toBe(200);
    expect(await ended.json()).toMatchObject({ id: dto.id, ended: true });
    expect(services.db.select().from(reviewSessions).where(eq(reviewSessions.id, dto.id)).get()!.endedAt).toBe(services.now());
    expect((await act(dto.id, { type: 'answer', text: FULL })).status).toBe(409);
    expect(services.db.select().from(receipts).all().filter((r) => r.kind === 'review')).toHaveLength(0);
  });

  it('expires an overnight session on act, leaving unanswered cards due for a new session', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    advance(3);
    const dto = await start();
    const before = cards();
    advance(1);
    expect((await act(dto.id, { type: 'answer', text: FULL })).status).toBe(409);
    expect(services.db.select().from(reviewSessions).where(eq(reviewSessions.id, dto.id)).get()!.endedAt).toBe(services.now());
    expect((await (await call(`/api/reviews/${dto.id}`)).json()).ended).toBe(true);
    expect(cards()).toEqual(before);
    expect(cards().every((c) => c.dueAt <= services.now())).toBe(true);
    expect(services.db.select().from(attempts).all().filter((a) => a.context === 'review')).toHaveLength(0);
    expect(services.db.select().from(reviewLogs).all()).toHaveLength(0);
    const fresh = await start();
    expect(fresh.id).not.toBe(dto.id);
    expect(fresh.view.total).toBe(before.length);
    expect((await today()).reviews).toMatchObject({ count: before.length, session: { id: fresh.id } });
  });

  it('keeps its place and a queued second try when the learner leaves and comes back the same day', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    advance(3);
    let dto = await start();
    const missed = cardOf(dto);
    dto = await next(await answer(dto, ''));
    const waiting = item(dto).id;
    expect(dto.view).toMatchObject({ position: 1, total: 3 });
    // Leaving is just not acting. Coming back through Today or through Start gives the same sitting.
    expect((await today()).reviews.session).toEqual({ id: dto.id, position: 1, total: 3 });
    const again = await post('/api/reviews/start', START);
    expect(again.status).toBe(200);
    const resumed: ReviewPlayDto = await again.json();
    expect(resumed.id).toBe(dto.id);
    expect(item(resumed)).toMatchObject({ id: waiting, phase: 'answer', attemptNo: 1 });
    const row = services.db.select().from(reviewSessions).where(eq(reviewSessions.id, dto.id)).get()!;
    expect((row.state as { entries: { id: string }[] }).entries.map((e) => e.id)).toEqual([`${missed.id}.1`, waiting, `${missed.id}.2`]);
    // The second try is still there after the item in between.
    dto = await next(await answer(resumed));
    expect(item(dto)).toMatchObject({ id: `${missed.id}.2`, attemptNo: 2, phase: 'answer' });
  });

  it('closes a sitting left open overnight as soon as it is fetched', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    advance(3);
    const dto = await start();
    expect((await (await call(`/api/reviews/${dto.id}`)).json()).ended).toBe(false);
    advance(1);
    // No answerable item is shown for yesterday's sitting, and the closure is stored.
    const reopened: ReviewPlayDto = await (await call(`/api/reviews/${dto.id}`)).json();
    expect(reopened).toMatchObject({ ended: true, view: { completed: true, current: null } });
    expect(services.db.select().from(reviewSessions).where(eq(reviewSessions.id, dto.id)).get()!.endedAt).toBe(services.now());
    expect((await today()).reviews).toMatchObject({ count: 2, session: null });
  });

  it('plans ready and started lessons in Standard, reviews only in Quick, and caps a short sitting', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    const second = skill.lessons[1]!.id;
    expect(await today('?mode=quick')).toMatchObject({ mode: 'quick', inProgress: [], next: [] });
    const ready = await today('?mode=standard');
    expect(ready.inProgress).toEqual([]);
    expect(ready.next).toMatchObject([{ lessonId: second, skillId: skill.id, started: false }]);
    expect((await post(`/api/lessons/${second}/start`)).status).toBe(200);
    const started = await today('?mode=standard');
    expect(started.inProgress).toMatchObject([{ lessonId: second, started: true }]);
    expect(started.next).toEqual([]);
    expect(await today('?mode=quick')).toMatchObject({ inProgress: [], next: [] });
    await play(second);
    advance(3);
    expect(cards().filter((c) => c.dueAt <= services.now())).toHaveLength(4);
    expect(await today('?mode=quick&minutes=2')).toMatchObject({ mode: 'quick', minutes: 2, reviews: { count: 2, more: true }, inProgress: [], next: [] });
  });

  it('welcomes a learner back after eight days away and clears the message after a recent answer', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    advance(3);
    expect(await today()).toMatchObject({ reviews: { count: 2 }, welcomeBack: null });
    advance(5);
    expect((await today()).welcomeBack).toMatchObject({ skills: [{ id: skill.id, title: skill.title }] });
    await answer(await start());
    expect(await today()).toMatchObject({ reviews: { count: 1 }, welcomeBack: null });
    expect(Math.max(...services.db.select().from(attempts).all().map((a) => a.submittedAt))).toBe(services.now());
  });

  it('hides another profile\'s review session and cards', async () => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    advance(3);
    const dto = await start();
    const other = await newProfile('Grace');
    expect((await call(`/api/reviews/${dto.id}`, { profile: other })).status).toBe(404);
    expect((await call(`/api/reviews/${dto.id}/act`, { method: 'POST', profile: other, body: JSON.stringify({ action: { type: 'answer', text: FULL } }) })).status).toBe(404);
    const res = await call('/api/today', { profile: other });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reviews: { count: 0, hasCards: false, nextDueAt: null, session: null }, welcomeBack: null, inProgress: [], next: [] });
    expect(services.db.select().from(reviewSessions).all()).toMatchObject([{ id: dto.id, profileId }]);
    expect(cards().every((c) => c.profileId === profileId)).toBe(true);
    expect(services.db.select().from(attempts).all().filter((a) => a.context === 'review')).toHaveLength(0);
  });

  it.each(['adapter_error', 'rate_limited'] as const)('saves an answer when grading is %s and regrades it exactly once after recovery', async (mode) => {
    const skill = await course();
    await play(skill.lessons[0]!.id);
    advance(3);
    let dto = await start();
    const card = cardOf(dto);
    const before = services.db.select().from(receipts).all();
    const submitted = await act(dto.id, { type: 'answer', text: FULL }, 12_345);
    expect(submitted.status).toBe(200);
    dto = await submitted.json();
    expect(item(dto).phase).toBe('confidence');
    expectHidden(dto);
    mock.mode = mode;
    const failed = await act(dto.id, { type: 'confidence', value: 90 });
    expect(failed.status).toBe(200);
    dto = await failed.json();
    expect(item(dto)).toMatchObject({ phase: 'grading', result: null, gradingError: expect.stringContaining(mode === 'rate_limited' ? 'limit was reached' : 'didn\'t finish') });
    expectHidden(dto);
    expectHidden(await (await call(`/api/reviews/${dto.id}`)).json());
    expect(services.db.select().from(receipts).all()).toEqual(before);
    expect(cardById(card.id)).toEqual(card);
    expect(services.db.select().from(reviewLogs).all()).toHaveLength(0);
    const saved = services.db.select().from(attempts).all().filter((a) => a.context === 'review');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ response: { text: FULL }, confidence: 90, timeMs: 12_345 });
    if (mode === 'rate_limited') expect(services.engine.pausedUntil).toEqual(expect.any(Number));
    mock.mode = 'valid';
    const retry = await act(dto.id, { type: 'regrade' });
    expect(retry.status).toBe(200);
    dto = await retry.json();
    expect(item(dto)).toMatchObject({ phase: 'graded', gradingError: null, result: { grade: 'recalled' } });
    const written = services.db.select().from(receipts).all().filter((r) => r.kind === 'review');
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ attemptId: saved[0]!.id, grade: 'recalled' });
    expect(services.db.select().from(attempts).all().filter((a) => a.context === 'review')).toEqual(saved);
    expect(cardById(card.id).reviewsDone).toBe(1);
    expect(services.db.select().from(reviewLogs).all()).toHaveLength(1);
    expect((await act(dto.id, { type: 'regrade' })).status).toBe(409);
    expect(services.db.select().from(receipts).all()).toHaveLength(before.length + 1);
    expect(services.db.select().from(reviewLogs).all()).toHaveLength(1);
  });
});
