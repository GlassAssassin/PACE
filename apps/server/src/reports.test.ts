import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { demoLesson, MockAdapter } from '@pace/ai';
import { resolvePaths, type LessonAction, type LessonOutput, type LessonPlayDto, type ReportDto, type ReviewPlayDto, type SkillDetailDto, type SkillInput, type StepView, type TodayDto } from '@pace/core';
import { contentVersions, engineConfig, eq, generationJobs, lessonProgress, lessons, reports, reviewCards, reviewSessions } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const DAY = 86_400_000;
const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
let services: Services;
let app: Hono;
let profileId: string;
let mock: MockAdapter;
/** When set, every lesson the mock writes is unusable, so a rewrite cannot pass. */
let breakLessons = false;
/** Runs once, in the middle of the next lesson-writing call: stands in for something that happens while the model is working. */
let duringNextBuild: (() => void) | null = null;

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
/** Plays a lesson with the scripted learner until `stop` says so (or to the end). */
async function playTo(lessonId: string, stop: (v: StepView) => boolean = () => false): Promise<LessonPlayDto> {
  let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
  const body = bodyOf(lessonId);
  for (let i = 0; i < 300 && !dto.view!.completed && !stop(current(dto)); i++) {
    const res = await post(`/api/lessons/${lessonId}/act`, { action: botAction(current(dto), body) satisfies LessonAction });
    expect(res.status).toBe(200);
    dto = await res.json();
  }
  return dto;
}
const report = (path: string, body: unknown) => post(path, body);
const listed = async (profile?: string): Promise<ReportDto[]> => (await call('/api/reports', profile ? { profile } : {})).json();
const stored = () => services.db.select().from(reports).all();

beforeEach(async () => {
  breakLessons = false;
  duringNextBuild = null;
  mock = new MockAdapter({
    fixtures: {
      'lesson.build': (input) => {
        const during = duringNextBuild;
        duringNextBuild = null;
        during?.();
        return breakLessons ? { nonsense: true } : demoLesson(input);
      },
    },
  });
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-reports-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('Report a problem', () => {
  it('keeps a report on a lesson question, with a case that leaves the learner\'s own words out', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    // Answer a practice question, so there is an answer and a grade to leave out or include.
    let dto = await playTo(lessonId, (v) => v.type === 'exercise');
    const step = current(dto);
    const answered = await post(`/api/lessons/${lessonId}/act`, { action: botAction(step, bodyOf(lessonId)) });
    expect(answered.status).toBe(200);
    dto = await answered.json();

    const res = await report(`/api/lessons/${lessonId}/report`, { stepId: step.id, reason: 'wrong_answer', note: 'I typed 12 and it said no. My name is Ada.' });
    expect(res.status).toBe(201);
    const made: ReportDto = await res.json();
    expect(made).toMatchObject({ surface: 'lesson', reason: 'wrong_answer', status: 'open', includeAnswer: false, skillTitle: skill.title, lessonTitle: expect.any(String), excerpt: expect.any(String) });

    const row = stored()[0]!;
    expect(row).toMatchObject({ profileId, skillId: skill.id, lessonId, surface: 'lesson', nodeKey: step.nodeKey, note: 'I typed 12 and it said no. My name is Ada.' });
    // The case holds the question as it was generated, key included, and how it was graded.
    const exercise = bodyOf(lessonId).exercises.find((e) => e.id === row.itemId)!;
    expect(row.evalCase).toMatchObject({ version: 1, surface: 'lesson', reason: 'wrong_answer', content: { kind: 'exercise', versionId: row.contentVersionId, itemId: exercise.id }, learner: null });
    expect(row.evalCase.content.item).toEqual(exercise);
    expect(row.evalCase.grading).toMatchObject({ grade: expect.any(String) });
    // Nothing the learner wrote is in it.
    expect(JSON.stringify(row.evalCase)).not.toContain('Ada');

    // With "Include my answer", their answer, their note and the grader's line about it are kept too.
    await report(`/api/lessons/${lessonId}/report`, { stepId: step.id, reason: 'unclear', note: 'The wording.', includeAnswer: true });
    const second = stored().find((r) => r.reason === 'unclear')!;
    expect(second.evalCase.learner).toMatchObject({ note: 'The wording.' });
    expect(second.evalCase.learner!.answer).not.toBeNull();
    // The list shows the question, never its key.
    const list = await listed();
    expect(list).toHaveLength(2);
    expect(JSON.stringify(list)).not.toContain('"answer"');
  });

  it('reports a passage or a whole lesson, and refuses what it cannot place', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const dto = await playTo(lessonId, (v) => v.type === 'predict');
    const step = current(dto);
    expect((await report(`/api/lessons/${lessonId}/report`, { stepId: step.id, reason: 'unclear' })).status).toBe(201);
    expect(stored()[0]!.evalCase).toMatchObject({ content: { kind: 'segment', item: { kind: 'predict' } }, grading: null, learner: null });
    expect((await report(`/api/lessons/${lessonId}/report`, { reason: 'off_level', note: 'Too easy overall.' })).status).toBe(201);
    const whole = stored().find((r) => r.reason === 'off_level')!;
    expect(whole).toMatchObject({ itemId: null, nodeKey: null, evalCase: { content: { kind: 'lesson', itemId: null }, learner: null } });
    // The case for a whole lesson holds the lesson as it was written; the list still shows no content.
    expect(whole.evalCase.content.item).toEqual(bodyOf(lessonId));
    expect((await listed()).find((r) => r.reason === 'off_level')).toMatchObject({ excerpt: null });

    expect((await report(`/api/lessons/${lessonId}/report`, { stepId: 'nope', reason: 'broken' })).status).toBe(400);
    expect((await report(`/api/lessons/${lessonId}/report`, { stepId: step.id, reason: 'bored' })).status).toBe(400);
    expect((await report(`/api/lessons/${lessonId}/report`, { stepId: step.id, reason: 'other', note: 'x'.repeat(1001) })).status).toBe(400);
    expect((await report('/api/lessons/none/report', { reason: 'broken' })).status).toBe(404);
    // Another profile can neither report on this lesson nor see or remove these reports.
    const other = await newProfile('Grace');
    expect((await call(`/api/lessons/${lessonId}/report`, { method: 'POST', profile: other, body: JSON.stringify({ reason: 'broken' }) })).status).toBe(404);
    expect(await listed(other)).toEqual([]);
    expect((await call(`/api/reports/${stored()[0]!.id}`, { method: 'DELETE', profile: other })).status).toBe(404);
    expect(stored()).toHaveLength(2);
  });

  it('sets a reported review card aside, moves the sitting on, and brings the card back if the report is withdrawn', async () => {
    const skill = await course();
    await playTo(skill.lessons[0]!.id);
    await services.jobs.idle();
    services.clock.offsetMs += 3 * DAY;
    const today: TodayDto = await (await call('/api/today')).json();
    expect(today.reviews.count).toBeGreaterThan(1);
    let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).json();
    const first = sitting.view.current!;
    const cardId = first.id.slice(0, first.id.lastIndexOf('.'));
    const total = sitting.view.total;

    const res = await report(`/api/reviews/${sitting.id}/report`, { reason: 'broken', note: 'The question is cut off.' });
    expect(res.status).toBe(201);
    sitting = await res.json();
    // The sitting carries on with the next card, one shorter.
    expect(sitting.view.current!.id).not.toBe(first.id);
    expect(sitting.view.total).toBe(total - 1);
    expect(services.db.select().from(reviewCards).where(eq(reviewCards.id, cardId)).get()).toMatchObject({ suspended: true });
    expect(stored()[0]).toMatchObject({ surface: 'review', lessonId: null, reason: 'broken', evalCase: { content: { kind: 'review_item' }, learner: null } });
    // It is not counted as due, today or later.
    const after: TodayDto = await (await call('/api/today')).json();
    expect(after.reviews.count).toBe(today.reviews.count - 1);

    // Withdrawing the report puts the card back in rotation.
    const list = await listed();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ surface: 'review', lessonTitle: null, skillTitle: skill.title });
    expect((await call(`/api/reports/${list[0]!.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(stored()).toHaveLength(0);
    expect(services.db.select().from(reviewCards).where(eq(reviewCards.id, cardId)).get()).toMatchObject({ suspended: false });

    // The card is due again, but it does not come back into the sitting it was reported from.
    const resumed: ReviewPlayDto = await (await call(`/api/reviews/${sitting.id}`)).json();
    expect(resumed.view.total).toBe(total - 1);
    expect(resumed.view.current!.id).toBe(sitting.view.current!.id);

    // A finished sitting has nothing on screen to report.
    await post(`/api/reviews/${sitting.id}/end`);
    expect((await report(`/api/reviews/${sitting.id}/report`, { reason: 'broken' })).status).toBe(409);
    expect((await report('/api/reviews/none/report', { reason: 'broken' })).status).toBe(404);
  });

  it('ends a sitting whose only remaining card is reported, and keeps it ended when the report is withdrawn', async () => {
    const skill = await course();
    await playTo(skill.lessons[0]!.id);
    await services.jobs.idle();
    services.clock.offsetMs += 3 * DAY;
    let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).json();
    // Miss the first card, so a second try is queued behind the others, then report every card in turn.
    sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action: { type: 'answer', text: '' } })).json();
    sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action: { type: 'confidence', value: 25 } })).json();
    expect(sitting.view.current!.result).toMatchObject({ askAgain: true });
    for (let i = 0; i < 10 && sitting.view.current; i++) sitting = await (await report(`/api/reviews/${sitting.id}/report`, { reason: 'unclear' })).json();
    expect(sitting).toMatchObject({ ended: true, view: { current: null, completed: true } });
    expect(services.db.select().from(reviewSessions).where(eq(reviewSessions.id, sitting.id)).get()!.endedAt).not.toBeNull();
    // Today no longer offers to carry on with it.
    expect(((await (await call('/api/today')).json()) as TodayDto).reviews.session).toBeNull();

    for (const r of await listed()) expect((await call(`/api/reports/${r.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(services.db.select().from(reviewCards).all().every((card) => !card.suspended)).toBe(true);
    const again: ReviewPlayDto = await (await call(`/api/reviews/${sitting.id}`)).json();
    expect(again).toMatchObject({ ended: true, view: { current: null } });
    // The cards are simply due again, for a new sitting.
    expect(((await (await call('/api/today')).json()) as TodayDto).reviews).toMatchObject({ session: null });
    expect(((await (await call('/api/today')).json()) as TodayDto).reviews.count).toBeGreaterThan(0);
  });

  it('deletes a skill\'s reports with the skill', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    await post(`/api/lessons/${lessonId}/start`);
    await report(`/api/lessons/${lessonId}/report`, { reason: 'other', note: 'Just testing.' });
    expect(stored()).toHaveLength(1);
    expect((await call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(stored()).toHaveLength(0);
  });
  describe('rewriting what was reported', () => {
    const lessonRow = (id: string) => services.db.select().from(lessons).where(eq(lessons.id, id)).get()!;
    const versionsOf = (id: string) => services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, id)).all();
    const builds = () => mock.requests.filter((r) => r.taskId === 'lesson.build');

    it('writes a reported lesson again through the same checks, and closes the report when it is published', async () => {
      const skill = await course();
      const lessonId = skill.lessons[0]!.id;
      await playTo(lessonId);
      await services.jobs.idle();
      const before = lessonRow(lessonId);
      expect(before.status).toBe('done');
      const step = (await (await post(`/api/lessons/${lessonId}/start`)).json() as LessonPlayDto).view!.steps.find((v) => v.type === 'exercise')!;
      const written = builds().length;
      const verified = mock.requests.filter((r) => r.taskId === 'content.verify').length;

      const made: ReportDto = await (await report(`/api/lessons/${lessonId}/report`, { stepId: step.id, reason: 'wrong_answer', note: 'The key says 12; it is 15.' })).json();
      // Reported, and the rewrite is under way; the lesson the learner has is untouched meanwhile.
      expect(made).toMatchObject({ status: 'open', rewrite: 'writing' });
      expect(lessonRow(lessonId)).toMatchObject({ status: 'done', currentVersionId: before.currentVersionId });
      await services.jobs.idle();

      // One new version, written with what was reported, solved blind and reviewed like any lesson.
      expect(builds()).toHaveLength(written + 1);
      expect(mock.requests.filter((r) => r.taskId === 'content.verify').length).toBe(verified + 2);
      const told = JSON.parse(builds().at(-1)!.inputJson).reported_problems;
      expect(told).toEqual([{ about: 'exercise', node_id: step.nodeKey, reason: 'wrong_answer', note: 'The key says 12; it is 15.', was: expect.any(String) }]);
      const after = lessonRow(lessonId);
      expect(after.status).toBe('done');
      expect(after.currentVersionId).not.toBe(before.currentVersionId);
      const versions = versionsOf(lessonId);
      expect(versions.find((v) => v.id === before.currentVersionId)!.status).toBe('superseded');
      expect(versions.find((v) => v.id === after.currentVersionId)!.status).toBe('published');
      // The report is closed and says which version answered it.
      expect(stored()[0]).toMatchObject({ status: 'replaced', replacementVersionId: after.currentVersionId });
      expect((await listed())[0]).toMatchObject({ status: 'replaced', rewrite: 'done' });
      // A lesson written for the first time is told of no reports.
      expect(JSON.parse(builds()[0]!.inputJson).reported_problems).toBeNull();
      // Nothing is left to rewrite, and asking again says so.
      expect((await post(`/api/reports/${made.id}/rewrite`)).status).toBe(409);
      // Deleting an answered report removes it and nothing else.
      expect((await call(`/api/reports/${made.id}`, { method: 'DELETE' })).status).toBe(200);
      expect(lessonRow(lessonId).currentVersionId).toBe(after.currentVersionId);
    });

    it('brings a reported review card back with the rewritten question, its schedule untouched', async () => {
      const skill = await course();
      const lessonId = skill.lessons[0]!.id;
      await playTo(lessonId);
      await services.jobs.idle();
      services.clock.offsetMs += 3 * DAY;
      let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).json();
      const first = sitting.view.current!;
      const cardId = first.id.slice(0, first.id.lastIndexOf('.'));
      const card = () => services.db.select().from(reviewCards).where(eq(reviewCards.id, cardId)).get()!;
      const was = card();
      const due: TodayDto = await (await call('/api/today')).json();

      sitting = await (await report(`/api/reviews/${sitting.id}/report`, { reason: 'unclear', note: 'Which rate?' })).json();
      expect(card().suspended).toBe(true);
      expect((await listed())[0]).toMatchObject({ surface: 'review', rewrite: 'writing' });
      await services.jobs.idle();

      // The card asks the new version's question for the same idea; when it is due has not moved.
      const now = card();
      const current = lessonRow(lessonId).currentVersionId!;
      expect(now).toMatchObject({ suspended: false, contentVersionId: current, nodeKey: was.nodeKey, dueAt: was.dueAt, reviewsDone: was.reviewsDone });
      expect(now.contentVersionId).not.toBe(was.contentVersionId);
      const body = services.db.select().from(contentVersions).where(eq(contentVersions.id, current)).get()!.body as LessonOutput;
      expect(body.review_items.find((r) => r.id === now.reviewItemId)).toMatchObject({ node_id: was.nodeKey });
      expect(now.fsrs).toEqual(was.fsrs);
      // Every card of that lesson follows the new version, not only the reported one.
      expect(services.db.select().from(reviewCards).all().every((c) => c.contentVersionId === current)).toBe(true);
      expect(stored()[0]).toMatchObject({ status: 'replaced', replacementVersionId: current });
      // It is due again, but stays out of the sitting it was reported from.
      const resumed: ReviewPlayDto = await (await call(`/api/reviews/${sitting.id}`)).json();
      expect(resumed.view.total).toBe(sitting.view.total);
      await post(`/api/reviews/${sitting.id}/end`);
      expect(((await (await call('/api/today')).json()) as TodayDto).reviews.count).toBe(due.reviews.count);
      // Deleting the answered report leaves the card as it is.
      expect((await call(`/api/reports/${stored()[0]!.id}`, { method: 'DELETE' })).status).toBe(200);
      expect(card()).toMatchObject({ suspended: false, contentVersionId: current });
    });

    it('leaves everything as it was when a rewrite does not pass, and tries again when asked', async () => {
      const skill = await course();
      const lessonId = skill.lessons[0]!.id;
      await playTo(lessonId);
      await services.jobs.idle();
      services.clock.offsetMs += 3 * DAY;
      const sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).json();
      const cardId = sitting.view.current!.id.slice(0, sitting.view.current!.id.lastIndexOf('.'));
      const before = lessonRow(lessonId);

      breakLessons = true;
      await report(`/api/reviews/${sitting.id}/report`, { reason: 'broken' });
      await services.jobs.idle();
      // The lesson the learner has is still the published one, and the card stays set aside.
      expect(lessonRow(lessonId)).toMatchObject({ status: 'done', currentVersionId: before.currentVersionId, failure: null });
      expect(versionsOf(lessonId).find((v) => v.id === before.currentVersionId)!.status).toBe('published');
      expect(services.db.select().from(reviewCards).where(eq(reviewCards.id, cardId)).get()).toMatchObject({ suspended: true });
      const failed = (await listed())[0]!;
      expect(failed).toMatchObject({ status: 'open', rewrite: 'failed' });
      // The course page shows nothing about it: a rewrite is not the lesson's own writing job.
      const detail: SkillDetailDto = await (await call(`/api/skills/${skill.id}`)).json();
      expect(detail.lessons[0]).toMatchObject({ status: 'done', failure: null });

      // Another report on the same lesson the same day does not start a second rewrite by itself.
      breakLessons = false;
      const jobs = () => services.db.select().from(generationJobs).all().filter((j) => j.kind === 'lesson.rewrite').length;
      const count = jobs();
      await report(`/api/lessons/${lessonId}/report`, { reason: 'other', note: 'And the title is odd.' });
      await services.jobs.idle();
      expect(jobs()).toBe(count);
      expect((await listed()).every((r) => r.status === 'open')).toBe(true);
      // Another profile cannot ask for it.
      const other = await newProfile('Grace');
      expect((await call(`/api/reports/${failed.id}/rewrite`, { method: 'POST', profile: other, body: '{}' })).status).toBe(404);
      expect((await post('/api/reports/none/rewrite')).status).toBe(404);

      // Asked for, it runs again, is told of both reports, and answers both.
      expect((await post(`/api/reports/${failed.id}/rewrite`)).status).toBe(200);
      expect((await post(`/api/reports/${failed.id}/rewrite`)).status).toBe(409);
      await services.jobs.idle();
      expect(JSON.parse(builds().at(-1)!.inputJson).reported_problems.map((r: { reason: string }) => r.reason)).toEqual(['broken', 'other']);
      expect(stored().map((r) => r.status)).toEqual(['replaced', 'replaced']);
      expect(services.db.select().from(reviewCards).where(eq(reviewCards.id, cardId)).get()).toMatchObject({ suspended: false, contentVersionId: lessonRow(lessonId).currentVersionId });
    });

    it('does not disturb a lesson that is still being taken, and its ideas are reviewed with the rewritten questions', async () => {
      const skill = await course();
      const lessonId = skill.lessons[0]!.id;
      let dto = await playTo(lessonId, (v) => v.type === 'exercise');
      const step = current(dto);
      const taking = lessonRow(lessonId).currentVersionId!;
      await report(`/api/lessons/${lessonId}/report`, { stepId: step.id, reason: 'unclear' });
      await services.jobs.idle();

      // A new version is published, but the learner carries on in the one they started.
      const rewritten = lessonRow(lessonId);
      expect(rewritten.status).toBe('started');
      expect(rewritten.currentVersionId).not.toBe(taking);
      expect(services.db.select().from(lessonProgress).where(eq(lessonProgress.lessonId, lessonId)).get()).toMatchObject({ contentVersionId: taking });
      dto = await (await post(`/api/lessons/${lessonId}/start`)).json();
      expect(current(dto).id).toBe(step.id);
      // Finished, its ideas get review cards that ask the rewritten version's questions.
      let res = await post(`/api/lessons/${lessonId}/act`, { action: botAction(current(dto), services.db.select().from(contentVersions).where(eq(contentVersions.id, taking)).get()!.body as LessonOutput) });
      dto = await res.json();
      const old = services.db.select().from(contentVersions).where(eq(contentVersions.id, taking)).get()!.body as LessonOutput;
      for (let i = 0; i < 300 && !dto.view!.completed; i++) {
        res = await post(`/api/lessons/${lessonId}/act`, { action: botAction(current(dto), old) });
        expect(res.status).toBe(200);
        dto = await res.json();
      }
      await services.jobs.idle();
      const cards = services.db.select().from(reviewCards).all();
      expect(cards.length).toBeGreaterThan(0);
      expect(cards.every((c) => c.contentVersionId === rewritten.currentVersionId)).toBe(true);
      expect(lessonRow(lessonId).status).toBe('done');
    });
    it('closes only the reports the rewrite was told about; one made while it was running stays open with its card set aside', async () => {
      const skill = await course();
      const lessonId = skill.lessons[0]!.id;
      await playTo(lessonId);
      await services.jobs.idle();
      services.clock.offsetMs += 3 * DAY;
      const sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).json();
      expect(sitting.view.total).toBeGreaterThan(1);
      const cardOf = (id: string) => services.db.select().from(reviewCards).where(eq(reviewCards.id, id.slice(0, id.lastIndexOf('.')))).get()!;
      const firstCard = cardOf(sitting.view.current!.id);

      // The first card is reported, and while its lesson is being rewritten the learner reports the next card too.
      const next: ReviewPlayDto = await (await report(`/api/reviews/${sitting.id}/report`, { reason: 'unclear', note: 'First.' })).json();
      const secondCard = cardOf(next.view.current!.id);
      let late: Promise<unknown> | null = null;
      duringNextBuild = () => {
        late = report(`/api/reviews/${sitting.id}/report`, { reason: 'broken', note: 'Second, sent while the rewrite was running.' });
      };
      await services.jobs.idle();
      await late;
      await services.jobs.idle();

      // The builder was told of the first report only, and only that one is closed.
      expect(JSON.parse(builds().at(-1)!.inputJson).reported_problems.map((r: { note: string }) => r.note)).toEqual(['First.']);
      const rows = stored().sort((a, b) => a.note.localeCompare(b.note));
      expect(rows.map((r) => [r.note, r.status])).toEqual([['First.', 'replaced'], ['Second, sent while the rewrite was running.', 'open']]);
      const current = lessonRow(lessonId).currentVersionId!;
      expect(services.db.select().from(contentVersions).where(eq(contentVersions.id, current)).get()!.verification.reports).toEqual([rows[0]!.id]);
      // The first card is back; the second is still set aside, though it asks the new version's question when it returns.
      expect(services.db.select().from(reviewCards).where(eq(reviewCards.id, firstCard.id)).get()).toMatchObject({ suspended: false, contentVersionId: current });
      expect(services.db.select().from(reviewCards).where(eq(reviewCards.id, secondCard.id)).get()).toMatchObject({ suspended: true, contentVersionId: current });
      // It waits to be asked for (one rewrite a day happens by itself), and the list says so.
      const open = (await listed()).find((r) => r.status === 'open')!;
      expect(open).toMatchObject({ rewrite: 'waiting' });
      // Taking that report back returns the card, found by its idea, not by the version that was reported.
      expect((await call(`/api/reports/${open.id}`, { method: 'DELETE' })).status).toBe(200);
      expect(services.db.select().from(reviewCards).where(eq(reviewCards.id, secondCard.id)).get()).toMatchObject({ suspended: false });
    });

    it('never touches a lesson that was sent back to be written afresh while its rewrite was running', async () => {
      const skill = await course();
      const lessonId = skill.lessons[0]!.id;
      // Reported before it is started, so a replan could still send it back.
      await post(`/api/lessons/${lessonId}/start`);
      const startedRun = lessonRow(lessonId).run;
      breakLessons = true;
      duringNextBuild = () => {
        // What a replan does to an unstarted lesson: a new writing of it begins.
        services.db.update(lessons).set({ status: 'generating', run: startedRun + 2, failure: null }).where(eq(lessons.id, lessonId)).run();
      };
      await report(`/api/lessons/${lessonId}/report`, { reason: 'off_level', note: 'Too easy.' });
      await services.jobs.idle();
      // The overtaken rewrite failed, and left the lesson exactly as the new writing has it.
      expect(lessonRow(lessonId)).toMatchObject({ status: 'generating', run: startedRun + 2, failure: null });
      expect(stored()[0]).toMatchObject({ status: 'open' });
      // Its result was refused as out of date: nothing from it is among the lesson's versions for the new writing.
      expect(versionsOf(lessonId).filter((v) => v.verification.run === startedRun + 2)).toEqual([]);
    });
  });
});
