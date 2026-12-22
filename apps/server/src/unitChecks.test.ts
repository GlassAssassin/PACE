// The quick check at the start of a unit (spec/09 §9.4, stage B), through the routes, on the mock engine.
// The sample "refresher" course has a second unit that starts afresh: n3 (a method) builds on nothing,
// and n4 (an idea) builds on n3. So that unit's check asks about n4 first (the deepest), then n3.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter, demoVerify } from '@pace/ai';
import {
  applyAction,
  behaviorEvidence,
  cardHistories,
  courseShape,
  usableReviews,
  replanInput,
  resolvePaths,
  type LessonBuildInput,
  type LessonOutput,
  type LessonPlayDto,
  type ProfileExportDto,
  type ReplanDto,
  type ReviewPlayDto,
  type SkillDetailDto,
  type SkillInput,
  type TodayDto,
  type UnitCheckDto,
} from '@pace/core';
import { attempts, contentVersions, engineConfig, eq, experimentObservations, experiments, generationJobs, lessons, nodes, receipts, reviewCards, reviewLogs, sessionReadings, stamp, unitChecks } from '@pace/db';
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
const post = (path: string, body: unknown = {}, profile?: string) => call(path, { method: 'POST', body: JSON.stringify(body), ...(profile ? { profile } : {}) });
const skillBody: SkillInput = { requestText: 'A percentages refresher', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
const newProfile = async (name: string): Promise<string> => {
  const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
  return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
};
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** With 60-minute sessions, lesson 1 holds n1/n2 (unit 1) and lesson 2 holds n3/n4 (unit 2). With 20-minute ones, every concept has a lesson of its own. */
async function course(requestText = skillBody.requestText, dailyMinutes = 60): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', { ...skillBody, requestText, dailyMinutes })).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const db = () => services.db;
const bodyOf = (lessonId: string): LessonOutput => {
  const lesson = db().select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return db().select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
};
const start = (lessonId: string) => post(`/api/lessons/${lessonId}/start`);
async function finish(lessonId: string, wait = true): Promise<void> {
  let dto: LessonPlayDto = await (await start(lessonId)).json();
  const body = bodyOf(lessonId);
  for (let i = 0; i < 300 && !dto.view!.completed; i++) dto = await (await post(`/api/lessons/${lessonId}/act`, { action: botAction(dto.view!.steps.at(-1)!, body) })).json();
  expect(dto.view!.completed).toBe(true);
  if (wait) await services.jobs.idle();
}
/** Every lesson in the order the learner meets it. */
const lessonRows = (skillId: string) => courseShape(db(), skillId).lessons;
/** The concepts of each lesson of the first level, in order. The level after it is mapped ahead and has lessons too. */
const planOf = (skillId: string) => {
  const rows = lessonRows(skillId);
  return rows.filter((l) => l.levelId === rows[0]!.levelId).map((l) => l.nodeKeys);
};
const nodeOf = (key: string) => db().select().from(nodes).where(eq(nodes.nodeKey, key)).get()!;
const cardOf = (key: string) => db().select().from(reviewCards).where(eq(reviewCards.nodeKey, key)).get();
const checks = () => db().select().from(unitChecks).all().sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
const today = async (mode = 'standard', profile?: string): Promise<TodayDto> => (await call(`/api/today?mode=${mode}&minutes=30`, profile ? { profile } : {})).json();
const view = async (id: string): Promise<UnitCheckDto> => (await call(`/api/unit-checks/${id}`)).json();
const leave = (id: string) => post(`/api/unit-checks/${id}/leave`);
type How = 'right' | 'wrong' | 'idk';
/** Answers the question on screen: in words, with one typed word, or with "I don't know". */
async function answer(dto: UnitCheckDto, how: How): Promise<UnitCheckDto> {
  const e = dto.question!.exercise;
  const response = e.type === 'short_answer' ? { type: 'short_answer', text: how === 'right' ? 'ready' : 'nope' } : { type: 'free_recall', text: how === 'right' ? FULL : 'No.' };
  const res = await post(`/api/unit-checks/${dto.id}/answer`, how === 'idk' ? { itemId: e.id, idk: true } : { itemId: e.id, response });
  expect(res.status).toBe(200);
  return res.json();
}
/** A refresher course whose first lesson is under way and whose second unit has a check ready. */
async function withCheck(dailyMinutes = 60): Promise<{ skill: SkillDetailDto; first: string; checkId: string }> {
  const skill = await course(skillBody.requestText, dailyMinutes);
  const rows = lessonRows(skill.id);
  // The lesson just before the second unit: the only one of unit 1 with long sessions, the second with short ones.
  const last = rows.filter((l) => l.unitId === rows[0]!.unitId).at(-1)!;
  for (const l of rows.filter((x) => x.unitId === rows[0]!.unitId && x.id !== last.id)) await finish(l.id);
  await start(last.id);
  await services.jobs.idle();
  const check = checks()[0]!;
  expect(check.status).toBe('ready');
  return { skill, first: last.id, checkId: check.id };
}
/** Takes the whole check: the first question is on n4 (an idea), the second on n3 (a method). */
async function take(checkId: string, n4: How, n3: How): Promise<UnitCheckDto> {
  let dto = await view(checkId);
  dto = await answer(dto, n4);
  return answer(dto, n3);
}
/** One review sitting in which every answer is blank, so every card that is due is missed. */
async function missEveryReview(): Promise<void> {
  let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).json();
  for (let i = 0; i < 40 && sitting.view.current; i++) {
    const phase = sitting.view.current.phase;
    const action = phase === 'answer' ? { type: 'answer', text: '' } : phase === 'confidence' ? { type: 'confidence', value: 25 } : { type: 'continue' };
    sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action })).json();
  }
}

/** One review sitting in which every answer is right: in words, or the number a generated problem asks for. */
async function passEveryReview(): Promise<void> {
  let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 30 })).json();
  for (let i = 0; i < 60 && sitting.view.current; i++) {
    const current = sitting.view.current;
    const sum = /(\d+)% of (\d+)/.exec(current.prompt_md ?? '');
    const action = current.phase === 'answer' ? { type: 'answer', text: sum ? String((Number(sum[1]) * Number(sum[2])) / 100) : FULL } : current.phase === 'confidence' ? { type: 'confidence', value: 90 } : { type: 'continue' };
    sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action })).json();
  }
}

function boot(options?: ConstructorParameters<typeof MockAdapter>[0]): void {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-unitcheck-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(options), token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  db().update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
}

beforeEach(async () => {
  boot();
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('a quick check at the start of a unit', () => {
  it('is written while the lesson before the unit is taken, and holds the unit\'s first lesson until it is answered', async () => {
    const skill = await course();
    const [first, second] = lessonRows(skill.id);
    expect(first!.nodeKeys).toEqual(['n1', 'n2']);
    expect(second!.nodeKeys).toEqual(['n3', 'n4']);
    // The unit a course starts in has no check: its first lesson is written straight away.
    expect(checks()).toEqual([]);
    expect(first!.status).toBe('ready');

    await start(first!.id);
    // The check is made at once, for the unit that comes next; its questions are still to be written.
    expect(checks()).toMatchObject([{ status: 'preparing', targets: ['n4', 'n3'], unitId: second!.unitId, profileId }]);
    await services.jobs.idle();
    expect(checks()[0]).toMatchObject({ status: 'ready', targets: ['n4', 'n3'] });
    // Three calls: the questions, the blind solve, the review. The unit's lesson was not written.
    const job = db().select().from(generationJobs).where(eq(generationJobs.kind, 'placement.pretest')).get()!;
    expect(job).toMatchObject({ status: 'succeeded', usedCalls: 3, reservedCalls: 9 });
    expect(lessonRows(skill.id)[1]).toMatchObject({ status: 'queued', currentVersionId: null });
    expect(db().select().from(generationJobs).where(eq(generationJobs.kind, 'lesson.generate')).all()).toHaveLength(1);
    // Asking for that lesson by hand does not get round the check.
    const forced = await post(`/api/skills/${skill.id}/lessons/${second!.id}/generate`);
    expect(forced.status).toBe(409);
    expect((await forced.json()).error).toMatch(/quick check comes before this unit/);

    const dto = await view(checks()[0]!.id);
    expect(dto).toMatchObject({ status: 'ready', questions: 2, answered: 0, unitTitle: 'First methods', result: null, nextLesson: null });
    expect(dto.question).toMatchObject({ number: 1, exercise: { type: 'free_recall' } });
    // No key, rubric or model answer reaches the page.
    expect(JSON.stringify(dto)).not.toContain('A complete answer states');
    expect(JSON.stringify(dto)).not.toContain('criterion');
    expect(JSON.stringify(dto)).not.toContain('canonical');
    // The course page lists it too.
    expect((await settled(skill.id)).unitChecks).toMatchObject([{ id: dto.id, status: 'ready', unitKey: 'U2', unitTitle: 'First methods', questions: 2, answered: 0, known: [] }]);
  });

  it('has no check for a unit with nothing to ask: every idea there builds on one the learner has just been taught', async () => {
    // The plain sample course: n3 builds on n2 and n4 on n3, and n2 is new to the learner.
    const skill = await course('Percentages and ratios');
    const [first, second] = lessonRows(skill.id);
    await start(first!.id);
    await services.jobs.idle();
    expect(checks()).toEqual([]);
    // The next lesson was written ahead, as it always was.
    expect(lessonRows(skill.id)[1]).toMatchObject({ id: second!.id, status: 'ready' });
    expect((await today()).unitChecks).toEqual([]);
    expect((await settled(skill.id)).unitChecks).toEqual([]);
  });

  it('is on Today in a Standard or Deep session and never in a Quick one, where it waits', async () => {
    const { skill, checkId } = await withCheck();
    const line = { id: checkId, skillId: skill.id, skillTitle: skill.title, unitTitle: 'First methods', status: 'ready', questions: 2, answered: 0 };
    expect((await today('standard')).unitChecks).toMatchObject([line]);
    expect((await today('deep')).unitChecks).toMatchObject([line]);
    expect((await today('quick')).unitChecks).toEqual([]);
    // Nothing was passed over by looking in Quick mode: the check is still there.
    expect(checks()[0]!.status).toBe('ready');
    expect((await today('standard')).unitChecks).toHaveLength(1);
  });

  it('takes a right answer as known and a wrong one as next to teach, and writes the lesson around that', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    const before = lessonRows(skill.id)[1]!;
    let dto = await view(checkId);
    dto = await answer(dto, 'right');
    // Nothing says how the first answer went.
    expect(dto).toMatchObject({ status: 'ready', answered: 1, result: null });
    expect(dto.question).toMatchObject({ number: 2, exercise: { type: 'short_answer' } });
    dto = await answer(dto, 'wrong');
    expect(dto).toMatchObject({ status: 'done', answered: 2, question: null });
    // In words: which concept is gone over briefly and which is taught in full. No mark, no count of right answers.
    expect(dto.result).toMatchObject({ stoppedEarly: false, brief: [{ key: 'n4', title: nodeOf('n4').title, recapIn: null }], full: [{ key: 'n3', title: nodeOf('n3').title }] });
    expect(JSON.stringify(dto.result)).not.toMatch(/score|correct|recalled|lapsed|grade|\d+ of \d+/i);

    // A pretest receipt each, against the concept itself; nothing else came of the answers.
    const written = db().select().from(receipts).all().filter((r) => r.kind === 'pretest');
    expect(written.map((r) => [r.nodeKey, r.grade]).sort()).toEqual([['n3', 'lapsed'], ['n4', 'recalled']]);
    expect(db().select().from(attempts).all().filter((a) => a.context === 'placement').map((a) => a.nodeKey).sort()).toEqual(['n3', 'n4']);
    // The known concept: no lesson, a review card at once from the check's own content, due within 3 days. Not mastered, not even started.
    const card = cardOf('n4')!;
    expect(card).toMatchObject({ source: 'prompt', reviewsDone: 0, suspended: false });
    expect(db().select().from(contentVersions).where(eq(contentVersions.id, card.contentVersionId)).get()).toMatchObject({ kind: 'pretest', status: 'published', ownerId: checkId });
    expect(card.dueAt).toBeGreaterThan(services.now());
    expect(card.dueAt).toBeLessThanOrEqual(services.now() + 3 * DAY);
    expect(dto.result!.brief[0]!.reviewDueAt).toBe(card.dueAt);
    expect(nodeOf('n4').state).toBe('untouched');
    expect(cardOf('n3')).toBeUndefined();

    // The unit's lesson now teaches only what was missed, from the lowest rung, and is written straight away.
    await services.jobs.idle();
    const after = lessonRows(skill.id)[1]!;
    expect(after).toMatchObject({ id: before.id, nodeKeys: ['n3'], status: 'ready', revision: before.revision + 1 });
    expect(after.teachingPlan).toMatchObject([{ node_id: 'n3', ladder_start: 'L1' }]);
    expect(bodyOf(after.id).segments.every((s) => s.node_id === 'n3')).toBe(true);
    expect((await view(checkId)).nextLesson).toMatchObject({ id: after.id, status: 'ready' });
    expect((await today()).unitChecks).toEqual([]);
    expect((await settled(skill.id)).unitChecks).toMatchObject([{ status: 'done', known: [nodeOf('n4').title] }]);
  });

  it('tells the lesson that builds on a known concept to go over it briefly', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    const dto = await take(checkId, 'wrong', 'right');
    const lesson = lessonRows(skill.id)[1]!;
    expect(lesson.nodeKeys).toEqual(['n4']);
    // The method is known: reviewed with a fresh generated problem, which code checks.
    expect(cardOf('n3')).toMatchObject({ source: 'variant_template' });
    expect(dto.result).toMatchObject({ brief: [{ key: 'n3', recapIn: nodeOf('n4').title }], full: [{ key: 'n4' }] });
    await services.jobs.idle();
    // The builder was told, and the lesson opens with a line of reminder, not a lesson on it.
    const sent = services.mock.requests.filter((r) => r.taskId === 'lesson.build').map((r) => JSON.parse(r.inputJson) as LessonBuildInput).at(-1)!;
    expect(sent.lesson.node_ids).toEqual(['n4']);
    expect((sent.nodes[0] as { prerequisites: unknown[] }).prerequisites).toMatchObject([{ id: 'n3', shown_in_check: true, in_this_lesson: false }]);
    const body = bodyOf(lesson.id);
    expect(body.segments.find((s) => s.kind === 'open_gap')).toMatchObject({ content_md: expect.stringContaining(`A short reminder of "${nodeOf('n3').title}"`) });
    expect(body.segments.every((s) => s.node_id === 'n4')).toBe(true);
  });

  it('never treats "I don\'t know" as a guess, and leaves the plan alone when nothing is known', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    const before = lessonRows(skill.id)[1]!;
    const callsBefore = services.mock.requests.length;
    const dto = await take(checkId, 'idk', 'idk');
    // No grader was asked: "I don't know" is decided by code.
    expect(services.mock.requests.slice(callsBefore).filter((r) => r.taskId === 'answer.grade')).toEqual([]);
    expect(checks()[0]!.answers.map((a) => a.outcome)).toEqual(['idk', 'idk']);
    expect(dto.result).toMatchObject({ brief: [], full: [{ key: 'n3' }, { key: 'n4' }] });
    expect(db().select().from(reviewCards).all().filter((c) => c.nodeKey === 'n3' || c.nodeKey === 'n4')).toEqual([]);
    // Same concepts, same order (n3 comes before n4, which builds on it), and the method starts at the lowest rung.
    const after = lessonRows(skill.id)[1]!;
    expect(after).toMatchObject({ id: before.id, nodeKeys: ['n3', 'n4'], revision: before.revision });
    expect(after.teachingPlan.find((p) => p.node_id === 'n3')).toMatchObject({ ladder_start: 'L1' });
  });

  it('can be left half way: what was answered counts, and what was not asked is taught as planned', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    let dto = await answer(await view(checkId), 'right');
    const res = await leave(checkId);
    expect(res.status).toBe(200);
    dto = await res.json();
    expect(dto).toMatchObject({ status: 'done', answered: 1, question: null });
    expect(dto.result).toMatchObject({ stoppedEarly: true, brief: [{ key: 'n4' }], full: [{ key: 'n3' }] });
    expect(cardOf('n4')).toBeDefined();
    // n3 was never asked: it keeps the plan it had.
    const lesson = lessonRows(skill.id)[1]!;
    expect(lesson.nodeKeys).toEqual(['n3']);
    expect(db().select().from(receipts).all().filter((r) => r.kind === 'pretest').map((r) => r.nodeKey)).toEqual(['n4']);
    // Leaving twice, or answering afterwards, is refused.
    expect((await leave(checkId)).status).toBe(409);
    expect((await post(`/api/unit-checks/${checkId}/answer`, { itemId: 'p2e', idk: true })).status).toBe(409);
    await services.jobs.idle();
    expect(lessonRows(skill.id)[1]!.status).toBe('ready');
  });

  it('can be passed over as a whole: the unit is then taught exactly as it was planned', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    const before = lessonRows(skill.id)[1]!;
    const dto: UnitCheckDto = await (await leave(checkId)).json();
    expect(dto).toMatchObject({ status: 'passed_over', result: null, question: null });
    expect(checks()[0]).toMatchObject({ status: 'passed_over', answers: [], result: null });
    await services.jobs.idle();
    expect(lessonRows(skill.id)[1]).toMatchObject({ id: before.id, nodeKeys: ['n3', 'n4'], teachingPlan: before.teachingPlan, revision: before.revision, status: 'ready' });
    expect(db().select().from(receipts).all().filter((r) => r.kind === 'pretest')).toEqual([]);
    expect(db().select().from(reviewCards).all().filter((c) => c.nodeKey === 'n3' || c.nodeKey === 'n4')).toEqual([]);
    expect((await today()).unitChecks).toEqual([]);
    expect((await view(checkId)).nextLesson).toMatchObject({ id: before.id });
  });

  it('refuses an answer for a question that is not on screen, and one of the wrong shape', async () => {
    const { checkId } = await withCheck();
    const dto = await view(checkId);
    expect((await post(`/api/unit-checks/${checkId}/answer`, { itemId: 'p2e', response: { type: 'short_answer', text: 'ready' } })).status).toBe(409);
    expect((await post(`/api/unit-checks/${checkId}/answer`, { itemId: dto.question!.exercise.id, response: { type: 'short_answer', text: 'ready' } })).status).toBe(400);
    expect((await post(`/api/unit-checks/${checkId}/answer`, { itemId: dto.question!.exercise.id })).status).toBe(400);
    expect(checks()[0]).toMatchObject({ answers: [], pending: null });
    expect(db().select().from(attempts).all().filter((a) => a.context === 'placement')).toEqual([]);
  });

  it('keeps an answer that could not be checked, lets it be checked again, and still lets the learner leave', async () => {
    const { checkId, first } = await withCheck();
    await finish(first);
    services.mock.mode = 'adapter_error';
    const dto = await view(checkId);
    const failed: UnitCheckDto = await (await post(`/api/unit-checks/${checkId}/answer`, { itemId: dto.question!.exercise.id, response: { type: 'free_recall', text: FULL } })).json();
    expect(failed).toMatchObject({ status: 'ready', awaitingGrade: true, answered: 0 });
    expect(failed.pendingError).toMatch(/Your answer is saved/);
    services.mock.mode = 'valid';
    const again: UnitCheckDto = await (await post(`/api/unit-checks/${checkId}/regrade`)).json();
    expect(again).toMatchObject({ awaitingGrade: false, pendingError: null, answered: 1 });
    expect(checks()[0]!.answers).toMatchObject([{ nodeKey: 'n4', outcome: 'known' }]);
  });
});

describe('an answer whose checking was cut short', () => {
  it('does not keep the learner in the check: it can be left, as when the app was closed in the middle of the checking', async () => {
    const { checkId, first } = await withCheck();
    await finish(first);
    services.mock.mode = 'adapter_error';
    const dto = await view(checkId);
    await post(`/api/unit-checks/${checkId}/answer`, { itemId: dto.question!.exercise.id, response: { type: 'free_recall', text: FULL } });
    // What the database holds after the app is closed while an answer is being checked: stored, waiting, and no error.
    services.db.update(unitChecks).set({ pending: { ...checks()[0]!.pending!, error: null } }).where(eq(unitChecks.id, checkId)).run();
    expect((await view(checkId)).awaitingGrade).toBe(true);
    expect((await leave(checkId)).status).toBe(200);
    expect(checks()[0]!.status).not.toBe('ready');
  });
});

describe('a right answer that cannot be followed by a review', () => {
  it('does not pass the concept over: with no reviewed question to ask later, it is taught', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    // The check's content has lost the review question for n4 (as an older or damaged version might).
    const version = db().select().from(contentVersions).all().find((v) => v.kind === 'pretest')!;
    const body = version.body as { review_items: { node_id: string }[] };
    db().update(contentVersions).set({ body: { ...body, review_items: body.review_items.filter((r) => r.node_id !== 'n4') } }).where(eq(contentVersions.id, version.id)).run();
    const dto = await take(checkId, 'right', 'right');
    // n3 is known and has its review. n4 was answered right too, but nothing could check it later: it is taught.
    expect(dto.result).toMatchObject({ brief: [{ key: 'n3' }], full: [{ key: 'n4' }] });
    expect(checks()[0]!.answers.map((a) => [a.nodeKey, a.outcome])).toEqual([['n4', 'ungradable'], ['n3', 'known']]);
    expect(cardOf('n4')).toBeUndefined();
    expect(cardOf('n3')).toBeDefined();
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n4']]);
  });

  it('ends by itself when nothing is left to ask', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    await answer(await view(checkId), 'right');
    // The other concept leaves the course before its question is reached.
    db().update(nodes).set({ state: 'retired', retired: { reason: 'skipped_with_proof', at: services.now() } }).where(eq(nodes.nodeKey, 'n3')).run();
    const dto = await view(checkId);
    expect(dto).toMatchObject({ status: 'done', question: null });
    expect(dto.result).toMatchObject({ brief: [{ key: 'n4' }] });
    expect(cardOf('n4')).toBeDefined();
    expect(skill.id).toBe(dto.skillId);
  });
});

describe('questions that are not ready in time', () => {
  it('drops the check when the learner finishes the lesson first: the unit is taught in full, with no wait for questions', async () => {
    // The day's allowance of AI calls is nearly used up: too little is left for the questions (which hold 9 calls
    // while they are written), though single answers can still be graded.
    const skill = await course();
    const [first, second] = lessonRows(skill.id);
    db().update(engineConfig).set({ dailyCallCap: services.budget.usageToday().calls + 8 }).where(eq(engineConfig.id, 'default')).run();
    await start(first!.id);
    await services.jobs.idle();
    const job = () => db().select().from(generationJobs).where(eq(generationJobs.kind, 'placement.pretest')).get()!;
    // The job waits like every job. Nothing is on offer, and nothing was sent.
    expect(job()).toMatchObject({ status: 'paused', usedCalls: 0 });
    expect(checks()[0]).toMatchObject({ status: 'preparing' });
    expect((await today()).unitChecks).toEqual([]);
    expect(services.mock.requests.filter((r) => r.taskId === 'placement.items')).toEqual([]);
    // Looking at the check does not drop it while its questions are only waiting.
    expect(await view(checks()[0]!.id)).toMatchObject({ status: 'preparing', question: null });
    // The course page says the check is on its way, since the unit's lessons wait for it.
    expect(((await (await call(`/api/skills/${skill.id}`)).json()) as SkillDetailDto).unitChecks).toMatchObject([{ status: 'preparing', unitKey: 'U2', levelKey: 'L1' }]);

    await finish(first!.id, false);
    expect(checks()[0]).toMatchObject({ status: 'not_ready', answers: [], result: null });
    expect(job().status).toBe('cancelled');
    // The lesson is asked for at once, as planned; it waits for the limit like any lesson.
    const writing = db().select().from(generationJobs).where(eq(generationJobs.kind, 'lesson.generate')).all().find((j) => j.refId === second!.id);
    expect(writing).toBeDefined();
    db().update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
    services.jobs.resumePaused();
    await services.jobs.idle();
    expect(lessonRows(skill.id)[1]).toMatchObject({ id: second!.id, nodeKeys: ['n3', 'n4'], status: 'ready' });
    expect(services.mock.requests.filter((r) => r.taskId === 'placement.items')).toEqual([]);
    expect((await today()).unitChecks).toEqual([]);
  });

  it('writes the questions once the limit lifts, if the learner is still in the lesson', async () => {
    const skill = await course();
    const [first] = lessonRows(skill.id);
    db().update(engineConfig).set({ dailyCallCap: services.budget.usageToday().calls }).where(eq(engineConfig.id, 'default')).run();
    await start(first!.id);
    await services.jobs.idle();
    expect(checks()[0]!.status).toBe('preparing');
    db().update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
    services.jobs.resumePaused();
    await services.jobs.idle();
    expect(checks()[0]!.status).toBe('ready');
    expect(lessonRows(skill.id)[1]!.status).toBe('queued');
  });

  it('gives up when the questions cannot be written, and has the lesson written ahead as before', async () => {
    const skill = await course();
    const [first, second] = lessonRows(skill.id);
    const fixtures = services.mock as unknown as { fixtures: Record<string, unknown> };
    fixtures.fixtures['placement.items'] = () => ({ wrong_field: 1 });
    await start(first!.id);
    await services.jobs.idle();
    expect(checks()[0]).toMatchObject({ status: 'not_ready' });
    expect(db().select().from(generationJobs).where(eq(generationJobs.kind, 'placement.pretest')).get()!.status).toBe('failed');
    expect(lessonRows(skill.id)[1]).toMatchObject({ id: second!.id, nodeKeys: ['n3', 'n4'], status: 'ready' });
    expect((await view(checks()[0]!.id)).status).toBe('not_ready');
  });

  it('can be passed over while its questions are still being written', async () => {
    const skill = await course();
    const [first, second] = lessonRows(skill.id);
    db().update(engineConfig).set({ dailyCallCap: services.budget.usageToday().calls }).where(eq(engineConfig.id, 'default')).run();
    await start(first!.id);
    await services.jobs.idle();
    expect((await leave(checks()[0]!.id)).status).toBe(200);
    expect(checks()[0]!.status).toBe('passed_over');
    expect(db().select().from(generationJobs).where(eq(generationJobs.kind, 'placement.pretest')).get()!.status).toBe('cancelled');
    expect(db().select().from(generationJobs).where(eq(generationJobs.kind, 'lesson.generate')).all().some((j) => j.refId === second!.id)).toBe(true);
  });
});

describe('questions that do not pass their checks', () => {
  it('asks only what the reviewer accepted: a question it turns down is dropped, and its concept is taught as planned', async () => {
    boot({
      fixtures: {
        'content.verify': (input: any) =>
          input?.content_kind === 'placement_items' && input?.mode === 'review'
            ? {
                verdict: 'fix',
                mode: 'review',
                resolutions: [],
                // The question on n4 (the first written) gives its answer away.
                issues: [{ id: 'i1', target: 'exercise', target_id: input.content.items[0].exercise.id, severity: 'major', type: 'ambiguity', explanation: 'The question states its own answer.', suggested_fix: 'Rewrite it.' }],
                patches: [],
                regenerate_reason: null,
                checked_summary: 'Read both questions.',
                warnings: [],
              }
            : demoVerify(input),
      },
    });
    profileId = await newProfile('Ada');
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    // The reviewer was shown the questions, their keys, the concepts and the review questions.
    const reviewed = services.mock.requests.map((r) => JSON.parse(r.inputJson)).find((i) => i.content_kind === 'placement_items' && i.mode === 'review');
    expect(reviewed.content.items.map((i: any) => i.target_id)).toEqual(['n4', 'n3']);
    expect(reviewed.content.review_items.map((r: any) => [r.node_id, r.source])).toEqual([['n4', 'prompt'], ['n3', 'variant_template']]);
    expect(reviewed.nodes.map((n: any) => n.id)).toEqual(['n4', 'n3']);
    expect(checks()[0]).toMatchObject({ status: 'ready', targets: ['n3'] });
    let dto = await view(checkId);
    expect(dto).toMatchObject({ questions: 1 });
    dto = await answer(dto, 'right');
    expect(dto.result).toMatchObject({ brief: [{ key: 'n3' }], full: [{ key: 'n4' }] });
    expect(lessonRows(skill.id)[1]!.nodeKeys).toEqual(['n4']);
  });

  it('drops a question whose key a blind solver contradicts, and offers no check when none is left', async () => {
    boot({
      fixtures: {
        'content.verify': (input: any) => {
          const out = demoVerify(input) as { resolutions: { item_id: string; my_answer_md: string }[] };
          // The solver disagrees with the typed key ("ready") of the question on n3. The other question is in words, so it stands.
          if (input?.content_kind === 'placement_items' && input?.mode === 'solve') out.resolutions = out.resolutions.map((r) => (r.my_answer_md === 'ready' ? { ...r, my_answer_md: 'something else' } : r));
          return out;
        },
      },
    });
    profileId = await newProfile('Ada');
    const { checkId } = await withCheck();
    expect(checks()[0]).toMatchObject({ status: 'ready', targets: ['n4'] });
    expect((await view(checkId)).questions).toBe(1);
  });

  it('offers no check when the reviewer wants the questions written again, and writes the lesson in full', async () => {
    boot({
      fixtures: {
        'content.verify': (input: any) =>
          input?.content_kind === 'placement_items' && input?.mode === 'review'
            ? { verdict: 'regenerate', mode: 'review', resolutions: [], issues: [], patches: [], regenerate_reason: 'Neither question tests its concept.', checked_summary: '', warnings: [] }
            : demoVerify(input),
      },
    });
    profileId = await newProfile('Ada');
    const skill = await course();
    const [first, second] = lessonRows(skill.id);
    await start(first!.id);
    await services.jobs.idle();
    expect(checks()[0]).toMatchObject({ status: 'not_ready' });
    expect(lessonRows(skill.id)[1]).toMatchObject({ id: second!.id, nodeKeys: ['n3', 'n4'], status: 'ready' });
    expect((await today()).unitChecks).toEqual([]);
  });
});

describe('a concept a check passed over', () => {
  it('is not credited mastery by the check, and is taught after all when its review is missed', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    await take(checkId, 'right', 'wrong');
    await services.jobs.idle();
    expect(nodeOf('n4').state).toBe('untouched');
    const before = lessonRows(skill.id);
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n3']]);
    const card = cardOf('n4')!;

    // Its first review comes due, and is missed.
    services.clock.offsetMs += 3.01 * DAY;
    await missEveryReview();
    await services.jobs.idle();
    // The check's answer no longer stands. The concept is back in the lessons, after the lesson on what it builds on.
    expect(checks()[0]!.answers.find((a) => a.nodeKey === 'n4')).toMatchObject({ outcome: 'overturned' });
    expect(checks()[0]!.result).toMatchObject({ known: [], teach: ['n3', 'n4'] });
    const after = lessonRows(skill.id);
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n3'], ['n4']]);
    expect(after[2]).toMatchObject({ purpose: 'new', unitId: before[1]!.unitId, status: 'ready' });
    expect(after[1]).toMatchObject({ id: before[1]!.id, status: before[1]!.status });
    // Its card stays until the lesson is taken, so the sitting went on as usual. It is still not mastered.
    expect(cardOf('n4')!.id).toBe(card.id);
    expect(nodeOf('n4').state).toBe('learning');
    expect((await view(checkId)).result).toMatchObject({ brief: [], full: [{ key: 'n3' }, { key: 'n4' }] });
    // A second miss changes nothing more.
    services.clock.offsetMs += 2 * DAY;
    await missEveryReview();
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n3'], ['n4']]);

    // Taking the lesson gives the concept a card of its own, from the lesson, with a schedule that starts again.
    await finish(after[1]!.id);
    await finish(after[2]!.id);
    const fresh = cardOf('n4')!;
    expect(fresh.id).not.toBe(card.id);
    expect(fresh).toMatchObject({ reviewsDone: 0 });
    expect(db().select().from(contentVersions).where(eq(contentVersions.id, fresh.contentVersionId)).get()).toMatchObject({ kind: 'lesson', ownerId: after[2]!.id });
    expect(db().select().from(reviewLogs).where(eq(reviewLogs.cardId, card.id)).all()).toEqual([]);
  });

  it('gets a light schedule: a first review within 3 days, and no second early review after it holds', async () => {
    const { first, checkId } = await withCheck();
    await finish(first);
    await take(checkId, 'right', 'wrong');
    const card = cardOf('n4')!;
    // A concept taught in a lesson, for comparison: n1.
    const taught = cardOf('n1')!;
    services.clock.offsetMs += 3.01 * DAY;
    // Both first reviews are answered fully.
    let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 30 })).json();
    for (let i = 0; i < 60 && sitting.view.current; i++) {
      const current = sitting.view.current;
      const action = current.phase === 'answer' ? { type: 'answer', text: /What is \d+% of \d+/.test(current.prompt_md ?? '') ? String((Number(/(\d+)% of (\d+)/.exec(current.prompt_md!)![1]) * Number(/(\d+)% of (\d+)/.exec(current.prompt_md!)![2])) / 100) : FULL } : current.phase === 'confidence' ? { type: 'confidence', value: 90 } : { type: 'continue' };
      sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action })).json();
    }
    const now = services.now();
    const [light, usual] = [cardOf('n4')!, cardOf('n1')!];
    expect(light).toMatchObject({ id: card.id, reviewsDone: 1 });
    expect(usual).toMatchObject({ id: taught.id, reviewsDone: 1 });
    const [lightLog, usualLog] = [light, usual].map((c) => db().select().from(reviewLogs).where(eq(reviewLogs.cardId, c.id)).get()!);
    // The taught concept's second review is capped at 9 days; the checked one comes back only when the scheduler says.
    expect(usualLog!.doseCapped).toBe(true);
    expect(usual.dueAt).toBe(now + 9 * DAY);
    expect(lightLog!.doseCapped).toBe(false);
    expect(light.dueAt).toBe(light.fsrs.due);
    expect(light.dueAt).toBeGreaterThan(now + 9 * DAY);
    // One review is not mastery: it takes a second one, on a later day, at least 3 days on.
    expect(nodeOf('n4').state).toBe('learning');
  });

  it('is not counted as a lesson or a review by anything that measures the learner', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    const evidence = behaviorEvidence(db(), profileId);
    const readings = db().select().from(sessionReadings).all().length;
    const observations = db().select().from(experimentObservations).all().length;
    const logs = db().select().from(reviewLogs).all().length;
    await take(checkId, 'right', 'wrong');
    // Calibration, first-try success, reviews, sittings and what a schedule fit can use: all as they were.
    expect(behaviorEvidence(db(), profileId)).toEqual(evidence);
    expect(db().select().from(sessionReadings).all()).toHaveLength(readings);
    expect(db().select().from(experimentObservations).all()).toHaveLength(observations);
    expect(db().select().from(reviewLogs).all()).toHaveLength(logs);
    // The replanner is told how lessons and reviews went, and nothing about the check's answers.
    expect(replanInput(db(), skill.id, null, services.now()).recent_performance.map((p) => p.node_id).sort()).toEqual(['n1', 'n2']);
    // The pretest receipts carry no confidence: there is no "how sure" pick in a check.
    expect(db().select().from(receipts).all().filter((r) => r.kind === 'pretest').map((r) => r.confidence)).toEqual([null, null]);
  });
});

describe('replanning and "I already know this" after a check', () => {
  it('skips a missed concept by proof without touching what the check found known', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    await take(checkId, 'right', 'wrong');
    await services.jobs.idle();
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n3']]);
    // The unit ended, so the plan was looked at by itself; that look is closed before the learner asks.
    await services.jobs.idle();
    const res = await post(`/api/skills/${skill.id}/replan`, { request: 'I already know this, can I skip it?' });
    expect(res.status).toBe(201);
    await services.jobs.idle();
    let dto: ReplanDto = await (await call(`/api/skills/${skill.id}/replan`)).json();
    // Only n3 can still be changed: the known concept is in no lesson.
    expect(dto.actions).toMatchObject([{ kind: 'skip_with_proof' }]);
    const eligible = replanInput(db(), skill.id, null, services.now()).eligible_node_ids;
    expect(eligible).toContain('n3');
    expect(eligible).not.toContain('n4');
    dto = await (await post(`/api/skills/${skill.id}/replan/${dto.id}/actions/0`, { decision: 'accept' })).json();
    for (let i = 0; i < 2; i++) dto = await (await post(`/api/skills/${skill.id}/replan/${dto.id}/actions/0/answer`, { itemId: dto.actions[0]!.proof!.current!.id, response: { type: 'free_recall', text: FULL } })).json();
    expect(dto.actions[0]).toMatchObject({ state: 'applied' });
    expect(nodeOf('n3').state).toBe('retired');
    expect(planOf(skill.id)).toEqual([['n1', 'n2']]);
    // The check's result stands: n4 is still known, with its card, and still has no lesson.
    expect(checks()[0]!.result).toMatchObject({ known: ['n4'] });
    expect(cardOf('n4')).toBeDefined();
  });

  it('keeps a missed method at the lowest rung when replanning writes its lesson again', async () => {
    // Short sessions: n3 and n4 each have a lesson of their own.
    const { skill, first, checkId } = await withCheck(20);
    await finish(first);
    await take(checkId, 'idk', 'idk');
    expect(planOf(skill.id)).toEqual([['n1'], ['n2'], ['n3'], ['n4']]);
    // "Cover these in one lesson" is what a learner who is doing well gets: a method then starts further up the ladder.
    db().transaction((tx) => applyAction(tx, skill.id, { action: 'compress', node_ids: ['n3', 'n4'], target_lessons: 1, reason: 'x', evidence: ['y'] }, services.now()));
    expect(planOf(skill.id)).toEqual([['n1'], ['n2'], ['n3', 'n4']]);
    const merged = lessonRows(skill.id)[2]!;
    // Not here: the check found the method missing, and that is not undone.
    expect(merged.teachingPlan.find((p) => p.node_id === 'n3')).toMatchObject({ ladder_start: 'L1' });
  });

  it('does not ask about a concept that was skipped by proof while the check was waiting', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    await services.jobs.idle();
    const res = await post(`/api/skills/${skill.id}/replan`, { request: 'I already know this, can I skip it?' });
    expect(res.status).toBe(201);
    await services.jobs.idle();
    let dto: ReplanDto = await (await call(`/api/skills/${skill.id}/replan`)).json();
    dto = await (await post(`/api/skills/${skill.id}/replan/${dto.id}/actions/0`, { decision: 'accept' })).json();
    for (let i = 0; i < 2; i++) dto = await (await post(`/api/skills/${skill.id}/replan/${dto.id}/actions/0/answer`, { itemId: dto.actions[0]!.proof!.current!.id, response: { type: 'free_recall', text: FULL } })).json();
    expect(nodeOf('n3').state).toBe('retired');
    // The lesson is still held for the check, which now has one question left to ask.
    expect(lessonRows(skill.id)[1]).toMatchObject({ nodeKeys: ['n4'], status: 'queued' });
    let check = await view(checkId);
    expect(check.question).toMatchObject({ number: 1, exercise: { type: 'free_recall' } });
    check = await answer(check, 'wrong');
    expect(check).toMatchObject({ status: 'done' });
    expect(check.result).toMatchObject({ brief: [], full: [{ key: 'n4' }] });
  });
});

describe('a check for the first unit of the next level', () => {
  it('is made when the learner starts the last lesson of a level, and asks about what builds on a concept they showed they know', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    // n4 is known from the first check; n3 is taught.
    await take(checkId, 'right', 'wrong');
    await services.jobs.idle();
    const rows = lessonRows(skill.id);
    expect(rows.map((l) => l.nodeKeys)).toEqual([['n1', 'n2'], ['n3'], ['n5', 'n6'], ['n7', 'n8']]);
    // The lesson on n3 is the last of its level. Starting it has the next level's first check written.
    await start(rows[1]!.id);
    expect(checks()).toHaveLength(2);
    expect(checks()[1]).toMatchObject({ status: 'preparing', unitId: rows[2]!.unitId, targets: ['n6', 'n5'] });
    await services.jobs.idle();
    // n5 builds on n4, which the learner showed they know, so it is asked about; n6 builds on n5.
    expect(checks()[1]).toMatchObject({ status: 'ready', targets: ['n6', 'n5'] });
    // The next level's first lesson is not written ahead (it never was), and now waits for the check.
    expect(lessonRows(skill.id)[2]).toMatchObject({ status: 'queued' });
    expect((await post(`/api/skills/${skill.id}/lessons/${rows[2]!.id}/generate`)).status).toBe(409);
    expect((await today()).unitChecks).toMatchObject([{ id: checks()[1]!.id, unitTitle: 'Deeper ideas' }]);
    // Passing it over has that lesson written.
    expect((await leave(checks()[1]!.id)).status).toBe(200);
    await services.jobs.idle();
    expect(lessonRows(skill.id)[2]).toMatchObject({ nodeKeys: ['n5', 'n6'], status: 'ready' });
  });
});

describe('a unit with more than one lesson', () => {
  it('drops the lesson of a known concept and leaves the other as it was', async () => {
    // Short sessions: n3 and n4 each have a lesson of their own.
    const { skill, first, checkId } = await withCheck(20);
    await finish(first);
    const before = lessonRows(skill.id);
    expect(planOf(skill.id)).toEqual([['n1'], ['n2'], ['n3'], ['n4']]);
    await take(checkId, 'right', 'wrong');
    expect(planOf(skill.id)).toEqual([['n1'], ['n2'], ['n3']]);
    const after = lessonRows(skill.id);
    // The lesson on n3 is the same row, untouched (a method starts at the lowest rung anyway); the lesson on n4 is gone.
    expect(after[2]).toMatchObject({ id: before[2]!.id, revision: before[2]!.revision, lessonKey: before[2]!.lessonKey });
    expect(after.some((l) => l.id === before[3]!.id)).toBe(false);
    expect(cardOf('n4')).toBeDefined();
    await services.jobs.idle();
    expect(lessonRows(skill.id)[2]!.status).toBe('ready');
  });

  it('gives the first lesson of the unit to the concept that is left when the known one came first', async () => {
    const { skill, first, checkId } = await withCheck(20);
    await finish(first);
    const before = lessonRows(skill.id);
    await take(checkId, 'wrong', 'right');
    expect(planOf(skill.id)).toEqual([['n1'], ['n2'], ['n4']]);
    const after = lessonRows(skill.id);
    expect(after[2]).toMatchObject({ id: before[2]!.id, nodeKeys: ['n4'], revision: before[2]!.revision + 1 });
    expect(after.some((l) => l.id === before[3]!.id)).toBe(false);
    expect(cardOf('n3')).toBeDefined();
  });

  it('never makes more lessons than the unit had: a lesson larger than the usual rule allows is kept whole', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    const [, held, later, last] = lessonRows(skill.id);
    // One planned lesson of five concepts, as replanning can make: more than the usual rule puts in a lesson.
    db().update(lessons).set({ nodeKeys: ['n3', 'n4', 'n5', 'n6', 'n7'] }).where(eq(lessons.id, held!.id)).run();
    db().delete(lessons).where(eq(lessons.id, later!.id)).run();
    db().update(lessons).set({ nodeKeys: ['n8'] }).where(eq(lessons.id, last!.id)).run();
    await take(checkId, 'idk', 'idk');
    const rows = lessonRows(skill.id).filter((l) => l.levelId === held!.levelId);
    expect(rows.map((l) => l.nodeKeys)).toEqual([['n1', 'n2'], ['n3', 'n4', 'n5', 'n6', 'n7']]);
    expect(rows[1]!.id).toBe(held!.id);
  });

  it('keeps such a lesson whole less what is known, and moves what was missed to its front', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    const [, held, later, last] = lessonRows(skill.id);
    // n6 and n7 build on nothing here; n5 is placed first so that the order has something to change.
    db().update(lessons).set({ nodeKeys: ['n5', 'n3', 'n4', 'n6', 'n7'] }).where(eq(lessons.id, held!.id)).run();
    db().delete(lessons).where(eq(lessons.id, later!.id)).run();
    db().update(lessons).set({ nodeKeys: ['n8'] }).where(eq(lessons.id, last!.id)).run();
    db().update(nodes).set({ edges: { requires: [], contrasts_with: [], analogous_to: [] } }).where(eq(nodes.nodeKey, 'n5')).run();
    // n4 is known and leaves; n3 was missed and comes first.
    await take(checkId, 'right', 'wrong');
    const rows = lessonRows(skill.id).filter((l) => l.levelId === held!.levelId);
    expect(rows.map((l) => l.nodeKeys)).toEqual([['n1', 'n2'], ['n3', 'n5', 'n6', 'n7']]);
    expect(cardOf('n4')).toBeDefined();
  });

  it('groups by the usual rule when that needs no more lessons than before, also in a course of short sessions', async () => {
    // 15-minute sessions: every concept has its own lesson, and one of them (20 minutes) is longer than a session.
    const { skill, first, checkId } = await withCheck(15);
    await finish(first);
    const before = lessonRows(skill.id).map((l) => [l.id, l.nodeKeys, l.revision]);
    await take(checkId, 'idk', 'idk');
    // Nothing was known: the lessons are exactly the ones that were planned, not merged into longer ones.
    expect(lessonRows(skill.id).map((l) => [l.id, l.nodeKeys, l.revision])).toEqual(before);
  });

  it('does not split a lesson that replanning had made longer than a session', async () => {
    const { skill, first, checkId } = await withCheck(20);
    await finish(first);
    // "Cover these in one lesson": 40 minutes of concepts in a 20-minute course.
    db().transaction((tx) => applyAction(tx, skill.id, { action: 'compress', node_ids: ['n3', 'n4'], target_lessons: 1, reason: 'x', evidence: ['y'] }, services.now()));
    expect(planOf(skill.id)).toEqual([['n1'], ['n2'], ['n3', 'n4']]);
    await take(checkId, 'idk', 'idk');
    expect(planOf(skill.id)).toEqual([['n1'], ['n2'], ['n3', 'n4']]);
    // The check's result still shows in the plan: the missed method starts at the lowest rung, not further up.
    expect(lessonRows(skill.id)[2]!.teachingPlan.find((p) => p.node_id === 'n3')).toMatchObject({ ladder_start: 'L1' });
  });
});

describe('where a concept goes when it is taught after all', () => {
  it('ahead of everything that is waiting, when it builds on nothing still to be taught', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    // The method n3 is known; the idea n4, which builds on it, is taught.
    await take(checkId, 'wrong', 'right');
    await services.jobs.idle();
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n4']]);
    const waiting = lessonRows(skill.id)[1]!;
    services.clock.offsetMs += 3.01 * DAY;
    await missEveryReview();
    await services.jobs.idle();
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n3'], ['n4']]);
    const rows = lessonRows(skill.id);
    expect(rows[2]).toMatchObject({ id: waiting.id, nodeKeys: ['n4'], status: 'ready' });
    expect(rows[1]).toMatchObject({ nodeKeys: ['n3'], status: 'ready' });
    expect(rows[1]!.teachingPlan).toMatchObject([{ node_id: 'n3', ladder_start: 'L1' }]);
  });

  it('at the end of its level when no lesson there is waiting, and still after what it builds on', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    const dto = await take(checkId, 'right', 'right');
    // Everything in the unit was known: no lesson is left in it.
    expect(dto.result).toMatchObject({ brief: [{ key: 'n3' }, { key: 'n4' }], full: [] });
    expect(planOf(skill.id)).toEqual([['n1', 'n2']]);
    await services.jobs.idle();
    services.clock.offsetMs += 3.01 * DAY;
    await missEveryReview();
    await services.jobs.idle();
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n3'], ['n4']]);
    expect(lessonRows(skill.id).slice(1, 3).every((l) => l.status === 'ready')).toBe(true);
    expect(checks()[0]!.result).toMatchObject({ known: [] });
  });

  it('after a part-right review too: the bar is the one the check used', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    await take(checkId, 'right', 'wrong');
    await services.jobs.idle();
    services.clock.offsetMs += 3.01 * DAY;
    // Every answer is three words: part-right for a question answered in words.
    let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 30 })).json();
    for (let i = 0; i < 60 && sitting.view.current; i++) {
      const phase = sitting.view.current.phase;
      sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action: phase === 'answer' ? { type: 'answer', text: 'The idea holds' } : phase === 'confidence' ? { type: 'confidence', value: 50 } : { type: 'continue' } })).json();
    }
    expect(db().select().from(receipts).all().filter((r) => r.kind === 'review' && r.nodeKey === 'n4').map((r) => r.grade)).toEqual(['partial']);
    expect(checks()[0]!.answers.find((a) => a.nodeKey === 'n4')).toMatchObject({ outcome: 'overturned' });
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n3'], ['n4']]);
    // And its lesson is written, not just planned.
    await services.jobs.idle();
    expect(lessonRows(skill.id)[2]).toMatchObject({ nodeKeys: ['n4'], status: 'ready' });
  });

  it('has the lesson written after a part-right review even when no other lesson of the level is waiting', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    await take(checkId, 'right', 'right');
    await services.jobs.idle();
    expect(planOf(skill.id)).toEqual([['n1', 'n2']]);
    services.clock.offsetMs += 3.01 * DAY;
    // Three words: part-right for the idea n4. (The method n3 is asked as a sum, and three words are a miss there.)
    let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 30 })).json();
    for (let i = 0; i < 60 && sitting.view.current; i++) {
      const phase = sitting.view.current.phase;
      sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action: phase === 'answer' ? { type: 'answer', text: 'The idea holds' } : phase === 'confidence' ? { type: 'confidence', value: 50 } : { type: 'continue' } })).json();
    }
    await services.jobs.idle();
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n3'], ['n4']]);
    expect(lessonRows(skill.id).slice(1, 3).map((l) => l.status)).toEqual(['ready', 'ready']);
  });

  it('when the learner reports a problem with its review question: the card is set aside, so the concept gets a lesson', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    await take(checkId, 'right', 'wrong');
    await services.jobs.idle();
    services.clock.offsetMs += 3.01 * DAY;
    let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 30 })).json();
    // Answer until the question on n4 is on screen, then report it.
    for (let i = 0; i < 60 && sitting.view.current && sitting.view.current.nodeTitle !== nodeOf('n4').title; i++) {
      const phase = sitting.view.current.phase;
      sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action: phase === 'answer' ? { type: 'answer', text: FULL } : phase === 'confidence' ? { type: 'confidence', value: 90 } : { type: 'continue' } })).json();
    }
    expect(sitting.view.current).toMatchObject({ nodeTitle: nodeOf('n4').title });
    expect((await post(`/api/reviews/${sitting.id}/report`, { reason: 'unclear', note: '', includeAnswer: false })).status).toBe(201);
    await services.jobs.idle();
    expect(cardOf('n4')).toMatchObject({ suspended: true });
    // Nothing would check the concept any more, so it is taught: a lesson for it, and the check's answer no longer stands.
    expect(planOf(skill.id)).toEqual([['n1', 'n2'], ['n3'], ['n4']]);
    expect(checks()[0]!.answers.find((a) => a.nodeKey === 'n4')).toMatchObject({ outcome: 'overturned' });
    // Its lesson gives it a card that is asked again.
    const rows = lessonRows(skill.id);
    await finish(rows[1]!.id);
    await finish(rows[2]!.id);
    expect(cardOf('n4')).toMatchObject({ suspended: false, reviewsDone: 0 });
  });
});

describe('what the measurements make of a review of a concept that came from a check', () => {
  it('leaves it out of the schedule fit and of every personal experiment', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    await take(checkId, 'right', 'wrong');
    await services.jobs.idle();
    // An experiment is running, and (as after a missed review) an arm has been drawn for n4 ahead of its lesson.
    const experiment = stamp(services.now());
    db().insert(experiments).values({ ...experiment, profileId, experiment: 'sequencing', seed: 'seed', status: 'running', readout: null, settledAt: null }).run();
    db().insert(experimentObservations).values({ ...stamp(services.now()), experimentId: experiment.id, profileId, skillId: skill.id, nodeKey: 'n4', stratum: 'concept', arm: 'example_first', outcome: null, outcomeAt: null }).run();
    const histories = cardHistories(db(), profileId).length;
    const usable = usableReviews(db(), profileId);
    services.clock.offsetMs += 3.01 * DAY;
    await passEveryReview();
    // The check card was reviewed, and that review is a real one.
    expect(cardOf('n4')).toMatchObject({ reviewsDone: 1 });
    expect(db().select().from(receipts).all().filter((r) => r.kind === 'review' && r.nodeKey === 'n4').map((r) => r.grade)).toEqual(['recalled']);
    // But it is no experiment's outcome: the lesson has not been taken.
    expect(db().select().from(experimentObservations).where(eq(experimentObservations.nodeKey, 'n4')).get()).toMatchObject({ outcome: null, outcomeAt: null });
    // And the schedule fit has no history for the card: it has no lesson answer to start from. (n1 and n2 were reviewed too, and count.)
    expect(cardHistories(db(), profileId)).toHaveLength(histories);
    expect(cardHistories(db(), profileId).every((h) => h.learnedAt < services.now() - 3 * DAY)).toBe(true);
    expect(usableReviews(db(), profileId)).toBe(usable + 2);
  });
});

describe('a check whose questions nobody is writing any more', () => {
  it('is dropped when the course page looks, so its unit is not held for ever', async () => {
    const skill = await course();
    const [first, second] = lessonRows(skill.id);
    db().update(engineConfig).set({ dailyCallCap: services.budget.usageToday().calls }).where(eq(engineConfig.id, 'default')).run();
    await start(first!.id);
    await services.jobs.idle();
    // The work behind it is gone (as after a crash): no job is queued, running or waiting.
    db().update(generationJobs).set({ status: 'failed' }).where(eq(generationJobs.kind, 'placement.pretest')).run();
    db().update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
    const page: SkillDetailDto = await (await call(`/api/skills/${skill.id}`)).json();
    expect(page.unitChecks).toEqual([]);
    expect(checks()[0]!.status).toBe('not_ready');
    await services.jobs.idle();
    expect(lessonRows(skill.id)[1]).toMatchObject({ id: second!.id, status: 'ready' });
  });
});

describe('who a check belongs to, and what goes with a profile', () => {
  it('cannot be seen, answered or left by another profile', async () => {
    const { checkId } = await withCheck();
    const other = await newProfile('Grace');
    expect((await call(`/api/unit-checks/${checkId}`, { profile: other })).status).toBe(404);
    expect((await post(`/api/unit-checks/${checkId}/answer`, { itemId: 'p1e', idk: true }, other)).status).toBe(404);
    expect((await post(`/api/unit-checks/${checkId}/regrade`, {}, other)).status).toBe(404);
    expect((await post(`/api/unit-checks/${checkId}/leave`, {}, other)).status).toBe(404);
    expect((await today('standard', other)).unitChecks).toEqual([]);
    // With no profile at all, too.
    expect((await call(`/api/unit-checks/${checkId}`, { profile: null })).status).not.toBe(200);
    expect(checks()[0]).toMatchObject({ status: 'ready', answers: [] });
    expect((await view(checkId)).status).toBe('ready');
  });

  it('is carried by an export and an import, and goes when the profile is deleted', async () => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    await answer(await view(checkId), 'right');
    await services.jobs.idle();
    const half = await view(checkId);
    const exported = async (): Promise<ProfileExportDto> => (await call(`/api/profiles/${profileId}/export`)).json();
    const before = (await exported()).json;
    expect(before.tables.unit_checks).toHaveLength(1);
    expect((before.tables.content_versions ?? []).filter((v) => v.kind === 'pretest')).toHaveLength(1);

    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    expect(checks()).toEqual([]);
    expect(db().select().from(contentVersions).all().filter((v) => v.kind === 'pretest')).toEqual([]);

    const res = await post('/api/profiles/import', before);
    expect(res.status).toBe(201);
    expect((await exported()).json.tables).toEqual(before.tables);
    // The check is where it was left, and can be finished.
    expect(await view(checkId)).toMatchObject({ status: 'ready', answered: 1, question: half.question });
    const done = await answer(await view(checkId), 'wrong');
    expect(done.result).toMatchObject({ brief: [{ key: 'n4' }], full: [{ key: 'n3' }] });
    expect(lessonRows(skill.id)[1]!.nodeKeys).toEqual(['n3']);
  });

  it('goes with its skill, and stops the work that was writing its questions', async () => {
    const skill = await course();
    const [first] = lessonRows(skill.id);
    db().update(engineConfig).set({ dailyCallCap: services.budget.usageToday().calls }).where(eq(engineConfig.id, 'default')).run();
    await start(first!.id);
    await services.jobs.idle();
    expect(checks()).toHaveLength(1);
    expect((await call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(checks()).toEqual([]);
    expect(db().select().from(generationJobs).where(eq(generationJobs.kind, 'placement.pretest')).all()).toEqual([]);
  });
});

describe('a course made before unit checks existed', () => {
  it('keeps a lesson that was already written, asks nothing about what was taught, and gets checks from the next unit that has none written', async () => {
    const skill = await course();
    const [first, second] = lessonRows(skill.id);
    // As an older build left it: the second unit's lesson was written ahead before any check could be made.
    expect((await post(`/api/skills/${skill.id}/lessons/${second!.id}/generate`)).status).toBe(200);
    await services.jobs.idle();
    expect(lessonRows(skill.id)[1]!.status).toBe('ready');
    await finish(first!.id);
    // No check for that unit: its lesson stands as it was written.
    expect(checks()).toEqual([]);
    expect(lessonRows(skill.id)[1]).toMatchObject({ id: second!.id, nodeKeys: ['n3', 'n4'], status: 'ready' });
    await finish(second!.id);
    expect(checks()).toEqual([]);

    // The next level was mapped ahead. Its first unit builds on what was just taught: nothing to ask, written on request.
    const later = lessonRows(skill.id).slice(2);
    expect(later.map((l) => l.nodeKeys)).toEqual([['n5', 'n6'], ['n7', 'n8']]);
    expect((await post(`/api/skills/${skill.id}/lessons/${later[0]!.id}/generate`)).status).toBe(200);
    await services.jobs.idle();
    expect(checks()).toEqual([]);
    // Starting it brings the first check: for the unit after, on its two concepts and on nothing already taught.
    await start(later[0]!.id);
    await services.jobs.idle();
    expect(checks()).toMatchObject([{ status: 'ready', targets: ['n8', 'n7'], unitId: later[1]!.unitId }]);
    expect(lessonRows(skill.id)[3]).toMatchObject({ status: 'queued' });
  });
});

describe('whatever the answers', () => {
  const HOWS: How[] = ['right', 'wrong', 'idk'];
  // Every way of answering two questions, and every way of leaving before, between or after them.
  const paths: (How | 'leave')[][] = [['leave'], ...HOWS.map((a): (How | 'leave')[] => [a, 'leave']), ...HOWS.flatMap((a) => HOWS.map((b): (How | 'leave')[] => [a, b]))];
  it.each(paths.map((p) => [p.join(', '), p] as const))('no concept is left both untaught and unchecked (%s)', async (_name, path) => {
    const { skill, first, checkId } = await withCheck();
    await finish(first);
    let dto = await view(checkId);
    for (const step of path) dto = step === 'leave' ? await (await leave(checkId)).json() : await answer(dto, step);
    expect(['done', 'passed_over']).toContain(dto.status);
    await services.jobs.idle();
    const known = checks()[0]!.answers.filter((a) => a.outcome === 'known').map((a) => a.nodeKey);
    const planned = planOf(skill.id).flat();
    for (const key of ['n3', 'n4']) {
      const taught = planned.includes(key);
      const checked = known.includes(key) && !!cardOf(key);
      // Exactly one of the two: taught in a lesson, or known with a review to prove it.
      expect([key, taught, checked]).toEqual([key, !checked, checked]);
    }
    // Nothing is taught twice, and nothing a lesson's concept builds on comes after it.
    expect(new Set(planned).size).toBe(planned.length);
    for (const key of planned) for (const p of nodeOf(key).edges.requires) if (planned.includes(p)) expect(planned.indexOf(p)).toBeLessThan(planned.indexOf(key));
    // The unit's lesson, if one is left, is written; a check never credits mastery.
    expect(lessonRows(skill.id).slice(1, planOf(skill.id).length).every((l) => l.status === 'ready')).toBe(true);
    expect(['n3', 'n4'].map((k) => nodeOf(k).state)).toEqual(['untouched', 'untouched']);
  });
});
