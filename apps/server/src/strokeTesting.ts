// Shared set-up for the route tests of a character written outside a lesson: an app on the mock
// engine with a pinned clock, the Demo handwriting course, and a scripted learner who writes each
// character as the installed stroke data has it. Tests only: the app never loads this file.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import {
  fakeStrokeResponse,
  isStrokeExercise,
  loadStrokeChar,
  resolvePaths,
  strokeAnswerText,
  strokeCandidates,
  strokeDataForExercises,
  type LessonExercise,
  type LessonOutput,
  type LessonPlayDto,
  type ReviewAction,
  type ReviewPlayDto,
  type SkillDetailDto,
  type SkillInput,
  type StrokeChar,
  type StrokeExercise,
  type StrokePick,
  type StrokeResponse,
} from '@pace/core';
import { aiCallLog, contentVersions, engineConfig, eq, lessons, nodes, receipts, reviewCards } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

export const PORT = 5317;
export const DAY = 86_400_000;
export const EPOCH = Date.parse('2030-01-01T12:00:00.000Z');
/** Seven words: the demo grader reads six or more as a full answer. */
export const FULL = 'The idea holds because of the reason behind it.';
export const HANDWRITING = 'Chinese handwriting: stroke order';
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));

export type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
export type CardRow = typeof reviewCards.$inferSelect;

export const charOf = (e: Pick<StrokeExercise, 'script' | 'characters'>): StrokeChar => loadStrokeChar(e.script, e.characters)!;
export const drawn = (strokes: StrokeResponse['characters'][number]['strokes']): StrokeResponse => ({ type: 'handwriting_stroke', characters: [{ strokes }] });
export const chosen = (picks: StrokePick[]): StrokeResponse => ({ type: 'handwriting_stroke', characters: [{ strokes: [], picks }] });
/** The choices that put every stroke in turn and the right way around, as the server will read them back with this seed. */
export function rightPicks(e: StrokeExercise, seed: string): StrokePick[] {
  return [...strokeCandidates(charOf(e), seed, e.id, 0, true)].sort((a, b) => a.index! - b.index!).map((c) => ({ key: c.key, way: c.forward! }));
}
/** A stroke long enough to have a direction, from 0. */
export const longStroke = (c: StrokeChar): number => c.strokes.findIndex((s) => Math.hypot(s.median.at(-1)![0] - s.median[0]![0], s.median.at(-1)![1] - s.median[0]![1]) >= 200);
/**
 * What must not reach the browser before a character's answer is graded: the start of each stroke's
 * outline, any center line, the key in words, and the character itself (the Demo questions name it
 * by its meaning).
 */
export const secretsOf = (e: StrokeExercise): string[] => [...charOf(e).strokes.map((s) => s.outline[0]!.slice(0, 24)), '"median"', strokeAnswerText(e, strokeDataForExercises([e])).slice(0, 24), e.characters];

export interface StrokeBench {
  services: Services;
  app: Hono;
  mock: MockAdapter;
  profileId: string;
  /** Every response body the app has sent since the bench was made (or since `sent.length = 0`). */
  sent: string[];
  call(path: string, init?: RequestInit): Promise<LooseResponse>;
  post(path: string, body?: unknown): Promise<LooseResponse>;
  /** The Demo handwriting course, mapped. With `placement`, its outline is approved with "find my level first" and nothing is mapped yet. */
  course(opts?: { placement?: boolean; title?: string }): Promise<SkillDetailDto>;
  skill(id: string): Promise<SkillDetailDto>;
  /** Takes a lesson to its end with the scripted learner, having it written first if need be. */
  take(skillId: string, lessonId: string): Promise<LessonOutput>;
  bodyOf(lessonId: string): LessonOutput;
  advance(days: number): void;
  tick(ms: number): void;
  cards(): CardRow[];
  /** The exercise a review card on screen asks, key included, read from the lesson version the card came from. */
  asked(dto: ReviewPlayDto): LessonExercise | undefined;
  cardOf(dto: ReviewPlayDto): CardRow;
  startReview(): Promise<ReviewPlayDto>;
  act(id: string, action: ReviewAction, timeMs?: number): Promise<LooseResponse>;
  acted(id: string, action: ReviewAction, timeMs?: number): Promise<ReviewPlayDto>;
  /** Answers the card on screen rightly, in whatever form it asks, and returns the graded view. */
  answer(dto: ReviewPlayDto): Promise<ReviewPlayDto>;
  /** Answers every review that is due now. Returns the form each card was asked in. */
  reviewAll(): Promise<string[]>;
  /** Both lessons of the first level taken and reviewed once: every idea of the level mastered. */
  mastered(): Promise<SkillDetailDto>;
  /** How many AI calls have been made, in all or for one task. */
  calls(taskId?: string): number;
  receiptsFor(itemId: string): (typeof receipts.$inferSelect)[];
  close(): void;
}

export const percentOf = (prompt: string): string => {
  const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(prompt);
  return m ? String((Number(m[1]) * Number(m[2])) / 100) : '0';
};

export async function makeStrokeBench(): Promise<StrokeBench> {
  const mock = new MockAdapter();
  const services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-strokes-elsewhere-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.now = () => EPOCH + services.clock.offsetMs;
  services.db.update(engineConfig).set({ adapter: 'mock', dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
  const app = createApp({ launchSecret: null, services, port: PORT });
  const { db } = services;
  const sent: string[] = [];
  let profileId = '';
  const call: StrokeBench['call'] = async (path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('host', `127.0.0.1:${PORT}`);
    headers.set('x-pace-token', services.token);
    if (profileId) headers.set('x-pace-profile', profileId);
    if (init.body) headers.set('content-type', 'application/json');
    const res = await app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers });
    sent.push(await res.clone().text());
    return res as LooseResponse;
  };
  const post: StrokeBench['post'] = (path, body = {}) => call(path, { method: 'POST', body: JSON.stringify(body) });
  profileId = (await (await post('/api/profiles', { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
  const skill = async (id: string): Promise<SkillDetailDto> => {
    await services.jobs.idle();
    return (await call(`/api/skills/${id}`)).json();
  };
  const course: StrokeBench['course'] = async (opts = {}) => {
    const input: SkillInput = { requestText: opts.title ?? HANDWRITING, goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
    const created: SkillDetailDto = await (await post('/api/skills', input)).json();
    await skill(created.id);
    await post(`/api/skills/${created.id}/confirm`);
    await skill(created.id);
    const approved = await post(`/api/skills/${created.id}/outline/approve`, opts.placement ? { placement: true } : {});
    expect(approved.status).toBe(200);
    return opts.placement ? approved.json() : skill(created.id);
  };
  const bodyOfVersion = (versionId: string): LessonOutput => db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get()!.body as LessonOutput;
  const bodyOf = (lessonId: string): LessonOutput => bodyOfVersion(db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!.currentVersionId!);
  const take: StrokeBench['take'] = async (skillId, lessonId) => {
    if (!db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!.currentVersionId) {
      expect((await post(`/api/skills/${skillId}/lessons/${lessonId}/generate`)).status).toBe(200);
      await services.jobs.idle();
    }
    const body = bodyOf(lessonId);
    const started = await post(`/api/lessons/${lessonId}/start`);
    expect(started.status).toBe(200);
    let dto: LessonPlayDto = await started.json();
    for (let i = 0; i < 400 && !dto.view!.completed; i++) {
      const step = dto.view!.steps.at(-1)!;
      const res = await post(`/api/lessons/${lessonId}/act`, { action: botAction(step, body) });
      if (res.status !== 200) throw new Error(`${step.type}: ${(await res.json()).error}`);
      dto = await res.json();
    }
    expect(dto.view!.completed).toBe(true);
    await services.jobs.idle();
    return body;
  };
  const cards = (): CardRow[] => db.select().from(reviewCards).all();
  const cardOf = (dto: ReviewPlayDto): CardRow => {
    const id = dto.view.current!.id;
    return db.select().from(reviewCards).where(eq(reviewCards.id, id.slice(0, id.lastIndexOf('.')))).get()!;
  };
  const asked = (dto: ReviewPlayDto): LessonExercise | undefined => {
    const id = dto.view.current?.exercise?.id;
    return id ? bodyOfVersion(cardOf(dto).contentVersionId).exercises.find((e) => e.id === id) : undefined;
  };
  const act: StrokeBench['act'] = (id, action, timeMs) => post(`/api/reviews/${id}/act`, { action, timeMs });
  const acted: StrokeBench['acted'] = async (id, action, timeMs) => {
    const res = await act(id, action, timeMs);
    if (res.status !== 200) throw new Error(`${action.type}: ${(await res.json()).error}`);
    return res.json();
  };
  const startReview = async (): Promise<ReviewPlayDto> => {
    const res = await post('/api/reviews/start', { mode: 'deep', minutes: 60 });
    expect(res.status).toBe(201);
    return res.json();
  };
  const answer: StrokeBench['answer'] = async (dto) => {
    const item = dto.view.current!;
    const e = asked(dto);
    if (e && isStrokeExercise(e)) dto = await acted(dto.id, { type: 'respond', response: fakeStrokeResponse(e) }, 20_000);
    else dto = await acted(dto.id, { type: 'answer', text: item.input === 'number' ? percentOf(item.prompt_md) : FULL }, 20_000);
    if (dto.view.current!.phase === 'confidence') dto = await acted(dto.id, { type: 'confidence', value: 70 });
    expect(dto.view.current!.phase).toBe('graded');
    return dto;
  };
  const reviewAll = async (): Promise<string[]> => {
    const res = await post('/api/reviews/start', { mode: 'deep', minutes: 120 });
    if (res.status === 409) return [];
    expect(res.status).toBe(201);
    let dto: ReviewPlayDto = await res.json();
    const forms: string[] = [];
    for (let i = 0; i < 120 && !dto.view.completed; i++) {
      if (dto.view.current!.phase === 'answer') {
        forms.push(dto.view.current!.exercise?.stroke ? 'stroke' : dto.view.current!.input);
        dto = await answer(dto);
      }
      dto = await acted(dto.id, { type: 'continue' });
    }
    expect(dto.view.completed).toBe(true);
    return forms;
  };
  const advance = (days: number): void => {
    services.clock.offsetMs += days * DAY;
  };
  const mastered = async (): Promise<SkillDetailDto> => {
    const made = await course();
    await take(made.id, made.lessons[0]!.id);
    await take(made.id, made.lessons[1]!.id);
    advance(3);
    expect((await reviewAll()).length).toBe(4);
    const states = db.select({ key: nodes.nodeKey, state: nodes.state }).from(nodes).where(eq(nodes.skillId, made.id)).all().filter((n) => ['n1', 'n2', 'n3', 'n4'].includes(n.key));
    expect(states.map((n) => n.state)).toEqual(['mastered', 'mastered', 'mastered', 'mastered']);
    return skill(made.id);
  };
  return {
    services,
    app,
    mock,
    profileId,
    sent,
    call,
    post,
    course,
    skill,
    take,
    bodyOf,
    advance,
    tick: (ms) => void (services.clock.offsetMs += ms),
    cards,
    asked,
    cardOf,
    startReview,
    act,
    acted,
    answer,
    reviewAll,
    mastered,
    calls: (taskId) => db.select().from(aiCallLog).all().filter((c) => !taskId || c.taskId === taskId).length,
    receiptsFor: (itemId) => db.select().from(receipts).where(eq(receipts.itemId, itemId)).all(),
    close: () => services.close(),
  };
}
