// A check beside the first lesson of a course that starts above its lowest level, and what happens
// when it finds a gap while a lesson is already written or under way (spec/09 §9.4, stage B, for the
// unit a course starts in). Through the routes, on the mock engine.
//
// The sample "jumping in" course starts at its second level (L2). That level's map takes two things
// for granted from the first: an idea (`below:L2:0`) and a method (`below:L2:1`). With 60-minute
// sessions its lessons are les1 = n1/n2 (unit 1, "Deeper ideas": an idea and a term) and les2 =
// n3/n4 (unit 2, "More methods"). Unit 1 teaches an idea, so the statement about the idea is asked
// beside the first lesson; the one about the method is asked before unit 2, the first unit that
// needs it, exactly as in the picking-up course. When L1 is mapped for a gap it gets n9 (the idea
// that teaches the first statement), n10 (a term), n11 (the method) and n12 (an idea built on n11).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { DEMO_ASSUMED, DEMO_ASSUMED_IDEA, MockAdapter } from '@pace/ai';
import {
  courseShape,
  gapHold,
  resolvePaths,
  standsBeside,
  startCheckDue,
  unitCheckPlan,
  type LessonOutput,
  type LessonPlayDto,
  type ProfileExportDto,
  type SkillDetailDto,
  type SkillInput,
  type TodayDto,
  type UnitCheckDto,
} from '@pace/core';
import { contentVersions, engineConfig, eq, generationJobs, lessons, levelGaps, levels, nodes, placementSessions, receipts, reviewCards, stamp, unitChecks, units } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { LESSON_WAITS_PREPARING, LESSON_WAITS_TO_TAKE } from './lessonPlay';
import { createServices, type Services } from './services';
import { offerStartCheck } from './skills';

const PORT = 5319;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
const FULL = 'The idea holds because of the reason behind it.';
/** The statement about an idea: asked beside the first lesson. */
const START = 'below:L2:0';
/** The statement about a method: asked before the second unit, as in the picking-up course. */
const BELOW = 'below:L2:1';
const NAME = 'Jumping into percentages';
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
const skillBody: SkillInput = { requestText: NAME, goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
const newProfile = async (name: string): Promise<string> => {
  const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
  return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
};
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
async function course(requestText = NAME, dailyMinutes = 60): Promise<SkillDetailDto> {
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
  const started = await start(lessonId);
  expect(started.status).toBe(200);
  let dto: LessonPlayDto = await started.json();
  const body = bodyOf(lessonId);
  for (let i = 0; i < 300 && !dto.view!.completed; i++) dto = await (await post(`/api/lessons/${lessonId}/act`, { action: botAction(dto.view!.steps.at(-1)!, body) })).json();
  expect(dto.view!.completed).toBe(true);
  if (wait) await services.jobs.idle();
}
/** Every lesson in the order the learner meets it: an earlier level's lessons come first. */
const lessonRows = (skillId: string) => courseShape(db(), skillId).lessons;
const lessonOf = (id: string) => db().select().from(lessons).where(eq(lessons.id, id)).get()!;
const levelOf = (skillId: string, key: string) => db().select().from(levels).all().find((l) => l.skillId === skillId && l.levelKey === key)!;
const planOf = (skillId: string, levelKey: string) => lessonRows(skillId).filter((l) => l.levelId === levelOf(skillId, levelKey).id).map((l) => l.nodeKeys);
const nodeOf = (key: string) => db().select().from(nodes).where(eq(nodes.nodeKey, key)).get()!;
const checks = () => db().select().from(unitChecks).all().sort((a, b) => a.createdAt - b.createdAt || (a.targets.every((t) => t.startsWith('below:')) ? -1 : 1));
const checkOf = (id: string) => db().select().from(unitChecks).where(eq(unitChecks.id, id)).get()!;
const gaps = () => db().select().from(levelGaps).all().sort((a, b) => a.createdAt - b.createdAt || (a.assumedId < b.assumedId ? -1 : 1));
const gapOf = (assumedId: string) => gaps().find((g) => g.assumedId === assumedId)!;
const gapJobs = () => db().select().from(generationJobs).where(eq(generationJobs.kind, 'course.gap')).all();
const checkJobs = () => db().select().from(generationJobs).where(eq(generationJobs.kind, 'placement.pretest')).all();
const sentTo = <T,>(taskId: string): T[] => services.mock.requests.filter((r) => r.taskId === taskId).map((r) => JSON.parse(r.inputJson) as T);
const mappings = (levelKey: string) => sentTo<{ mode?: string; level_id?: string }>('course.map').filter((i) => i.mode === 'level' && i.level_id === levelKey).length;
const callsMade = () => services.mock.requests.length;
const today = async (mode = 'standard', profile?: string): Promise<TodayDto> => (await call(`/api/today?mode=${mode}&minutes=30`, profile ? { profile } : {})).json();
const view = async (id: string): Promise<UnitCheckDto> => (await call(`/api/unit-checks/${id}`)).json();
const detail = async (id: string): Promise<SkillDetailDto> => (await call(`/api/skills/${id}`)).json();
const leave = async (id: string): Promise<UnitCheckDto> => (await post(`/api/unit-checks/${id}/leave`)).json();
const skipGap = (checkId: string, gapId: string) => post(`/api/unit-checks/${checkId}/gaps/${gapId}/skip`);
type How = 'right' | 'wrong' | 'idk';
/** Answers the question on screen: in words, with one typed word, or with "I don't know". */
async function answer(dto: UnitCheckDto, how: How): Promise<UnitCheckDto> {
  const e = dto.question!.exercise;
  const response = e.type === 'short_answer' ? { type: 'short_answer', text: how === 'right' ? 'ready' : 'nope' } : { type: 'free_recall', text: how === 'right' ? FULL : 'No.' };
  const res = await post(`/api/unit-checks/${dto.id}/answer`, how === 'idk' ? { itemId: e.id, idk: true } : { itemId: e.id, response });
  expect(res.status).toBe(200);
  return res.json();
}
/** Answers every question a check still has, all the same way. */
async function answerAll(checkId: string, how: How): Promise<void> {
  for (let dto = await view(checkId); dto.status === 'ready' && dto.question; ) dto = await answer(dto, how);
}
const cap = (calls: number) => db().update(engineConfig).set({ dailyCallCap: calls }).where(eq(engineConfig.id, 'default')).run();
/** Moves the app's clock on, so that what happens next is later than what happened before. */
const later = () => {
  services.clock.offsetMs += 60_000;
};

/** The jumping-in course as it stands once it is mapped: the first lesson written, and the check beside it ready. */
async function withStartCheck(dailyMinutes = 60): Promise<{ skill: SkillDetailDto; first: string; unit: string; checkId: string }> {
  const skill = await course(NAME, dailyMinutes);
  const first = lessonRows(skill.id)[0]!;
  const check = checks()[0]!;
  expect(check).toMatchObject({ status: 'ready', unitId: first.unitId, targets: [START] });
  expect(first.status).toBe('ready');
  return { skill, first: first.id, unit: first.unitId, checkId: check.id };
}
/** A gap found by the check beside the first lesson while no AI calls are left: the earlier level waits to be mapped. */
async function missUnderLimit(made: { checkId: string }, how: How = 'wrong'): Promise<UnitCheckDto> {
  // The question is typed, so code checks it and no call is needed.
  cap(services.budget.usageToday().calls);
  const dto = await answer(await view(made.checkId), how);
  await services.jobs.idle();
  return dto;
}

function boot(options?: ConstructorParameters<typeof MockAdapter>[0]): void {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-start-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(options), token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  db().update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
}

beforeEach(async () => {
  boot();
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('a check beside the first lesson', () => {
  it('is written beside the first lesson, asks only about the earlier level, and holds nothing', async () => {
    const skill = await course();
    expect(skill.map!.startLevelKey).toBe('L2');
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    expect(levelOf(skill.id, 'L2').assumedPrerequisites).toEqual([
      { level_id: 'L1', strand: 'ideas', description_md: DEMO_ASSUMED_IDEA },
      { level_id: 'L1', strand: 'methods', description_md: DEMO_ASSUMED },
    ]);
    expect(planOf(skill.id, 'L2')).toEqual([['n1', 'n2'], ['n3', 'n4']]);
    const [first, second] = lessonRows(skill.id);

    // One check, for the unit the course starts in. It asks the one statement that unit needs: the idea.
    // The statement about the method is left for the second unit, which is the first that needs it.
    expect(checks()).toMatchObject([{ status: 'ready', unitId: first!.unitId, targets: [START], answers: [] }]);
    expect(checks()[0]!.assumed).toEqual([{ id: START, levelKey: 'L2', index: 0, belowLevelKey: 'L1', strand: 'ideas', statement: DEMO_ASSUMED_IDEA }]);
    expect(standsBeside(db(), checks()[0]!)).toBe(true);
    // The unit's own concepts are not asked about: nothing has been taught yet.
    const asked = sentTo<{ targets: Record<string, unknown>[] }>('placement.items');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.targets.map((t) => [t.target_id, t.kind])).toEqual([[START, 'assumed']]);
    expect(asked[0]!.targets[0]).toMatchObject({ level_id: 'L1', strand: 'ideas', title: 'Key ideas at Foundations', statement: DEMO_ASSUMED_IDEA });
    // Written, answered blind and reviewed: three calls, with room reserved for a retry of each.
    expect(checkJobs()).toMatchObject([{ status: 'succeeded', reservedCalls: 9, usedCalls: 3 }]);

    // The first lesson is written all the same, and nothing in the course waits for the check.
    expect(first).toMatchObject({ status: 'ready', nodeKeys: ['n1', 'n2'] });
    expect(first!.currentVersionId).toBeTruthy();
    expect(gapHold(db(), first!)).toBeNull();
    const page = await detail(skill.id);
    expect(page.lessons.map((l) => l.heldBy ?? null)).toEqual([null, null, null, null]);
    expect(page.unitChecks).toMatchObject([{ id: checks()[0]!.id, status: 'ready', atStart: true, questions: 1, answered: 0, gaps: [] }]);

    // Today offers both: the lesson, and the check beside it. Never in a Quick session.
    const t = await today();
    expect(t.next.map((l) => l.lessonId)).toEqual([first!.id]);
    expect(t.unitChecks).toMatchObject([{ id: checks()[0]!.id, status: 'ready', atStart: true, questions: 1 }]);
    expect((await today('quick')).unitChecks).toEqual([]);

    // The check's page: one question, about an earlier level. No key reaches the browser.
    const dto = await view(checks()[0]!.id);
    expect(dto).toMatchObject({ status: 'ready', questions: 1, answered: 0, asksBelow: true, atStart: true, result: null, nextLesson: null });
    expect(dto.question!.exercise.prompt_md).toContain(DEMO_ASSUMED_IDEA);
    expect(JSON.stringify(dto)).not.toMatch(/canonical|model_answer|rubric/);

    // The lesson can be started with the check untouched, and the next unit's check is made as it always was.
    expect((await start(first!.id)).status).toBe(200);
    await services.jobs.idle();
    expect(checks()).toMatchObject([{ targets: [START], status: 'ready' }, { unitId: second!.unitId, targets: [BELOW, 'n4', 'n3'], status: 'ready' }]);
    // The second unit's lesson waits for its own check, as before. The first unit's check never held anything.
    expect((await detail(skill.id)).lessons.map((l) => l.heldBy ?? null)).toEqual([null, 'check', null, null]);
  });

  it('is not made when the unit a course starts in does not need what the level takes for granted', async () => {
    // The picking-up course: its starting unit teaches an idea and a term, and what its level takes for granted is a method.
    const skill = await course('Picking up percentages');
    expect(skill.map!.startLevelKey).toBe('L2');
    expect(checks()).toEqual([]);
    expect(checkJobs()).toEqual([]);
    expect(sentTo('placement.items')).toEqual([]);
    expect(startCheckDue(db(), skill.id)).toBeNull();
    // It is asked before the second unit, the first that needs it, exactly as before.
    await start(lessonRows(skill.id)[0]!.id);
    await services.jobs.idle();
    expect(checks()).toMatchObject([{ targets: ['below:L2:0', 'n4', 'n3'] }]);
    expect(standsBeside(db(), checks()[0]!)).toBe(false);
  });

  it('is not made for a course that starts at its lowest level, whatever its map holds', async () => {
    const skill = await course('A percentages refresher');
    expect(skill.map!.startLevelKey).toBe('L1');
    expect(checks()).toEqual([]);
    expect(checkJobs()).toEqual([]);
    // A statement cannot be in such a map (the map check refuses one). Put there by hand, it is still not asked: nothing lies beneath.
    db().update(levels).set({ assumedPrerequisites: [{ level_id: 'L1', strand: 'ideas', description_md: 'Something from nowhere.' }] }).where(eq(levels.id, levelOf(skill.id, 'L1').id)).run();
    expect(startCheckDue(db(), skill.id)).toBeNull();
    const before = callsMade();
    offerStartCheck(services, skill.id, profileId);
    await services.jobs.idle();
    expect(checks()).toEqual([]);
    expect(callsMade()).toBe(before);
  });

  it('is not made when placement showed that strand at the earlier level', async () => {
    const skill = await course();
    const old = checks()[0]!;
    // As if placement had been taken: the learner answered a question on "ideas" at the first level correctly.
    db().delete(unitChecks).where(eq(unitChecks.id, old.id)).run();
    db().delete(contentVersions).where(eq(contentVersions.ownerId, old.id)).run();
    db().insert(placementSessions)
      .values({ ...stamp(EPOCH), profileId, skillId: skill.id, mapId: skill.map!.id, status: 'done', ratings: {}, guess: 0, answers: [{ cellId: 'L1:ideas', itemId: 'p1', attemptId: 'a1', receiptId: null, outcome: 'shown' }], pending: null, result: null, summary: null })
      .run();
    expect(startCheckDue(db(), skill.id)).toBeNull();
    offerStartCheck(services, skill.id, profileId);
    expect(checks()).toEqual([]);
    // With a miss there, it is asked.
    db().update(placementSessions).set({ answers: [{ cellId: 'L1:ideas', itemId: 'p1', attemptId: 'a1', receiptId: null, outcome: 'not_shown' }] }).where(eq(placementSessions.skillId, skill.id)).run();
    expect(startCheckDue(db(), skill.id)).toMatchObject({ plan: { targets: [START] } });
  });

  it('is made once: not again after it was answered, skipped or dropped, and not once a lesson of the unit is under way', async () => {
    const { skill, first, checkId } = await withStartCheck();
    const before = callsMade();
    offerStartCheck(services, skill.id, profileId);
    expect(checks()).toHaveLength(1);
    await leave(checkId);
    offerStartCheck(services, skill.id, profileId);
    await services.jobs.idle();
    expect(checks()).toMatchObject([{ status: 'passed_over' }]);
    expect(callsMade()).toBe(before);
    // A course from before this change, with its first lesson under way: nothing is offered beside it.
    db().delete(unitChecks).where(eq(unitChecks.id, checkId)).run();
    expect(startCheckDue(db(), skill.id)).toMatchObject({ plan: { targets: [START] } });
    await start(first);
    expect(startCheckDue(db(), skill.id)).toBeNull();
  });

  it('asks every statement the starting unit needs, up to the check\'s five places, and leaves the rest for the unit that needs them', async () => {
    const skill = await course();
    const old = checks()[0]!;
    db().delete(unitChecks).where(eq(unitChecks.id, old.id)).run();
    db().delete(contentVersions).where(eq(contentVersions.ownerId, old.id)).run();
    const idea = (n: number) => ({ level_id: 'L1', strand: 'ideas', description_md: `Idea ${n} from the first level.` });
    db().update(levels)
      .set({ assumedPrerequisites: [idea(0), { level_id: 'L1', strand: 'methods', description_md: DEMO_ASSUMED }, idea(2), { level_id: 'L1', strand: 'terms', description_md: 'A word from the first level.' }, idea(4), idea(5), idea(6), idea(7)] })
      .where(eq(levels.id, levelOf(skill.id, 'L2').id))
      .run();
    // Ideas and terms are what the starting unit teaches. The method waits for the second unit. Five at most, in the map's order.
    expect(startCheckDue(db(), skill.id)!.plan.targets).toEqual(['below:L2:0', 'below:L2:2', 'below:L2:3', 'below:L2:4', 'below:L2:5']);
    offerStartCheck(services, skill.id, profileId);
    await services.jobs.idle();
    expect(checks()).toMatchObject([{ status: 'ready', targets: ['below:L2:0', 'below:L2:2', 'below:L2:3', 'below:L2:4', 'below:L2:5'] }]);
    expect((await view(checks()[0]!.id)).questions).toBe(5);
    // What found no place, and the method, are for the second unit's check: two of them, beside the unit's own concepts.
    const second = lessonRows(skill.id)[1]!;
    expect(unitCheckPlan(db(), skill.id, second.unitId).targets).toEqual(['below:L2:1', 'below:L2:6', 'n4', 'n3']);
  });
});

describe('the first lesson never waits for the check', () => {
  /** The check as it is while its questions are still being written. With `job`, the work is waiting for the daily limit. */
  async function stillPreparing(job: boolean, dailyMinutes = 60) {
    const made = await withStartCheck(dailyMinutes);
    db().delete(contentVersions).where(eq(contentVersions.ownerId, made.checkId)).run();
    db().delete(generationJobs).where(eq(generationJobs.kind, 'placement.pretest')).run();
    db().update(unitChecks).set({ status: 'preparing' }).where(eq(unitChecks.id, made.checkId)).run();
    if (job) {
      cap(services.budget.usageToday().calls);
      services.jobs.enqueue({ kind: 'placement.pretest', profileId, ref: { kind: 'unit_check', id: made.checkId }, params: { skillId: made.skill.id }, priority: 1, reservedCalls: 9 });
      await services.jobs.idle();
    }
    return made;
  }

  it('can be started while the questions wait for the daily limit, and the check is offered once the limit lifts', async () => {
    const { skill, first, checkId } = await stillPreparing(true);
    expect(checkJobs()).toMatchObject([{ status: 'paused', usedCalls: 0 }]);
    // The learner is told, and nothing is held: the lesson is on offer and can be started.
    const t = await today();
    expect(t.unitChecks).toEqual([]);
    expect(t.next.map((l) => l.lessonId)).toEqual([first]);
    expect((await detail(skill.id)).unitChecks).toMatchObject([{ id: checkId, status: 'preparing', atStart: true }]);
    expect((await detail(skill.id)).lessons[0]!.heldBy).toBeUndefined();
    expect((await view(checkId)).status).toBe('preparing');
    expect((await start(first)).status).toBe(200);
    expect(checkOf(checkId).status).toBe('preparing');
    // The limit lifts: the questions are written, and the check is on offer beside the lesson that is under way.
    cap(5000);
    services.jobs.resumePaused();
    await services.jobs.idle();
    expect(checkOf(checkId)).toMatchObject({ status: 'ready', targets: [START] });
    expect((await today()).unitChecks.map((c) => [c.id, c.atStart])).toContainEqual([checkId, true]);
  });

  it('is not dropped when a lesson is finished while its questions are still being written, unlike a check that holds its unit', async () => {
    // Short sessions: the starting unit has two lessons.
    const { skill, first, checkId } = await stillPreparing(false, 20);
    expect(planOf(skill.id, 'L2')).toEqual([['n1'], ['n2'], ['n3'], ['n4']]);
    await finish(first, false);
    // Nobody was waiting for it, so finishing a lesson does not end it.
    expect(checkOf(checkId).status).toBe('preparing');
    // With nothing writing its questions it would stay like that for ever: the next look at Today drops it.
    expect((await today()).unitChecks).toEqual([]);
    expect(checkOf(checkId).status).toBe('not_ready');
    expect((await view(checkId)).status).toBe('not_ready');
  });

  it('is unharmed when the questions cannot be written: the check is dropped, and what it would have asked is asked before a later unit', async () => {
    const fixtures = services.mock as unknown as { fixtures: Record<string, unknown> };
    const good = fixtures.fixtures['placement.items'];
    fixtures.fixtures['placement.items'] = () => ({ wrong_field: 1 });
    const skill = await course();
    const [first, second] = lessonRows(skill.id);
    expect(checks()).toMatchObject([{ status: 'not_ready', targets: [START] }]);
    expect(checkJobs()).toMatchObject([{ status: 'failed' }]);
    expect(first).toMatchObject({ status: 'ready' });
    expect((await today()).unitChecks).toEqual([]);
    expect((await today()).next.map((l) => l.lessonId)).toEqual([first!.id]);
    expect(gaps()).toEqual([]);
    // Never answered, so it is free again. The second unit teaches an idea too, so its check asks it.
    fixtures.fixtures['placement.items'] = good;
    await start(first!.id);
    await services.jobs.idle();
    expect(checks()[1]).toMatchObject({ unitId: second!.unitId, status: 'ready', targets: [START, BELOW, 'n4', 'n3'] });
  });

  it('can be skipped while its questions are being written: the work stops and nothing changes', async () => {
    const { skill, first, checkId } = await stillPreparing(true);
    const dto = await leave(checkId);
    expect(dto).toMatchObject({ status: 'passed_over', atStart: true, nextLesson: { id: first, status: 'ready' } });
    cap(5000);
    await services.jobs.idle();
    expect(checkJobs()).toMatchObject([{ status: 'cancelled', usedCalls: 0 }]);
    expect(gaps()).toEqual([]);
    expect(lessonRows(skill.id)[0]).toMatchObject({ status: 'ready' });
  });
});

describe('a right answer in the check beside the first lesson', () => {
  it('changes nothing, maps nothing, rewrites nothing, and is never asked again', async () => {
    const { skill, first, unit, checkId } = await withStartCheck();
    const before = lessonRows(skill.id).map((l) => [l.id, l.status, l.currentVersionId, l.nodeKeys.join()]);
    const calls = callsMade();
    const done = await answer(await view(checkId), 'right');
    await services.jobs.idle();
    expect(done).toMatchObject({ status: 'done', atStart: true, nextLesson: { id: first, status: 'ready' } });
    // In words: it is in place. Nothing about the unit's own concepts is "known" or regrouped.
    expect(done.result).toMatchObject({ brief: [], stoppedEarly: false, below: { inPlace: [DEMO_ASSUMED_IDEA], gaps: [] } });
    expect(JSON.stringify(done)).not.toMatch(/outcome|score|grade|canonical/);
    expect(gaps()).toMatchObject([{ assumedId: START, status: 'known', levelKey: 'L2', belowLevelKey: 'L1', checkId, unitId: unit, nodeKeys: [] }]);
    // Typed, so code checked it: no call was made for the answer, and none to map anything.
    expect(callsMade()).toBe(calls);
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    expect(gapJobs()).toEqual([]);
    expect(lessonRows(skill.id).map((l) => [l.id, l.status, l.currentVersionId, l.nodeKeys.join()])).toEqual(before);
    expect(db().select().from(receipts).all().filter((r) => r.nodeKey === START)).toMatchObject([{ kind: 'pretest', grade: 'recalled' }]);
    expect(db().select().from(reviewCards).all()).toEqual([]);
    expect((await today()).unitChecks).toEqual([]);
    expect((await today()).next.map((l) => l.lessonId)).toEqual([first]);
    // Never again: the second unit's check asks the method and the unit's own concepts only.
    await start(first);
    await services.jobs.idle();
    expect(checks()[1]).toMatchObject({ targets: [BELOW, 'n4', 'n3'] });
    for (const u of db().select().from(units).all()) expect(unitCheckPlan(db(), skill.id, u.id).assumed.map((a) => a.id)).not.toContain(START);
  });
});

describe('a gap found while the first lesson is written and not started', () => {
  it('holds that lesson back, offers the lesson for the gap first, and lets the course go on from there', async () => {
    const { skill, first, unit, checkId } = await withStartCheck();
    const written = lessonOf(first).currentVersionId;
    const done = await missUnderLimit({ checkId });

    // The gap is known at once. The earlier level is still to be mapped, so there is no lesson for it yet.
    expect(gaps()).toMatchObject([{ assumedId: START, status: 'waiting', unitId: unit }]);
    expect(done.result!.below!.gaps).toMatchObject([{ statement: DEMO_ASSUMED_IDEA, fromLevel: 'Foundations', unitTitle: 'Deeper ideas', unitUnderWay: false, stage: 'preparing', waitingFor: 'limit', canDrop: true, lessons: [] }]);
    // The first lesson stays as it was written: it is not written again, and it is not thrown away.
    expect(lessonOf(first)).toMatchObject({ status: 'ready', currentVersionId: written });
    // But it is not started ahead of what comes first. The refusal says why, and how to go on anyway.
    expect(gapHold(db(), lessonOf(first))).toBe('preparing');
    const refused = await start(first);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toBe(LESSON_WAITS_PREPARING);
    // The lesson's own page says so before the button is pressed.
    expect((await (await call(`/api/lessons/${first}`)).json()).waitsFor).toBe(LESSON_WAITS_PREPARING);
    expect(lessonOf(first).status).toBe('ready');
    // Today offers no lesson of this course for the moment, and says what is being prepared. The course page marks the lesson.
    let t = await today();
    expect(t.next).toEqual([]);
    expect(t.inProgress).toEqual([]);
    expect(t.unitChecks).toMatchObject([{ id: checkId, status: 'done', atStart: true, gaps: [{ stage: 'preparing', canDrop: true }] }]);
    expect((await detail(skill.id)).lessons.map((l) => [l.nodeKeys.join(), l.status, l.heldBy ?? null])).toEqual([
      ['n1,n2', 'ready', 'gap_preparing'],
      ['n3,n4', 'queued', 'gap_preparing'],
      ['n5,n6', 'queued', 'gap_preparing'],
      ['n7,n8', 'queued', 'gap_preparing'],
    ]);
    expect(done.nextLesson).toBeNull();

    // The limit lifts: the earlier level is mapped by one call, and the lesson for the gap is written.
    cap(5000);
    services.jobs.resumePaused();
    await services.jobs.idle();
    expect(mappings('L1')).toBe(1);
    expect(gaps()).toMatchObject([{ status: 'planned', nodeKeys: ['n9'] }]);
    expect(['n9', 'n10', 'n11', 'n12'].map((k) => [k, nodeOf(k).state, nodeOf(k).retired?.reason ?? null])).toEqual([
      ['n9', 'untouched', null],
      ['n10', 'retired', 'below_start'],
      ['n11', 'retired', 'below_start'],
      ['n12', 'retired', 'below_start'],
    ]);
    const rows = lessonRows(skill.id);
    expect(rows.map((l) => [l.nodeKeys.join(), l.status])).toEqual([['n9', 'ready'], ['n1,n2', 'ready'], ['n3,n4', 'queued'], ['n5,n6', 'queued'], ['n7,n8', 'queued']]);
    const gapLesson = rows[0]!.id;
    expect(lessonOf(first).currentVersionId).toBe(written);

    // Two lessons are written now. Today offers the one for the gap, not the one that was written first.
    t = await today();
    expect(t.next.map((l) => l.lessonId)).toEqual([gapLesson]);
    expect(t.unitChecks).toMatchObject([{ gaps: [{ stage: 'to_take', canDrop: true, lessons: [{ id: gapLesson, status: 'ready' }] }] }]);
    const page = await detail(skill.id);
    expect(page.lessons.map((l) => [l.levelKey, l.nodeKeys.join(), l.status, l.heldBy ?? null, l.goesOver ?? null])).toEqual([
      ['L1', 'n9', 'ready', null, DEMO_ASSUMED_IDEA],
      ['L2', 'n1,n2', 'ready', 'gap_to_take', null],
      ['L2', 'n3,n4', 'queued', 'gap_to_take', null],
      ['L3', 'n5,n6', 'queued', 'gap_to_take', null],
      ['L3', 'n7,n8', 'queued', 'gap_to_take', null],
    ]);
    expect((await view(checkId)).nextLesson).toMatchObject({ id: gapLesson, status: 'ready' });
    const again = await start(first);
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe(LESSON_WAITS_TO_TAKE);
    expect((await (await call(`/api/lessons/${first}`)).json()).waitsFor).toBe(LESSON_WAITS_TO_TAKE);
    // The lesson for the gap itself is held by nothing.
    expect((await (await call(`/api/lessons/${gapLesson}`)).json()).waitsFor).toBeUndefined();
    // A lesson further on cannot be written ahead of it by hand either.
    const ahead = await post(`/api/skills/${skill.id}/lessons/${rows[2]!.id}/generate`);
    expect(ahead.status).toBe(409);
    expect((await ahead.json()).error).toContain('from an earlier level');

    // Once the lesson for the gap is under way, the first lesson is free again. No level is mapped from there.
    expect((await start(gapLesson)).status).toBe(200);
    await services.jobs.idle();
    expect(gapHold(db(), lessonOf(first))).toBeNull();
    expect((await detail(skill.id)).lessons.map((l) => l.heldBy ?? null)).toEqual([null, null, null, null, null]);
    expect(mappings('L1')).toBe(1);
    await finish(gapLesson);
    expect(nodeOf('n9').state).toBe('learning');
    expect((await view(checkId)).result!.below!.gaps).toMatchObject([{ stage: 'done', canDrop: false }]);
    t = await today();
    expect(t.unitChecks).toEqual([]);
    expect(t.next.map((l) => l.lessonId)).toEqual([first]);
    // The course goes on as it always did: the first lesson, and a check before the second unit that asks the other statement.
    expect((await start(first)).status).toBe(200);
    await services.jobs.idle();
    expect(lessonOf(first).currentVersionId).toBe(written);
    expect(checks()[1]).toMatchObject({ status: 'ready', targets: [BELOW, 'n4', 'n3'] });
  });

  it('holds it back the same way when the lesson is still being written as the gap turns up', async () => {
    const { skill, first, checkId } = await withStartCheck();
    // As if the lesson's writing were still under way: nothing of it is there yet, and its job waits for the limit.
    cap(services.budget.usageToday().calls);
    db().update(contentVersions).set({ status: 'superseded' }).where(eq(contentVersions.ownerId, first)).run();
    db().update(lessons).set({ status: 'queued', currentVersionId: null, title: null }).where(eq(lessons.id, first)).run();
    expect((await post(`/api/skills/${skill.id}/lessons/${first}/generate`)).status).toBe(200);
    await services.jobs.idle();
    expect(lessonOf(first).status).toBe('generating');
    await answer(await view(checkId), 'idk');
    await services.jobs.idle();
    expect(gaps()).toMatchObject([{ status: 'waiting' }]);
    // The writing is not stopped: the lesson is needed all the same, after what comes first.
    cap(5000);
    services.jobs.resumePaused();
    await services.jobs.idle();
    const rows = lessonRows(skill.id);
    expect(rows.slice(0, 2).map((l) => [l.nodeKeys.join(), l.status])).toEqual([['n9', 'ready'], ['n1,n2', 'ready']]);
    expect((await today()).next.map((l) => l.lessonId)).toEqual([rows[0]!.id]);
    expect((await start(first)).status).toBe(409);
  });

  it('never treats "I don\'t know" as a guess: it is a gap, and no grader is asked', async () => {
    const { checkId } = await withStartCheck();
    const graded = sentTo('answer.grade').length;
    await answer(await view(checkId), 'idk');
    await services.jobs.idle();
    expect(sentTo('answer.grade').length).toBe(graded);
    expect(checkOf(checkId).answers).toMatchObject([{ nodeKey: START, outcome: 'idk' }]);
    expect(gaps()).toMatchObject([{ assumedId: START, status: 'planned', nodeKeys: ['n9'] }]);
  });
});

describe('a gap found while the first lesson is under way', () => {
  it('lets that lesson carry on, and puts the lesson for the gap before the next one that has not been started', async () => {
    const { skill, first, unit, checkId } = await withStartCheck();
    expect((await start(first)).status).toBe(200);
    await services.jobs.idle();
    const second = lessonRows(skill.id).find((l) => l.unitId !== unit)!;
    const unitCheck = checks()[1]!;
    expect(unitCheck).toMatchObject({ unitId: second.unitId, status: 'ready', targets: [BELOW, 'n4', 'n3'] });
    later();
    const done = await answer(await view(checkId), 'wrong');
    // Said as it is: the unit is under way, so this comes before the rest of it. The lesson in hand is what comes next.
    expect(done.result!.below!.gaps).toMatchObject([{ unitTitle: 'Deeper ideas', unitUnderWay: true, stage: 'preparing' }]);
    expect(done.nextLesson).toMatchObject({ id: first, status: 'started' });
    await services.jobs.idle();
    expect(gaps()).toMatchObject([{ assumedId: START, status: 'planned', nodeKeys: ['n9'] }]);
    const gapLesson = lessonRows(skill.id)[0]!;
    expect(gapLesson).toMatchObject({ nodeKeys: ['n9'], status: 'ready' });

    // The lesson under way is not touched: Today still shows it, and it can be finished.
    expect(lessonOf(first).status).toBe('started');
    let t = await today();
    expect(t.inProgress.map((l) => l.lessonId)).toEqual([first]);
    expect(t.next).toEqual([]);
    await finish(first);
    expect(lessonOf(first).status).toBe('done');
    // Then the lesson for the gap, before the second unit's.
    t = await today();
    expect(t.next.map((l) => l.lessonId)).toEqual([gapLesson.id]);
    // The second unit's check is skipped. Its lesson is still not written ahead of the lesson for the gap.
    await leave(unitCheck.id);
    await services.jobs.idle();
    expect(lessonOf(second.id)).toMatchObject({ status: 'queued', currentVersionId: null });
    expect((await detail(skill.id)).lessons.find((l) => l.id === second.id)!.heldBy).toBe('gap_to_take');
    const refused = await post(`/api/skills/${skill.id}/lessons/${second.id}/generate`);
    expect(refused.status).toBe(409);
    // Starting the lesson for the gap has it written, like any next lesson.
    expect((await start(gapLesson.id)).status).toBe(200);
    await services.jobs.idle();
    expect(lessonOf(second.id).status).toBe('ready');
  });

  it('holds a later lesson that was written ahead, when the check is taken late', async () => {
    // Short sessions: the starting unit has two lessons, and the second is written ahead while the first is taken.
    const { skill, first, checkId } = await withStartCheck(20);
    expect(planOf(skill.id, 'L2')).toEqual([['n1'], ['n2'], ['n3'], ['n4']]);
    expect((await start(first)).status).toBe(200);
    await services.jobs.idle();
    const second = lessonRows(skill.id)[1]!;
    expect(lessonOf(second.id).status).toBe('ready');
    await answer(await view(checkId), 'wrong');
    await services.jobs.idle();
    const gapLesson = lessonRows(skill.id)[0]!;
    expect(gapLesson).toMatchObject({ nodeKeys: ['n9'], status: 'ready' });
    // Written, not started: it is not started ahead of the lesson for the gap. The lesson under way carries on.
    expect((await start(second.id)).status).toBe(409);
    await finish(first);
    expect((await today()).next.map((l) => l.lessonId)).toEqual([gapLesson.id]);
    await finish(gapLesson.id);
    expect((await today()).next.map((l) => l.lessonId)).toEqual([second.id]);
    expect((await start(second.id)).status).toBe(200);
  });
});

describe('going on without a gap', () => {
  it('while it is being prepared: the gap is dropped, nothing is mapped, and the first lesson can be started at once', async () => {
    const { skill, first, checkId } = await withStartCheck();
    await missUnderLimit({ checkId });
    cap(5000);
    const res = await skipGap(checkId, gaps()[0]!.id);
    expect(res.status).toBe(200);
    expect((await res.json()).result.below.gaps).toMatchObject([{ stage: 'dropped', reason: 'learner', canDrop: false, lessons: [] }]);
    await services.jobs.idle();
    expect(gapJobs()).toMatchObject([{ status: 'cancelled', usedCalls: 0 }]);
    expect(mappings('L1')).toBe(0);
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    expect(gapHold(db(), lessonOf(first))).toBeNull();
    expect((await today()).next.map((l) => l.lessonId)).toEqual([first]);
    expect((await start(first)).status).toBe(200);
    // Once only, and never asked again.
    expect((await skipGap(checkId, gaps()[0]!.id)).status).toBe(409);
    for (const u of db().select().from(units).all()) expect(unitCheckPlan(db(), skill.id, u.id).assumed.map((a) => a.id)).not.toContain(START);
  });

  it('once its lessons are in the course: one button takes them out again, at no call, and the course goes on as planned', async () => {
    const { skill, first, checkId } = await withStartCheck();
    await answer(await view(checkId), 'wrong');
    await services.jobs.idle();
    const gapLesson = lessonRows(skill.id)[0]!;
    expect(gapLesson).toMatchObject({ nodeKeys: ['n9'], status: 'ready' });
    expect((await detail(skill.id)).nodeCount).toBe(9);
    const calls = callsMade();

    const res = await skipGap(checkId, gaps()[0]!.id);
    expect(res.status).toBe(200);
    const dto: UnitCheckDto = await res.json();
    expect(dto.result!.below!.gaps).toMatchObject([{ stage: 'dropped', reason: 'learner', canDrop: false, lessons: [] }]);
    expect(dto.nextLesson).toMatchObject({ id: first, status: 'ready' });
    await services.jobs.idle();
    // The lesson for it is gone, and its concept is set aside again, as it was before the gap brought it back.
    expect(gaps()).toMatchObject([{ assumedId: START, status: 'dropped', reason: 'learner' }]);
    expect(db().select().from(lessons).where(eq(lessons.id, gapLesson.id)).get()).toBeUndefined();
    expect(planOf(skill.id, 'L1')).toEqual([]);
    expect(nodeOf('n9')).toMatchObject({ state: 'retired', retired: { reason: 'below_start' } });
    expect(callsMade()).toBe(calls);
    const page = await detail(skill.id);
    expect(page.nodeCount).toBe(8);
    expect(page.lessons.map((l) => [l.nodeKeys.join(), l.heldBy ?? null])).toEqual([['n1,n2', null], ['n3,n4', null], ['n5,n6', null], ['n7,n8', null]]);
    expect(page.map!.levels.find((l) => l.key === 'L1')!.units.flatMap((u) => u.nodes)).toEqual([]);
    // Nothing is in front of the first lesson any more.
    const t = await today();
    expect(t.unitChecks).toEqual([]);
    expect(t.next.map((l) => l.lessonId)).toEqual([first]);
    expect((await start(first)).status).toBe(200);
    // Once only. The level stays mapped, so a later gap in it costs no mapping call.
    expect((await skipGap(checkId, gaps()[0]!.id)).status).toBe(409);
    expect(levelOf(skill.id, 'L1').mapState).toBe('mapped');
  });

  it('stops the writing of a lesson for the gap that is not finished yet', async () => {
    const { skill, first, checkId } = await withStartCheck();
    await answer(await view(checkId), 'wrong');
    await services.jobs.idle();
    const gapLesson = lessonRows(skill.id)[0]!;
    expect(gapLesson).toMatchObject({ nodeKeys: ['n9'], status: 'ready' });
    // As if its writing were still under way: nothing of it is there yet, and its job waits for the daily limit.
    cap(services.budget.usageToday().calls);
    db().update(contentVersions).set({ status: 'superseded' }).where(eq(contentVersions.ownerId, gapLesson.id)).run();
    db().update(lessons).set({ status: 'queued', currentVersionId: null, title: null }).where(eq(lessons.id, gapLesson.id)).run();
    expect((await post(`/api/skills/${skill.id}/lessons/${gapLesson.id}/generate`)).status).toBe(200);
    await services.jobs.idle();
    expect(lessonOf(gapLesson.id).status).toBe('generating');
    const builds = sentTo('lesson.build').length;
    expect((await view(checkId)).result!.below!.gaps).toMatchObject([{ stage: 'to_take', canDrop: true }]);
    expect((await start(first)).status).toBe(409);
    expect((await skipGap(checkId, gaps()[0]!.id)).status).toBe(200);
    cap(5000);
    services.jobs.resumePaused();
    await services.jobs.idle();
    // The work for it was stopped, and no call was made for a lesson nobody will take.
    const jobs = db().select().from(generationJobs).all().filter((j) => j.refId === gapLesson.id);
    expect(jobs.at(-1)).toMatchObject({ status: 'cancelled' });
    expect(sentTo('lesson.build').length).toBe(builds);
    expect(planOf(skill.id, 'L1')).toEqual([]);
    expect((await start(first)).status).toBe(200);
  });

  it('is not offered once every lesson for the gap is under way: what is being studied is not taken away', async () => {
    const { skill, checkId } = await withStartCheck();
    await answer(await view(checkId), 'wrong');
    await services.jobs.idle();
    const gapLesson = lessonRows(skill.id)[0]!;
    await start(gapLesson.id);
    await services.jobs.idle();
    expect((await view(checkId)).result!.below!.gaps).toMatchObject([{ stage: 'to_take', canDrop: false }]);
    expect((await skipGap(checkId, gaps()[0]!.id)).status).toBe(409);
    expect(gaps()).toMatchObject([{ status: 'planned' }]);
    expect(lessonOf(gapLesson.id).status).toBe('started');
    await finish(gapLesson.id);
    expect(nodeOf('n9').state).toBe('learning');
  });

  it('keeps what another gap still needs, and takes out only what was there for this one', async () => {
    const { skill, first, checkId } = await withStartCheck();
    // The first lesson is under way, so the second unit's check is there too.
    await start(first);
    await services.jobs.idle();
    await answer(await view(checkId), 'wrong');
    await services.jobs.idle();
    // The second unit's check finds the method missing as well. The level is mapped already, so its lesson is planned at once.
    const unitCheck = checks()[1]!;
    await answerAll(unitCheck.id, 'wrong');
    await services.jobs.idle();
    expect(mappings('L1')).toBe(1);
    expect(planOf(skill.id, 'L1')).toEqual([['n9'], ['n11']]);
    // As if both gaps needed the first idea.
    db().update(levelGaps).set({ nodeKeys: ['n9', 'n11'] }).where(eq(levelGaps.id, gapOf(BELOW).id)).run();
    expect((await skipGap(checkId, gapOf(START).id)).status).toBe(200);
    await services.jobs.idle();
    expect(gapOf(START)).toMatchObject({ status: 'dropped', reason: 'learner' });
    // Nothing left the course: the other gap goes over the same idea.
    expect(planOf(skill.id, 'L1')).toEqual([['n9'], ['n11']]);
    expect(nodeOf('n9').state).toBe('untouched');
    // Dropping the other one as well takes both lessons out.
    expect((await skipGap(unitCheck.id, gapOf(BELOW).id)).status).toBe(200);
    await services.jobs.idle();
    expect(planOf(skill.id, 'L1')).toEqual([]);
    expect(['n9', 'n11'].map((k) => nodeOf(k).retired?.reason)).toEqual(['below_start', 'below_start']);
    expect(lessonRows(skill.id).find((l) => l.unitId === unitCheck.unitId)!.status).toBe('ready');
  });

  it('works the same for a gap found before a later unit: its lesson leaves the course and the unit\'s lesson is written', async () => {
    // The picking-up course, as in "A gap below the level": the gap is found by the check before the second unit.
    const skill = await course('Picking up percentages');
    const [first, second] = lessonRows(skill.id);
    await start(first!.id);
    await services.jobs.idle();
    const check = checks()[0]!;
    await answerAll(check.id, 'wrong');
    await services.jobs.idle();
    await finish(first!.id);
    expect(planOf(skill.id, 'L1')).toEqual([['n11']]);
    expect(lessonOf(second!.id).status).toBe('queued');
    expect((await view(check.id)).result!.below!.gaps).toMatchObject([{ stage: 'to_take', canDrop: true, unitUnderWay: false }]);
    expect((await skipGap(check.id, gaps()[0]!.id)).status).toBe(200);
    await services.jobs.idle();
    expect(planOf(skill.id, 'L1')).toEqual([]);
    expect(nodeOf('n11').retired).toMatchObject({ reason: 'below_start' });
    expect(lessonOf(second!.id).status).toBe('ready');
    expect((await today()).next.map((l) => l.lessonId)).toEqual([second!.id]);
  });
});

describe('how the check beside the first lesson ends', () => {
  it('can be skipped: nothing is recorded, and the statement is asked before the next unit that needs it', async () => {
    const { skill, first, checkId } = await withStartCheck();
    const dto = await leave(checkId);
    expect(dto).toMatchObject({ status: 'passed_over', atStart: true, nextLesson: { id: first, status: 'ready' } });
    expect(gaps()).toEqual([]);
    expect((await today()).unitChecks).toEqual([]);
    await start(first);
    await services.jobs.idle();
    // The second unit teaches an idea too: its check asks both statements, then the unit's own concepts.
    expect(checks()[1]).toMatchObject({ status: 'ready', targets: [START, BELOW, 'n4', 'n3'] });
    expect(standsBeside(db(), checks()[1]!)).toBe(false);
    expect(skill.id).toBeTruthy();
  });

  it('is no longer offered once the unit the course started in has been taken', async () => {
    const { skill, first, checkId } = await withStartCheck();
    await start(first);
    await services.jobs.idle();
    // Still on offer while that lesson is under way, beside the next unit's own check.
    expect((await today()).unitChecks.map((c) => [c.id === checkId, c.atStart, c.status])).toEqual([[true, true, 'ready'], [false, false, 'ready']]);
    await finish(first);
    expect(checkOf(checkId)).toMatchObject({ status: 'not_ready', answers: [] });
    expect(gaps()).toEqual([]);
    expect((await today()).unitChecks.map((c) => c.atStart)).toEqual([false]);
    expect((await view(checkId))).toMatchObject({ status: 'not_ready', atStart: true });
    expect((await detail(skill.id)).unitChecks.map((c) => c.id)).not.toContain(checkId);
  });

  /** The jumping-in course with two statements about ideas beside its first lesson, so the check can be left half way. */
  async function twoQuestions() {
    const skill = await course();
    const old = checks()[0]!;
    db().delete(unitChecks).where(eq(unitChecks.id, old.id)).run();
    db().delete(contentVersions).where(eq(contentVersions.ownerId, old.id)).run();
    db().update(levels)
      .set({ assumedPrerequisites: [{ level_id: 'L1', strand: 'ideas', description_md: DEMO_ASSUMED_IDEA }, { level_id: 'L1', strand: 'methods', description_md: DEMO_ASSUMED }, { level_id: 'L1', strand: 'ideas', description_md: 'A second idea from the first level.' }] })
      .where(eq(levels.id, levelOf(skill.id, 'L2').id))
      .run();
    offerStartCheck(services, skill.id, profileId);
    await services.jobs.idle();
    const check = checks()[0]!;
    expect(check).toMatchObject({ status: 'ready', targets: [START, 'below:L2:2'] });
    return { skill, check, first: lessonRows(skill.id)[0]! };
  }
  /** As the grader would leave it: an answer to the first statement that says nothing either way. */
  const unreadable = (checkId: string) => db().update(unitChecks).set({ answers: [{ nodeKey: START, itemId: 'p1e', attemptId: 'a1', receiptId: null, outcome: 'ungradable' }] }).where(eq(unitChecks.id, checkId)).run();

  it('ends on what was answered when it was begun and the unit is then finished', async () => {
    const { skill, check, first } = await twoQuestions();
    await start(first.id);
    await services.jobs.idle();
    const dto = await answer(await view(check.id), 'right');
    expect(dto).toMatchObject({ status: 'ready', answered: 1, questions: 2 });
    await finish(first.id);
    // The unit is taken: the check ends on its one answer. The statement that was not reached is not recorded.
    expect(checkOf(check.id)).toMatchObject({ status: 'done', result: { stoppedEarly: true, below: { known: [START], gaps: [] } } });
    expect(gaps().map((g) => [g.assumedId, g.status])).toEqual([[START, 'known']]);
    expect((await view(check.id)).result).toMatchObject({ stoppedEarly: true, below: { inPlace: [DEMO_ASSUMED_IDEA] } });
    expect(skill.id).toBeTruthy();
  });

  it('writes down an answer nobody could read when it ends by itself, so that statement is not asked a second time', async () => {
    const { skill, check, first } = await twoQuestions();
    unreadable(check.id);
    await start(first.id);
    await services.jobs.idle();
    // The next unit's check was made while this one was open: neither statement is on it.
    expect(checks()[1]).toMatchObject({ targets: [BELOW, 'n4', 'n3'] });
    await finish(first.id);
    // The unit is taken. The check ends on its one answer: asked, nothing gone over, never asked again.
    expect(checkOf(check.id)).toMatchObject({ status: 'done', result: { stoppedEarly: true, below: { known: [], gaps: [] } } });
    expect(gaps().map((g) => [g.assumedId, g.status, g.reason])).toEqual([[START, 'dropped', 'unreadable']]);
    expect((await view(check.id)).result!.below!.gaps).toMatchObject([{ stage: 'dropped', reason: 'unreadable', canDrop: false }]);
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    // The statement that was never reached is free again; the one that was answered is not.
    db().delete(unitChecks).where(eq(unitChecks.id, checks()[1]!.id)).run();
    const second = lessonRows(skill.id).find((l) => l.unitId !== first.unitId)!;
    expect(unitCheckPlan(db(), skill.id, second.unitId).assumed.map((a) => a.id)).toEqual([BELOW, 'below:L2:2']);
  });

  it('writes it down when the check is left by hand too, for a check that holds its unit as well', async () => {
    const { check } = await twoQuestions();
    unreadable(check.id);
    const dto = await leave(check.id);
    expect(dto).toMatchObject({ status: 'done', result: { stoppedEarly: true } });
    expect(gaps().map((g) => [g.assumedId, g.status, g.reason])).toEqual([[START, 'dropped', 'unreadable']]);

    // The same for the check before a later unit, in the picking-up course.
    const skill = await course('Picking up percentages');
    await start(lessonRows(skill.id)[0]!.id);
    await services.jobs.idle();
    const later = checks().find((c) => c.skillId === skill.id)!;
    expect(later).toMatchObject({ status: 'ready', targets: ['below:L2:0', 'n4', 'n3'] });
    db().update(unitChecks).set({ answers: [{ nodeKey: 'below:L2:0', itemId: 'p1e', attemptId: 'a2', receiptId: null, outcome: 'ungradable' }] }).where(eq(unitChecks.id, later.id)).run();
    expect(await leave(later.id)).toMatchObject({ status: 'done' });
    expect(gaps().filter((g) => g.skillId === skill.id).map((g) => [g.assumedId, g.status, g.reason])).toEqual([['below:L2:0', 'dropped', 'unreadable']]);
    for (const u of db().select().from(units).all().filter((x) => x.skillId === skill.id)) expect(unitCheckPlan(db(), skill.id, u.id).assumed).toEqual([]);
  });

  it('is not kept on offer for ever by an answer whose check failed or was cut short', async () => {
    for (const error of ['Checking didn\'t finish. Your answer is saved; try again.', null]) {
      const made = await twoQuestions();
      // The last answer is stored, and nothing is checking it: its check failed, or the app was closed in the middle of it.
      db().update(unitChecks).set({ pending: { nodeKey: START, itemId: 'p1e', attemptId: `gone-${String(error).length}`, idk: false, error } }).where(eq(unitChecks.id, made.check.id)).run();
      await finish(made.first.id);
      expect(checkOf(made.check.id)).toMatchObject({ status: 'not_ready', pending: null, answers: [] });
      expect((await today()).unitChecks.filter((c) => c.id === made.check.id)).toEqual([]);
      expect((await call(`/api/skills/${made.skill.id}`, { method: 'DELETE' })).status).toBe(200);
    }
  });
});

describe('who it belongs to, and what goes with a profile', () => {
  it('cannot be seen, answered, left or acted on by another profile', async () => {
    const { skill, first, checkId } = await withStartCheck();
    const other = await newProfile('Grace');
    const question = (await view(checkId)).question!.exercise;
    expect((await call(`/api/unit-checks/${checkId}`, { profile: other })).status).toBe(404);
    expect((await post(`/api/unit-checks/${checkId}/answer`, { itemId: question.id, idk: true }, other)).status).toBe(404);
    expect((await post(`/api/unit-checks/${checkId}/leave`, {}, other)).status).toBe(404);
    expect((await today('standard', other)).unitChecks).toEqual([]);
    expect((await today('standard', other)).next).toEqual([]);
    expect(checkOf(checkId)).toMatchObject({ status: 'ready', answers: [] });
    await answer(await view(checkId), 'wrong');
    await services.jobs.idle();
    const gapId = gaps()[0]!.id;
    expect((await post(`/api/unit-checks/${checkId}/gaps/${gapId}/skip`, {}, other)).status).toBe(404);
    expect((await post(`/api/lessons/${first}/start`, {}, other)).status).toBe(404);
    expect((await call(`/api/skills/${skill.id}`, { profile: other })).status).toBe(404);
    expect(gaps()).toMatchObject([{ status: 'planned' }]);
  });

  it('is carried by an export and an import while it is on offer, and still holds nothing afterwards', async () => {
    const { skill, checkId } = await withStartCheck();
    const exported = async (): Promise<ProfileExportDto> => (await call(`/api/profiles/${profileId}/export`)).json();
    const file = (await exported()).json;
    expect(file.tables.unit_checks).toMatchObject([{ status: 'ready', targets_json: `["${START}"]` }]);
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    expect(checks()).toEqual([]);
    expect((await post('/api/profiles/import', file)).status).toBe(201);
    expect((await exported()).json.tables).toEqual(file.tables);
    const first = lessonRows(skill.id)[0]!;
    expect(await view(checkId)).toMatchObject({ status: 'ready', atStart: true, questions: 1 });
    expect((await today()).next.map((l) => l.lessonId)).toEqual([first.id]);
    expect((await detail(skill.id)).lessons[0]!.heldBy).toBeUndefined();
    // It is taken after the restore, and a miss is gone over first, as before.
    await answer(await view(checkId), 'wrong');
    await services.jobs.idle();
    expect(gaps()).toMatchObject([{ assumedId: START, status: 'planned', nodeKeys: ['n9'] }]);
  });

  it('carries a gap with the lesson it holds back, and one that was dropped, and goes when the profile is deleted', async () => {
    const { skill, first, checkId } = await withStartCheck();
    await answer(await view(checkId), 'wrong');
    await services.jobs.idle();
    const exported = async (): Promise<ProfileExportDto> => (await call(`/api/profiles/${profileId}/export`)).json();
    const file = (await exported()).json;
    expect(file.tables.level_gaps).toMatchObject([{ assumed_id: START, status: 'planned', node_keys_json: '["n9"]' }]);
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    expect(gaps()).toEqual([]);
    expect((await post('/api/profiles/import', file)).status).toBe(201);
    expect((await exported()).json.tables).toEqual(file.tables);
    // Everything is where it was: the lesson for the gap first, and the first lesson held back behind it.
    const gapLesson = lessonRows(skill.id)[0]!;
    expect(gapLesson).toMatchObject({ nodeKeys: ['n9'], status: 'ready' });
    expect((await today()).next.map((l) => l.lessonId)).toEqual([gapLesson.id]);
    expect((await start(first)).status).toBe(409);
    // Dropped after the restore, exported and restored again: it stays dropped.
    expect((await skipGap(checkId, gaps()[0]!.id)).status).toBe(200);
    const second = (await exported()).json;
    expect(second.tables.level_gaps).toMatchObject([{ status: 'dropped', reason: 'learner' }]);
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    const again = await post('/api/profiles/import', second);
    expect([again.status, again.status === 201 ? '' : JSON.stringify(await again.json())]).toEqual([201, '']);
    expect(gaps()).toMatchObject([{ status: 'dropped', reason: 'learner' }]);
    expect((await start(first)).status).toBe(200);
  });

  it('goes with its skill, and stops the work', async () => {
    const { skill, checkId } = await withStartCheck();
    await missUnderLimit({ checkId });
    expect((await call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(checks()).toEqual([]);
    expect(gaps()).toEqual([]);
    expect(gapJobs()).toEqual([]);
  });
});

describe('whatever is answered beside the first lesson, and whenever', () => {
  type StartPath = 'right' | 'wrong, taken' | 'wrong, dropped while prepared' | 'wrong, dropped once planned' | 'idk, taken' | 'idk, dropped once planned' | 'skipped' | 'left alone';
  const STARTS: StartPath[] = ['right', 'wrong, taken', 'wrong, dropped while prepared', 'wrong, dropped once planned', 'idk, taken', 'idk, dropped once planned', 'skipped', 'left alone'];
  const WHENS = ['before the first lesson', 'with the first lesson under way'] as const;
  /** How the second unit's own check is answered: the statement about the method, then n4 (an idea), then n3 (a method). */
  const UNIT_CHECKS: Record<string, How>[] = [
    { [START]: 'wrong', [BELOW]: 'wrong', n4: 'right', n3: 'wrong' },
    { [START]: 'right', [BELOW]: 'right', n4: 'wrong', n3: 'right' },
  ];
  const ways = STARTS.flatMap((s) => WHENS.flatMap((w) => UNIT_CHECKS.map((u, i) => [`${s}; ${w}; second unit's check ${i + 1}`, s, w, u] as const)));

  it.each(ways)('no concept is left both untaught and unchecked, and nobody is stuck (%s)', async (_name, path, when, unitCheck) => {
    const { skill, first, checkId } = await withStartCheck();
    /** What happened, in order: a lesson started (by its concepts), or a gap found. */
    const events: string[] = [];
    const begin = async (lessonId: string) => {
      if (lessonOf(lessonId).status === 'ready') events.push(`start ${lessonOf(lessonId).nodeKeys.join()}`);
      const res = await start(lessonId);
      expect([lessonOf(lessonId).nodeKeys.join(), res.status]).toEqual([lessonOf(lessonId).nodeKeys.join(), 200]);
    };
    if (when === 'with the first lesson under way') {
      await begin(first);
      await services.jobs.idle();
    }

    // The check beside the first lesson.
    if (path === 'skipped') await leave(checkId);
    else if (path !== 'left alone') {
      const how: How = path === 'right' ? 'right' : path.startsWith('idk') ? 'idk' : 'wrong';
      if (path === 'wrong, dropped while prepared') {
        await missUnderLimit({ checkId }, how);
        events.push(`gap ${START}`);
        expect(gapOf(START).status).toBe('waiting');
        expect((await skipGap(checkId, gapOf(START).id)).status).toBe(200);
        cap(5000);
      } else {
        await answer(await view(checkId), how);
        if (how !== 'right') events.push(`gap ${START}`);
        await services.jobs.idle();
        if (path.endsWith('dropped once planned')) {
          expect(gapOf(START).status).toBe('planned');
          expect((await skipGap(checkId, gapOf(START).id)).status).toBe(200);
        }
      }
    }

    // The rest of the level, as Today offers it: a check that is ready is taken, then the lesson on offer.
    const L2 = levelOf(skill.id, 'L2').id;
    for (let i = 0; i < 40; i++) {
      await services.jobs.idle();
      const t = await today();
      const line = t.unitChecks.find((c) => c.status === 'ready' && !(path === 'left alone' && c.id === checkId));
      if (line) {
        let dto = await view(line.id);
        while (dto.status === 'ready' && dto.question) {
          const target = checkOf(line.id).targets.filter((k) => !checkOf(line.id).answers.some((a) => a.nodeKey === k))[0]!;
          dto = await answer(dto, unitCheck[target]!);
          if (target.startsWith('below:') && unitCheck[target] !== 'right') events.push(`gap ${target}`);
        }
        continue;
      }
      // A lesson under way is finished; otherwise the one on offer is started, and the next look may find a check written meanwhile.
      if (t.inProgress[0]) {
        await finish(t.inProgress[0].lessonId);
        continue;
      }
      const offered = t.next[0];
      if (!offered) break;
      const row = lessonOf(offered.lessonId);
      // The level after this one is another story: stop where it begins.
      if (row.levelId === levelOf(skill.id, 'L3').id) break;
      await begin(row.id);
    }
    await services.jobs.idle();

    // Nobody is stuck: every lesson of the starting level is done, and nothing is waiting or half open.
    const rows = lessonRows(skill.id);
    expect(rows.filter((l) => l.levelId === L2).map((l) => [l.nodeKeys.join(), l.status])).toEqual(rows.filter((l) => l.levelId === L2).map((l) => [l.nodeKeys.join(), 'done']));
    expect(gaps().filter((g) => g.status === 'waiting')).toEqual([]);
    expect(checks().filter((c) => c.status === 'preparing' || c.status === 'ready')).toEqual([]);

    // Every concept is in exactly one lesson, or known from a check with a review to prove it, or set aside beneath the start.
    const planned = rows.flatMap((l) => l.nodeKeys);
    const known = checks().filter((c) => c.status === 'done').flatMap((c) => c.answers).filter((a) => a.outcome === 'known' && !a.nodeKey.startsWith('below:')).map((a) => a.nodeKey);
    for (const n of db().select().from(nodes).all()) {
      const lessonsWith = planned.filter((k) => k === n.nodeKey).length;
      const setAside = n.state === 'retired' && n.retired?.reason === 'below_start';
      const checked = known.includes(n.nodeKey) && db().select().from(reviewCards).all().some((c) => c.nodeKey === n.nodeKey);
      expect([n.nodeKey, lessonsWith + Number(setAside) + Number(checked)]).toEqual([n.nodeKey, 1]);
    }
    for (const key of ['n1', 'n2', 'n3', 'n4']) expect([key, planned.includes(key) || known.includes(key)]).toEqual([key, true]);

    // A statement is asked once: one answer for it at most, across every check of the course.
    const answered = checks().flatMap((c) => c.answers).map((a) => a.nodeKey).filter((k) => k.startsWith('below:'));
    expect(new Set(answered).size).toBe(answered.length);
    expect(gaps().map((g) => g.assumedId).sort()).toEqual([...answered].sort());

    // Nothing is mapped for nothing: the earlier level is mapped once, and only for a gap that was still wanted when its mapping began.
    const kept = gaps().filter((g) => g.status === 'planned');
    const mapped = kept.length > 0 || path.endsWith('dropped once planned');
    expect([mappings('L1'), levelOf(skill.id, 'L1').mapState]).toEqual(mapped ? [1, 'mapped'] : [0, 'outline']);

    // A gap that was kept: its lessons were taken, and each was started before every lesson of the level that had not been started when it was found.
    for (const gap of kept) {
      const found = events.indexOf(`gap ${gap.assumedId}`);
      expect(found).toBeGreaterThanOrEqual(0);
      const after = events.slice(found + 1).filter((e) => e.startsWith('start '));
      const gapStarts = after.filter((e) => gap.nodeKeys.some((k) => e.slice(6).split(',').includes(k)));
      expect(gapStarts.length).toBeGreaterThan(0);
      const lastGapStart = Math.max(...gapStarts.map((e) => after.indexOf(e)));
      const own = after.filter((e) => ['n1', 'n2', 'n3', 'n4'].some((k) => e.slice(6).split(',').includes(k)));
      for (const e of own) expect([e, after.indexOf(e) > lastGapStart]).toEqual([e, true]);
      for (const l of rows.filter((r) => r.nodeKeys.some((k) => gap.nodeKeys.includes(k)))) expect(l.status).toBe('done');
    }
    // A gap the learner went on without: nothing of it is left to take, and no lesson of the earlier level is left over.
    for (const gap of gaps().filter((g) => g.status === 'dropped')) expect(gap.reason).toBe('learner');
    const L1 = levelOf(skill.id, 'L1').id;
    expect(rows.filter((r) => r.levelId === L1 && r.status !== 'done')).toEqual([]);
    expect(rows.filter((r) => r.levelId === L1).flatMap((r) => r.nodeKeys).sort()).toEqual(kept.flatMap((g) => g.nodeKeys).sort());
    // Nothing a lesson's concept builds on comes after it.
    for (const key of planned) for (const p of nodeOf(key).edges.requires) if (planned.includes(p)) expect(planned.indexOf(p)).toBeLessThan(planned.indexOf(key));
  });
});
