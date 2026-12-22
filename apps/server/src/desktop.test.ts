import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths, type DesktopPollDto, type DesktopSettingsDto, type LessonOutput, type LessonPlayDto, type SkillDetailDto, type SkillInput } from '@pace/core';
import { contentVersions, engineConfig, eq, examAttempts, lessons, levels, profiles, reviewCards, stamp } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { NOT_INSTALLED, readDesktopState } from './desktop';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const DAY = 86_400_000;
const MINUTE = 60_000;
/** Noon, UTC. Profiles here keep UTC time, so the app's clock and the profile's clock read the same. */
const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
const KEY = 'k'.repeat(64);
let services: Services;
let app: Hono;
let home: string;
let profileId: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit & { profile?: string | null; key?: string | null } = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  const profile = init.profile === undefined ? profileId : init.profile;
  if (profile) headers.set('x-pace-profile', profile);
  if (init.key) headers.set('x-pace-desktop', init.key);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}, profile?: string) => call(path, { method: 'POST', body: JSON.stringify(body), profile });
const newProfile = async (name: string, timezone = 'UTC'): Promise<string> => {
  const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone, dailyMinutesDefault: 30 };
  return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
};
const settings = async (profile = profileId): Promise<DesktopSettingsDto> => (await call('/api/desktop/settings', { profile })).json();
const save = (body: unknown, profile = profileId) => call('/api/desktop/settings', { method: 'PUT', body: JSON.stringify(body), profile });
const remindAt = async (time: string, profile = profileId, keepRunning = false) => expect((await save({ reminder: { enabled: true, time }, keepRunning }, profile)).status).toBe(200);
/** The shell asking, as the shell does: with its key, and saying whether its window is in front. */
const poll = async (windowFront = false, key: string | null = KEY): Promise<DesktopPollDto> => {
  const res = await call('/api/desktop/poll', { method: 'POST', body: JSON.stringify({ windowFront }), key, profile: null });
  expect(res.status).toBe(200);
  return res.json();
};
const advance = (ms: number): void => {
  services.clock.offsetMs += ms;
};

const skillBody: SkillInput = { requestText: 'Percentages and ratios', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
const settled = async (id: string, profile = profileId): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`, { profile })).json();
};
/** A course whose first lesson has been taken, so the profile has review cards. They come due some days later. */
async function learnSomething(profile = profileId): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', skillBody, profile)).json();
  await settled(created.id, profile);
  await post(`/api/skills/${created.id}/confirm`, {}, profile);
  await settled(created.id, profile);
  await post(`/api/skills/${created.id}/outline/approve`, {}, profile);
  const skill = await settled(created.id, profile);
  const lessonId = skill.lessons[0]!.id;
  let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`, {}, profile)).json();
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  const body = services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
  for (let i = 0; i < 300 && !dto.view!.completed; i++) dto = await (await post(`/api/lessons/${lessonId}/act`, { action: botAction(dto.view!.steps.at(-1)!, body) }, profile)).json();
  expect(dto.view!.completed).toBe(true);
  await services.jobs.idle();
  expect(services.db.select().from(reviewCards).where(eq(reviewCards.profileId, profile)).all().length).toBeGreaterThan(0);
  return skill;
}

function open(key: string | null = KEY): void {
  home = mkdtempSync(join(tmpdir(), 'pace-desktop-'));
  services = createServices({ paths: resolvePaths(home), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT, desktop: { key } });
}

beforeEach(async () => {
  open();
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('the reminder setting', () => {
  it('is off by default, with a time of day to start from', async () => {
    expect(await settings()).toEqual({ installed: true, reminder: { enabled: false, time: '18:00' }, keepRunning: false });
    expect(existsSync(join(home, 'desktop.json'))).toBe(false);
  });

  it('needs a profile', async () => {
    expect((await call('/api/desktop/settings', { profile: null })).status).toBe(400);
    expect((await call('/api/desktop/settings', { method: 'PUT', body: JSON.stringify({ reminder: { enabled: true, time: '09:00' }, keepRunning: false }), profile: null })).status).toBe(400);
  });

  it('is saved in the profile’s own settings, beside what was there', async () => {
    const res = await save({ reminder: { enabled: true, time: '07:30' }, keepRunning: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ installed: true, reminder: { enabled: true, time: '07:30' }, keepRunning: false });
    const row = services.db.select().from(profiles).where(eq(profiles.id, profileId)).get()!;
    expect(row.settings).toEqual({ momentumLines: true, reminder: { enabled: true, time: '07:30' } });
    expect(await settings()).toMatchObject({ reminder: { enabled: true, time: '07:30' } });
  });

  it('belongs to one profile: another profile’s is untouched and unseen', async () => {
    const other = await newProfile('Grace');
    await remindAt('07:30');
    expect((await settings(other)).reminder).toEqual({ enabled: false, time: '18:00' });
    await remindAt('21:15', other);
    expect((await settings()).reminder).toEqual({ enabled: true, time: '07:30' });
  });

  it('refuses anything that is not on or off and a time of day', async () => {
    for (const bad of [
      null,
      {},
      { reminder: { enabled: true, time: '25:00' }, keepRunning: false },
      { reminder: { enabled: true, time: '7:30' }, keepRunning: false },
      { reminder: { enabled: 'yes', time: '07:30' }, keepRunning: false },
      { reminder: { enabled: true, time: '07:30' } },
      { reminder: { enabled: true, time: '07:30' }, keepRunning: 'no' },
      { reminder: { enabled: true, time: '07:30', sound: 'loud' }, keepRunning: false },
      { reminder: { enabled: true, time: '07:30' }, keepRunning: false, startWithWindows: true },
    ]) {
      expect((await save(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await settings()).reminder.enabled).toBe(false);
  });

  it('keeps “keep running” for the whole installation, in the data folder and not in a profile', async () => {
    const other = await newProfile('Grace');
    await save({ reminder: { enabled: false, time: '18:00' }, keepRunning: true });
    expect((await settings(other)).keepRunning).toBe(true);
    expect(readDesktopState(home).keepRunning).toBe(true);
    expect(JSON.stringify(services.db.select().from(profiles).all().map((p) => p.settings))).not.toContain('keepRunning');
    expect((await poll()).keepRunning).toBe(true);
    await save({ reminder: { enabled: false, time: '18:00' }, keepRunning: false }, other);
    expect((await poll()).keepRunning).toBe(false);
  });

  it('reads a damaged state file as everything off', async () => {
    writeFileSync(join(home, 'desktop.json'), '{"keepRunning": tr', 'utf8');
    expect(readDesktopState(home)).toEqual({ keepRunning: false, settled: {} });
    writeFileSync(join(home, 'desktop.json'), JSON.stringify({ keepRunning: 'yes', settled: { a: 'tomorrow', b: '2030-01-01', c: 5 } }), 'utf8');
    expect(readDesktopState(home)).toEqual({ keepRunning: false, settled: { b: '2030-01-01' } });
    expect((await poll()).keepRunning).toBe(false);
  });
});

describe('in a browser, without the installed app', () => {
  beforeEach(async () => {
    services.close();
    open(null);
    profileId = await newProfile('Ada');
  });

  it('says so, and saves nothing', async () => {
    expect(await settings()).toEqual({ installed: false, reminder: { enabled: false, time: '18:00' }, keepRunning: false });
    const res = await save({ reminder: { enabled: true, time: '07:30' }, keepRunning: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(NOT_INSTALLED);
    expect((await settings()).reminder.enabled).toBe(false);
    expect(existsSync(join(home, 'desktop.json'))).toBe(false);
    expect((await post('/api/desktop/reminder/sample')).status).toBe(409);
  });

  it('has no route for a shell to ask, whatever key is offered', async () => {
    for (const key of [null, KEY, '']) {
      expect((await call('/api/desktop/poll', { method: 'POST', body: JSON.stringify({ windowFront: false }), key, profile: null })).status).toBe(404);
    }
  });

  it('treats a key that is too short to be one as no key', async () => {
    services.close();
    open('short');
    profileId = await newProfile('Ada');
    expect((await settings()).installed).toBe(false);
    expect((await call('/api/desktop/poll', { method: 'POST', body: JSON.stringify({ windowFront: false }), key: 'short', profile: null })).status).toBe(404);
  });
});

describe('the shell’s question', () => {
  it('is answered only with the shell’s key', async () => {
    const ask = (key: string | null) => call('/api/desktop/poll', { method: 'POST', body: JSON.stringify({ windowFront: false }), key, profile: null });
    expect((await ask(null)).status).toBe(404);
    expect((await ask('x'.repeat(64))).status).toBe(404);
    expect((await ask(KEY.slice(1))).status).toBe(404);
    expect((await ask(KEY)).status).toBe(200);
    // The session token is still needed as well.
    const noToken = await app.request(`http://127.0.0.1:${PORT}/api/desktop/poll`, { method: 'POST', headers: { host: `127.0.0.1:${PORT}`, 'x-pace-desktop': KEY, 'content-type': 'application/json' }, body: '{"windowFront":false}' });
    expect(noToken.status).toBe(401);
  });

  it('must say whether the window is in front', async () => {
    for (const body of ['{}', '{"windowFront":"yes"}', 'not json', '{"windowFront":false,"profile":"x"}']) {
      expect((await call('/api/desktop/poll', { method: 'POST', body, key: KEY, profile: null })).status).toBe(400);
    }
  });

  it('hands back nothing about anyone when there is nothing to show', async () => {
    expect(await poll()).toEqual({ keepRunning: false, notify: null });
  });
});

describe('when a reminder is shown', () => {
  /** Ada takes a lesson at noon on day 1, and the days move on until its reviews are due. */
  async function withReviewsDue(time = '13:00'): Promise<void> {
    await learnSomething();
    await remindAt(time);
    advance(6 * DAY);
  }

  it('shows nothing while it is off, even with reviews due', async () => {
    await learnSomething();
    advance(6 * DAY + 2 * 60 * MINUTE);
    expect((await poll()).notify).toBeNull();
    expect(readDesktopState(home).settled).toEqual({});
  });

  it('shows one, in plain words, once the time has come and reviews are due', async () => {
    await withReviewsDue('13:00');
    // 12:00: not yet.
    expect((await poll()).notify).toBeNull();
    expect(readDesktopState(home).settled).toEqual({});
    advance(59 * MINUTE);
    expect((await poll()).notify).toBeNull();
    advance(MINUTE);
    expect((await poll()).notify).toEqual({ kind: 'reminder', title: 'PACE', body: 'Your reviews are ready when you are.' });
    expect(readDesktopState(home).settled).toEqual({ [profileId]: '2030-01-07' });
  });

  it('shows at most one a day, and starts again the next day', async () => {
    await withReviewsDue('13:00');
    advance(2 * 60 * MINUTE);
    expect((await poll()).notify?.kind).toBe('reminder');
    for (let i = 0; i < 5; i++) {
      advance(60 * MINUTE);
      expect((await poll()).notify).toBeNull();
    }
    // The next day, 11:00: before the time. 13:30: once more, because the reviews are still due.
    advance(16 * 60 * MINUTE);
    expect((await poll()).notify).toBeNull();
    advance(150 * MINUTE);
    expect((await poll()).notify?.kind).toBe('reminder');
    expect((await poll()).notify).toBeNull();
    expect(readDesktopState(home).settled).toEqual({ [profileId]: '2030-01-08' });
  });

  it('settles the day without one when nothing is due, and does not turn up later that day', async () => {
    await learnSomething();
    await remindAt('13:00');
    // One hour after the lesson: the time has come, the cards are days from due.
    advance(61 * MINUTE);
    expect((await poll()).notify).toBeNull();
    expect(readDesktopState(home).settled).toEqual({ [profileId]: '2030-01-01' });
    // Make every card due this very afternoon. The day is settled: still nothing.
    services.db.update(reviewCards).set({ dueAt: services.now() - MINUTE }).run();
    advance(60 * MINUTE);
    expect((await poll()).notify).toBeNull();
    // Tomorrow at the time, it is shown.
    advance(DAY);
    expect((await poll()).notify?.kind).toBe('reminder');
  });

  it('waits while the window is in front, without settling the day', async () => {
    await withReviewsDue('13:00');
    advance(2 * 60 * MINUTE);
    expect((await poll(true)).notify).toBeNull();
    expect((await poll(true)).notify).toBeNull();
    expect(readDesktopState(home).settled).toEqual({});
    expect((await poll(false)).notify?.kind).toBe('reminder');
  });

  it('waits for ten minutes after the learner last did something', async () => {
    await withReviewsDue('13:00');
    advance(2 * 60 * MINUTE);
    // The learner does something in the app (any request that changes something, made as this profile).
    expect((await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).status).toBe(201);
    expect((await poll()).notify).toBeNull();
    advance(9 * MINUTE);
    expect((await poll()).notify).toBeNull();
    expect(readDesktopState(home).settled).toEqual({});
    advance(MINUTE);
    expect((await poll()).notify?.kind).toBe('reminder');
  });

  it('does not count reading a page, or changing this setting, as being in a session', async () => {
    await withReviewsDue('13:00');
    advance(2 * 60 * MINUTE);
    expect((await call('/api/today')).status).toBe(200);
    await remindAt('13:00');
    expect((await poll()).notify?.kind).toBe('reminder');
  });

  it('does not let one profile’s activity hold back another’s reminder', async () => {
    const other = await newProfile('Grace');
    await withReviewsDue('13:00');
    advance(2 * 60 * MINUTE);
    expect((await post('/api/skills', skillBody, other)).status).toBe(201);
    await services.jobs.idle();
    expect((await poll()).notify?.kind).toBe('reminder');
  });

  it('waits while a timed exam is running, and not for one that is paused or over', async () => {
    const skill = await learnSomething();
    await remindAt('13:00');
    advance(6 * DAY + 2 * 60 * MINUTE);
    const level = services.db.select().from(levels).where(eq(levels.skillId, skill.id)).get()!;
    const meta = stamp(services.now());
    const sitting = { ...meta, profileId, skillId: skill.id, levelId: level.id, examId: 'x', examVersionId: 'x', status: 'open' as const, answers: [], policy: {} as never, startedAt: services.now(), deadlineAt: services.now() + 30 * MINUTE };
    services.db.insert(examAttempts).values(sitting).run();
    expect((await poll()).notify).toBeNull();
    expect(readDesktopState(home).settled).toEqual({});
    // Paused: the learner has stepped away from the exam on purpose.
    services.db.update(examAttempts).set({ pausedAt: services.now() }).where(eq(examAttempts.id, meta.id)).run();
    expect((await poll()).notify?.kind).toBe('reminder');
  });

  it('names the learner only when several profiles share the computer, and shows one at a time', async () => {
    const other = await newProfile('Grace');
    await learnSomething();
    await learnSomething(other);
    await remindAt('13:00');
    await remindAt('13:00', other);
    advance(6 * DAY + 2 * 60 * MINUTE);
    const first = await poll();
    const second = await poll();
    expect([first.notify?.body, second.notify?.body].sort()).toEqual(['Ada, your reviews are ready when you are.', 'Grace, your reviews are ready when you are.']);
    expect((await poll()).notify).toBeNull();
    expect(Object.keys(readDesktopState(home).settled).sort()).toEqual([profileId, other].sort());
  });

  it('goes by each profile’s own clock', async () => {
    // Tokyo is nine hours ahead: at noon UTC it is already nine in the evening there.
    const tokyo = await newProfile('Hana', 'Asia/Tokyo');
    await learnSomething(tokyo);
    await remindAt('20:00', tokyo);
    advance(6 * DAY);
    expect((await poll()).notify?.kind).toBe('reminder');
    expect(readDesktopState(home).settled[tokyo]).toBe('2030-01-07');
  });

  it('says nothing about what the reviews are on, and carries no count', async () => {
    await withReviewsDue('13:00');
    advance(2 * 60 * MINUTE);
    const sent = JSON.stringify(await poll());
    expect(sent).not.toMatch(/percent|ratio|\d+ (review|card)|streak|missed|overdue/i);
    expect(sent).not.toContain(profileId);
  });

  it('forgets a deleted profile the next time it writes', async () => {
    const other = await newProfile('Grace');
    await learnSomething();
    await learnSomething(other);
    await remindAt('13:00');
    await remindAt('13:00', other);
    advance(6 * DAY + 2 * 60 * MINUTE);
    await poll();
    await poll();
    expect(Object.keys(readDesktopState(home).settled)).toHaveLength(2);
    expect((await call(`/api/profiles/${other}`, { method: 'DELETE', profile: null })).status).toBe(200);
    advance(DAY);
    expect((await poll()).notify?.body).toBe('Your reviews are ready when you are.');
    expect(Object.keys(readDesktopState(home).settled)).toEqual([profileId]);
  });

  it('keeps answering the shell when the check itself fails', async () => {
    await withReviewsDue('13:00');
    advance(2 * 60 * MINUTE);
    writeFileSync(join(home, 'desktop.json'), JSON.stringify({ keepRunning: true, settled: {} }), 'utf8');
    const realNow = services.now;
    let calls = 0;
    // The clock breaks once, in the middle of the look at the profiles.
    services.now = () => {
      if (++calls === 1) throw new Error('clock broke');
      return realNow();
    };
    expect(await poll()).toEqual({ keepRunning: true, notify: null });
    services.now = realNow;
    expect((await poll()).notify?.kind).toBe('reminder');
  });
});

describe('a sample reminder', () => {
  it('is shown once, at the shell’s next question, and settles nothing', async () => {
    expect((await post('/api/desktop/reminder/sample')).status).toBe(200);
    const first = await poll(true);
    expect(first.notify).toMatchObject({ kind: 'sample', title: 'PACE' });
    expect(first.notify!.body).toContain('your reviews are ready when you are');
    expect((await poll(true)).notify).toBeNull();
    expect(existsSync(join(home, 'desktop.json'))).toBe(false);
  });

  it('does not use up the day’s real reminder', async () => {
    await learnSomething();
    await remindAt('13:00');
    advance(6 * DAY + 2 * 60 * MINUTE);
    await post('/api/desktop/reminder/sample');
    // The sample comes first; the real one follows at the next question.
    expect((await poll()).notify?.kind).toBe('sample');
    expect(readDesktopState(home).settled).toEqual({});
    expect((await poll()).notify?.kind).toBe('reminder');
    expect(readFileSync(join(home, 'desktop.json'), 'utf8')).toContain('2030-01-07');
  });
});
