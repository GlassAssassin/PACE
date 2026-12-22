import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { DAY_MS, DEFAULT_PARAMS, FIT_RULES, FORMAT_ITEMS, recordSessionLook, resolvePaths, scheduleParams, type CardHistory, type HowYouLearnDto, type ScheduleFitter } from '@pace/core';
import { adaptations, engineConfig, eq, fsrsParams, sessionReadings, skills, stamp } from '@pace/db';
import { seedHistories, seedReceipt, simulateHistories, trueParams } from '../../../packages/core/src/scheduling/fitTesting';
import { createApp } from './app';
import { fitScheduleSoon, optimizerFitter } from './scheduleFit';
import { createServices, type Services } from './services';

const PORT = 5331;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const EPOCH = Date.parse('2030-06-01T12:00:00.000Z');
const MINUTE = 60_000;
let services: Services;
let app: Hono;
let profileId: string;
let skillId: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit = {}, as = profileId): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  if (as) headers.set('x-pace-profile', as);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}, as = profileId) => call(path, { method: 'POST', body: JSON.stringify(body) }, as);
const page = async (as = profileId): Promise<HowYouLearnDto> => (await call('/api/learning-profile', {}, as)).json();
const newProfile = async (name: string): Promise<string> => (await (await post('/api/profiles', { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 }, '')).json()).id;
const assessed = async (): Promise<void> => {
  const intake = { goals: 'A trip.', drivers: ['trip'], goal_orientation: 'mixed', daily_minutes: 30, focus_minutes: 25, tone: 'encouraging', format_items: Object.fromEntries(FORMAT_ITEMS.map((i) => [i.id, 3])), structure: 'balanced', big_picture_first: true, momentum_lines: true, accommodations: [] };
  expect((await post('/api/learning-profile/intake', { intake })).status).toBe(201);
  await services.jobs.idle();
};
const addSkill = (owner: string): string => {
  const meta = stamp();
  services.db.insert(skills).values({ ...meta, profileId: owner, title: 'Percentages', requestText: 'Percentages', goal: '', targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '', status: 'intake' }).run();
  return meta.id;
};
const day = (n: number): number => Math.round(n * DAY_MS);
/** Two days after learning something this learner has forgotten it four times in five. */
const forgetful = (cards: number): CardHistory[] =>
  Array.from({ length: cards }, (_, i) => ({ learnedAt: day(i / 3), firstRating: 'good' as const, reviews: [{ at: day(i / 3 + 2), rating: i % 5 === 0 ? ('good' as const) : ('again' as const) }] }));
const fixed = (params: readonly number[]): ScheduleFitter => ({ fit: async () => [...params] });
const trait = (dto: HowYouLearnDto, id: string) => dto.traits.find((t) => t.id === id)!;

beforeEach(async () => {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-fit-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = await newProfile('Ada');
  skillId = addSkill(profileId);
});
afterEach(() => services.close());

describe('the schedule fit', () => {
  it('runs the real optimizer on a learner\'s reviews and stores what it found, whichever way it went', async () => {
    const histories = simulateHistories({ seed: 'server', days: 25, stabilityFactor: 0.5, growthFactor: 0.6 });
    seedHistories(services.db, profileId, skillId, histories);
    const row = (await fitScheduleSoon(services, profileId))!;
    expect(row.nUsable).toBeGreaterThanOrEqual(FIT_RULES.minUsable);
    expect(row.tier).toBe('starting_stability');
    expect(['passed', 'refused']).toContain(row.status);
    expect(row.params).toHaveLength(DEFAULT_PARAMS.length);
    expect(row.params.every((p) => Number.isFinite(p))).toBe(true);
    // Only the four starting values are the learner's own at this size.
    expect(row.params.slice(4)).toEqual(DEFAULT_PARAMS.slice(4));
    expect(row.holdout.train + row.holdout.test).toBe(row.nUsable);
    // Nothing is due again straight away.
    expect(await fitScheduleSoon(services, profileId)).toBeNull();
    expect(services.db.select().from(fsrsParams).all()).toHaveLength(1);
  });

  it('gives the same parameters for the same reviews', async () => {
    const histories = simulateHistories({ seed: 'twice', days: 22, stabilityFactor: 2 });
    const { fitItems, splitByTime } = await import('@pace/core');
    const { train } = splitByTime(fitItems(histories));
    expect(await optimizerFitter.fit(train)).toEqual(await optimizerFitter.fit(train));
  });

  it('runs once per profile at a time, and leaves everything as it was when the optimizer fails', async () => {
    seedHistories(services.db, profileId, skillId, forgetful(100));
    let calls = 0;
    const slow: ScheduleFitter = { fit: async () => (calls++, await new Promise((r) => setTimeout(r, 20)), [...trueParams(0.02)]) };
    const [a, b] = await Promise.all([fitScheduleSoon(services, profileId, slow), fitScheduleSoon(services, profileId, slow)]);
    expect(calls).toBe(1);
    expect(a!.id).toBe(b!.id);

    const other = await newProfile('Bo');
    seedHistories(services.db, other, addSkill(other), forgetful(100));
    expect(await fitScheduleSoon(services, other, { fit: async () => Promise.reject(new Error('no optimizer here')) })).toBeNull();
    expect(services.db.select().from(fsrsParams).where(eq(fsrsParams.profileId, other)).all()).toEqual([]);
    expect(scheduleParams(services.db, other)).toBeNull();
  });

  it('settles "When to review" as standard when the fit is refused', async () => {
    await assessed();
    seedHistories(services.db, profileId, skillId, forgetful(100));
    let dto = await page();
    expect(trait(dto, 'retention')).toMatchObject({ status: 'early_hint', evidence: '100 reviews so far.' });
    await fitScheduleSoon(services, profileId, fixed(DEFAULT_PARAMS));
    dto = await page();
    expect(trait(dto, 'retention')).toMatchObject({ status: 'settled', statusLabel: 'Settled', plain: 'The app checked your reviews against the standard timing and found no clear reason to change it, so it stays. It checks again as you review more.' });
    expect(dto.proposals).toEqual([]);
  });

  it('says how many reviews the timing check still needs', async () => {
    await assessed();
    seedHistories(services.db, profileId, skillId, forgetful(10));
    expect(trait(await page(), 'retention').evidence).toBe('10 reviews so far; 10 of them came a day or more after the one before, and the timing check needs 64 of those.');
  });

  it('offers a fit that passed on "How you learn", applies it, and undoes it', async () => {
    await assessed();
    seedHistories(services.db, profileId, skillId, forgetful(100));
    const row = (await fitScheduleSoon(services, profileId, fixed(trueParams(0.02))))!;
    expect(row.status).toBe('passed');
    let dto = await page();
    expect(dto.proposals).toHaveLength(1);
    expect(dto.proposals[0]).toMatchObject({ status: 'proposed', title: 'Time reviews from your own results' });
    expect(trait(dto, 'retention')).toMatchObject({ status: 'early_hint', plain: 'Your reviews so far point to timing of your own. A suggestion is waiting for you on this page.' });
    expect(dto.complete).toBe(false);
    // No number from the fit reaches the page.
    expect(JSON.stringify(dto)).not.toMatch(/loss|log.?loss|fit:/i);
    expect(scheduleParams(services.db, profileId)).toBeNull();

    expect((await post(`/api/learning-profile/adaptations/${dto.proposals[0]!.id}`, { decision: 'apply' })).status).toBe(200);
    expect(scheduleParams(services.db, profileId)).toEqual(row.params);
    dto = await page();
    expect(trait(dto, 'retention')).toMatchObject({ status: 'settled', plain: 'Reviews are timed from your own results. The app checks again as you review more.' });
    expect(dto.changes.map((c) => c.title)).toEqual(['Time reviews from your own results']);

    expect((await post(`/api/learning-profile/adaptations/${dto.changes[0]!.id}`, { decision: 'undo' })).status).toBe(200);
    expect(scheduleParams(services.db, profileId)).toBeNull();
    expect(trait(await page(), 'retention')).toMatchObject({ status: 'settled', plain: 'Reviews are timed the standard way, as you chose. The app checks again as you review more.' });
  });

  it('keeps one profile\'s fit and suggestion away from another', async () => {
    await assessed();
    seedHistories(services.db, profileId, skillId, forgetful(100));
    await fitScheduleSoon(services, profileId, fixed(trueParams(0.02)));
    const mine = (await page()).proposals[0]!;
    const other = await newProfile('Bo');
    expect((await page(other)).assessed).toBe(false);
    expect((await post(`/api/learning-profile/adaptations/${mine.id}`, { decision: 'apply' }, other)).status).toBe(404);
    expect(services.db.select().from(adaptations).where(eq(adaptations.id, mine.id)).get()!.status).toBe('proposed');
    expect(scheduleParams(services.db, other)).toBeNull();
  });
});

describe('session length on "How you learn"', () => {
  /** Ten sittings on ten days, an answer every two minutes for half an hour, then the first answer of an eleventh. */
  const study = (right: (minute: number) => boolean): void => {
    let n = 0;
    const answer = (at: number, ok: boolean): void => {
      const receipt = seedReceipt(services.db, { profileId, skillId, nodeKey: 'n1', at, kind: 'review', rating: ok ? 'good' : 'again', key: `s${n++}` });
      services.db.transaction((tx) => recordSessionLook(tx, receipt));
    };
    for (let d = 0; d < 10; d++) for (let minute = 0; minute <= 30; minute += 2) answer(d * DAY_MS + minute * MINUTE, right(minute));
    answer(10 * DAY_MS, true);
  };

  it('counts study sessions, then settles when answers hold up', async () => {
    await assessed();
    expect(trait(await page(), 'session_shape')).toMatchObject({ status: 'early_hint', evidence: null });
    study(() => true);
    const dto = await page();
    expect(trait(dto, 'session_shape')).toMatchObject({ status: 'settled', evidence: '10 study sessions so far.' });
    expect(dto.proposals).toEqual([]);
    expect(services.db.select().from(sessionReadings).all()).toHaveLength(1);
  });

  it('offers a shorter session after a fade, and the learner decides', async () => {
    await assessed();
    study((minute) => minute < 20);
    let dto = await page();
    expect(dto.proposals).toMatchObject([{ title: 'Plan sessions of about 20 minutes' }]);
    expect(trait(dto, 'session_shape').status).toBe('early_hint');
    // What was seen is stated without a score, a percentage or anyone else.
    expect(dto.proposals[0]!.explanation).not.toMatch(/%|\bp\b|average learner|other learners|score/i);

    expect((await post(`/api/learning-profile/adaptations/${dto.proposals[0]!.id}`, { decision: 'apply' })).status).toBe(200);
    dto = await page();
    expect(trait(dto, 'session_shape')).toMatchObject({ status: 'settled' });
    expect(trait(dto, 'session_shape').plain).toMatch(/^Sessions are planned at about 20 minutes, as you chose\./);
  });
});
