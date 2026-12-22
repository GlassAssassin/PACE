// A gap below the level (spec/09 §9.3, item 3), through the routes, on the mock engine.
//
// The sample "picking up" course starts at its second level (L2), and that level's map takes one
// thing for granted from the first: finding a percentage of a number. Its lessons, with 60-minute
// sessions: les1 holds n1/n2 (unit 1), les2 holds n3/n4 (unit 2, which starts afresh). So the quick
// check before unit 2 asks three things: the statement about L1 first (typed: "ready" is right), then
// n4 (an idea, answered in words), then n3 (a method, typed). When L1 is mapped for a gap it gets
// n9 (idea), n10 (term), n11 (the method that teaches the statement) and n12 (an idea built on n11).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { DEMO_ASSUMED, demoCourseMap, MockAdapter } from '@pace/ai';
import {
  applyAction,
  checkOutcomes,
  courseShape,
  createUnitCheck,
  recordAssumedAnswers,
  resolvePaths,
  unitCheckPlan,
  type LessonOutput,
  type LessonPlayDto,
  type ProfileExportDto,
  type ReplanDto,
  type SkillDetailDto,
  type SkillInput,
  type TodayDto,
  type UnitCheckDto,
} from '@pace/core';
import { contentVersions, engineConfig, eq, generationJobs, lessons, levelGaps, levels, nodes, receipts, reviewCards, unitChecks, units } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5318;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
const FULL = 'The idea holds because of the reason behind it.';
const BELOW = 'below:L2:0';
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
const skillBody: SkillInput = { requestText: 'Picking up percentages', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
const newProfile = async (name: string): Promise<string> => {
  const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
  return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
};
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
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
/** Every lesson in the order the learner meets it: an earlier level's lessons come first. */
const lessonRows = (skillId: string) => courseShape(db(), skillId).lessons;
const levelOf = (skillId: string, key: string) => db().select().from(levels).all().find((l) => l.skillId === skillId && l.levelKey === key)!;
/** The concepts of each lesson of one level, in order. */
const planOf = (skillId: string, levelKey: string) => lessonRows(skillId).filter((l) => l.levelId === levelOf(skillId, levelKey).id).map((l) => l.nodeKeys);
const nodeOf = (key: string) => db().select().from(nodes).where(eq(nodes.nodeKey, key)).get()!;
const checks = () => db().select().from(unitChecks).all().sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
const gaps = () => db().select().from(levelGaps).all().sort((a, b) => a.createdAt - b.createdAt || (a.assumedId < b.assumedId ? -1 : 1));
const gapJobs = () => db().select().from(generationJobs).where(eq(generationJobs.kind, 'course.gap')).all();
/** How many times the engine was asked to map this level. */
const sentTo = <T,>(taskId: string): T[] => services.mock.requests.filter((r) => r.taskId === taskId).map((r) => JSON.parse(r.inputJson) as T);
const mappings = (levelKey: string) => sentTo<{ mode?: string; level_id?: string }>('course.map').filter((i) => i.mode === 'level' && i.level_id === levelKey).length;
const today = async (mode = 'standard', profile?: string): Promise<TodayDto> => (await call(`/api/today?mode=${mode}&minutes=30`, profile ? { profile } : {})).json();
const view = async (id: string): Promise<UnitCheckDto> => (await call(`/api/unit-checks/${id}`)).json();
const detail = async (id: string): Promise<SkillDetailDto> => (await call(`/api/skills/${id}`)).json();
type How = 'right' | 'wrong' | 'idk';
/** Answers the question on screen: in words, with one typed word, or with "I don't know". */
async function answer(dto: UnitCheckDto, how: How): Promise<UnitCheckDto> {
  const e = dto.question!.exercise;
  const response = e.type === 'short_answer' ? { type: 'short_answer', text: how === 'right' ? 'ready' : 'nope' } : { type: 'free_recall', text: how === 'right' ? FULL : 'No.' };
  const res = await post(`/api/unit-checks/${dto.id}/answer`, how === 'idk' ? { itemId: e.id, idk: true } : { itemId: e.id, response });
  expect(res.status).toBe(200);
  return res.json();
}
/** The picking-up course with its first lesson under way and the check before its second unit ready. */
async function withCheck(dailyMinutes = 60): Promise<{ skill: SkillDetailDto; first: string; unit: string; checkId: string }> {
  const skill = await course(skillBody.requestText, dailyMinutes);
  const rows = lessonRows(skill.id);
  const last = rows.filter((l) => l.unitId === rows[0]!.unitId).at(-1)!;
  for (const l of rows.filter((x) => x.unitId === rows[0]!.unitId && x.id !== last.id)) await finish(l.id);
  await start(last.id);
  await services.jobs.idle();
  const check = checks()[0]!;
  expect(check.status).toBe('ready');
  return { skill, first: last.id, unit: check.unitId, checkId: check.id };
}
/** Takes the whole check: the statement about the earlier level, then n4 (an idea), then n3 (a method). */
async function take(checkId: string, below: How, n4: How = 'wrong', n3: How = 'wrong'): Promise<UnitCheckDto> {
  let dto = await view(checkId);
  dto = await answer(dto, below);
  dto = await answer(dto, n4);
  return answer(dto, n3);
}
const cap = (calls: number) => db().update(engineConfig).set({ dailyCallCap: calls }).where(eq(engineConfig.id, 'default')).run();

function boot(options?: ConstructorParameters<typeof MockAdapter>[0]): void {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-gap-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(options), token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  db().update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
}

beforeEach(async () => {
  boot();
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('asking about what a level takes for granted', () => {
  it('asks one question about the earlier level first, then the unit\'s own concepts, and says so before it starts', async () => {
    const skill = await course();
    // The course starts at its second level. The level beneath it is not mapped, and the level's map says what it takes from there.
    expect(skill.map!.startLevelKey).toBe('L2');
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    expect(levelOf(skill.id, 'L2').assumedPrerequisites).toEqual([{ level_id: 'L1', strand: 'methods', description_md: DEMO_ASSUMED }]);
    expect(planOf(skill.id, 'L2')).toEqual([['n1', 'n2'], ['n3', 'n4']]);
    // The unit the course starts in has no check, so nothing is asked there.
    expect(checks()).toEqual([]);

    const [first, second] = lessonRows(skill.id);
    await start(first!.id);
    expect(checks()).toMatchObject([{ status: 'preparing', targets: [BELOW, 'n4', 'n3'], unitId: second!.unitId }]);
    expect(checks()[0]!.assumed).toEqual([{ id: BELOW, levelKey: 'L2', index: 0, belowLevelKey: 'L1', strand: 'methods', statement: DEMO_ASSUMED }]);
    await services.jobs.idle();
    expect(checks()[0]).toMatchObject({ status: 'ready', targets: [BELOW, 'n4', 'n3'] });

    // The question writer was given the statement as a target described like a cell of the outline, with the statement itself.
    const asked = sentTo<{ targets: Record<string, unknown>[] }>('placement.items')[0]!;
    expect(asked.targets.map((t) => [t.target_id, t.kind])).toEqual([[BELOW, 'assumed'], ['n4', 'node'], ['n3', 'node']]);
    expect(asked.targets[0]).toMatchObject({ level_id: 'L1', strand: 'methods', title: 'Methods at Foundations', statement: DEMO_ASSUMED, claim: null, probe: null, rubric: null });
    expect((asked.targets[0]!.can_do as string[]).length).toBeGreaterThan(0);
    // The earlier level's units for that strand (its review unit covers every strand).
    expect(asked.targets[0]!.unit_titles).toEqual(['First methods', 'Foundations review']);
    // The reviewer was told which question is about an earlier level, and what a wrong answer to it does.
    const review = sentTo<{ mode: string; content_kind: string; assumed?: unknown[]; nodes?: { id: string }[]; content?: { review_items: { node_id: string }[] }; tool_results?: { what_a_right_answer_does: string } }>('content.verify').find((i) => i.mode === 'review' && i.content_kind === 'placement_items')!;
    expect(review.assumed).toEqual([{ id: BELOW, level: 'Methods at Foundations', strand: 'methods', statement: DEMO_ASSUMED }]);
    expect(review.nodes!.map((n) => n.id)).toEqual(['n4', 'n3']);
    // The statement has no review question: a right answer to it changes nothing.
    expect(review.content!.review_items.map((r) => r.node_id)).toEqual(['n4', 'n3']);
    expect(review.tool_results!.what_a_right_answer_does).toContain('a right answer changes nothing');

    // The page: three questions, part of it about an earlier level. No key reaches the browser.
    const dto = await view(checks()[0]!.id);
    expect(dto).toMatchObject({ status: 'ready', questions: 3, answered: 0, asksBelow: true, result: null });
    expect(dto.question!.exercise.prompt_md).toContain(DEMO_ASSUMED);
    expect(JSON.stringify(dto)).not.toMatch(/canonical|model_answer|rubric/);
    expect((await today()).unitChecks).toMatchObject([{ id: checks()[0]!.id, status: 'ready', questions: 3, gaps: [] }]);
  });

  it('asks a statement that only the first unit needed at the level\'s first check: the unit a course starts in has none', async () => {
    const skill = await course();
    // "Terms" are taught in the first unit only (n2). No unit to come needs the statement, so no later check would ask it.
    db().update(levels).set({ assumedPrerequisites: [{ level_id: 'L1', strand: 'terms', description_md: 'Knowing the word for a hundredth.' }] }).where(eq(levels.id, levelOf(skill.id, 'L2').id)).run();
    expect(checks()).toEqual([]);
    await start(lessonRows(skill.id)[0]!.id);
    await services.jobs.idle();
    expect(checks()[0]).toMatchObject({ status: 'ready', targets: [BELOW, 'n4', 'n3'] });
    expect(checks()[0]!.assumed).toMatchObject([{ id: BELOW, strand: 'terms' }]);
  });

  it('asks nothing of the kind in a course that started at its lowest level, whatever its map holds', async () => {
    const skill = await course('A percentages refresher');
    expect(skill.map!.startLevelKey).toBe('L1');
    // Such a map cannot hold a statement (the map check refuses one). Put there by hand, it is still not asked: nothing lies beneath.
    db().update(levels).set({ assumedPrerequisites: [{ level_id: 'L1', strand: 'methods', description_md: 'Something from nowhere.' }] }).where(eq(levels.id, levelOf(skill.id, 'L1').id)).run();
    db().update(levels).set({ assumedPrerequisites: [{ level_id: 'L1', strand: 'ideas', description_md: 'Something the learner was taught.' }] }).where(eq(levels.id, levelOf(skill.id, 'L2').id)).run();
    const rows = lessonRows(skill.id);
    await start(rows[0]!.id);
    await services.jobs.idle();
    expect(checks()).toMatchObject([{ status: 'ready', targets: ['n4', 'n3'], assumed: null }]);
    expect((await view(checks()[0]!.id)).asksBelow).toBe(false);
    for (const unit of db().select().from(units).all()) expect(unitCheckPlan(db(), skill.id, unit.id).assumed).toEqual([]);
    expect(gaps()).toEqual([]);
  });
});

describe('a right answer about the earlier level', () => {
  it('changes nothing, maps nothing, and is never asked again', async () => {
    const { skill, first, unit, checkId } = await withCheck();
    await finish(first);
    const done = await take(checkId, 'right', 'wrong', 'wrong');
    await services.jobs.idle();
    expect(gaps()).toMatchObject([{ assumedId: BELOW, status: 'known', levelKey: 'L2', belowLevelKey: 'L1', statement: DEMO_ASSUMED, checkId, unitId: unit, nodeKeys: [] }]);
    expect(checks()[0]!.result).toMatchObject({ known: [], teach: ['n3', 'n4'], below: { known: [BELOW], gaps: [] } });
    // In words on the page, and no gap anywhere.
    expect(done.result!.below).toEqual({ inPlace: [DEMO_ASSUMED], gaps: [] });
    expect((await today()).unitChecks).toEqual([]);
    expect((await detail(skill.id)).unitChecks[0]!.gaps).toEqual([]);
    // Nothing was mapped: the earlier level is as it was, and no call was made for it.
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    expect(gapJobs()).toEqual([]);
    expect(mappings('L1')).toBe(0);
    // The unit goes on exactly as it would have: its lesson is written.
    expect(planOf(skill.id, 'L2')).toEqual([['n1', 'n2'], ['n3', 'n4']]);
    expect(lessonRows(skill.id)[1]!.status).toBe('ready');
    // The answer left a receipt against the statement, and no review card: it credits nothing.
    expect(db().select().from(receipts).all().filter((r) => r.nodeKey === BELOW)).toMatchObject([{ kind: 'pretest', grade: 'recalled' }]);
    expect(db().select().from(reviewCards).all().filter((c) => c.nodeKey === BELOW)).toEqual([]);
    // Never asked again, in any unit.
    for (const u of db().select().from(units).all()) expect(unitCheckPlan(db(), skill.id, u.id).assumed).toEqual([]);
  });
});

describe('a gap', () => {
  it('maps the earlier level once, sets aside what is not needed, and puts the lesson for the gap before the unit', async () => {
    const { skill, first, unit, checkId } = await withCheck();
    const done = await take(checkId, 'wrong', 'wrong', 'wrong');
    // The gap is known at once, and the earlier level is asked for. The unit waits; the lesson under way carries on.
    expect(gaps()).toMatchObject([{ assumedId: BELOW, status: 'waiting', unitId: unit, nodeKeys: [] }]);
    expect(done.result!.below!.gaps).toMatchObject([{ statement: DEMO_ASSUMED, fromLevel: 'Foundations', unitTitle: 'More methods', stage: 'preparing', waitingFor: 'writing', reason: null, lessons: [] }]);
    expect(done.nextLesson).toMatchObject({ id: first, status: 'started' });
    expect(gapJobs()).toMatchObject([{ refKind: 'gap_level', refId: skill.id, params: { levelKey: 'L1' } }]);
    expect(lessonRows(skill.id).find((l) => l.unitId === unit)).toMatchObject({ status: 'queued', currentVersionId: null });

    await services.jobs.idle();
    // One call mapped the level. It was told what the level above takes for granted, and named the concept that teaches it.
    expect(gapJobs()).toMatchObject([{ status: 'succeeded' }]);
    expect(mappings('L1')).toBe(1);
    const sent = sentTo<{ level_id?: string; assumed_here?: unknown[] }>('course.map').find((i) => i.level_id === 'L1')!;
    expect(sent.assumed_here).toEqual([{ id: BELOW, assumed_by_level: 'L2', strand: 'methods', statement: DEMO_ASSUMED }]);
    const below = levelOf(skill.id, 'L1');
    expect(below).toMatchObject({ mapState: 'mapped', exam: null, capstone: null, assumedCover: [{ id: BELOW, node_ids: ['n11'] }] });
    // Only the concept the gap needs is part of the course; the rest of that level is set aside.
    expect(['n9', 'n10', 'n11', 'n12'].map((k) => [k, nodeOf(k).state, nodeOf(k).retired?.reason ?? null])).toEqual([
      ['n9', 'retired', 'below_start'],
      ['n10', 'retired', 'below_start'],
      ['n11', 'untouched', null],
      ['n12', 'retired', 'below_start'],
    ]);
    expect(gaps()).toMatchObject([{ status: 'planned', nodeKeys: ['n11'] }]);
    // Its lesson belongs to the earlier level, so it comes before every lesson of the level the learner is in. It is written.
    expect(planOf(skill.id, 'L1')).toEqual([['n11']]);
    const rows = lessonRows(skill.id);
    expect(rows.map((l) => l.nodeKeys)).toEqual([['n11'], ['n1', 'n2'], ['n3', 'n4'], ['n5', 'n6'], ['n7', 'n8']]);
    expect(rows[0]).toMatchObject({ status: 'ready', purpose: 'new' });
    // A method that is there for a miss starts at the lowest rung.
    expect(rows[0]!.teachingPlan).toMatchObject([{ node_id: 'n11', ladder_start: 'L1' }]);
    expect(checkOutcomes(db(), skill.id).get('n11')).toBe('missed');
    // The unit's own lesson is not written ahead of it.
    expect(rows[2]).toMatchObject({ status: 'queued' });

    // What the learner is told: one thing, in words, and why. No mark and no count of right answers.
    const page = await view(checkId);
    expect(page.result!.below).toMatchObject({ inPlace: [], gaps: [{ statement: DEMO_ASSUMED, fromLevel: 'Foundations', unitTitle: 'More methods', stage: 'to_take', waitingFor: null, lessons: [{ id: rows[0]!.id, status: 'ready' }] }] });
    expect(JSON.stringify(page)).not.toMatch(/outcome|score|grade|canonical/);
    const line = (await today()).unitChecks;
    expect(line).toMatchObject([{ id: checkId, status: 'done', gaps: [{ stage: 'to_take' }] }]);
    const course = await detail(skill.id);
    expect(course.lessons.map((l) => [l.levelKey, l.nodeKeys, l.goesOver ?? null])).toEqual([
      ['L1', ['n11'], DEMO_ASSUMED],
      ['L2', ['n1', 'n2'], null],
      ['L2', ['n3', 'n4'], null],
      ['L3', ['n5', 'n6'], null],
      ['L3', ['n7', 'n8'], null],
    ]);
    // The course page lists only the concept that is gone over, and does not count the ones set aside.
    expect(course.map!.levels.find((l) => l.key === 'L1')!.units.flatMap((u) => u.nodes.map((n) => n.key))).toEqual(['n11']);
    expect(course.nodeCount).toBe(9);
    // No level check and no project for a level the learner was placed above.
    expect(course.map!.levels.find((l) => l.key === 'L1')).toMatchObject({ mapState: 'mapped', examFormat: null, capstoneTitle: null });
  });

  it('has the unit wait for those lessons and then go on', async () => {
    const { skill, first, unit, checkId } = await withCheck();
    await take(checkId, 'idk', 'wrong', 'wrong');
    await services.jobs.idle();
    await finish(first);
    const [gapLesson] = lessonRows(skill.id);
    const unitLesson = () => lessonRows(skill.id).find((l) => l.unitId === unit)!;
    // Today offers the lesson that goes over the gap, not the unit's.
    expect((await today()).next.map((l) => l.lessonId)).toEqual([gapLesson!.id]);
    expect(unitLesson().status).toBe('queued');
    // The unit's lesson cannot be written ahead of it by hand either: the refusal says what comes first.
    const refused = await post(`/api/skills/${skill.id}/lessons/${unitLesson().id}/generate`);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toBe('Something from an earlier level is gone over before this unit. This lesson is written once you have started that.');
    expect(unitLesson()).toMatchObject({ status: 'queued', currentVersionId: null });
    // Starting it has the unit's first lesson written meanwhile, like any next lesson; no level is mapped from there.
    await start(gapLesson!.id);
    await services.jobs.idle();
    expect(unitLesson().status).toBe('ready');
    expect(mappings('L1')).toBe(1);
    expect(checks()).toHaveLength(1);
    await finish(gapLesson!.id);
    // Gone over: the concept is being learned like any other, and the gap is behind the learner.
    expect(nodeOf('n11').state).toBe('learning');
    expect(db().select().from(reviewCards).all().some((c) => c.nodeKey === 'n11')).toBe(true);
    expect((await view(checkId)).result!.below!.gaps).toMatchObject([{ stage: 'done' }]);
    expect((await today()).unitChecks).toEqual([]);
    expect((await today()).next.map((l) => l.lessonId)).toEqual([unitLesson().id]);
    await finish(unitLesson().id);
    expect(unitLesson().status).toBe('done');
    // The level beneath the start never gets an exam or a project.
    const exams = await (await call(`/api/skills/${skill.id}/exams`)).json();
    expect(JSON.stringify(exams)).not.toContain('"levelKey":"L1"');
  });

  it('never treats "I don\'t know" as a guess: it is a gap, and no grader is asked', async () => {
    const { checkId } = await withCheck();
    const before = services.mock.requests.filter((r) => r.taskId === 'answer.grade').length;
    let dto = await view(checkId);
    dto = await answer(dto, 'idk');
    expect(services.mock.requests.filter((r) => r.taskId === 'answer.grade').length).toBe(before);
    expect(checks()[0]!.answers).toMatchObject([{ nodeKey: BELOW, outcome: 'idk' }]);
    // Leaving now keeps what was answered: the gap stands, and what was not asked is taught as planned.
    dto = await (await post(`/api/unit-checks/${checkId}/leave`)).json();
    expect(dto.result).toMatchObject({ stoppedEarly: true, brief: [], below: { gaps: [{ stage: 'preparing' }] } });
    await services.jobs.idle();
    expect(gaps()).toMatchObject([{ status: 'planned', nodeKeys: ['n11'] }]);
  });

  it('is not recorded for a check that was skipped: the statement was never answered, so it can be asked at a later unit', async () => {
    const { skill, unit, checkId } = await withCheck();
    await post(`/api/unit-checks/${checkId}/leave`);
    expect(checks()[0]!.status).toBe('passed_over');
    expect(gaps()).toEqual([]);
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    // Not on any waiting check's list any more, and never answered: still open.
    db().delete(unitChecks).where(eq(unitChecks.id, checkId)).run();
    expect(unitCheckPlan(db(), skill.id, unit).assumed.map((a) => a.id)).toEqual([BELOW]);
  });

  it('records an answer nobody could read as asked: nothing is gone over, nothing is mapped, and it is not asked a second time', async () => {
    const { skill, unit, checkId } = await withCheck();
    const check = checks()[0]!;
    // As the grader would leave it: an answer that says nothing either way.
    const recorded = db().transaction((tx) => recordAssumedAnswers(tx, check, [{ nodeKey: BELOW, itemId: 'p1e', attemptId: 'a1', receiptId: null, outcome: 'ungradable' }], services.now()));
    expect(recorded).toEqual({ known: [], gaps: [] });
    expect(gaps()).toMatchObject([{ assumedId: BELOW, status: 'dropped', reason: 'unreadable', nodeKeys: [], checkId }]);
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    expect(gapJobs()).toEqual([]);
    db().delete(unitChecks).where(eq(unitChecks.id, checkId)).run();
    expect(unitCheckPlan(db(), skill.id, unit).assumed).toEqual([]);
  });
});

describe('a second gap', () => {
  /** A statement the third level takes for granted about the first, as an architect would have written it. */
  const third = (skillId: string, strand: string) =>
    db().update(levels).set({ assumedPrerequisites: [{ level_id: 'L1', strand, description_md: 'Saying what a percentage is.' }] }).where(eq(levels.id, levelOf(skillId, 'L3').id)).run();
  /** Takes the course from the first check to the check before the third level's first unit. */
  async function toThirdLevel(skillId: string, first: string, unit: string, checkId: string): Promise<string> {
    await take(checkId, 'wrong', 'wrong', 'wrong');
    await services.jobs.idle();
    await finish(first);
    await finish(lessonRows(skillId)[0]!.id);
    await start(lessonRows(skillId).find((l) => l.unitId === unit)!.id);
    await services.jobs.idle();
    expect(checks()).toHaveLength(2);
    return checks()[1]!.id;
  }

  it('in a level that is already mapped costs no mapping call, and its lesson is planned at once', async () => {
    const { skill, first, unit, checkId } = await withCheck();
    // Written before the first level was mapped, so that mapping was told of it and named its concept.
    third(skill.id, 'ideas');
    const next = await toThirdLevel(skill.id, first, unit, checkId);
    expect(levelOf(skill.id, 'L1').assumedCover).toEqual([
      { id: BELOW, node_ids: ['n11'] },
      { id: 'below:L3:0', node_ids: ['n9'] },
    ]);
    // The check before the third level's first unit asks only about the earlier level: nothing of its own can be asked.
    expect(checks()[1]).toMatchObject({ status: 'ready', targets: ['below:L3:0'] });
    const calls = services.mock.requests.length;
    const dto = await answer(await view(next), 'wrong');
    // Planned in the same step: no job, no call, nothing to wait for.
    expect(gaps().map((g) => [g.assumedId, g.status, g.nodeKeys])).toEqual([
      [BELOW, 'planned', ['n11']],
      ['below:L3:0', 'planned', ['n9']],
    ]);
    expect(dto.result!.below!.gaps).toMatchObject([{ stage: 'to_take', fromLevel: 'Foundations', unitTitle: 'Harder cases' }]);
    expect(gapJobs()).toHaveLength(1);
    expect(mappings('L1')).toBe(1);
    expect(services.mock.requests.slice(calls).filter((r) => r.taskId === 'course.map')).toEqual([]);
    await services.jobs.idle();
    // The new lesson goes into the earlier level, after the one already taken there, and before the third level's unit.
    expect(planOf(skill.id, 'L1')).toEqual([['n11'], ['n9']]);
    const waiting = lessonRows(skill.id).filter((l) => l.status !== 'done' && l.status !== 'started');
    expect(waiting[0]).toMatchObject({ nodeKeys: ['n9'], status: 'ready' });
    expect(nodeOf('n9').state).toBe('untouched');
    expect(nodeOf('n10').state).toBe('retired');
  });

  it('with no concept named for it takes the earlier level\'s concepts on its strand, and what they build on', async () => {
    const { skill, first, unit, checkId } = await withCheck();
    await take(checkId, 'wrong', 'wrong', 'wrong');
    await services.jobs.idle();
    // Written after the first level was mapped: that mapping could not name its concepts.
    third(skill.id, 'ideas');
    await finish(first);
    await finish(lessonRows(skill.id)[0]!.id);
    await start(lessonRows(skill.id).find((l) => l.unitId === unit)!.id);
    await services.jobs.idle();
    await answer(await view(checks()[1]!.id), 'idk');
    // n9 and n12 are that level's "ideas"; n12 builds on n11, which the first gap already had taught.
    expect(gaps()[1]).toMatchObject({ assumedId: 'below:L3:0', status: 'planned', nodeKeys: ['n9', 'n11', 'n12'] });
    expect(planOf(skill.id, 'L1')).toEqual([['n11'], ['n9'], ['n12']]);
    expect(mappings('L1')).toBe(1);
  });

  it('is dropped, and holds nothing up, when the earlier level has nothing for it', async () => {
    const { skill, first, unit, checkId } = await withCheck();
    await take(checkId, 'wrong', 'wrong', 'wrong');
    await services.jobs.idle();
    // The first level has one concept on "terms". It is moved to another strand, so nothing there covers the statement.
    db().update(nodes).set({ strand: 'ideas' }).where(eq(nodes.id, nodeOf('n10').id)).run();
    third(skill.id, 'terms');
    await finish(first);
    await finish(lessonRows(skill.id)[0]!.id);
    await start(lessonRows(skill.id).find((l) => l.unitId === unit)!.id);
    await services.jobs.idle();
    const dto = await answer(await view(checks()[1]!.id), 'wrong');
    expect(gaps()[1]).toMatchObject({ status: 'dropped', reason: 'nothing_found', nodeKeys: [] });
    expect(dto.result!.below!.gaps).toMatchObject([{ stage: 'dropped', reason: 'nothing_found', lessons: [] }]);
    await services.jobs.idle();
    // The third level's first lesson is written as usual.
    expect(lessonRows(skill.id).find((l) => l.nodeKeys.includes('n5'))).toMatchObject({ status: 'ready' });
    expect((await today()).unitChecks).toEqual([]);
  });

  it('keeps every lesson after what it builds on when two gaps fall in one chain of one unit', async () => {
    // The earlier level as a real model might write it: one concept in its first unit, then a chain of four in its second
    // (n10 <- n11 <- n12 <- n13). One statement is taught by the end of the chain, the other by its second link.
    const fixtures = services.mock as unknown as { fixtures: Record<string, (input: { mode?: string; level_id?: string }) => unknown> };
    fixtures.fixtures['course.map'] = (input) => {
      const out = demoCourseMap(input) as { nodes: { id: string; title: string; unit_id: string; kind: string; est_minutes: number; edges: { requires: string[] } }[]; covers_assumed?: unknown; exam: { components: { node_ids: string[] }[] }; capstone: { node_ids: string[] } };
      if (input.mode !== 'level' || input.level_id !== 'L1') return out;
      const [n9, n10, n11, n12] = out.nodes as [(typeof out.nodes)[number], (typeof out.nodes)[number], (typeof out.nodes)[number], (typeof out.nodes)[number]];
      const n13 = { ...structuredClone(n12), id: 'n13', title: 'Sample idea 13: the end of the chain' };
      n9.edges.requires = [];
      Object.assign(n10, { unit_id: 'U2', est_minutes: 20 });
      n10.edges.requires = [];
      n11.edges.requires = ['n10'];
      n12.edges.requires = ['n11'];
      n13.edges.requires = ['n12'];
      out.nodes = [n9, n10, n11, n12, n13];
      out.covers_assumed = [
        { id: BELOW, node_ids: ['n13'] },
        { id: 'below:L2:1', node_ids: ['n11'] },
      ];
      for (const c of out.exam.components) c.node_ids = out.nodes.map((n) => n.id);
      out.capstone.node_ids = out.nodes.map((n) => n.id);
      return out;
    };
    // Short sessions, so each concept has a lesson of its own.
    const skill = await course(skillBody.requestText, 20);
    db()
      .update(levels)
      .set({ assumedPrerequisites: [{ level_id: 'L1', strand: 'methods', description_md: DEMO_ASSUMED }, { level_id: 'L1', strand: 'ideas', description_md: 'Saying what a percentage is.' }] })
      .where(eq(levels.id, levelOf(skill.id, 'L2').id))
      .run();
    const rows = lessonRows(skill.id);
    const last = rows.filter((l) => l.unitId === rows[0]!.unitId).at(-1)!;
    for (const l of rows.filter((x) => x.unitId === rows[0]!.unitId && x.id !== last.id)) await finish(l.id);
    await start(last.id);
    await services.jobs.idle();
    let dto = await view(checks()[0]!.id);
    for (const how of ['wrong', 'wrong', 'wrong', 'wrong'] as How[]) dto = await answer(dto, how);
    await services.jobs.idle();
    // The first gap needs n12 and n13; the second n10 and n11, which the first gap's lessons build on.
    expect(gaps().map((g) => [g.assumedId, g.status, g.nodeKeys])).toEqual([
      [BELOW, 'planned', ['n12', 'n13']],
      ['below:L2:1', 'planned', ['n10', 'n11']],
    ]);
    const plan = planOf(skill.id, 'L1');
    expect(plan).toEqual([['n10'], ['n11'], ['n12'], ['n13']]);
    const flat = plan.flat();
    for (const key of flat) for (const p of nodeOf(key).edges.requires) if (flat.includes(p)) expect(flat.indexOf(p)).toBeLessThan(flat.indexOf(key));
    expect(nodeOf('n9').retired).toMatchObject({ reason: 'below_start' });
  });

  it('two in one check that name the same level are mapped by one call', async () => {
    const skill = await course();
    db()
      .update(levels)
      .set({ assumedPrerequisites: [{ level_id: 'L1', strand: 'methods', description_md: DEMO_ASSUMED }, { level_id: 'L1', strand: 'ideas', description_md: 'Saying what a percentage is.' }] })
      .where(eq(levels.id, levelOf(skill.id, 'L2').id))
      .run();
    await start(lessonRows(skill.id)[0]!.id);
    await services.jobs.idle();
    // Two about the earlier level, and the unit's two concepts keep their places.
    expect(checks()[0]).toMatchObject({ targets: [BELOW, 'below:L2:1', 'n4', 'n3'] });
    let dto = await view(checks()[0]!.id);
    for (const how of ['wrong', 'idk', 'wrong', 'wrong'] as How[]) dto = await answer(dto, how);
    expect(gapJobs()).toHaveLength(1);
    await services.jobs.idle();
    expect(mappings('L1')).toBe(1);
    expect(gaps().map((g) => [g.assumedId, g.status, g.nodeKeys])).toEqual([
      [BELOW, 'planned', ['n11']],
      ['below:L2:1', 'planned', ['n9']],
    ]);
    // Both lessons come before the unit, in the earlier level's own order.
    expect(planOf(skill.id, 'L1')).toEqual([['n9'], ['n11']]);
    expect(dto.result!.below!.gaps).toHaveLength(2);
  });
});

describe('while the earlier level is being mapped', () => {
  /** A gap found with no AI calls left today: the mapping waits, and so does the unit. */
  async function gapUnderLimit() {
    const made = await withCheck();
    await finish(made.first);
    let dto = await view(made.checkId);
    dto = await answer(dto, 'wrong');
    dto = await answer(dto, 'wrong');
    // The last answer is typed, so code checks it and no call is needed.
    cap(services.budget.usageToday().calls);
    dto = await answer(dto, 'wrong');
    await services.jobs.idle();
    return { ...made, dto };
  }
  const unitLesson = (skillId: string, unit: string) => lessonRows(skillId).find((l) => l.unitId === unit)!;

  it('waits for the daily limit like any job: nothing is sent, the unit waits, and the learner is told', async () => {
    const { skill, unit, checkId } = await gapUnderLimit();
    expect(gapJobs()).toMatchObject([{ status: 'paused', usedCalls: 0 }]);
    expect(mappings('L1')).toBe(0);
    expect(gaps()).toMatchObject([{ status: 'waiting' }]);
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    // The unit's lesson is not written, and cannot be asked for by hand: the line says what it waits for.
    expect(unitLesson(skill.id, unit)).toMatchObject({ status: 'queued', currentVersionId: null });
    expect(db().select().from(generationJobs).all().filter((j) => j.refId === unitLesson(skill.id, unit).id)).toEqual([]);
    const refused = await post(`/api/skills/${skill.id}/lessons/${unitLesson(skill.id, unit).id}/generate`);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toContain('from an earlier level');
    // Today and the course page say so, and the check's page offers no "being written" lesson.
    expect((await today()).unitChecks).toMatchObject([{ id: checkId, gaps: [{ stage: 'preparing', waitingFor: 'limit', statement: DEMO_ASSUMED }] }]);
    expect((await detail(skill.id)).unitChecks[0]!.gaps).toMatchObject([{ stage: 'preparing', waitingFor: 'limit' }]);
    expect((await view(checkId)).nextLesson).toBeNull();
    // Looking does not drop it while its job is only waiting.
    expect(gaps()).toMatchObject([{ status: 'waiting' }]);
    // Never in a Quick session.
    expect((await today('quick')).unitChecks).toEqual([]);

    // The limit lifts: the level is mapped, the lesson for the gap is written, and the unit goes on after it.
    cap(5000);
    services.jobs.resumePaused();
    await services.jobs.idle();
    expect(gapJobs()).toMatchObject([{ status: 'succeeded' }]);
    expect(mappings('L1')).toBe(1);
    expect(gaps()).toMatchObject([{ status: 'planned', nodeKeys: ['n11'] }]);
    expect(lessonRows(skill.id)[0]).toMatchObject({ nodeKeys: ['n11'], status: 'ready' });
    expect((await view(checkId)).nextLesson).toMatchObject({ id: lessonRows(skill.id)[0]!.id, status: 'ready' });
  });

  it('lets the learner go on without it: the gap is dropped, nothing is mapped, and the unit\'s lesson is written', async () => {
    const { skill, unit, checkId } = await gapUnderLimit();
    cap(5000);
    const gapId = gaps()[0]!.id;
    const res = await post(`/api/unit-checks/${checkId}/gaps/${gapId}/skip`);
    expect(res.status).toBe(200);
    const dto: UnitCheckDto = await res.json();
    expect(dto.result!.below!.gaps).toMatchObject([{ stage: 'dropped', reason: 'learner', lessons: [] }]);
    expect(gaps()).toMatchObject([{ status: 'dropped', reason: 'learner' }]);
    await services.jobs.idle();
    // Nothing is mapped for nothing.
    expect(gapJobs()).toMatchObject([{ status: 'cancelled' }]);
    expect(mappings('L1')).toBe(0);
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    expect(unitLesson(skill.id, unit)).toMatchObject({ status: 'ready', nodeKeys: ['n3', 'n4'] });
    expect((await today()).unitChecks).toEqual([]);
    // Once only, and never asked again.
    expect((await post(`/api/unit-checks/${checkId}/gaps/${gapId}/skip`)).status).toBe(409);
    for (const u of db().select().from(units).all()) expect(unitCheckPlan(db(), skill.id, u.id).assumed).toEqual([]);
  });

  it('drops the gap when the earlier level cannot be mapped, and the unit goes on as planned', async () => {
    const { skill, first, unit, checkId } = await withCheck();
    await finish(first);
    const fixtures = services.mock as unknown as { fixtures: Record<string, unknown> };
    fixtures.fixtures['course.map'] = () => ({ wrong_field: 1 });
    const dto = await take(checkId, 'wrong', 'wrong', 'wrong');
    expect(dto.result!.below!.gaps).toMatchObject([{ stage: 'preparing' }]);
    await services.jobs.idle();
    expect(gapJobs()).toMatchObject([{ status: 'failed' }]);
    expect(gaps()).toMatchObject([{ status: 'dropped', reason: 'not_mapped' }]);
    expect(levelOf(skill.id, 'L1').mapState).toBe('outline');
    expect(unitLesson(skill.id, unit)).toMatchObject({ status: 'ready' });
    expect((await view(checkId)).result!.below!.gaps).toMatchObject([{ stage: 'dropped', reason: 'not_mapped' }]);
    // A failed mapping of an earlier level is not shown as the course's own level having failed.
    expect((await detail(skill.id)).job?.kind).not.toBe('course.gap');
  });

  it('is not held for ever when nothing is mapping the level any more: the next look drops the gap', async () => {
    const { skill, unit } = await gapUnderLimit();
    // The job is gone in a way it could not tidy up after.
    db().delete(generationJobs).where(eq(generationJobs.kind, 'course.gap')).run();
    cap(5000);
    expect((await detail(skill.id)).unitChecks[0]!.gaps).toMatchObject([{ stage: 'dropped', reason: 'not_mapped' }]);
    await services.jobs.idle();
    expect(unitLesson(skill.id, unit)).toMatchObject({ status: 'ready' });
  });

  it('goes with its skill, and stops the mapping', async () => {
    const { skill } = await gapUnderLimit();
    expect((await call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(gaps()).toEqual([]);
    expect(gapJobs()).toEqual([]);
  });
});

describe('who a gap belongs to, and what goes with a profile', () => {
  it('cannot be seen or acted on by another profile', async () => {
    const { skill, checkId } = await withCheck();
    cap(services.budget.usageToday().calls + 2);
    await take(checkId, 'wrong', 'idk', 'wrong');
    await services.jobs.idle();
    const gapId = gaps()[0]!.id;
    expect(gaps()[0]!.status).toBe('waiting');
    const other = await newProfile('Grace');
    expect((await call(`/api/unit-checks/${checkId}`, { profile: other })).status).toBe(404);
    expect((await post(`/api/unit-checks/${checkId}/gaps/${gapId}/skip`, {}, other)).status).toBe(404);
    expect((await call(`/api/skills/${skill.id}`, { profile: other })).status).toBe(404);
    expect((await today('standard', other)).unitChecks).toEqual([]);
    expect((await post(`/api/unit-checks/${checkId}/gaps/${gapId}/skip`, {}, undefined)).status).toBe(200);
    // A gap of another check, or one that does not exist, is not found either.
    expect((await post(`/api/unit-checks/${checkId}/gaps/nope/skip`)).status).toBe(404);
    expect(gaps()[0]).toMatchObject({ status: 'dropped', reason: 'learner' });
  });

  it('is carried by an export and an import, with the lesson it led to, and goes when the profile is deleted', async () => {
    const { skill, first, checkId } = await withCheck();
    await take(checkId, 'wrong', 'right', 'wrong');
    await services.jobs.idle();
    await finish(first);
    const before = await view(checkId);
    const exported = async (): Promise<ProfileExportDto> => (await call(`/api/profiles/${profileId}/export`)).json();
    const file = (await exported()).json;
    expect(file.tables.level_gaps).toMatchObject([{ assumed_id: BELOW, status: 'planned', node_keys_json: '["n11"]' }]);
    expect(JSON.parse(String(file.tables.unit_checks![0]!.assumed_json))).toMatchObject([{ id: BELOW, belowLevelKey: 'L1' }]);
    expect((file.tables.levels ?? []).some((l) => String(l.assumed_cover_json ?? '').includes(BELOW))).toBe(true);

    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    expect(gaps()).toEqual([]);
    const res = await post('/api/profiles/import', file);
    expect(res.status).toBe(201);
    expect((await exported()).json.tables).toEqual(file.tables);
    // Everything is where it was: what is gone over first, its lesson ahead of the unit, and what was set aside.
    expect(await view(checkId)).toMatchObject({ result: { below: before.result!.below } });
    expect(lessonRows(skill.id)[0]).toMatchObject({ nodeKeys: ['n11'], status: 'ready' });
    expect(nodeOf('n12').retired).toMatchObject({ reason: 'below_start' });
    await finish(lessonRows(skill.id)[0]!.id);
    expect((await view(checkId)).result!.below!.gaps).toMatchObject([{ stage: 'done' }]);
  });

  it('carries a gap that is still waiting, too', async () => {
    const { checkId } = await withCheck();
    cap(services.budget.usageToday().calls + 2);
    await take(checkId, 'wrong', 'idk', 'wrong');
    await services.jobs.idle();
    expect(gapJobs()).toMatchObject([{ status: 'paused' }]);
    const file = ((await (await call(`/api/profiles/${profileId}/export`)).json()) as ProfileExportDto).json;
    expect(file.tables.level_gaps).toMatchObject([{ status: 'waiting' }]);
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    cap(5000);
    expect((await post('/api/profiles/import', file)).status).toBe(201);
    expect(gaps()).toMatchObject([{ status: 'waiting' }]);
    // The learner is never stuck with it: they can go on without it straight away.
    expect((await post(`/api/unit-checks/${checkId}/gaps/${gaps()[0]!.id}/skip`)).status).toBe(200);
    expect(gaps()).toMatchObject([{ status: 'dropped', reason: 'learner' }]);
  });
});

describe('a course made before this change', () => {
  it('gets none of it for a check that was made the old way, and asks from its next check on', async () => {
    const skill = await course();
    const [first, second] = lessonRows(skill.id);
    // As an older build left it: a check for the second unit that asks about the unit's own concepts only.
    await start(first!.id);
    await services.jobs.idle();
    const old = checks()[0]!;
    db().delete(unitChecks).where(eq(unitChecks.id, old.id)).run();
    db().delete(contentVersions).where(eq(contentVersions.ownerId, old.id)).run();
    const made = db().transaction((tx) => createUnitCheck(tx, { skillId: skill.id, unitId: second!.unitId }, profileId, ['n4', 'n3'], Date.now()));
    services.jobs.enqueue({ kind: 'placement.pretest', profileId, ref: { kind: 'unit_check', id: made.id }, params: { skillId: skill.id }, priority: 1, reservedCalls: 9 });
    await services.jobs.idle();
    expect(checks()[0]).toMatchObject({ status: 'ready', targets: ['n4', 'n3'], assumed: null });
    let dto = await view(made.id);
    expect(dto).toMatchObject({ questions: 2, asksBelow: false });
    dto = await answer(dto, 'right');
    dto = await answer(dto, 'wrong');
    // Exactly as before: what is known, what is taught, nothing about an earlier level.
    expect(dto.result).toMatchObject({ brief: [{ key: 'n4' }], full: [{ key: 'n3' }], below: null });
    expect(checks()[0]!.result).toEqual({ known: ['n4'], teach: ['n3'], stoppedEarly: false });
    expect(gaps()).toEqual([]);
    expect(gapJobs()).toEqual([]);
    await services.jobs.idle();
    expect(planOf(skill.id, 'L2')).toEqual([['n1', 'n2'], ['n3']]);
    expect((await detail(skill.id)).unitChecks).toMatchObject([{ gaps: [] }]);

    // Its next check asks what its level takes for granted. Here that is the third level's first unit.
    db().update(levels).set({ assumedPrerequisites: [{ level_id: 'L1', strand: 'ideas', description_md: 'Saying what a percentage is.' }] }).where(eq(levels.id, levelOf(skill.id, 'L3').id)).run();
    await finish(first!.id);
    await start(lessonRows(skill.id).find((l) => l.unitId === second!.unitId)!.id);
    await services.jobs.idle();
    // n5 builds on n4, which the learner showed they know: it is asked too, after the statement.
    expect(checks()[1]).toMatchObject({ status: 'ready', targets: ['below:L3:0', 'n6', 'n5'] });
  });
});

describe('replanning and "I already know this" after a gap', () => {
  it('lets the learner skip what is gone over by proving it, and the unit then goes on', async () => {
    const { skill, first, unit, checkId } = await withCheck();
    await take(checkId, 'wrong', 'wrong', 'wrong');
    await services.jobs.idle();
    await finish(first);
    // The unit ended, so the plan was looked at by itself; that look is closed before the learner asks.
    await services.jobs.idle();
    expect((await post(`/api/skills/${skill.id}/replan`, { request: 'I already know this, can I skip it?' })).status).toBe(201);
    await services.jobs.idle();
    let dto: ReplanDto = await (await call(`/api/skills/${skill.id}/replan`)).json();
    // The first thing still ahead is what is gone over for the gap.
    expect(dto.actions).toMatchObject([{ kind: 'skip_with_proof' }]);
    dto = await (await post(`/api/skills/${skill.id}/replan/${dto.id}/actions/0`, { decision: 'accept' })).json();
    for (let i = 0; i < 2; i++) dto = await (await post(`/api/skills/${skill.id}/replan/${dto.id}/actions/0/answer`, { itemId: dto.actions[0]!.proof!.current!.id, response: { type: 'free_recall', text: FULL } })).json();
    expect(dto.actions[0]).toMatchObject({ state: 'applied' });
    await services.jobs.idle();
    expect(nodeOf('n11')).toMatchObject({ state: 'retired', retired: { reason: 'skipped_with_proof' } });
    expect(planOf(skill.id, 'L1')).toEqual([]);
    // Nothing is left to go over, so the gap is behind the learner and the unit carries on.
    expect((await view(checkId)).result!.below!.gaps).toMatchObject([{ stage: 'done', lessons: [] }]);
    expect((await today()).unitChecks).toEqual([]);
    // Its lesson was written by itself, as the next one the learner reaches.
    expect(lessonRows(skill.id).find((l) => l.unitId === unit)).toMatchObject({ status: 'ready' });
    // What was set aside stays set aside, and the statement is not asked again.
    expect(nodeOf('n12').retired).toMatchObject({ reason: 'below_start' });
    for (const u of db().select().from(units).all()) expect(unitCheckPlan(db(), skill.id, u.id).assumed).toEqual([]);
  });

  it('does not undo a gap when the plan is changed: its lesson stays ahead of the unit, and a missed method stays at the lowest rung', async () => {
    // Short sessions: every concept has a lesson of its own.
    const { skill, checkId } = await withCheck(20);
    await take(checkId, 'wrong', 'idk', 'idk');
    await services.jobs.idle();
    expect(lessonRows(skill.id).slice(0, 5).map((l) => l.nodeKeys)).toEqual([['n11'], ['n1'], ['n2'], ['n3'], ['n4']]);
    // "Cover these in one lesson", for a learner who is doing well: the unit's two lessons are joined.
    db().transaction((tx) => applyAction(tx, skill.id, { action: 'compress', node_ids: ['n3', 'n4'], target_lessons: 1, reason: 'x', evidence: ['y'] }, services.now()));
    const rows = lessonRows(skill.id);
    expect(rows.slice(0, 4).map((l) => l.nodeKeys)).toEqual([['n11'], ['n1'], ['n2'], ['n3', 'n4']]);
    expect(gaps()).toMatchObject([{ status: 'planned', nodeKeys: ['n11'] }]);
    expect(rows[0]!.teachingPlan).toMatchObject([{ node_id: 'n11', ladder_start: 'L1' }]);
    // The concepts that were set aside are not among what the replanner may change.
    const eligible = courseShape(db(), skill.id).eligible;
    expect(eligible.has('n11')).toBe(true);
    for (const key of ['n9', 'n10', 'n12']) expect(eligible.has(key)).toBe(false);
  });
});

describe('whatever the answers, with a gap in the picture', () => {
  const HOWS: How[] = ['right', 'wrong', 'idk'];
  // Every way of answering the three questions, and every way of leaving before, between or after them.
  const paths: (How | 'leave')[][] = [
    ['leave'],
    ...HOWS.map((a): (How | 'leave')[] => [a, 'leave']),
    ...HOWS.flatMap((a) => HOWS.map((b): (How | 'leave')[] => [a, b, 'leave'])),
    ...HOWS.flatMap((a) => HOWS.flatMap((b) => HOWS.map((c): (How | 'leave')[] => [a, b, c]))),
  ];
  it.each(paths.map((p) => [p.join(', '), p] as const))('no concept is left both untaught and unchecked (%s)', async (_name, path) => {
    const { skill, first, unit, checkId } = await withCheck();
    await finish(first);
    let dto = await view(checkId);
    for (const step of path) dto = step === 'leave' ? await (await post(`/api/unit-checks/${checkId}/leave`)).json() : await answer(dto, step);
    expect(['done', 'passed_over']).toContain(dto.status);
    await services.jobs.idle();
    const answers = checks()[0]!.status === 'done' ? checks()[0]!.answers : [];
    const known = answers.filter((a) => a.outcome === 'known').map((a) => a.nodeKey);
    const below = answers.find((a) => a.nodeKey === BELOW)?.outcome;
    const planned = lessonRows(skill.id).flatMap((l) => l.nodeKeys);

    // The unit's own concepts: exactly one of the two, taught in a lesson, or known with a review to prove it.
    for (const key of ['n3', 'n4']) {
      const taught = planned.includes(key);
      const checked = known.includes(key) && db().select().from(reviewCards).all().some((c) => c.nodeKey === key);
      expect([key, taught, checked]).toEqual([key, !checked, checked]);
    }
    // The statement about the earlier level: a miss has its concept taught before the unit; anything else maps nothing.
    const missed = below === 'missed' || below === 'idk';
    expect(levelOf(skill.id, 'L1').mapState).toBe(missed ? 'mapped' : 'outline');
    expect(mappings('L1')).toBe(missed ? 1 : 0);
    if (missed) {
      expect(gaps()).toMatchObject([{ status: 'planned', nodeKeys: ['n11'] }]);
      const rows = lessonRows(skill.id);
      const gapAt = rows.findIndex((l) => l.nodeKeys.includes('n11'));
      const unitAt = rows.findIndex((l) => l.unitId === unit);
      expect(gapAt).toBeGreaterThanOrEqual(0);
      // Before the unit, when the unit still has a lesson (it has none when both its concepts were known).
      if (unitAt !== -1) expect(gapAt).toBeLessThan(unitAt);
      expect(rows[gapAt]!.status).toBe('ready');
    } else {
      expect(gaps().filter((g) => g.status !== 'known')).toEqual([]);
      expect(gaps().length).toBe(below === 'known' ? 1 : 0);
    }
    // Every concept of the course is either in exactly one lesson, known with a review, or set aside beneath the start.
    for (const n of db().select().from(nodes).all()) {
      const lessonsWith = planned.filter((k) => k === n.nodeKey).length;
      const setAside = n.state === 'retired' && n.retired?.reason === 'below_start';
      const checked = known.includes(n.nodeKey);
      expect([n.nodeKey, lessonsWith + Number(setAside) + Number(checked)]).toEqual([n.nodeKey, 1]);
    }
    // Nothing a lesson's concept builds on comes after it.
    for (const key of planned) for (const p of nodeOf(key).edges.requires) if (planned.includes(p)) expect(planned.indexOf(p)).toBeLessThan(planned.indexOf(key));
    // Nothing waits for ever: the lesson the learner reaches next is written.
    const next = lessonRows(skill.id).find((l) => l.status !== 'done');
    expect(next?.status).toBe('ready');
  });
});
