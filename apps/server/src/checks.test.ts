import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { CHECK_RULES, FORMAT_ITEMS, learnerContext, resolvePaths, type LessonOutput, type LessonPlayDto, type ReviewPlayDto, type SkillDetailDto, type SkillInput, type TodayDto } from '@pace/core';
import { contentVersions, engineConfig, eq, learnerProfiles, lessons, profileChecks, profiles, receipts, reviewCards, reviewSessions } from '@pace/db';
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
const call = (path: string, init: RequestInit = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  if (profileId) headers.set('x-pace-profile', profileId);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', body: JSON.stringify(body) });
const skillBody: SkillInput = { requestText: 'Percentages and ratios', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
async function course(): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', skillBody)).json();
  await services.jobs.idle();
  await post(`/api/skills/${created.id}/confirm`);
  await services.jobs.idle();
  await post(`/api/skills/${created.id}/outline/approve`);
  await services.jobs.idle();
  return (await call(`/api/skills/${created.id}`)).json();
}
const assessed = async (): Promise<void> => {
  const intake = { goals: 'A trip.', drivers: ['trip'], goal_orientation: 'mixed', daily_minutes: 30, focus_minutes: 25, tone: 'encouraging', format_items: Object.fromEntries(FORMAT_ITEMS.map((i) => [i.id, 3])), structure: 'balanced', big_picture_first: true, momentum_lines: true, accommodations: [] };
  expect((await post('/api/learning-profile/intake', { intake })).status).toBe(201);
  await services.jobs.idle();
};
async function finish(lessonId: string): Promise<void> {
  if (services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!.currentVersionId === null) {
    await post(`/api/skills/${services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!.skillId}/lessons/${lessonId}/generate`);
    await services.jobs.idle();
  }
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  const body = services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
  let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
  for (let i = 0; i < 300 && !dto.view!.completed; i++) dto = await (await post(`/api/lessons/${lessonId}/act`, { action: botAction(dto.view!.steps.at(-1)!, body) })).json();
  await services.jobs.idle();
}
/** Works through a sitting, answering every card fully and giving the same "how sure" pick (or none) each time. */
async function sit(sitting: ReviewPlayDto, confidence: 90 | 70 | 50 | 25 | null): Promise<ReviewPlayDto> {
  for (let i = 0; i < 40 && sitting.view.current; i++) {
    const phase = sitting.view.current.phase;
    const action = phase === 'answer' ? { type: 'answer', text: FULL } : phase === 'confidence' ? { type: 'confidence', value: confidence } : { type: 'continue' };
    sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action })).json();
  }
  return sitting;
}
const review = async (confidence: 90 | 70 | 50 | 25 | null): Promise<ReviewPlayDto> => sit(await (await post('/api/reviews/start', { mode: 'standard', minutes: 30 })).json(), confidence);
const today = async (mode = 'standard'): Promise<TodayDto> => (await call(`/api/today?mode=${mode}&minutes=30`)).json();

beforeEach(async () => {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-checks-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = '';
  profileId = (await (await post('/api/profiles', { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
});
afterEach(() => services.close());

describe('"Need more information"', () => {
  it('offers a short check to a learner who keeps passing up the "how sure" pick, made of reviews that are due anyway', async () => {
    await assessed();
    const skill = await course();
    // Enough lessons that at least four ideas have a review card.
    for (const lesson of skill.lessons.slice(0, 3)) {
      if (services.db.select().from(reviewCards).all().length >= CHECK_RULES.items) break;
      await finish(lesson.id);
    }
    const cards = services.db.select().from(reviewCards).all().length;
    expect(cards).toBeGreaterThanOrEqual(CHECK_RULES.items);

    // Their reviews come due. Nothing is offered: they have not passed up the pick yet.
    services.clock.offsetMs += 4 * DAY;
    expect((await today()).check).toBeNull();
    // Two rounds of reviews, never saying how sure they are. An ordinary sitting lets them.
    await review(null);
    services.clock.offsetMs += 40 * DAY;
    await review(null);
    const unrated = services.db.select().from(receipts).all().filter((r) => r.kind === 'review' && r.attemptNo === 1 && r.confidence === null).length;
    expect(unrated).toBeGreaterThanOrEqual(CHECK_RULES.unratedMin);
    // With nothing due there is nothing to make a check from.
    expect((await today()).check).toBeNull();

    // The reviews come due again, and the check is on offer: in a Standard session, never a Quick one or with the Focus profile.
    services.clock.offsetMs += 200 * DAY;
    expect((await today()).check).toEqual({ skillTitle: skill.title, items: CHECK_RULES.items });
    expect((await today('quick')).check).toBeNull();
    const settings = services.db.select().from(profiles).where(eq(profiles.id, profileId)).get()!.settings;
    services.db.update(profiles).set({ settings: { ...settings, focusProfile: true } }).where(eq(profiles.id, profileId)).run();
    expect((await today()).check).toBeNull();
    expect((await post('/api/checks/start', { mode: 'standard' })).status).toBe(409);
    services.db.update(profiles).set({ settings }).where(eq(profiles.id, profileId)).run();
    expect((await post('/api/checks/start', { mode: 'quick' })).status).toBe(409);

    // Beside an ordinary sitting that is under way no check is shown, so there is none to skip.
    const ordinary: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 30 })).json();
    expect(ordinary.check).toBe(false);
    expect((await today()).check).toBeNull();
    expect((await post('/api/checks/skip', { mode: 'standard' })).status).toBe(409);
    expect(services.db.select().from(profileChecks).all()).toEqual([]);
    await post(`/api/reviews/${ordinary.id}/end`);
    expect((await today()).check).toMatchObject({ items: CHECK_RULES.items });

    // Skipped: it is recorded, and stays away for seven days.
    expect((await post('/api/checks/skip', { mode: 'standard' })).status).toBe(200);
    expect((await today()).check).toBeNull();
    expect((await post('/api/checks/skip', { mode: 'standard' })).status).toBe(409);
    expect((await post('/api/checks/start', { mode: 'standard' })).status).toBe(409);
    services.clock.offsetMs += 6 * DAY;
    expect((await today()).check).toBeNull();
    services.clock.offsetMs += 1.1 * DAY;
    expect((await today()).check).toMatchObject({ items: CHECK_RULES.items });

    const ratedBefore = Number(learnerContext(services.db, profileId).traits.calibration!.value.rated_items ?? 0);
    // Started: a sitting of its own, of four due reviews, where the pick cannot be skipped.
    const res = await post('/api/checks/start', { mode: 'standard' });
    expect(res.status).toBe(201);
    let sitting: ReviewPlayDto = await res.json();
    expect(sitting).toMatchObject({ check: true, ended: false });
    expect(sitting.view.total).toBe(CHECK_RULES.items);
    sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action: { type: 'answer', text: FULL } })).json();
    expect(sitting.view.current!.phase).toBe('confidence');
    const refused = await post(`/api/reviews/${sitting.id}/act`, { action: { type: 'confidence', value: null } });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/^This check is about how sure you are/);
    // While it is under way it is the day's sitting, and no second check is offered.
    const during = await today();
    expect(during.check).toBeNull();
    expect(during.reviews.session).toMatchObject({ id: sitting.id });
    expect((await post('/api/checks/start', { mode: 'standard' })).status).toBe(409);

    sitting = await sit(sitting, 70);
    expect(sitting.ended).toBe(true);
    expect(sitting.view.summary).toMatchObject({ reviewed: CHECK_RULES.items });
    // The answers are ordinary reviews: they moved the schedule and now count toward calibration.
    expect(learnerContext(services.db, profileId).traits.calibration!.value).toMatchObject({ rated_items: ratedBefore + CHECK_RULES.items });
    expect(services.db.select().from(reviewSessions).where(eq(reviewSessions.id, sitting.id)).get()).toMatchObject({ purpose: 'check' });
    expect(services.db.select().from(profileChecks).all().map((r) => [r.traitId, r.outcome, r.sessionId])).toEqual([
      ['calibration', 'skipped', null],
      ['calibration', 'started', sitting.id],
    ]);
    // One a day, however much is still due.
    expect((await today()).check).toBeNull();
  });

  it('offers nothing to a learner without a profile, or to one who uses the pick', async () => {
    const skill = await course();
    for (const lesson of skill.lessons.slice(0, 3)) {
      if (services.db.select().from(reviewCards).all().length >= CHECK_RULES.items) break;
      await finish(lesson.id);
    }
    services.clock.offsetMs += 4 * DAY;
    await review(null);
    services.clock.offsetMs += 40 * DAY;
    await review(null);
    services.clock.offsetMs += 200 * DAY;
    // No profile: the app has nothing it is trying to settle.
    expect((await today()).check).toBeNull();
    expect((await post('/api/checks/start', { mode: 'standard' })).status).toBe(409);

    // A second learner who says how sure they are each time is never asked.
    profileId = '';
    profileId = (await (await post('/api/profiles', { displayName: 'Grace', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
    await assessed();
    const theirs = await course();
    for (const lesson of theirs.lessons.slice(0, 3)) {
      if (services.db.select().from(reviewCards).all().filter((card) => card.profileId === profileId).length >= CHECK_RULES.items) break;
      await finish(lesson.id);
    }
    services.clock.offsetMs += 4 * DAY;
    await review(70);
    services.clock.offsetMs += 40 * DAY;
    await review(70);
    services.clock.offsetMs += 200 * DAY;
    expect((await today()).check).toBeNull();
  });
  it('is only ever about the skill the learner worked on last', async () => {
    await assessed();
    const skill = await course();
    for (const lesson of skill.lessons.slice(0, 3)) {
      if (services.db.select().from(reviewCards).all().length >= CHECK_RULES.items) break;
      await finish(lesson.id);
    }
    services.clock.offsetMs += 4 * DAY;
    await review(null);
    services.clock.offsetMs += 40 * DAY;
    await review(null);
    services.clock.offsetMs += 200 * DAY;
    expect((await today()).check).toMatchObject({ skillTitle: skill.title });
    // They move on to another course. Its ideas are not due yet, and the check does not reach back to the first one.
    const other = await course();
    await finish(other.lessons[0]!.id);
    expect((await today()).check).toBeNull();
    expect((await post('/api/checks/start', { mode: 'standard' })).status).toBe(409);
  });

  it('has the summary written again once, when a trait settles from ordinary study', async () => {
    await assessed();
    const page = async () => (await call('/api/learning-profile')).json();
    const versions = () => services.db.select().from(learnerProfiles).all();
    const written = () => versions().at(-1)!.updatedAt;
    // Nothing has changed since the summary was written: looking at the page does not write it again.
    const first = written();
    expect((await page()).summary.state).toBe('ready');
    expect(written()).toBe(first);

    // Ten answers with a "how sure" pick settle calibration. The next look at the page starts a fresh summary, once.
    const skill = await course();
    for (const lesson of skill.lessons.slice(0, 3)) {
      if (services.db.select().from(reviewCards).all().length >= CHECK_RULES.items) break;
      await finish(lesson.id);
    }
    for (let round = 0; round < 3; round++) {
      services.clock.offsetMs += 60 * DAY;
      await review(70);
    }
    expect(learnerContext(services.db, profileId).traits.calibration).toMatchObject({ status: 'settled' });
    expect((await page()).summary.state).toBe('writing');
    await services.jobs.idle();
    const after = written();
    expect(after).toBeGreaterThan(first);
    expect((await page()).summary.state).toBe('ready');
    await services.jobs.idle();
    expect(written()).toBe(after);

    // A summary from before this was tracked is taken as it is, not rewritten.
    services.db.update(learnerProfiles).set({ summaryBasis: null }).run();
    expect((await page()).summary.state).toBe('ready');
    expect(versions().at(-1)!.summaryBasis).not.toBeNull();
  });
});
