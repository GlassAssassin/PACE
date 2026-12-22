// Shared set-up for the exam, transfer and dashboard route tests: an app on the mock engine with
// a pinned clock, and a learner who can be walked through lessons and reviews. Tests only.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import type { Hono } from 'hono';
import { demoGrade, MockAdapter, type MockFixture, type MockOptions } from '@pace/ai';
import { resolvePaths, type LessonOutput, type LessonPlayDto, type ReviewPlayDto, type SkillDetailDto, type SkillInput } from '@pace/core';
import { contentVersions, engineConfig, eq, lessons, nodes, reviewCards } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

export const PORT = 5317;
export const DAY = 86_400_000;
export const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
/** Seven words: the demo grader reads six or more as a full answer. */
export const FULL = 'The idea holds because of the reason behind it.';
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const skillBody: SkillInput = { requestText: 'Percentages and ratios', goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };

/**
 * Tests only: a way to get a grade of "ungradable". The demo grader never gives one by itself, so
 * a result of "deferred" could not be reached through the routes. With this grader in place
 * (`makeBench({ fixtures: { 'answer.grade': unreadableGrader } })`), an answer that holds
 * `UNREADABLE` is one the grader says it could not read; every other answer is graded as usual.
 * The app never loads this file.
 */
export const UNREADABLE = '[smudged]';
export const unreadableGrader: MockFixture = (input) => {
  const out = demoGrade(input) as { results: Record<string, unknown>[]; warnings: string[] };
  return {
    ...out,
    results: out.results.map((r, i) => (String(input?.items?.[i]?.production ?? '').includes(UNREADABLE) ? { ...r, grade: 'ungradable', criteria: [], error_class: null, ungradable_reason: 'The answer could not be read.' } : r)),
  };
};

export type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };

export interface Bench {
  services: Services;
  app: Hono;
  mock: MockAdapter;
  profileId: string;
  call(path: string, init?: RequestInit & { profile?: string | null }): Promise<LooseResponse>;
  post(path: string, body?: unknown, profile?: string): Promise<LooseResponse>;
  newProfile(name: string): Promise<string>;
  advance(days: number): void;
  /** Moves the server's clock on by milliseconds: for a sitting's deadline. */
  tick(ms: number): void;
  /** A course whose first level (four ideas, n1 to n4, in two lessons) is mapped. */
  course(): Promise<SkillDetailDto>;
  /** Takes a lesson to its end, having it written first if need be. */
  play(skillId: string, lessonId: string): Promise<void>;
  /** Answers every review that is due now, in full. Returns how many were answered. */
  reviewAll(): Promise<number>;
  /** Both lessons of the first level taken, then reviewed after three days: every idea mastered. */
  mastered(): Promise<SkillDetailDto>;
  close(): void;
}

export const percentOf = (prompt: string): string => {
  const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(prompt);
  return m ? String((Number(m[1]) * Number(m[2])) / 100) : '0';
};

export async function makeBench(options: MockOptions = {}): Promise<Bench> {
  const mock = new MockAdapter(options);
  const services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-exams-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  // Pin the clock; only its offset changes during a test.
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  const app = createApp({ launchSecret: null, services, port: PORT });
  let profileId = '';
  const call: Bench['call'] = (path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', `127.0.0.1:${PORT}`);
    headers.set('x-pace-token', services.token);
    const profile = init.profile === undefined ? profileId : init.profile;
    if (profile) headers.set('x-pace-profile', profile);
    if (init.body) headers.set('content-type', 'application/json');
    return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
  };
  const post: Bench['post'] = (path, body = {}, profile) => call(path, { method: 'POST', body: JSON.stringify(body), profile });
  const newProfile = async (name: string): Promise<string> => {
    const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
    return (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body), profile: null })).json()).id;
  };
  profileId = await newProfile('Ada');
  const settled = async (id: string): Promise<SkillDetailDto> => {
    await services.jobs.idle();
    return (await call(`/api/skills/${id}`)).json();
  };
  const course = async (): Promise<SkillDetailDto> => {
    const created: SkillDetailDto = await (await post('/api/skills', skillBody)).json();
    await settled(created.id);
    await post(`/api/skills/${created.id}/confirm`);
    await settled(created.id);
    await post(`/api/skills/${created.id}/outline/approve`);
    return settled(created.id);
  };
  const play = async (skillId: string, lessonId: string): Promise<void> => {
    if (!services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!.currentVersionId) {
      expect((await post(`/api/skills/${skillId}/lessons/${lessonId}/generate`)).status).toBe(200);
      await services.jobs.idle();
    }
    const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
    const body = services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
    const started = await post(`/api/lessons/${lessonId}/start`);
    expect(started.status).toBe(200);
    let dto: LessonPlayDto = await started.json();
    for (let i = 0; i < 300 && !dto.view!.completed; i++) {
      const step = dto.view!.steps.at(-1)!;
      const res = await post(`/api/lessons/${lessonId}/act`, { action: botAction(step, body) });
      expect(res.status, step.type).toBe(200);
      dto = await res.json();
    }
    expect(dto).toMatchObject({ status: 'done', view: { completed: true } });
    await services.jobs.idle();
  };
  const reviewAll = async (): Promise<number> => {
    const res = await post('/api/reviews/start', { mode: 'standard', minutes: 60 });
    if (res.status === 409) return 0;
    expect(res.status).toBe(201);
    let dto: ReviewPlayDto = await res.json();
    let answered = 0;
    for (let i = 0; i < 60 && !dto.view.completed; i++) {
      const item = dto.view.current!;
      const act = async (action: unknown): Promise<ReviewPlayDto> => {
        const r = await post(`/api/reviews/${dto.id}/act`, { action });
        expect(r.status).toBe(200);
        return r.json();
      };
      if (item.phase === 'answer') {
        dto = await act({ type: 'answer', text: item.input === 'number' ? percentOf(item.prompt_md) : FULL });
        answered++;
      } else if (item.phase === 'confidence') dto = await act({ type: 'confidence', value: 70 });
      else dto = await act({ type: 'continue' });
    }
    expect(dto.view.completed).toBe(true);
    return answered;
  };
  const advance = (days: number): void => {
    services.clock.offsetMs += days * DAY;
  };
  const mastered = async (): Promise<SkillDetailDto> => {
    const skill = await course();
    await play(skill.id, skill.lessons[0]!.id);
    await play(skill.id, skill.lessons[1]!.id);
    advance(3);
    expect(await reviewAll()).toBe(4);
    expect(services.db.select({ key: nodes.nodeKey, state: nodes.state }).from(nodes).where(eq(nodes.skillId, skill.id)).all().filter((n) => ['n1', 'n2', 'n3', 'n4'].includes(n.key)).map((n) => n.state)).toEqual(['mastered', 'mastered', 'mastered', 'mastered']);
    expect(services.db.select().from(reviewCards).all()).toHaveLength(4);
    return settled(skill.id);
  };
  const tick = (ms: number): void => {
    services.clock.offsetMs += ms;
  };
  return { services, app, mock, profileId, call, post, newProfile, advance, tick, course, play, reviewAll, mastered, close: () => services.close() };
}
