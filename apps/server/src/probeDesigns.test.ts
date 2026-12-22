// The other designs of the written "Need more information" check (Part 2m): a short recap of each idea, shown one
// way on one idea and the other way on the other. Which question a check is written for, how each design is made,
// when its results count, and that the limits of a check hold whatever its design.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter, demoVerify } from '@pace/ai';
import { CHECK_RULES, FORMAT_ITEMS, PROBE_RULES, resolvePaths, type HowYouLearnDto, type LessonOutput, type LessonPlayDto, type ProbeBody, type ProbePlayDto, type ProbeState, type ReviewPlayDto, type SkillDetailDto, type SkillInput, type TodayDto } from '@pace/core';
import { aiCallLog, and, attempts, contentVersions, engineConfig, eq, experiments, generationJobs, lessons, nodes, profileChecks, profileProbes, profiles, receipts, reviewCards } from '@pace/db';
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
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', body: JSON.stringify(body) });
const skillBody = (requestText: string): SkillInput => ({ requestText, goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' });

async function course(requestText: string): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', skillBody(requestText))).json();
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
const today = async (mode = 'standard'): Promise<TodayDto> => (await call(`/api/today?mode=${mode}&minutes=30`)).json();
const probes = () => services.db.select().from(profileProbes).all().sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
const callsOf = (taskId: string) => services.db.select().from(aiCallLog).all().filter((c) => c.taskId === taskId);
const bodyOf = (probeId: string): ProbeBody => {
  const probe = services.db.select().from(profileProbes).where(eq(profileProbes.id, probeId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, probe.currentVersionId!)).get()!.body as ProbeBody;
};
const act = async (probeId: string, action: unknown): Promise<ProbePlayDto> => (await post(`/api/probes/${probeId}/act`, { action })).json();
const learnJson = async (): Promise<string> => JSON.stringify(await (await call('/api/learning-profile')).json());
const cap = (dailyCallCap: number): void => void services.db.update(engineConfig).set({ dailyCallCap }).where(eq(engineConfig.id, 'default')).run();

const FULL = 'The idea holds because of the reason behind it.';
/** Three words: a partial answer to the Demo grader, so the idea counts as one that slipped. */
const PARTIAL = 'Not quite sure';
async function review(answer: string): Promise<void> {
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
 * later, and then sixteen quiet days. With `PARTIAL`, every reviewed concept slipped at that review.
 */
async function learned(reviewAnswer = PARTIAL, requestText = 'Percentages and ratios', lessonCount = 3): Promise<SkillDetailDto> {
  await assessed();
  const skill = await course(requestText);
  // Three lessons are the sample course's first level, which has one pair of ideas a check can use. Six have two.
  for (const lesson of skill.lessons.slice(0, lessonCount)) await finish(lesson.id);
  services.clock.offsetMs += 4 * DAY;
  await review(reviewAnswer);
  services.clock.offsetMs += 16 * DAY;
  return skill;
}
async function offered(mode = 'standard'): Promise<TodayDto> {
  await today(mode);
  await services.jobs.idle();
  return today(mode);
}
/** Gives a teaching question its verdict, as if lessons had settled it. */
function settle(experiment: 'sequencing' | 'feedback' | 'format'): void {
  const now = services.now();
  const row = services.db.select().from(experiments).where(and(eq(experiments.profileId, profileId), eq(experiments.experiment, experiment))).get();
  if (row) services.db.update(experiments).set({ status: 'settled', settledAt: now, updatedAt: now }).where(eq(experiments.id, row.id)).run();
  else services.db.insert(experiments).values({ id: `x-${experiment}`, createdAt: now, updatedAt: now, profileId, experiment, seed: 's', status: 'settled', readout: null, settledAt: now }).run();
}
/**
 * Takes a check to its end. `miss`: the one try at each practice problem is wrong (the second statement is never
 * the key in Demo mode). `pauseMs`: a break taken with the second recap on screen, after which the page is loaded
 * again. `recall`: what is written from memory. Each recap is left after twenty seconds.
 */
async function take(probeId: string, opts: { miss?: boolean; pauseMs?: number; recall?: string } = {}): Promise<ProbePlayDto> {
  const body = bodyOf(probeId);
  let dto: ProbePlayDto = await (await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).json();
  let recaps = 0;
  for (let i = 0; i < 80 && !dto.view!.completed; i++) {
    const step = dto.view!.steps.at(-1)!;
    // The first design: a practice problem with help after a miss.
    if (step.type === 'exercise' && step.attempts.length === 0) dto = await act(probeId, { type: 'answer', response: { type: 'mcq', option_ids: [opts.miss === false ? 'a' : 'b'] } });
    // A design with a recap: one try, by the words of the choice, and nothing said about it.
    else if (step.type === 'predict' && step.attempts.length === 0) dto = await act(probeId, { type: 'commit', text: opts.miss === false ? 'The first statement' : 'The second statement' });
    else if (step.type === 'explain') {
      if (++recaps === 2 && opts.pauseMs) {
        services.clock.offsetMs += opts.pauseMs;
        dto = await (await call(`/api/probes/${probeId}`)).json();
      }
      services.clock.offsetMs += 20_000;
      dto = await act(probeId, { type: 'continue' });
    } else if (step.type === 'verify' && step.phase === 'answer') dto = await act(probeId, { type: 'answer', response: { type: 'free_recall', text: opts.recall ?? PARTIAL } });
    else dto = await act(probeId, botAction(step, body));
  }
  return dto;
}

function boot(options: ConstructorParameters<typeof MockAdapter>[0] = {}): void {
  mock = new MockAdapter(options);
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-probe-designs-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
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

describe('which teaching question a written check is for', () => {
  it('follows the order lessons take the questions in, leaving out what is settled and what cannot be asked fairly', async () => {
    const skill = await learned();
    // Every reviewed idea slipped, and "example or rule first" is the question lessons are on: the check is for that.
    let offer = (await offered()).quickCheck!;
    expect(probes().map((p) => [p.design.kind, p.design.experiment, p.traitId, p.status])).toEqual([['sequencing_pair', 'sequencing', 'sequencing', 'ready']]);
    expect(offer).toEqual({ probeId: probes()[0]!.id, skillTitle: skill.title, started: false, recap: true });

    // That question gets its verdict: its check is dropped unseen, and the next is for the help after a miss.
    settle('sequencing');
    expect((await today()).quickCheck).toBeNull();
    expect(probes()[0]!.status).toBe('dropped');
    offer = (await offered()).quickCheck!;
    expect(probes().map((p) => p.design.kind)).toEqual(['sequencing_pair', 'feedback_pair']);
    // The first design's offer is exactly what it was: it has no recap.
    expect(offer).toEqual({ probeId: probes()[1]!.id, skillTitle: skill.title, started: false });

    // Words or a picture is asked only of ideas the course map gives a picture to. This course has none: no check.
    settle('feedback');
    expect((await today()).quickCheck).toBeNull();
    expect((await offered()).quickCheck).toBeNull();
    expect(probes().map((p) => p.status)).toEqual(['dropped', 'dropped']);

    // With every question settled nothing is written, whatever the ideas are like.
    settle('format');
    services.db.update(nodes).set({ viz: { affordance: 'some', widget: 'parameter_slider', hook: 'A picture.' } }).where(eq(nodes.skillId, skill.id)).run();
    expect((await offered()).quickCheck).toBeNull();
    expect(probes()).toHaveLength(2);
  });

  it('is for the help after a miss, as before, when no two ideas slipped at their last review', async () => {
    await learned(FULL);
    await offered();
    expect(probes().map((p) => [p.design.kind, p.traitId])).toEqual([['feedback_pair', 'feedback_style']]);
    // And when that question is settled, nothing follows: a recap could not be told apart on ideas the learner has.
    settle('feedback');
    await today();
    expect((await offered()).quickCheck).toBeNull();
    expect(probes().map((p) => p.status)).toEqual(['dropped']);
  });

  it('is for words or a picture once the two earlier questions are settled and two slipped ideas have a picture', async () => {
    await learned(PARTIAL, 'Reading charts');
    settle('sequencing');
    settle('feedback');
    const offer = (await offered()).quickCheck!;
    const probe = probes()[0]!;
    expect([probe.design.kind, probe.traitId, probe.status]).toEqual(['format_pair', 'format_mix', 'ready']);
    expect(offer.recap).toBe(true);
    expect(probe.design.arms.map((a) => a.condition).sort()).toEqual(['text', 'visual']);
    for (const arm of probe.design.arms) expect(services.db.select().from(nodes).where(eq(nodes.nodeKey, arm.node_id)).get()!.viz).not.toBeNull();
  });
});

describe('a check with a recap, as it is made', () => {
  it('is written, solved blind and reviewed like the first design, and reserves the same calls', async () => {
    await learned();
    const verifiedBefore = callsOf('content.verify').length;
    const cardBefore = await learnJson();
    expect((await today()).quickCheck).toBeNull();
    expect(probes().map((p) => p.status)).toEqual(['writing']);
    const job = services.db.select().from(generationJobs).all().find((j) => j.kind === 'profile.probe')!;
    expect(job.reservedCalls).toBe(8);
    await services.jobs.idle();

    const probe = probes()[0]!;
    expect(probe.status).toBe('ready');
    expect(callsOf('profile.probe')).toHaveLength(1);
    expect(callsOf('content.verify')).toHaveLength(verifiedBefore + 2);
    // The two ideas both slipped at their last review, are of one kind, and get one order each.
    const slipped = new Set(services.db.select().from(receipts).all().filter((r) => r.kind === 'review' && r.grade !== 'recalled').map((r) => r.nodeKey));
    expect(probe.design.arms.every((arm) => slipped.has(arm.node_id))).toBe(true);
    expect(probe.design.arms.map((a) => a.condition).sort()).toEqual(['example_first', 'rule_first']);

    // Both problems first, met cold; then per idea the recap and the question from memory; then how the problems
    // work out. The recap's two parts are in the arm's order.
    const body = bodyOf(probe.id);
    expect(body.segments.map((s) => s.kind)).toEqual(['predict', 'predict', 'resolve', 'verify', 'resolve', 'verify', 'close', 'close']);
    for (const arm of probe.design.arms) {
      const shown = body.segments.find((s) => s.id === `${arm.arm_id}t`)!;
      const parts = body.probe.teach![arm.arm_id]!;
      expect(shown.kind === 'resolve' && shown.content_md).toBe(arm.condition === 'example_first' ? `${parts.example_md}\n\n${parts.rule_md}` : `${parts.rule_md}\n\n${parts.example_md}`);
    }
    // The practice problems carry no hints, and no practice step holds them: they are answered once, by their words.
    expect(body.exercises.filter((e) => e.type === 'mcq').every((e) => e.hints.length === 0)).toBe(true);
    // The blind solver was given the questions and nothing of the recaps.
    const solve = callsOf('content.verify').slice(verifiedBefore)[0]!;
    expect(JSON.stringify(solve)).not.toContain('Demo mode, the rule');

    // Writing it opened no question and changed nothing on "How you learn".
    expect(await learnJson()).toBe(cardBefore);
    const dto: ProbePlayDto = await (await call(`/api/probes/${probe.id}`)).json();
    expect([dto.status, dto.view]).toEqual(['ready', null]);
    expect(dto.intro.startsWith('Need more information:')).toBe(true);
    // Nothing the browser is sent before the start holds a recap, a key or the design.
    expect(JSON.stringify(dto)).not.toMatch(/example_first|rule_first|Demo mode, the rule|Worked through/);
  });

  it('makes no more calls than it reserved, even when both writings are corrected and both corrections fail', async () => {
    services.close();
    // The worst a review can do: correct each writing, then turn the corrected copy down.
    const stubborn = (input: any): unknown => {
      if (input?.content_kind !== 'probe' || input.mode !== 'review') return demoVerify(input);
      if (input.patched_version) return { mode: 'review', verdict: 'regenerate', resolutions: [], issues: [], patches: [], regenerate_reason: 'Still not a fair match.', checked_summary: '', warnings: [] };
      const rule = 'Demo mode, the rule, said again by the reviewer: the idea is one thing, and it holds for one reason that you can state.';
      return {
        mode: 'review',
        verdict: 'fix',
        resolutions: [],
        issues: [{ id: 'i1', target: 'segment', target_id: 'a1', severity: 'major', type: 'other', explanation: 'The rule is vague.', suggested_fix: 'Say it exactly.' }],
        patches: [{ issue_id: 'i1', target: 'segment', id: 'a1', field: 'rule_md', value_json: JSON.stringify(rule) }],
        regenerate_reason: null,
        checked_summary: '',
        warnings: [],
      };
    };
    boot({ fixtures: { 'content.verify': stubborn } });
    await newLearner();
    await learned();
    const before = callsOf('content.verify').length;
    expect((await offered()).quickCheck).toBeNull();
    const probe = probes()[0]!;
    expect([probe.design.kind, probe.status]).toEqual(['sequencing_pair', 'failed']);
    const made = callsOf('profile.probe').length + callsOf('content.verify').length - before;
    const job = services.db.select().from(generationJobs).all().find((j) => j.kind === 'profile.probe')!;
    // Two writings, two blind solves, two reviews, and the review of each corrected copy.
    expect([callsOf('profile.probe').length, made]).toEqual([PROBE_RULES.builds, 8]);
    expect(made).toBe(job.reservedCalls);
    expect(job.status).toBe('succeeded');
  });

  it('has its recap corrected by the review, and what the learner is shown is put together again from the corrected part', async () => {
    services.close();
    let reviews = 0;
    const rule = 'Demo mode, the rule, said again by the reviewer: the idea is one thing, and it holds for one reason that you can state.';
    const correct = (input: any): unknown => {
      if (input?.content_kind !== 'probe' || input.mode !== 'review') return demoVerify(input);
      reviews++;
      // The reviewer is shown each recap as written, and what code already checked for this design.
      expect(input.content.explanations.map((x: any) => x.id)).toEqual(['a1', 'a2']);
      expect(input.tool_results.checked_by_code.join('\n')).toMatch(/rule_md and example_md/);
      if (input.patched_version) return demoVerify(input);
      return {
        mode: 'review',
        verdict: 'fix',
        resolutions: [],
        issues: [{ id: 'i1', target: 'segment', target_id: 'a2', severity: 'major', type: 'other', explanation: 'The rule is vague.', suggested_fix: 'Say it exactly.' }],
        patches: [{ issue_id: 'i1', target: 'segment', id: 'a2', field: 'rule_md', value_json: JSON.stringify(rule) }],
        regenerate_reason: null,
        checked_summary: 'One recap corrected.',
        warnings: [],
      };
    };
    boot({ fixtures: { 'content.verify': correct } });
    await newLearner();
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    expect(callsOf('profile.probe')).toHaveLength(1);
    expect(reviews).toBe(2);
    const versions = services.db.select().from(contentVersions).all().filter((v) => v.ownerId === probeId).sort((a, b) => a.version - b.version);
    expect(versions.map((v) => v.status)).toEqual(['superseded', 'published']);
    const body = bodyOf(probeId);
    const arm = probes()[0]!.design.arms[1]!;
    expect(body.probe.teach!.a2!.rule_md).toBe(rule);
    const shown = body.segments.find((s) => s.id === 'a2t')!;
    const example = body.probe.teach!.a2!.example_md;
    expect(shown.kind === 'resolve' && shown.content_md).toBe(arm.condition === 'example_first' ? `${example}\n\n${rule}` : `${rule}\n\n${example}`);
    expect((await take(probeId)).view!.completed).toBe(true);
  });
});

describe('when a check with a recap counts', () => {
  it('counts when both problems were missed, both recaps were read and it was taken in one go; and moves nothing else', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const cardsBefore = JSON.stringify(services.db.select().from(reviewCards).all());
    const statesBefore = JSON.stringify(services.db.select({ key: nodes.nodeKey, state: nodes.state }).from(nodes).all());
    const gradedBefore = callsOf('answer.grade').length;

    const done = await take(probeId, { miss: true, recall: PARTIAL });
    expect(done.status).toBe('done');
    expect(done.recap).toBe(true);
    expect(done.view!.steps.map((s) => s.type)).toEqual(['predict', 'predict', 'explain', 'verify', 'explain', 'verify', 'read', 'read']);
    // Each problem took one answer and offered no hint. How it works out is in the two notes at the end.
    for (const step of done.view!.steps) if (step.type === 'predict') expect([step.attempts.length, step.hints.length, step.canHint]).toEqual([1, 0, false]);
    expect(done.view!.steps.slice(-2).every((s) => s.type === 'read' && s.content_md.includes('**The first statement**') && s.content_md.includes('Worked through'))).toBe(true);

    const probe = probes()[0]!;
    expect(probe.outcomes).toEqual({ a1: 0.5, a2: 0.5 });
    expect(probe.outcomeAt).not.toBeNull();
    // Two receipts of the check's own kind, and only the two answers from memory cost an AI call.
    expect(services.db.select().from(receipts).all().filter((r) => r.kind === 'probe')).toHaveLength(2);
    // A partial answer is read a second time, so two to four calls: never more than the offer made sure were left.
    const graded = callsOf('answer.grade').length - gradedBefore;
    expect(graded).toBeGreaterThanOrEqual(2);
    expect(graded).toBeLessThanOrEqual(PROBE_RULES.gradingCalls);
    expect(JSON.stringify(services.db.select().from(reviewCards).all())).toBe(cardsBefore);
    expect(JSON.stringify(services.db.select({ key: nodes.nodeKey, state: nodes.state }).from(nodes).all())).toBe(statesBefore);
    expect(services.db.select().from(attempts).all().filter((x) => x.contentVersionId === probe.currentVersionId).every((x) => x.lessonId === null)).toBe(true);

    // The results are its own question's, said in words on "How you learn", and no other question was opened by it.
    expect(services.db.select().from(experiments).all().filter((e) => e.profileId === profileId).map((e) => e.experiment)).toEqual(['sequencing']);
    const learn = (await (await call('/api/learning-profile')).json()) as HowYouLearnDto;
    expect(JSON.stringify(learn.traits.find((t) => t.id === 'sequencing'))).toMatch(/one quick check has added 2 results\. It takes about thirty results before the app can tell\./i);
    expect(JSON.stringify(learn)).not.toMatch(/\d+%/);
    expect(services.db.select().from(profileChecks).all().map((h) => [h.traitId, h.outcome, h.probeId])).toEqual([['sequencing', 'started', probe.id]]);
    expect((await offered()).quickCheck).toBeNull();
  });

  it('counts for nothing when a problem was got right at once: the recap after it had nothing to teach', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const before = await learnJson();
    const done = await take(probeId, { miss: false });
    expect(done.view!.completed).toBe(true);
    const probe = probes()[0]!;
    expect([probe.outcomes, probe.outcomeAt]).toEqual([null, null]);
    expect(services.db.select().from(receipts).all().filter((r) => r.kind === 'probe')).toHaveLength(2);
    expect(await learnJson()).toBe(before);
  });

  it('says nothing about a practice problem until both answers from memory are in: no key, no working, no right or wrong', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const body = bodyOf(probeId);
    let dto: ProbePlayDto = await (await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).json();
    const sent: string[] = [JSON.stringify(dto)];
    for (let i = 0; i < 60 && dto.view!.steps.at(-1)!.type !== 'read'; i++) {
      const step = dto.view!.steps.at(-1)!;
      if (step.type === 'predict' && step.attempts.length === 0) dto = await act(probeId, { type: 'commit', text: 'The second statement' });
      else if (step.type === 'verify' && step.phase === 'answer') dto = await act(probeId, { type: 'answer', response: { type: 'free_recall', text: FULL } });
      else {
        if (step.type === 'explain') services.clock.offsetMs += 20_000;
        dto = await act(probeId, botAction(step, body));
      }
      if (dto.view!.steps.at(-1)!.type !== 'read') sent.push(JSON.stringify(dto));
    }
    // Everything the browser was sent before the closing notes: the problems' words and choices, and nothing more of them.
    expect(sent.length).toBeGreaterThan(8);
    for (const json of sent) expect(json).not.toMatch(/Worked through|That mixes up cause and effect|option_ids|cause_effect_swap|"correct"/);
    // A problem can be answered once, and never by anything but a first try.
    const first = JSON.parse(sent[1]!) as ProbePlayDto;
    expect(first.view!.steps.at(-1)!.type).toBe('predict');
    expect((await post(`/api/probes/${probeId}/act`, { action: { type: 'hint' } })).status).toBe(409);
    // Both answers from memory are graded, so the check has counted, before the notes are read.
    expect(probes()[0]!.outcomes).toEqual({ a1: 1, a2: 1 });
    expect(dto.view!.steps.at(-1)!.type === 'read' && JSON.stringify(dto)).toContain('Worked through');
  });

  it('holds each recap for five seconds by the server\'s clock: an early Continue is refused, and loading the page again starts the time again', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    let dto: ProbePlayDto = await (await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).json();
    for (let i = 0; i < 6 && dto.view!.steps.at(-1)!.type !== 'explain'; i++) {
      const step = dto.view!.steps.at(-1)!;
      dto = await act(probeId, step.type === 'predict' && step.attempts.length === 0 ? { type: 'commit', noIdea: true } : { type: 'continue' });
    }
    // The recap has just been put on screen: the page is told how long it is held.
    expect(dto.view!.steps.at(-1)!.type).toBe('explain');
    expect(dto.holdMs).toBe(PROBE_RULES.readMs);
    // Whatever the page does, Continue is not taken yet, and the refusal changes nothing.
    services.clock.offsetMs += PROBE_RULES.readMs - 1_000;
    const early = await post(`/api/probes/${probeId}/act`, { action: { type: 'continue' } });
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: 'Take a moment with this one first. You can carry on in a few seconds.', holdMs: 1_000 });
    expect(probes()[0]!.stepIndex).toBe(2);
    // The learner goes away for an hour and opens the page again: the recap is put on screen again, and held again.
    services.clock.offsetMs += 3_600_000;
    const back: ProbePlayDto = await (await call(`/api/probes/${probeId}`)).json();
    expect(back.holdMs).toBe(PROBE_RULES.readMs);
    expect((await post(`/api/probes/${probeId}/act`, { action: { type: 'continue' } })).status).toBe(409);
    services.clock.offsetMs += PROBE_RULES.readMs;
    const on = await act(probeId, { type: 'continue' });
    expect(on.view!.steps.at(-1)!.type).toBe('verify');
    expect(on.holdMs).toBeUndefined();
    // Nobody is held on any other step: the question from memory is answered at once.
    expect((await post(`/api/probes/${probeId}/act`, { action: { type: 'answer', response: { type: 'free_recall', text: FULL } } })).status).toBe(200);
  });

  it('counts all the same when the learner stops part way and comes back hours later: nothing after the problems decides what counts', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const done = await take(probeId, { miss: true, pauseMs: 3 * 3_600_000, recall: FULL });
    expect(done.view!.completed).toBe(true);
    expect(probes()[0]!.outcomes).toEqual({ a1: 1, a2: 1 });
    expect(await learnJson()).toMatch(/quick check has added 2 results/i);
  });

  it('keeps no times for the first design, whose stored rows are as they were', async () => {
    await learned(FULL);
    const probeId = (await offered()).quickCheck!.probeId;
    expect(probes()[0]!.design.kind).toBe('feedback_pair');
    await take(probeId, { miss: true, recall: FULL });
    const probe = probes()[0]!;
    expect(Object.keys(probe.state as object)).toEqual(['steps']);
    expect(probe.outcomes).toEqual({ a1: 1, a2: 1 });
    expect(Object.keys(bodyOf(probeId).probe)).toEqual(['intro_md', 'practice', 'checks']);
    const dto: ProbePlayDto = await (await call(`/api/probes/${probeId}`)).json();
    expect(Object.keys(dto).sort()).toEqual(['intro', 'probeId', 'skillId', 'skillTitle', 'status', 'view']);
  });

  it('takes no first-try action on a check of the first design: its problems are answered as they always were', async () => {
    await learned(FULL);
    const probeId = (await offered()).quickCheck!.probeId;
    await post(`/api/probes/${probeId}/start`, { mode: 'standard' });
    const before = JSON.stringify(probes()[0]);
    for (const action of [{ type: 'commit', text: 'The first statement' }, { type: 'commit', noIdea: true }]) {
      const refused = await post(`/api/probes/${probeId}/act`, { action });
      expect(refused.status).toBe(409);
      expect((await refused.json()).error).toBe('That is not possible on this step.');
    }
    expect(JSON.stringify(probes()[0])).toBe(before);
    expect(services.db.select().from(attempts).all().filter((x) => x.contentVersionId === probes()[0]!.currentVersionId)).toHaveLength(0);
    // And no recap is ever held: there is none.
    expect(((await (await call(`/api/probes/${probeId}`)).json()) as ProbePlayDto).holdMs).toBeUndefined();
  });

  it('keeps, for a check with recaps, when each recap was last put on screen, and nothing else about time', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    await take(probeId, { miss: true });
    const state = probes()[0]!.state as ProbeState;
    expect(Object.keys(state).sort()).toEqual(['shown', 'steps']);
    expect(Object.keys(state.shown!).sort()).toEqual(['a1t', 'a2t']);
  });

  it('shows words on one idea and a picture on the other, and counts by the same rule', async () => {
    await learned(PARTIAL, 'Reading charts');
    settle('sequencing');
    settle('feedback');
    const probeId = (await offered()).quickCheck!.probeId;
    const probe = probes()[0]!;
    const body = bodyOf(probeId);
    for (const arm of probe.design.arms) {
      const shown = body.segments.find((s) => s.id === `${arm.arm_id}t`)!;
      if (shown.kind !== 'resolve') throw new Error('expected a recap');
      expect([shown.format, shown.assets.map((a) => a.kind)]).toEqual(arm.condition === 'visual' ? ['visual', ['mermaid']] : ['text', []]);
    }
    const done = await take(probeId, { miss: true, recall: FULL });
    expect(done.view!.steps.map((s) => s.type)).toEqual(['predict', 'predict', 'explain', 'verify', 'explain', 'verify', 'read', 'read']);
    const formats = done.view!.steps.flatMap((s) => (s.type === 'explain' ? [`${s.format}:${s.assets.length}`] : []));
    expect([...formats].sort()).toEqual(['text:0', 'visual:1']);
    expect(probes()[0]!.outcomes).toEqual({ a1: 1, a2: 1 });
    const learn = (await (await call('/api/learning-profile')).json()) as HowYouLearnDto;
    expect(JSON.stringify(learn.traits.find((t) => t.id === 'format_mix'))).toMatch(/One quick check has added 2 results/);
    expect(services.db.select().from(profileChecks).all().map((h) => [h.traitId, h.outcome])).toEqual([['format_mix', 'started']]);
  });
});

describe('the limits of a check, whatever its design', () => {
  it('holds a skip for a week across designs: no other question\'s check is written or offered in its place', async () => {
    await learned(PARTIAL, 'Percentages and ratios', 6);
    const probeId = (await offered()).quickCheck!.probeId;
    expect(probes()[0]!.design.kind).toBe('sequencing_pair');
    expect((await post(`/api/probes/${probeId}/skip`, { mode: 'standard' })).status).toBe(200);
    expect(services.db.select().from(profileChecks).all().map((h) => [h.traitId, h.outcome, h.probeId])).toEqual([['sequencing', 'skipped', probeId]]);
    // The help after a miss has no verdict and two ideas it could use. It is still not asked about: a skip is a skip.
    services.clock.offsetMs += (CHECK_RULES.skipDays - 1) * DAY;
    expect((await offered()).quickCheck).toBeNull();
    expect(probes()).toHaveLength(1);
    // After the week the next one is written, on two other ideas.
    services.clock.offsetMs += 2 * DAY;
    const used = new Set(probes()[0]!.design.arms.map((a) => a.node_id));
    const next = (await offered()).quickCheck;
    expect(next).not.toBeNull();
    expect(probes()).toHaveLength(2);
    expect(probes()[1]!.design.arms.every((a) => !used.has(a.node_id))).toBe(true);
  });

  it('offers one check a day and three in a week, counted across designs and both kinds of check', async () => {
    const skill = await learned(PARTIAL, 'Percentages and ratios', 6);
    // Two checks of the other kind, made of reviews, were started earlier this week.
    for (const daysAgo of [1, 2]) {
      const at = services.now() - daysAgo * DAY;
      services.db.insert(profileChecks).values({ id: `h${daysAgo}`, createdAt: at, updatedAt: at, profileId, traitId: 'calibration', outcome: 'started', sessionId: null, probeId: null }).run();
    }
    const first = (await offered()).quickCheck!;
    expect(probes()[0]!.design.kind).toBe('sequencing_pair');
    // Taken without a miss, so it counts for nothing and lessons are still slow at settling things.
    expect((await take(first.probeId, { miss: false })).view!.completed).toBe(true);

    // Its question gets a verdict, so the next check is for another question and of another design. It is written
    // at once, and it is not offered today: one check a day, whatever the design.
    settle('sequencing');
    expect((await offered()).quickCheck).toBeNull();
    const second = probes()[1]!;
    expect([second.design.kind, second.status]).toEqual(['feedback_pair', 'ready']);
    expect((await post(`/api/probes/${second.id}/start`, { mode: 'standard' })).status).toBe(409);

    // The next day three checks have been started within the week: two of the other kind and one with a recap.
    services.clock.offsetMs += DAY;
    expect((await today()).quickCheck).toBeNull();
    expect((await post(`/api/probes/${second.id}/start`, { mode: 'standard' })).status).toBe(409);
    expect(probes()[1]!.status).toBe('ready');
    // Once the two older ones are more than a week old it is offered.
    services.clock.offsetMs += 5 * DAY;
    expect((await today()).quickCheck).toEqual({ probeId: second.id, skillTitle: skill.title, started: false });
  });

  it('is never offered in a Quick session, under the Focus profile, or with too few AI calls left to grade it', async () => {
    await learned();
    expect((await offered('quick')).quickCheck).toBeNull();
    const probeId = probes()[0]!.id;
    expect([probes()[0]!.design.kind, probes()[0]!.status]).toEqual(['sequencing_pair', 'ready']);
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'quick' })).status).toBe(409);
    expect((await today('deep')).quickCheck).not.toBeNull();

    cap(services.budget.usageToday().calls + PROBE_RULES.gradingCalls - 1);
    expect((await today()).quickCheck).toBeNull();
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).status).toBe(409);
    cap(services.budget.usageToday().calls + PROBE_RULES.gradingCalls);
    expect((await today()).quickCheck).not.toBeNull();

    const settings = services.db.select().from(profiles).where(eq(profiles.id, profileId)).get()!.settings;
    services.db.update(profiles).set({ settings: { ...settings, focusProfile: true } }).where(eq(profiles.id, profileId)).run();
    expect((await today()).quickCheck).toBeNull();
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).status).toBe(409);
  });

  it('closes one left half done for a week from a page left open, counts nothing from it, and takes no more answers', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    let dto: ProbePlayDto = await (await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).json();
    // Both problems were missed and the first idea is done, read and answered; the second recap is on screen.
    const body = bodyOf(probeId);
    for (let i = 0; i < 40 && dto.view!.steps.filter((s) => s.type === 'explain').length < 2; i++) {
      const step = dto.view!.steps.at(-1)!;
      if (step.type === 'predict' && step.attempts.length === 0) dto = await act(probeId, { type: 'commit', text: 'The second statement' });
      else if (step.type === 'verify' && step.phase === 'answer') dto = await act(probeId, { type: 'answer', response: { type: 'free_recall', text: FULL } });
      else {
        if (step.type === 'explain') services.clock.offsetMs += 20_000;
        dto = await act(probeId, botAction(step, body));
      }
    }
    expect(services.db.select().from(receipts).all().filter((r) => r.kind === 'probe')).toHaveLength(1);
    services.clock.offsetMs += 8 * DAY;
    // Today is not opened: the next action itself finds the check closed.
    const late = await post(`/api/probes/${probeId}/act`, { action: { type: 'continue' } });
    expect(late.status).toBe(409);
    expect((await late.json()).error).toBe('This check is closed.');
    const probe = probes()[0]!;
    expect([probe.status, probe.completedAt, probe.outcomes]).toEqual(['done', null, null]);
    expect(((await (await call(`/api/probes/${probeId}`)).json()) as ProbePlayDto).status).toBe('gone');
  });

  it('is dropped from a page left open when a change to the course takes one of its ideas away', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const arm = probes()[0]!.design.arms[0]!;
    services.db.update(nodes).set({ state: 'retired' }).where(eq(nodes.nodeKey, arm.node_id)).run();
    expect((await post(`/api/probes/${probeId}/start`, { mode: 'standard' })).status).toBe(409);
    expect(probes()[0]!.status).toBe('dropped');
  });

  it('belongs to its learner, and travels with the profile with what it found', async () => {
    await learned();
    const probeId = (await offered()).quickCheck!.probeId;
    const other = (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify({ displayName: 'Bo', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 }), profile: null })).json()).id as string;
    expect((await call(`/api/probes/${probeId}`, { profile: other })).status).toBe(404);
    expect((await call(`/api/probes/${probeId}/start`, { method: 'POST', body: JSON.stringify({ mode: 'standard' }), profile: other })).status).toBe(404);
    await take(probeId, { miss: true, recall: FULL });
    const exported = await (await call(`/api/profiles/${profileId}/export`)).json();
    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE', profile: null })).status).toBeLessThan(300);
    expect(probes()).toHaveLength(0);
    expect((await call('/api/profiles/import', { method: 'POST', body: JSON.stringify(exported.json), profile: null })).status).toBe(201);
    expect(probes().map((p) => [p.id, p.design.kind, p.status, p.outcomes])).toEqual([[probeId, 'sequencing_pair', 'done', { a1: 1, a2: 1 }]]);
  });
});
