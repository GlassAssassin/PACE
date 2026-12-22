// "Need more information", the written kind (`profile.probe`): two short practice problems on concepts the
// learner has already learned, written and reviewed before they are offered, and what their results are used for.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter, demoVerify } from '@pace/ai';
import { CHECK_RULES, choosePair, FORMAT_ITEMS, learnedCandidates, PROBE_RULES, resolvePaths, type HowYouLearnDto, type LessonOutput, type LessonPlayDto, type ProbeBody, type ProbePlayDto, type ReviewPlayDto, type SkillDetailDto, type SkillInput, type TodayDto } from '@pace/core';
import { aiCallLog, attempts, contentVersions, engineConfig, eq, experiments, generationJobs, lessons, nodes, profileChecks, profileProbes, profiles, receipts, reviewCards } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const DAY = 86_400_000;
const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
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
const post = (path: string, body: unknown = {}, profile?: string) => call(path, { method: 'POST', body: JSON.stringify(body), ...(profile ? { profile } : {}) });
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
const today = async (mode = 'standard', profile?: string): Promise<TodayDto> => (await call(`/api/today?mode=${mode}&minutes=30`, profile ? { profile } : {})).json();
const probes = () => services.db.select().from(profileProbes).all();
const callsOf = (taskId: string) => services.db.select().from(aiCallLog).all().filter((c) => c.taskId === taskId);
const bodyOf = (probeId: string): ProbeBody => {
  const probe = services.db.select().from(profileProbes).where(eq(profileProbes.id, probeId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, probe.currentVersionId!)).get()!.body as ProbeBody;
};
const play = async (probeId: string, profile?: string): Promise<ProbePlayDto> => (await call(`/api/probes/${probeId}`, profile ? { profile } : {})).json();
const act = async (probeId: string, action: unknown): Promise<ProbePlayDto> => (await post(`/api/probes/${probeId}/act`, { action })).json();

const FULL = 'The idea holds because of the reason behind it.';
/** A whole review sitting, every card answered the same way. Two to five words is a partial answer to the Demo grader. */
async function review(answer = FULL): Promise<void> {
  let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 30 })).json();
  for (let i = 0; i < 60 && sitting.view.current; i++) {
    const phase = sitting.view.current.phase;
    const action = phase === 'answer' ? { type: 'answer', text: answer } : phase === 'confidence' ? { type: 'confidence', value: 70 } : { type: 'continue' };
    sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action })).json();
  }
  await post(`/api/reviews/${sitting.id}/end`);
}

/**
 * A learner a check can be written for: a profile, three lessons taken, every concept reviewed once four days
 * later, and then sixteen quiet days, so their lessons have settled nothing lately.
 */
async function learned(reviewAnswer = FULL): Promise<SkillDetailDto> {
  await assessed();
  const skill = await course();
  for (const lesson of skill.lessons.slice(0, 3)) await finish(lesson.id);
  services.clock.offsetMs += 4 * DAY;
  await review(reviewAnswer);
  services.clock.offsetMs += 16 * DAY;
  return skill;
}
/** Today is looked at (which has a check written when one is wanted), the writing finishes, and Today is looked at again. */
async function offered(mode = 'standard'): Promise<TodayDto> {
  await today(mode);
  await services.jobs.idle();
  return today(mode);
}
/**
 * Takes a check to its end. With `miss`, the first answer to each practice problem is wrong (the second option is
 * never the key in Demo mode), so both kinds of help are met. `recall` is what is written from memory.
 */
async function take(probeId: string, opts: { miss?: boolean; recall?: string } = {}): Promise<ProbePlayDto> {
  const body = bodyOf(probeId);
  let dto: ProbePlayDto = await (await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).json();
  for (let i = 0; i < 80 && !dto.view!.completed; i++) {
    const step = dto.view!.steps.at(-1)!;
    if (step.type === 'exercise' && step.attempts.length === 0 && opts.miss !== false) dto = await act(probeId, { type: 'answer', response: { type: 'mcq', option_ids: ['b'] } });
    else if (step.type === 'verify' && step.phase === 'answer' && opts.recall !== undefined) dto = await act(probeId, { type: 'answer', response: { type: 'free_recall', text: opts.recall } });
    else dto = await act(probeId, botAction(step, body));
  }
  return dto;
}
const measured = async (): Promise<string> => JSON.stringify(((await (await call('/api/learning-profile')).json()) as HowYouLearnDto).traits.filter((t) => t.id !== 'feedback_style'));
const otherProfile = async (): Promise<string> =>
  (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify({ displayName: 'Bo', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 }), profile: null })).json()).id;
const cap = (dailyCallCap: number): void => void services.db.update(engineConfig).set({ dailyCallCap }).where(eq(engineConfig.id, 'default')).run();
const probeJobs = () => services.db.select().from(generationJobs).all().filter((j) => j.kind === 'profile.probe');

function boot(options: ConstructorParameters<typeof MockAdapter>[0] = {}): void {
  mock = new MockAdapter(options);
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-probes-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
}
async function newLearner(): Promise<void> {
  profileId = '';
  profileId = (await (await post('/api/profiles', { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
}

beforeEach(async () => {
  boot();
  await newLearner();
});
afterEach(() => services.close());

describe('a written "Need more information" check', () => {
  it('is not written for a learner in their first two weeks, or one whose lessons are settling things at a fair pace', async () => {
    await assessed();
    const skill = await course();
    for (const lesson of skill.lessons.slice(0, 3)) await finish(lesson.id);
    services.clock.offsetMs += 4 * DAY;
    await review();
    // Day 4: studying for less than two weeks.
    expect((await offered()).quickCheck).toBeNull();
    expect(probes()).toHaveLength(0);
    // Day 15: two weeks of study, but the reviews of day 4 gave their lessons' question results eleven days ago.
    services.clock.offsetMs += 11 * DAY;
    expect((await offered()).quickCheck).toBeNull();
    expect(probes()).toHaveLength(0);
    // Day 19: nothing has been settled from for two weeks. Now one is written.
    services.clock.offsetMs += 4 * DAY;
    await today();
    expect(probes()).toHaveLength(1);
  });

  it('is written, solved blind and reviewed before it is offered, on two concepts already learned and reviewed', async () => {
    const skill = await learned();
    const verifiedBefore = callsOf('content.verify').length;
    const cardBefore = JSON.stringify(((await (await call('/api/learning-profile')).json()) as HowYouLearnDto).traits.find((t) => t.id === 'feedback_style'));
    // Nothing is on offer while it is being written.
    expect((await today()).quickCheck).toBeNull();
    expect(probes().map((p) => p.status)).toEqual(['writing']);
    await services.jobs.idle();

    const probe = probes()[0]!;
    expect(probe.status).toBe('ready');
    expect(callsOf('profile.probe')).toHaveLength(1);
    // One blind solve and one review, both of this check.
    expect(callsOf('content.verify')).toHaveLength(verifiedBefore + 2);
    const [a, b] = probe.design.arms;
    expect(new Set([a!.condition, b!.condition])).toEqual(new Set(['hint_ladder', 'worked_solution']));
    const rows = skill.map!.levels.flatMap((l) => l.units.flatMap((u) => u.nodes));
    const kinds = [a, b].map((arm) => rows.find((n) => n.key === arm!.node_id)!.kind);
    expect(kinds[0]).toBe(kinds[1]);
    expect(kinds[0]).not.toBe('fact');
    for (const arm of [a!, b!]) {
      for (const kind of ['encode', 'review']) expect(services.db.select().from(receipts).all().some((r) => r.nodeKey === arm.node_id && r.kind === kind)).toBe(true);
    }
    // The stored content holds no teaching text, and nothing in it says which help a problem gets.
    const body = bodyOf(probe.id);
    expect(body.segments.map((s) => s.kind)).toEqual(['practice', 'verify', 'practice', 'verify']);
    expect(JSON.stringify(body)).not.toMatch(/hint_ladder|worked_solution/);

    // Writing a check leaves the learner's teaching questions exactly as they were: no question is opened by it.
    expect(services.db.select().from(experiments).all().some((e) => e.experiment === 'feedback')).toBe(false);
    expect(JSON.stringify(((await (await call('/api/learning-profile')).json()) as HowYouLearnDto).traits.find((t) => t.id === 'feedback_style'))).toBe(cardBefore);

    expect((await today()).quickCheck).toEqual({ probeId: probe.id, skillTitle: skill.title, started: false });
    const dto = await play(probe.id);
    expect(dto.status).toBe('ready');
    expect(dto.intro.startsWith('Need more information:')).toBe(true);
    expect(dto.view).toBeNull();
  });

  it('picks the concepts that slipped at their last review, since a problem on those is one the learner may miss', async () => {
    // Every review answered in three words: a partial answer each time, so every reviewed concept is shaky.
    await learned('Not quite sure');
    await offered();
    const probe = probes()[0]!;
    const shaky = new Set(services.db.select().from(receipts).all().filter((r) => r.kind === 'review' && r.grade !== 'recalled').map((r) => r.nodeKey));
    expect(probe.design.arms.every((arm) => shaky.has(arm.node_id))).toBe(true);
  });

  it('counts when both practice problems were missed, and moves no review, no mastery and nothing else that is measured', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const cardsBefore = JSON.stringify(services.db.select().from(reviewCards).all());
    const statesBefore = JSON.stringify(services.db.select({ key: nodes.nodeKey, state: nodes.state }).from(nodes).all());
    const counted = (kind: string) => services.db.select().from(receipts).all().filter((r) => r.kind === kind).length;
    const [encodes, reviews] = [counted('encode'), counted('review')];
    const measuredBefore = await measured();

    const done = await take(probeId, { miss: true, recall: 'Not quite sure' });
    expect(done.status).toBe('done');
    expect(done.view!.completed).toBe(true);
    // Per concept: a practice problem, met cold, and a question from memory.
    expect(done.view!.steps.map((s) => s.type)).toEqual(['exercise', 'verify', 'exercise', 'verify']);

    const probe = probes()[0]!;
    const own = services.db.select().from(receipts).all().filter((r) => r.kind === 'probe');
    expect(own).toHaveLength(2);
    expect(own.every((r) => r.contentVersionId === probe.currentVersionId && r.rating === null)).toBe(true);
    expect([counted('encode'), counted('review'), counted('audit')]).toEqual([encodes, reviews, 0]);
    expect(JSON.stringify(services.db.select().from(reviewCards).all())).toBe(cardsBefore);
    expect(JSON.stringify(services.db.select({ key: nodes.nodeKey, state: nodes.state }).from(nodes).all())).toBe(statesBefore);
    // How sure they are, how hard to make it, when to review, session shape: all as they were.
    expect(await measured()).toBe(measuredBefore);
    // Its answers belong to no lesson.
    const mine = services.db.select().from(attempts).all().filter((x) => x.contentVersionId === probe.currentVersionId);
    expect(mine.length).toBeGreaterThanOrEqual(4);
    expect(mine.every((x) => x.lessonId === null)).toBe(true);

    // What it found: one result under each kind of help, a half each for a partial answer.
    expect(probe.outcomes).toEqual({ a1: 0.5, a2: 0.5 });
    expect(probe.outcomeAt).not.toBeNull();
    expect(services.db.select().from(experiments).all().find((e) => e.experiment === 'feedback')!.status).toBe('running');
    expect(JSON.stringify(await (await call('/api/learning-profile')).json())).toContain('One quick check has added 2 results. It takes about thirty results before the app can tell.');
    // It is recorded as started, and nothing more is offered today.
    expect(services.db.select().from(profileChecks).all().map((h) => [h.traitId, h.outcome, h.probeId])).toEqual([['feedback_style', 'started', probe.id]]);
    expect((await offered()).quickCheck).toBeNull();
  });

  it('counts for nothing when a practice problem was got right at once: no help was met, so there is nothing to compare', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const done = await take(probeId, { miss: false });
    expect(done.view!.completed).toBe(true);
    const probe = probes()[0]!;
    expect(services.db.select().from(receipts).all().filter((r) => r.kind === 'probe')).toHaveLength(2);
    expect(probe.outcomes).toBeNull();
    expect(probe.outcomeAt).toBeNull();
    // No question was opened for it, and "How you learn" says nothing of it.
    expect(services.db.select().from(experiments).all().some((e) => e.experiment === 'feedback')).toBe(false);
    expect(JSON.stringify(await (await call('/api/learning-profile')).json())).not.toMatch(/quick checks? ha(s|ve) added/);
  });
});

describe('the help a written check gives after a miss', () => {
  it('gives hints one at a time on one problem and the worked solution on the other', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const probe = probes()[0]!;
    const body = bodyOf(probeId);
    const gradedBefore = callsOf('answer.grade').length;
    let dto: ProbePlayDto = await (await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).json();
    const seen: Record<string, { explanation: boolean; canHint: boolean }> = {};
    for (let i = 0; i < 80 && !dto.view!.completed; i++) {
      const step = dto.view!.steps.at(-1)!;
      if (step.type === 'exercise' && step.attempts.length === 0 && !seen[step.nodeKey]) {
        dto = await act(probeId, { type: 'answer', response: { type: 'mcq', option_ids: ['b'] } });
        const after = dto.view!.steps.at(-1)!;
        if (after.type !== 'exercise') throw new Error('expected the practice problem');
        seen[step.nodeKey] = { explanation: after.explanation_md !== null, canHint: after.canHint };
        continue;
      }
      dto = await act(probeId, botAction(step, body));
    }
    expect(dto.view!.completed).toBe(true);
    for (const arm of probe.design.arms) {
      // A worked solution is shown at once after the miss. With hints, the solution stays hidden and a hint can be asked for.
      expect(seen[arm.node_id]).toEqual(arm.condition === 'worked_solution' ? { explanation: true, canHint: false } : { explanation: false, canHint: true });
    }
    // The practice problems are graded by code: the only AI calls of the sitting are the two answers from memory.
    expect(callsOf('answer.grade')).toHaveLength(gradedBefore + 2);
    // The grader was told what kind of answer it was reading.
    expect(probes()[0]!.outcomes).toEqual({ a1: 1, a2: 1 });
  });
});

describe('when a written check is offered', () => {
  it('is never offered in a Quick session, and nothing is written for a learner with no profile', async () => {
    await learned();
    expect((await offered('quick')).quickCheck).toBeNull();
    // It was written all the same, for the next longer session.
    expect(probes().map((p) => p.status)).toEqual(['ready']);
    expect((await today('deep')).quickCheck).not.toBeNull();

    const other = await otherProfile();
    expect((await today('standard', other)).quickCheck).toBeNull();
    await services.jobs.idle();
    expect(probes().filter((p) => p.profileId === other)).toHaveLength(0);
  });

  it('is not written at all under the Focus profile', async () => {
    await learned();
    const settings = services.db.select().from(profiles).where(eq(profiles.id, profileId)).get()!.settings;
    services.db.update(profiles).set({ settings: { ...settings, focusProfile: true } }).where(eq(profiles.id, profileId)).run();
    expect((await offered()).quickCheck).toBeNull();
    expect(probes()).toHaveLength(0);
  });

  it('is closed, takes no more answers and is never counted, when the Focus profile is switched on while it is under way', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).status).toBe(201);
    const settings = services.db.select().from(profiles).where(eq(profiles.id, profileId)).get()!.settings;
    services.db.update(profiles).set({ settings: { ...settings, focusProfile: true } }).where(eq(profiles.id, profileId)).run();
    // From a page left open, without Today having been opened: the answer is refused.
    const late = await post(`/api/probes/${probeId}/act`, { action: { type: 'answer', response: { type: 'mcq', option_ids: ['b'] } } });
    expect(late.status).toBe(409);
    expect((await late.json()).error).toBe('This check is closed.');
    expect((await today()).quickCheck).toBeNull();
    const probe = probes().find((p) => p.id === probeId)!;
    expect([probe.status, probe.completedAt, probe.outcomes]).toEqual(['done', null, null]);
  });

  it('can be skipped: that is recorded, and the same thing is not asked about or written again for a week', async () => {
    const skill = await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    expect((await post(`/api/probes/${probeId}/skip`, { mode: 'standard' })).status).toBe(200);
    expect(probes()[0]!.status).toBe('skipped');
    expect(services.db.select().from(profileChecks).all().map((h) => [h.traitId, h.outcome, h.probeId])).toEqual([['feedback_style', 'skipped', probeId]]);
    expect((await play(probeId)).status).toBe('gone');
    // It cannot be started after all, or skipped twice.
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).status).toBe(409);
    expect((await post(`/api/probes/${probeId}/skip`, { mode: 'standard' })).status).toBe(409);

    services.clock.offsetMs += (CHECK_RULES.skipDays - 1) * DAY;
    expect((await offered()).quickCheck).toBeNull();
    expect(probes()).toHaveLength(1);
    // After the week another is written only if two more concepts match, and never on the two the first one used.
    services.clock.offsetMs += 2 * DAY;
    const used = new Set(probes()[0]!.design.arms.map((a) => a.node_id));
    const more = choosePair(learnedCandidates(services.db, skill.id), used, services.now());
    await offered();
    expect(probes()).toHaveLength(more ? 2 : 1);
    expect(probes().slice(1).every((p) => p.design.arms.every((a) => !used.has(a.node_id)))).toBe(true);
  });

  it('is offered at most once a day, picks up where it was left, and comes before any other check the next day', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const body = bodyOf(probeId);
    let dto: ProbePlayDto = await (await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).json();
    expect(dto.status).toBe('started');
    dto = await act(probeId, botAction(dto.view!.steps.at(-1)!, body));
    expect((await today()).quickCheck).toEqual({ probeId, skillTitle: expect.any(String), started: true });
    expect((await play(probeId)).view!.position).toBe(dto.view!.position);
    // Starting it again changes nothing and records nothing more.
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).status).toBe(200);
    expect(services.db.select().from(profileChecks).all()).toHaveLength(1);
    // The next day it is still there to carry on with, and the other kind of check is not offered beside it.
    services.clock.offsetMs += DAY;
    const next = await today();
    expect(next.quickCheck).toEqual({ probeId, skillTitle: expect.any(String), started: true });
    expect(next.check).toBeNull();
    expect((await post('/api/checks/start', { mode: 'standard' })).status).toBe(409);
    // Half a check counts for nothing.
    expect(probes()[0]!.outcomes).toBeNull();
  });

  it('is not offered, and cannot be started, once three checks of either kind were started in the week', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    for (const daysAgo of [1, 2, 3]) {
      const at = services.now() - daysAgo * DAY;
      services.db.insert(profileChecks).values({ id: `h${daysAgo}`, createdAt: at, updatedAt: at, profileId, traitId: 'calibration', outcome: 'started', sessionId: null, probeId: null }).run();
    }
    expect((await today()).quickCheck).toBeNull();
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).status).toBe(409);
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'quick' })).status).toBe(409);
    // Once the oldest is more than a week old it is offered again.
    services.clock.offsetMs += 5 * DAY;
    expect((await today()).quickCheck).toEqual({ probeId, skillTitle: expect.any(String), started: false });
  });

  it('is not offered beside a review sitting that is under way, and cannot be started beside one from a page left open', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 30 })).json();
    expect(sitting.view.current).not.toBeNull();
    expect((await today()).quickCheck).toBeNull();
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).status).toBe(409);
    expect(probes()[0]!.status).toBe('ready');
    await post(`/api/reviews/${sitting.id}/end`);
    expect((await today()).quickCheck).not.toBeNull();
  });

  it('is not offered when too few AI calls are left today to grade its two answers', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    cap(services.budget.usageToday().calls + PROBE_RULES.gradingCalls - 1);
    expect((await today()).quickCheck).toBeNull();
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).status).toBe(409);
    cap(services.budget.usageToday().calls + PROBE_RULES.gradingCalls);
    expect((await today()).quickCheck).not.toBeNull();
  });

  it('closes a check left half done for a week, counts nothing from it, and takes no more answers to it', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const body = bodyOf(probeId);
    let dto: ProbePlayDto = await (await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).json();
    // The first concept is finished and the second problem is on screen, unanswered.
    for (let i = 0; i < 40 && dto.view!.steps.filter((s) => s.type === 'exercise').length < 2; i++) {
      const step = dto.view!.steps.at(-1)!;
      dto = await act(probeId, step.type === 'exercise' && step.attempts.length === 0 ? { type: 'answer', response: { type: 'mcq', option_ids: ['b'] } } : botAction(step, body));
    }
    expect(services.db.select().from(receipts).all().filter((r) => r.kind === 'probe')).toHaveLength(1);
    services.clock.offsetMs += 8 * DAY;
    await today();
    const probe = probes().find((p) => p.id === probeId)!;
    expect([probe.status, probe.completedAt, probe.outcomes]).toEqual(['done', null, null]);
    expect((await play(probeId)).status).toBe('gone');
    // An answer that the step itself would take is refused: the check is closed.
    const answersBefore = services.db.select().from(attempts).all().length;
    const late = await post(`/api/probes/${probeId}/act`, { action: { type: 'answer', response: { type: 'mcq', option_ids: ['b'] } } });
    expect(late.status).toBe(409);
    expect((await late.json()).error).toBe('This check is closed.');
    expect(services.db.select().from(attempts).all()).toHaveLength(answersBefore);
    expect(probes().find((p) => p.id === probeId)!.outcomes).toBeNull();
  });

  it('is closed after a week on a page left open too: an answer is refused though Today was never opened again', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const body = bodyOf(probeId);
    let dto: ProbePlayDto = await (await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).json();
    for (let i = 0; i < 40 && dto.view!.steps.filter((s) => s.type === 'exercise').length < 2; i++) {
      const step = dto.view!.steps.at(-1)!;
      dto = await act(probeId, step.type === 'exercise' && step.attempts.length === 0 ? { type: 'answer', response: { type: 'mcq', option_ids: ['b'] } } : botAction(step, body));
    }
    services.clock.offsetMs += 8 * DAY;
    const answersBefore = services.db.select().from(attempts).all().length;
    const late = await post(`/api/probes/${probeId}/act`, { action: { type: 'answer', response: { type: 'mcq', option_ids: ['b'] } } });
    expect(late.status).toBe(409);
    expect((await late.json()).error).toBe('This check is closed.');
    expect(services.db.select().from(attempts).all()).toHaveLength(answersBefore);
    const probe = probes().find((p) => p.id === probeId)!;
    expect([probe.status, probe.completedAt, probe.outcomes]).toEqual(['done', null, null]);
  });

  it('cannot be started or skipped from a page left open once a change to the course has taken one of its concepts away', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const arm = probes()[0]!.design.arms[0]!;
    services.db.update(nodes).set({ state: 'retired' }).where(eq(nodes.nodeKey, arm.node_id)).run();
    // Today is not opened: the page still shows the offer.
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).status).toBe(409);
    expect(probes().find((p) => p.id === probeId)!.status).toBe('dropped');
    expect((await post(`/api/probes/${probeId}/skip`, { mode: 'standard' })).status).toBe(409);
  });

  it('is dropped unasked when its question is settled first, or when a change to the course takes one of its concepts away', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const arm = probes()[0]!.design.arms[0]!;
    services.db.update(nodes).set({ state: 'retired' }).where(eq(nodes.nodeKey, arm.node_id)).run();
    expect((await today()).quickCheck).toBeNull();
    expect(probes()[0]!.status).toBe('dropped');
    expect((await play(probeId)).status).toBe('gone');

    // Another may be written on other concepts. Then the question is settled: that one is dropped too, and none follows.
    await services.jobs.idle();
    services.db.insert(experiments).values({ id: 'x1', createdAt: services.now(), updatedAt: services.now(), profileId, experiment: 'feedback', seed: 's', status: 'settled', readout: null, settledAt: services.now() }).run();
    await offered();
    await offered();
    expect(probes().every((p) => p.status === 'dropped')).toBe(true);
    expect(probes().every((p) => !p.design.arms.some((a) => a.node_id === arm.node_id) || p.id === probeId)).toBe(true);
  });

  it('belongs to its learner: another profile can neither see it, start it, answer it nor skip it', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const other = await otherProfile();
    expect((await call(`/api/probes/${probeId}`, { profile: other })).status).toBe(404);
    for (const path of ['start', 'skip']) expect((await post(`/api/probes/${probeId}/${path}`, { mode: 'standard' }, other)).status).toBe(404);
    expect((await post(`/api/probes/${probeId}/act`, { action: { type: 'continue' } }, other)).status).toBe(404);
    expect(probes()[0]!.status).toBe('ready');
  });
});

describe('how a written check is made', () => {
  it('is written once more when its review says so, given up quietly when that fails too, and not tried on the same two concepts again', async () => {
    services.close();
    let reviews = 0;
    const regenerate = (input: any): unknown =>
      input?.content_kind === 'probe' && input.mode === 'review'
        ? { mode: 'review', verdict: 'regenerate', resolutions: [], issues: [], patches: [], regenerate_reason: `Attempt ${++reviews}: the two problems are not a fair match.`, checked_summary: '', warnings: [] }
        : demoVerify(input);
    boot({ fixtures: { 'content.verify': regenerate } });
    await newLearner();
    const skill = await learned();
    expect((await offered()).quickCheck).toBeNull();

    expect(reviews).toBe(PROBE_RULES.builds);
    expect(callsOf('profile.probe')).toHaveLength(PROBE_RULES.builds);
    const probe = probes()[0]!;
    expect(probe.status).toBe('failed');
    expect(probe.failure).toMatch(/didn't pass its independent review/);
    expect(services.db.select().from(contentVersions).all().filter((v) => v.ownerId === probe.id).map((v) => v.status)).toEqual(['rejected', 'rejected']);
    // Nothing the learner need be told: the job did not fail, and Today shows nothing.
    expect(probeJobs().map((j) => j.status)).toEqual(['succeeded']);
    // It is not tried again for a week, and then never on the same two concepts.
    services.clock.offsetMs += (PROBE_RULES.retryDays - 1) * DAY;
    await offered();
    expect(probes()).toHaveLength(1);
    services.clock.offsetMs += 2 * DAY;
    const used = new Set(probe.design.arms.map((a) => a.node_id));
    const more = choosePair(learnedCandidates(services.db, skill.id), used, services.now());
    await offered();
    expect(probes()).toHaveLength(more ? 2 : 1);
    expect(probes().slice(1).every((p) => p.design.arms.every((a) => !used.has(a.node_id)))).toBe(true);
  });

  it('is corrected by its review when a small thing is wrong, and the corrected copy is reviewed once more before it is offered', async () => {
    services.close();
    let reviews = 0;
    const correct = (input: any): unknown => {
      if (input?.content_kind !== 'probe' || input.mode !== 'review') return demoVerify(input);
      reviews++;
      // The corrected copy is passed as it stands.
      if (input.patched_version) return demoVerify(input);
      const rubric = [{ id: 'c1', criterion: 'States the central idea, as the question asks', points: 2, core: true }, { id: 'c2', criterion: 'Gives the reason it holds, as the question asks', points: 1, core: false }];
      return {
        mode: 'review',
        verdict: 'fix',
        resolutions: [],
        issues: [{ id: 'i1', target: 'exercise', target_id: 'c1', severity: 'major', type: 'other', explanation: 'A rubric line asks for more than the question does.', suggested_fix: 'Tie each line to the question.' }],
        patches: [{ issue_id: 'i1', target: 'exercise', id: 'c1', field: 'rubric', value_json: JSON.stringify(rubric) }],
        regenerate_reason: null,
        checked_summary: 'One rubric corrected.',
        warnings: [],
      };
    };
    boot({ fixtures: { 'content.verify': correct } });
    await newLearner();
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;

    // One writing, and two reviews: of the writing, and of its corrected copy. No second writing.
    expect(callsOf('profile.probe')).toHaveLength(1);
    expect(reviews).toBe(2);
    const versions = services.db.select().from(contentVersions).all().filter((v) => v.ownerId === probeId).sort((a, b) => a.version - b.version);
    expect(versions.map((v) => v.status)).toEqual(['superseded', 'published']);
    expect(versions[1]!.verification.patchedFrom).toBe(versions[0]!.id);
    // What the learner is given is the corrected copy.
    const body = bodyOf(probeId);
    expect(body.exercises.find((e) => e.id === 'c1')!.rubric[0]!.criterion).toBe('States the central idea, as the question asks');
    expect(probes()[0]!.status).toBe('ready');
    expect((await take(probeId)).view!.completed).toBe(true);
  });

  it('waits for the daily limit like any other background work, and is never offered half written', async () => {
    await learned();
    cap(services.budget.usageToday().calls);
    expect((await offered()).quickCheck).toBeNull();
    expect(callsOf('profile.probe').filter((c) => c.status === 'ok')).toHaveLength(0);
    expect(probeJobs().map((j) => j.status)).toEqual(['paused']);
    expect(probes().map((p) => p.status)).toEqual(['writing']);
    // Looking again, even hours later, queues nothing more and gives nothing up.
    services.clock.offsetMs += 3 * 3_600_000;
    await today();
    await today();
    expect(probeJobs()).toHaveLength(1);
    expect(probes().map((p) => p.status)).toEqual(['writing']);

    cap(services.budget.usageToday().calls + 20);
    services.jobs.resumePaused();
    await services.jobs.idle();
    expect(probeJobs().map((j) => j.status)).toEqual(['succeeded']);
    expect(probes().map((p) => p.status)).toEqual(['ready']);
    expect((await today()).quickCheck).not.toBeNull();
  });

  it('makes no call for a check that was dropped while its writing waited', async () => {
    await learned();
    cap(services.budget.usageToday().calls);
    await offered();
    expect(probeJobs().map((j) => j.status)).toEqual(['paused']);
    // The question is settled meanwhile: the check is dropped before a word of it is written.
    services.db.insert(experiments).values({ id: 'x1', createdAt: services.now(), updatedAt: services.now(), profileId, experiment: 'feedback', seed: 's', status: 'settled', readout: null, settledAt: services.now() }).run();
    await today();
    expect(probes().map((p) => p.status)).toEqual(['dropped']);
    cap(services.budget.usageToday().calls + 20);
    services.jobs.resumePaused();
    await services.jobs.idle();
    expect(callsOf('profile.probe')).toHaveLength(0);
    expect(services.db.select().from(contentVersions).all().filter((v) => v.kind === 'probe')).toHaveLength(0);
    expect(probes().map((p) => p.status)).toEqual(['dropped']);
  });
});

describe('what a written check leaves behind', () => {
  it('travels with the profile in an export, and goes with the profile when it is deleted', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    await take(probeId);
    const exported = await (await call(`/api/profiles/${profileId}/export`)).json();
    expect(exported.json.tables.profile_probes.map((p: { id: string }) => p.id)).toEqual([probeId]);
    expect(exported.json.tables.content_versions.some((v: { kind: string; owner_id: string }) => v.kind === 'probe' && v.owner_id === probeId)).toBe(true);
    expect(exported.json.tables.profile_checks.map((h: { probe_id: string | null }) => h.probe_id)).toEqual([probeId]);

    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE', profile: null })).status).toBeLessThan(300);
    expect(probes()).toHaveLength(0);
    expect(services.db.select().from(contentVersions).all().filter((v) => v.kind === 'probe')).toHaveLength(0);
    expect(services.db.select().from(profileChecks).all()).toHaveLength(0);

    // Brought back from the file, it is there again with what it found.
    expect((await call('/api/profiles/import', { method: 'POST', body: JSON.stringify(exported.json), profile: null })).status).toBe(201);
    expect(probes().map((p) => [p.id, p.status, p.outcomes])).toEqual([[probeId, 'done', { a1: 1, a2: 1 }]]);
  });

  it('goes with its skill when the skill is deleted, its writing is stopped, and the profile can still be exported and brought back', async () => {
    const skill = await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    await take(probeId);
    // A second check is waiting to be written when the skill goes.
    services.clock.offsetMs += DAY;
    cap(services.budget.usageToday().calls);
    await offered();
    const waiting = probeJobs().filter((j) => j.status === 'paused');
    expect(probes().filter((p) => p.status === 'writing')).toHaveLength(waiting.length);

    expect((await call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    await services.jobs.idle();
    expect(probes()).toHaveLength(0);
    expect(probeJobs()).toHaveLength(0);
    // That a check was once started is still on record, for the weekly limit, without the check it was about.
    expect(services.db.select().from(profileChecks).all().map((h) => [h.outcome, h.probeId])).toEqual([['started', null]]);

    cap(services.budget.usageToday().calls + 50);
    const exported = await (await call(`/api/profiles/${profileId}/export`)).json();
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE', profile: null })).status).toBeLessThan(300);
    expect((await call('/api/profiles/import', { method: 'POST', body: JSON.stringify(exported.json), profile: null })).status).toBe(201);
  });
});
