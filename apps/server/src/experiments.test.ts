import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { demoProfile, MockAdapter } from '@pace/ai';
import { assignExperimentArms, checkProfileAnalysis, courseShape, defaultTeachingPlan, ENJOYMENT_EVERY, keepsFavorite, proposeFromExperiment, type ExperimentReadout, FORMAT_ITEMS, learnerContext, resolvePaths, type HowYouLearnDto, type LessonOutput, type LessonPlayDto, type ReviewPlayDto, type SkillDetailDto, type SkillInput } from '@pace/core';
import { adaptations, contentVersions, engineConfig, eq, experimentObservations, experiments, learnerProfiles, lessons, newId, nodes } from '@pace/db';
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
let mock: MockAdapter;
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
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  const body = services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
  let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
  for (let i = 0; i < 300 && !dto.view!.completed; i++) dto = await (await post(`/api/lessons/${lessonId}/act`, { action: botAction(dto.view!.steps.at(-1)!, body) })).json();
  await services.jobs.idle();
}
/** Takes a review sitting, answering every card fully. */
async function review(): Promise<void> {
  let sitting: ReviewPlayDto = await (await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).json();
  for (let i = 0; i < 30 && sitting.view.current; i++) {
    const phase = sitting.view.current.phase;
    const action = phase === 'answer' ? { type: 'answer', text: FULL } : phase === 'confidence' ? { type: 'confidence', value: 70 } : { type: 'continue' };
    sitting = await (await post(`/api/reviews/${sitting.id}/act`, { action })).json();
  }
}
const trials = () => services.db.select().from(experiments).all();
const observed = () => services.db.select().from(experimentObservations).all();
const lessonOf = (id: string) => services.db.select().from(lessons).where(eq(lessons.id, id)).get()!;
const page = async (): Promise<HowYouLearnDto> => (await call('/api/learning-profile')).json();

beforeEach(async () => {
  mock = new MockAdapter();
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-experiments-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = '';
  profileId = (await (await post('/api/profiles', { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
});
afterEach(() => services.close());

describe('personal experiments', () => {
  it('runs nothing until the learner has a profile', async () => {
    const skill = await course();
    expect(trials()).toEqual([]);
    expect(observed()).toEqual([]);
    const first = lessonOf(skill.lessons[0]!.id);
    expect(first.teachingPlan.map((p) => p.sequencing)).toEqual(first.nodeKeys.map(() => 'example_first'));
  });

  it('gives each new concept an arm when its lesson is written, and tells the lesson builder', async () => {
    await assessed();
    const skill = await course();
    // One question at a time, starting with examples first or the rule first.
    expect(trials().map((t) => [t.experiment, t.status])).toEqual([['sequencing', 'running']]);
    const first = lessonOf(skill.lessons[0]!.id);
    const mine = observed();
    expect(mine.map((o) => o.nodeKey).sort()).toEqual([...first.nodeKeys].sort());
    expect(mine.every((o) => ['example_first', 'rule_first'].includes(o.arm) && o.outcome === null)).toBe(true);
    // The lesson's plan says what was assigned, and that plan is what the builder was given.
    for (const o of mine) expect(first.teachingPlan.find((p) => p.node_id === o.nodeKey)!.sequencing).toBe(o.arm);
    const sent = JSON.parse(mock.requests.filter((r) => r.taskId === 'lesson.build').at(-1)!.inputJson) as { input?: { teaching_plan: { node_id: string; sequencing: string }[] }; teaching_plan?: { node_id: string; sequencing: string }[] };
    const built = { teaching_plan: (sent.input?.teaching_plan ?? sent.teaching_plan)! };
    expect(built.teaching_plan.map((p) => [p.node_id, p.sequencing]).sort()).toEqual(mine.map((o) => [o.nodeKey, o.arm]).sort());
    // Two concepts of the same kind in one block get one arm each.
    const sameStratum = mine.filter((o) => o.stratum === mine[0]!.stratum);
    if (sameStratum.length === 2) expect(new Set(sameStratum.map((o) => o.arm)).size).toBe(2);
    // The page says where it stands, in words.
    const card = (await page()).traits.find((t) => t.id === 'sequencing')!;
    expect(card).toMatchObject({ status: 'unknown', statusLabel: 'Still learning about you' });
    expect(card.evidence).toBe('Your lessons are trying both ways. The first results come with your first reviews.');

    // A concept keeps its arm when its lesson is planned again from the defaults.
    const node = services.db.select().from(nodes).where(eq(nodes.nodeKey, first.nodeKeys[0]!)).get()!;
    services.db.update(lessons).set({ teachingPlan: first.nodeKeys.map((k) => defaultTeachingPlan({ nodeKey: k, kind: node.kind, viz: null })) }).where(eq(lessons.id, first.id)).run();
    services.db.transaction((tx) => assignExperimentArms(tx, first.id, services.now()));
    for (const o of mine) expect(lessonOf(first.id).teachingPlan.find((p) => p.node_id === o.nodeKey)!.sequencing).toBe(o.arm);
    expect(observed()).toHaveLength(mine.length);
  });

  it('takes a concept\'s first review as its outcome, settles once, and moves on to the next question', async () => {
    await assessed();
    const skill = await course();
    await finish(skill.lessons[0]!.id);
    const [a, b] = observed();
    const trial = trials()[0]!;
    // Earlier concepts, enough that the two real ones bring each arm to fifteen: those taught rule-first were all
    // remembered, those taught example-first never.
    const real = [a!, b!];
    const count = (arm: string) => 15 - real.filter((o) => o.arm === arm).length;
    const earlier = [...Array.from({ length: count('rule_first') }, () => 'rule_first'), ...Array.from({ length: count('example_first') }, () => 'example_first')];
    for (const [i, arm] of earlier.entries()) {
      services.db
        .insert(experimentObservations)
        .values({ id: newId(), createdAt: EPOCH, updatedAt: EPOCH, experimentId: trial.id, profileId, skillId: skill.id, nodeKey: `x${i}`, stratum: a!.stratum, arm, outcome: arm === 'rule_first' ? 1 : 0, outcomeAt: EPOCH + i })
        .run();
    }
    expect((await page()).traits.find((t) => t.id === 'sequencing')!.evidence).toBe('28 ideas have had a first review so far. It takes about thirty before the app can tell.');

    // The first reviews of the two real concepts come due and are answered well.
    services.clock.offsetMs += 3.01 * DAY;
    await review();
    const after = observed().filter((o) => o.nodeKey === a!.nodeKey || o.nodeKey === b!.nodeKey);
    expect(after.every((o) => o.outcome !== null && o.outcomeAt !== null)).toBe(true);
    // With fifteen in each arm the question is settled, in favor of the arm that was remembered.
    const settled = trials().find((t) => t.experiment === 'sequencing')!;
    expect(settled).toMatchObject({ status: 'settled', settledAt: expect.any(Number) });
    expect(settled.readout).toMatchObject({ status: 'suggestive_difference', betterArm: 'rule_first' });
    const dto = await page();
    const card = dto.traits.find((t) => t.id === 'sequencing')!;
    expect(card).toMatchObject({ status: 'settled', statusLabel: 'Settled' });
    expect(card.evidence).toMatch(/^Over 3\d ideas, you remembered those taught with (an example|the rule) first better/);
    expect(card.evidence).not.toMatch(/p[- ]?value|significan/i);
    // Every AI task is told what was found.
    expect(learnerContext(services.db, profileId).traits.sequencing).toMatchObject({ status: 'settled', value: { experiment: 'rule_first' } });

    // A later review of the same concept changes nothing, and the verdict is not tested again.
    services.clock.offsetMs += 10 * DAY;
    await review();
    expect(trials().find((t) => t.experiment === 'sequencing')!.readout).toEqual(settled.readout);
    expect(observed().find((o) => o.nodeKey === a!.nodeKey)!.outcomeAt).toBe(after.find((o) => o.nodeKey === a!.nodeKey)!.outcomeAt);

    // The difference is put to the learner as a suggestion. Nothing about their lessons has changed.
    expect(dto.proposals).toHaveLength(1);
    expect(dto.proposals[0]).toMatchObject({ status: 'proposed', title: 'Start new ideas with the rule, then an example' });
    expect(dto.proposals[0]!.explanation).toMatch(/^Over 3\d ideas, you remembered those taught with the rule first better/);
    expect(dto.proposals[0]!.explanation).toContain('Until now: start new ideas with an example, then the rule.');
    expect(dto.changes).toEqual([]);
    const decide = (id: string, decision: string) => post(`/api/learning-profile/adaptations/${id}`, { decision });
    expect((await decide(dto.proposals[0]!.id, 'undo')).status).toBe(409);
    expect((await decide('nope', 'apply')).status).toBe(404);

    // Applied: the lesson written next starts every idea with the rule, and belongs to the next question.
    const applied: HowYouLearnDto = await (await decide(dto.proposals[0]!.id, 'apply')).json();
    expect(applied.proposals).toEqual([]);
    expect(applied.changes.map((c) => c.title)).toEqual(['Start new ideas with the rule, then an example']);
    expect((await decide(dto.proposals[0]!.id, 'apply')).status).toBe(409);
    // Every AI task is told the choice first, ahead of the playbook written before it.
    expect(learnerContext(services.db, profileId).playbook_directives[0]).toBe('Start new ideas with the rule, then an example. The learner chose this; it replaces any rule below that says otherwise.');
    const third = courseShape(services.db, skill.id).lessons[2]!;
    expect((await post(`/api/skills/${skill.id}/lessons/${third.id}/generate`)).status).toBe(200);
    await services.jobs.idle();
    expect(trials().map((t) => [t.experiment, t.status]).sort()).toEqual([['feedback', 'running'], ['sequencing', 'settled']]);
    const feedback = trials().find((t) => t.experiment === 'feedback')!;
    const fresh = observed().filter((o) => o.experimentId === feedback.id);
    const written = lessonOf(third.id);
    expect(fresh.map((o) => o.nodeKey).sort()).toEqual([...written.nodeKeys].sort());
    for (const o of fresh) {
      expect(['hint_ladder', 'worked_solution']).toContain(o.arm);
      const entry = written.teachingPlan.find((p) => p.node_id === o.nodeKey)!;
      expect(entry).toMatchObject({ feedback_condition: o.arm, sequencing: 'rule_first' });
    }
    // Lesson two was written before the change and is left as it was.
    expect(lessonOf(skill.lessons[1]!.id).teachingPlan.every((p) => observed().find((o) => o.nodeKey === p.node_id)!.arm === p.sequencing)).toBe(true);

    // Undone: back to an example first for whatever is written next.
    const undone: HowYouLearnDto = await (await decide(dto.proposals[0]!.id, 'undo')).json();
    expect(undone.changes).toEqual([]);
    services.db.transaction((tx) => assignExperimentArms(tx, third.id, services.now()));
    expect(lessonOf(third.id).teachingPlan.every((p) => p.sequencing === 'example_first')).toBe(true);

    // The same finding can be suggested again; declined, it stays away for 60 days.
    const again = () => services.db.transaction((tx) => proposeFromExperiment(tx, profileId, 'sequencing', settled.readout as ExperimentReadout, services.now()));
    again();
    again();
    const open = services.db.select().from(adaptations).all().filter((x) => x.status === 'proposed');
    expect(open).toHaveLength(1);
    expect((await (await decide(open[0]!.id, 'decline')).json()).proposals).toEqual([]);
    again();
    expect(services.db.select().from(adaptations).all().filter((x) => x.status === 'proposed')).toHaveLength(0);
    services.clock.offsetMs += 61 * DAY;
    again();
    expect(services.db.select().from(adaptations).all().filter((x) => x.status === 'proposed')).toHaveLength(1);
  });
  it('puts a result that disagrees with what the learner said kindly, and keeps their favorite in one idea in five', async () => {
    // They said they like pictures much more than words.
    const format_items = Object.fromEntries(FORMAT_ITEMS.map((i) => [i.id, i.format === 'visual' ? 5 : i.format === 'text' ? 2 : 3]));
    const intake = { goals: 'A trip.', drivers: ['trip'], goal_orientation: 'mixed', daily_minutes: 30, focus_minutes: 25, tone: 'encouraging', format_items, structure: 'balanced', big_picture_first: true, momentum_lines: true, accommodations: [] };
    expect((await post('/api/learning-profile/intake', { intake })).status).toBe(201);
    await services.jobs.idle();
    const skill = await course();
    expect((await page()).mismatches).toEqual([]);
    const analyses = () => mock.requests.filter((r) => r.taskId === 'profile.analyze').length;
    const before = analyses();

    // Their own first reviews then favored words, clearly.
    const readout = { experiment: 'format', trait: 'format_mix', status: 'suggestive_difference', betterArm: 'text', arms: [{ arm: 'text', count: 15, mean: 0.8 }, { arm: 'visual', count: 15, mean: 0.4 }], difference: 0.4, pValue: 0.01 } as ExperimentReadout;
    const now = services.now();
    services.db.insert(experiments).values({ id: newId(), createdAt: now, updatedAt: now, profileId, experiment: 'format', seed: 's', status: 'settled', readout, settledAt: now }).run();
    services.db.transaction((tx) => proposeFromExperiment(tx, profileId, 'format', readout, now));

    // Code finds the disagreement and words it at once; the summary is written again because a verdict arrived.
    let dto = await page();
    expect(dto.summary.state).toBe('writing');
    expect(dto.mismatches).toHaveLength(1);
    expect(dto.mismatches[0]!.message).toBe(
      'You said you like learning from pictures and diagrams more than from explanations in words. Over 30 ideas, you remembered those taught with text better: 80% across 15 ideas against 40% across 15 taught with pictures. Enjoying a way of learning and remembering from it are not always the same thing, and this is only what your own reviews have shown so far.',
    );
    expect(dto.mismatches[0]!.implication).toMatch(/^Nothing has changed\. If you apply the suggested change/);
    await services.jobs.idle();
    // The model was given exactly the disagreement code found, and its wording replaces code's.
    expect(analyses()).toBe(before + 1);
    const sent = mock.requests.filter((r) => r.taskId === 'profile.analyze').at(-1)!;
    expect(JSON.parse(sent.inputJson).mismatch_candidates).toEqual([{ id: 'format-visual-text', trait_id: 'format_mix', stated: expect.stringContaining('pictures and diagrams'), observed: expect.stringContaining('80% across 15') }]);
    dto = await page();
    expect(dto.summary.state).toBe('ready');
    expect(dto.mismatches[0]!.message).toMatch(/^Demo mode: You said you like learning from pictures/);
    // Looking again does not write it again.
    await page();
    await services.jobs.idle();
    expect(analyses()).toBe(before + 1);

    // Applied: the summary writer is told, what it means for lessons is said as it now is, and the playbook follows.
    await post(`/api/learning-profile/adaptations/${dto.proposals[0]!.id}`, { decision: 'apply' });
    dto = await page();
    expect(dto.mismatches[0]!.implication).toBe('Lessons now lead with explanations in words where an idea can be taught either way. About one idea in five still leads with pictures and diagrams, because you enjoy them.');
    await post('/api/learning-profile/summary');
    await services.jobs.idle();
    const told = JSON.parse(mock.requests.filter((r) => r.taskId === 'profile.analyze').at(-1)!.inputJson);
    expect(told.applied_changes).toEqual(['Explain in words first, even where an idea has a picture']);
    expect(told.defaults.primary_formats[0]).toBe('text');
    // The writer may rest a statement on the applied change, the disagreement or the learner's notes: they are in its input.
    const cited = demoProfile(told) as any;
    cited.traits.format_mix.evidence_refs = ['applied_changes', 'mismatch_candidates'];
    cited.playbook.directives[0].based_on = ['applied_changes[0]', 'learner_notes', 'parts_completed'];
    expect(checkProfileAnalysis(cited, told)).toEqual([]);
    cited.playbook.directives[0].based_on = ['somewhere_else'];
    expect(checkProfileAnalysis(cited, told)).toEqual(['playbook.directives[0].based_on: "somewhere_else" is not a key path in the input']);

    // Lessons written from now on lead with words where an idea has a picture, except the ideas that keep the favorite.
    const third = courseShape(services.db, skill.id).lessons[2]!;
    services.db.update(nodes).set({ viz: { kind: 'diagram' } as never }).where(eq(nodes.skillId, skill.id)).run();
    services.db.transaction((tx) => assignExperimentArms(tx, third.id, services.now()));
    for (const entry of lessonOf(third.id).teachingPlan) expect(entry.primary_format).toBe(keepsFavorite(skill.id, entry.node_id) ? 'visual' : 'text');
    // About one idea in five, fixed per idea.
    const kept = Array.from({ length: 1000 }, (_, i) => keepsFavorite(skill.id, `n${i}`)).filter(Boolean).length;
    expect(kept).toBeGreaterThan(1000 / ENJOYMENT_EVERY - 50);
    expect(kept).toBeLessThan(1000 / ENJOYMENT_EVERY + 50);

    // Someone who did not say they prefer pictures is told nothing: there is no disagreement.
    services.db.update(learnerProfiles).set({ intake: { ...intake, format_items: Object.fromEntries(FORMAT_ITEMS.map((i) => [i.id, 3])) } as never }).run();
    expect((await page()).mismatches).toEqual([]);
  });
});
