import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import {
  resolvePaths, type LessonAction, type LessonOutput, type LessonPlayDto,
  type ReplanDto, type ReviewAction, type ReviewPlayDto, type SkillDetailDto, type SkillInput, type StepView,
} from '@pace/core';
import { contentVersions, engineConfig, eq, lessons, nodes, profiles, receipts, replans, reviewCards } from '@pace/db';
import { evaluateMastery, localDay } from '../../../packages/core/src/mastery/policy';
import { createRng, type Rng } from '../../../packages/core/src/random';
import { demoWords, learners, type Learner, type LearnerAnswer } from '../../../packages/core/src/sim/learners';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const DAY = 86_400_000;
const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
const TIMEZONE = 'Europe/London';
const SEEDS = ['loop-0', 'loop-1'];
const SKILL: SkillInput = { requestText: 'Percentages and ratios', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
let services: Services;
let app: Hono;
let mock: MockAdapter;
let profileId: string;

type JsonResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const storedReceipts = () => services.db.select().from(receipts).all();
const storedNodes = () => services.db.select().from(nodes).all();

/** Mirror refreshMastery's receipt guard and exact policy inputs, including recovery. */
function expectEvidence(): void {
  const written = storedReceipts();
  for (const node of storedNodes()) {
    const evidence = written.filter((receipt) => receipt.skillId === node.skillId && receipt.nodeKey === node.nodeKey);
    const started = evidence.some((r) => r.grade !== 'ungradable' && r.kind !== 'pretest' && r.kind !== 'audit');
    if (!started) expect(['learning', 'mastered', 'decaying'], `${node.nodeKey}: no learning without graded evidence`).not.toContain(node.state);
    if (node.state === 'mastered' || node.state === 'decaying') {
      expect(started).toBe(true);
      const timezone = services.db.select().from(profiles).where(eq(profiles.id, profileId)).get()!.timezone;
      const result = evaluateMastery(node.masteryPolicy, evidence.map((r) => ({
        id: r.id, kind: r.kind, grade: r.grade, score: r.score,
        hintsUsed: r.hintsUsed, told: r.told, createdAt: r.createdAt,
      })), timezone);
      expect(result.state, `${node.nodeKey}: state must replay from receipts`).toBe(node.state);
      if (node.state === 'mastered') {
        expect(result.counted.length).toBeGreaterThan(0);
        expect(result.days.length).toBeGreaterThanOrEqual(node.masteryPolicy.min_separate_days);
        // Assert the independent day requirement as well as replaying the policy.
        const counted = evidence.filter((r) => result.counted.includes(r.id));
        expect(new Set(counted.map((r) => localDay(r.createdAt, timezone))).size).toBeGreaterThanOrEqual(2);
      }
    }
  }
  for (const card of services.db.select().from(reviewCards).all()) {
    expect(written.some((r) => r.skillId === card.skillId && r.profileId === card.profileId && r.nodeKey === card.nodeKey
      && r.kind === 'encode' && r.grade !== 'ungradable' && r.rating !== null), `${card.nodeKey}: card needs a rated encode receipt`).toBe(true);
  }
}

async function call(path: string, init: RequestInit = {}, withProfile = true): Promise<JsonResponse> {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  if (withProfile) headers.set('x-pace-profile', profileId);
  if (init.body) headers.set('content-type', 'application/json');
  // Distinct evidence times avoid letting random receipt IDs break timestamp ties.
  services.clock.offsetMs += 1;
  const response = await app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers });
  expectEvidence();
  return response as JsonResponse;
}
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', body: JSON.stringify(body) });
async function settled(): Promise<void> {
  await services.jobs.idle();
  expectEvidence();
}
async function course(): Promise<SkillDetailDto> {
  const created = await post('/api/skills', SKILL);
  expect(created.status).toBe(201);
  const skill: SkillDetailDto = await created.json();
  await settled();
  expect((await post(`/api/skills/${skill.id}/confirm`)).status).toBe(200);
  await settled();
  expect((await post(`/api/skills/${skill.id}/outline/approve`)).status).toBe(200);
  await settled();
  return (await call(`/api/skills/${skill.id}`)).json();
}
const bodyOf = (lessonId: string): LessonOutput => {
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
};
function strandIndex(nodeKey: string): number {
  const all = storedNodes();
  const strand = all.find((node) => node.nodeKey === nodeKey)!.strand;
  return [...new Set(all.map((node) => node.strand))].indexOf(strand);
}

/** Adapt the scripted bot's keys, retaining the learner's chosen grade on checks. */
function lessonAction(step: StepView, body: LessonOutput, learner: Learner, rng: Rng): LessonAction {
  const phase = step.type === 'predict' ? 'prediction' : 'lesson';
  if (step.type === 'verify' && step.phase === 'confidence') return { type: 'confidence', value: learner.answer({ phase, strandIndex: strandIndex(step.nodeKey) }, rng).confidence };
  if (step.type === 'exercise' && step.canContinue) return { type: 'continue' };
  if (step.type === 'exercise' && step.attempts.length > 0) return { type: 'tell' };
  const needsAnswer = (step.type === 'predict' && step.attempts.length === 0)
    || ((step.type === 'self_explain' || step.type === 'analogy') && step.text === null)
    || step.type === 'exercise' || (step.type === 'verify' && step.phase === 'answer');
  if (!needsAnswer) return botAction(step, body);
  const answer = learner.answer({ phase, strandIndex: strandIndex(step.nodeKey) }, rng);
  const text = demoWords(answer.quality);
  if (step.type === 'predict') return answer.quality === null ? { type: 'commit', noIdea: true } : { type: 'commit', text };
  if (step.type === 'self_explain' || step.type === 'analogy') return { type: 'commit', text };
  const action = botAction(step, body, { words: text, wrongFirst: answer.quality !== 'recalled' });
  if (action.type !== 'answer' || answer.quality === 'recalled') return action;
  switch (action.response.type) {
    case 'short_answer': return { type: 'answer', response: { type: 'short_answer', text: answer.quality === null ? '' : 'wrong' } };
    case 'worked_problem': return { type: 'answer', response: { type: 'worked_problem', text, final: '1' } };
    default: return action;
  }
}

async function play(lessonId: string, learner: Learner, rng: Rng): Promise<void> {
  const start = await post(`/api/lessons/${lessonId}/start`);
  expect(start.status).toBe(200);
  let dto: LessonPlayDto = await start.json();
  const body = bodyOf(lessonId);
  for (let i = 0; i < 300 && !dto.view!.completed; i++) {
    const step = dto.view!.steps.at(-1)!;
    const response = await post(`/api/lessons/${lessonId}/act`, { action: lessonAction(step, body, learner, rng) });
    expect(response.status, `${learner.name}: ${step.type}`).toBe(200);
    dto = await response.json();
  }
  expect(dto).toMatchObject({ status: 'done', view: { completed: true } });
  await settled();
}

async function sitting(learner: Learner, rng: Rng): Promise<boolean> {
  const started = await post('/api/reviews/start', { mode: 'standard', minutes: 20 });
  if (started.status === 409) return false;
  expect(started.status).toBe(201);
  let dto: ReviewPlayDto = await started.json();
  let answer: LearnerAnswer | undefined;
  for (let i = 0; i < 100 && !dto.view.completed; i++) {
    const item = dto.view.current!;
    let action: ReviewAction;
    switch (item.phase) {
      case 'answer': {
        const cardId = item.id.slice(0, item.id.lastIndexOf('.'));
        const card = services.db.select().from(reviewCards).where(eq(reviewCards.id, cardId)).get()!;
        answer = learner.answer({ phase: 'review', strandIndex: strandIndex(card.nodeKey) }, rng);
        action = { type: 'answer', text: demoWords(answer.quality) };
        break;
      }
      case 'confidence': action = { type: 'confidence', value: answer!.confidence }; break;
      case 'graded': action = { type: 'continue' }; break;
      case 'grading': throw new Error('Mock grading unexpectedly unfinished');
    }
    const response = await post(`/api/reviews/${dto.id}/act`, { action, timeMs: 15_000 });
    expect(response.status, `${learner.name}: review ${item.phase}`).toBe(200);
    dto = await response.json();
  }
  expect(dto).toMatchObject({ ended: true, view: { completed: true } });
  await settled();
  return true;
}

async function ask(skillId: string, request?: string): Promise<ReplanDto> {
  expect((await post(`/api/skills/${skillId}/replan`, request ? { request } : {})).status).toBe(201);
  await settled();
  return (await call(`/api/skills/${skillId}/replan`)).json();
}

beforeEach(async () => {
  mock = new MockAdapter();
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-loop-sim-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  const profile = await call('/api/profiles', { method: 'POST', body: JSON.stringify({ displayName: 'Simulation', ageRange: '18_29', instructionLanguage: 'English', timezone: TIMEZONE, dailyMinutesDefault: 30 }) }, false);
  expect(profile.status).toBe(201);
  profileId = (await profile.json()).id;
});
afterEach(() => services.close());

describe('receipt-backed learning loops with rule-based learners', () => {
  it.each(learners.flatMap((learner) => SEEDS.map((seed) => ({ learner, name: learner.name, seed }))))(
    '$name takes a lesson and reviews for three weeks ($seed)', async ({ learner, seed }) => {
      const rng = createRng(`${seed}:${learner.name}`);
      const skill = await course();
      const first = skill.lessons[0]!;
      await play(first.id, learner, rng);
      const encoded = storedReceipts().filter((r) => r.kind === 'encode');
      expect(encoded.map((r) => r.nodeKey).sort()).toEqual(first.nodeKeys.slice().sort());
      expect(storedNodes().some((node) => node.state === 'mastered')).toBe(false);
      if (learner.name === 'beginner' || learner.name === 'expert') expect(encoded.every((r) => r.grade === 'recalled')).toBe(true);

      let sittings = 0;
      let remediation = false;
      for (let day = 1; day <= 21; day++) {
        services.clock.offsetMs = day * DAY;
        // Time passing and starting a sitting cannot supply evidence by themselves.
        expectEvidence();
        if (await sitting(learner, rng)) sittings++;
        if (learner.name === 'struggling') {
          expect(storedNodes().some((node) => node.state === 'mastered')).toBe(false);
          if (sittings === 2 && !remediation) {
            const proposal = await ask(skill.id);
            expect(proposal).toMatchObject({ status: 'proposed', actions: [{ kind: 'insert_remediation', state: 'pending' }] });
            expect(proposal.actions[0]!.evidence[0]).toMatch(/2 misses in the last 4 reviews/);
            const before = services.db.select().from(lessons).all().length;
            const accepted = await post(`/api/skills/${skill.id}/replan/${proposal.id}/actions/0`, { decision: 'accept' });
            expect(accepted.status).toBe(200);
            expect(await accepted.json()).toMatchObject({ status: 'closed', actions: [{ state: 'applied' }] });
            await settled();
            const after = services.db.select().from(lessons).all();
            expect(after).toHaveLength(before + 1);
            expect(after.some((lesson) => lesson.purpose === 'remediation' && lesson.status === 'ready')).toBe(true);
            expect(services.db.select().from(replans).where(eq(replans.id, proposal.id)).get()!.status).toBe('closed');
            remediation = true;
          }
        }
      }
      expect(sittings).toBeGreaterThanOrEqual(2);
      const reviews = storedReceipts().filter((r) => r.kind === 'review');
      expect(reviews.length).toBeGreaterThan(0);
      if (learner.name === 'expert') {
        expect(storedNodes().filter((node) => node.state === 'mastered').length).toBeGreaterThan(0);
        expect(reviews.every((r) => r.grade === 'recalled')).toBe(true);
      }
      if (learner.name === 'beginner') expect(reviews.filter((r) => r.grade === 'recalled').length).toBeGreaterThan(reviews.filter((r) => r.grade === 'lapsed').length);
      if (learner.name === 'guesser') {
        expect(reviews.every((r) => r.grade === 'recalled' || r.grade === 'lapsed')).toBe(true);
        expect(reviews.some((r) => r.grade === 'lapsed')).toBe(true);
      }
      if (learner.name === 'struggling') expect(remediation).toBe(true);
      expect(mock.requests.some((request) => request.taskId === 'answer.grade')).toBe(true);
      expectEvidence();
    },
  );

  it('retires a proof-only skipper with pretest receipts, no mastery and no review card', async () => {
    const skill = await course();
    const target = skill.lessons[0]!.nodeKeys[0]!;
    let proposal = await ask(skill.id, 'I already know this, skip ahead');
    expect(proposal.actions[0]!.kind).toBe('skip_with_proof');
    const accepted = await post(`/api/skills/${skill.id}/replan/${proposal.id}/actions/0`, { decision: 'accept' });
    expect(accepted.status).toBe(200);
    proposal = await accepted.json();
    expect(proposal.actions[0]!.state).toBe('proving');
    for (let i = 0; i < 2; i++) {
      const response = await post(`/api/skills/${skill.id}/replan/${proposal.id}/actions/0/answer`, {
        itemId: proposal.actions[0]!.proof!.current!.id,
        response: { type: 'free_recall', text: demoWords('recalled') },
      });
      expect(response.status).toBe(200);
      proposal = await response.json();
    }
    await settled();
    expect(proposal).toMatchObject({ status: 'closed', actions: [{ state: 'applied' }] });
    expect(storedNodes().find((node) => node.nodeKey === target)).toMatchObject({ state: 'retired', retired: { reason: 'skipped_with_proof' } });
    expect(storedReceipts().map((r) => [r.nodeKey, r.kind, r.grade])).toEqual([
      [target, 'pretest', 'recalled'], [target, 'pretest', 'recalled'],
    ]);
    for (let day = 1; day <= 21; day++) {
      services.clock.offsetMs = day * DAY;
      expect((await post('/api/reviews/start', { mode: 'standard', minutes: 20 })).status).toBe(409);
      expectEvidence();
    }
    expect(storedNodes().some((node) => ['learning', 'mastered', 'decaying'].includes(node.state))).toBe(false);
    expect(services.db.select().from(reviewCards).all()).toEqual([]);
  });
});
