// Reviews that ask a sound-input or a picture question again, through the real routes: what a card
// asks, who grades it, what its receipt sets in motion, that an answer nobody could measure leaves
// the card alone and keeps its answer on the server, the stand-in and the words alternative, what
// the plan counts such a card as, and what happens when no AI call is left to judge a picture.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import sharp from 'sharp';
import { MockAdapter } from '@pace/ai';
import {
  expectedReviewMinutes,
  FORM_FLOOR_MINUTES,
  isAudioExercise,
  isMediaExercise,
  resolvePaths,
  reviewExercise,
  type AudioExercise,
  type DrawExercise,
  type LessonAction,
  type LessonExercise,
  type LessonOutput,
  type LessonPlayDto,
  type LessonResponse,
  type MediaUploadDto,
  type ReviewAction,
  type ReviewPlayDto,
  type SkillDetailDto,
  type SkillInput,
  type TodayDto,
} from '@pace/core';
import { aiCallLog, and, contentVersions, engineConfig, eq, lessons, mediaAssets, nodes, receipts, reviewCards, reviewLogs, reviewSessions } from '@pace/db';
import { fakeAudioResponse } from '../../../packages/core/src/audio/fake';
import { botAction, mediaBotAnswer, tapOn } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5317;
const DAY = 86_400_000;
const EPOCH = Date.UTC(2026, 10, 2, 9);
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const FULL = 'the idea holds because of the reason';
const PHRASE = 'Practice makes progress';
let services: Services;
let mock: MockAdapter;
let app: Hono;
let profileId: string;

type CardRow = typeof reviewCards.$inferSelect;
type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit = {}, as: string | null = profileId): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  if (as) headers.set('x-pace-profile', as);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}, as: string | null = profileId) => call(path, { method: 'POST', body: JSON.stringify(body) }, as);
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** A Demo course by name: "Singing…" for the sound course, "Drawing…" for the picture one, anything else for the plain sample. */
async function course(requestText: string): Promise<SkillDetailDto> {
  const input: SkillInput = { requestText, goal: '', targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
  const created: SkillDetailDto = await (await post('/api/skills', input)).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const bodyOfVersion = (versionId: string): LessonOutput => services.db.select().from(contentVersions).where(eq(contentVersions.id, versionId)).get()!.body as LessonOutput;
const bodyOf = (lessonId: string): LessonOutput => bodyOfVersion(services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!.currentVersionId!);
/** Takes a whole lesson with the scripted learner, who answers every question right. */
async function take(lessonId: string): Promise<LessonOutput> {
  let dto: LessonPlayDto = await (await post(`/api/lessons/${lessonId}/start`)).json();
  const body = bodyOf(lessonId);
  for (let i = 0; i < 400 && !dto.view!.completed; i++) {
    const step = dto.view!.steps.at(-1)!;
    const res = await post(`/api/lessons/${lessonId}/act`, { action: botAction(step, body) as LessonAction });
    if (res.status !== 200) throw new Error(`${step.type}: ${(await res.json()).error}`);
    dto = await res.json();
  }
  expect(dto.view!.completed).toBe(true);
  await services.jobs.idle();
  return body;
}
const advance = (days: number): void => {
  services.clock.offsetMs += days * DAY;
};
const cards = (): CardRow[] => services.db.select().from(reviewCards).all();
const cardById = (id: string): CardRow => services.db.select().from(reviewCards).where(eq(reviewCards.id, id)).get()!;
const item = (dto: ReviewPlayDto) => dto.view.current!;
const cardOf = (dto: ReviewPlayDto): CardRow => cardById(item(dto).id.slice(0, item(dto).id.lastIndexOf('.')));
const today = async (): Promise<TodayDto> => (await call('/api/today?mode=deep&minutes=60')).json();
const act = (id: string, action: ReviewAction, timeMs?: number) => post(`/api/reviews/${id}/act`, { action, timeMs });
const acted = async (id: string, action: ReviewAction, timeMs?: number): Promise<ReviewPlayDto> => {
  const res = await act(id, action, timeMs);
  if (res.status !== 200) throw new Error(`${action.type}: ${(await res.json()).error}`);
  return res.json();
};
async function start(): Promise<ReviewPlayDto> {
  const res = await post('/api/reviews/start', { mode: 'deep', minutes: 60 });
  expect(res.status).toBe(201);
  return res.json();
}
/** Leaves only the card of one concept, so a sitting holds just the question under test. */
function keepOnly(nodeKey: string): CardRow {
  for (const c of cards()) if (c.nodeKey !== nodeKey) services.db.delete(reviewCards).where(eq(reviewCards.id, c.id)).run();
  return cards()[0]!;
}
/** The concept whose check from memory is an exercise of this type (and, for a drawing, of this kind). */
const nodeChecked = (body: LessonOutput, pick: (e: LessonExercise) => boolean): { nodeKey: string; exercise: LessonExercise } => {
  const checks = body.segments.flatMap((s) => (s.kind === 'verify' ? s.exercise_ids : []));
  const exercise = body.exercises.find((e) => checks.includes(e.id) && pick(e))!;
  return { nodeKey: exercise.node_id!, exercise };
};
const exerciseIn = (card: CardRow, id: string): LessonExercise => bodyOfVersion(card.contentVersionId).exercises.find((e) => e.id === id)!;
const receiptsOf = (card: CardRow) => services.db.select().from(receipts).where(and(eq(receipts.skillId, card.skillId), eq(receipts.nodeKey, card.nodeKey), eq(receipts.kind, 'review'))).all();
const logsOf = (card: CardRow) => services.db.select().from(reviewLogs).where(eq(reviewLogs.cardId, card.id)).all();
const stateOfNode = (card: CardRow) => services.db.select().from(nodes).where(and(eq(nodes.skillId, card.skillId), eq(nodes.nodeKey, card.nodeKey))).get()!.state;
const callsOf = (taskId?: string): number => services.db.select().from(aiCallLog).all().filter((c) => !taskId || c.taskId === taskId).length;
/** Answers the question on screen through `respond`, picks "how sure" when it is asked, and returns the graded view. */
async function respond(dto: ReviewPlayDto, response: LessonResponse, timeMs?: number): Promise<ReviewPlayDto> {
  dto = await acted(dto.id, { type: 'respond', response }, timeMs);
  if (item(dto).phase === 'confidence') {
    expect(item(dto).result).toBeNull();
    dto = await acted(dto.id, { type: 'confidence', value: 90 });
  }
  expect(item(dto).phase).toBe('graded');
  return dto;
}
const png = (width = 640, height = 480): Promise<Buffer> => sharp({ create: { width, height, channels: 3, background: '#88aacc' } }).png().toBuffer();
const upload = (sessionId: string, itemId: string, bytes: Uint8Array, as: string | null = profileId) =>
  call(`/api/reviews/${sessionId}/uploads?item=${encodeURIComponent(itemId)}`, { method: 'POST', body: bytes as unknown as RequestInit['body'], headers: { 'content-type': 'application/octet-stream' } }, as);
const newProfile = async (displayName: string): Promise<string> => (await (await post('/api/profiles', { displayName, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 }, null)).json()).id;

beforeEach(async () => {
  mock = new MockAdapter();
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-review-media-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock', dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
  services.now = () => EPOCH + services.clock.offsetMs;
  app = createApp({ launchSecret: null, services, port: PORT, testClock: true });
  profileId = '';
  profileId = await newProfile('Ada');
});
afterEach(() => services.close());

describe('a review card that asks a sound question again', () => {
  /** The sound course's first lesson, taken, three days on. Its fourth idea is checked by saying a phrase from memory. */
  async function learned(): Promise<{ skill: SkillDetailDto; body: LessonOutput }> {
    const skill = await course('Singing and speaking aloud');
    const body = await take(skill.lessons[0]!.id);
    advance(3);
    return { skill, body };
  }
  const speaking = (body: LessonOutput) => nodeChecked(body, (e) => e.type === 'speak_phrase');

  it('books each concept with a card that asks its sound check, and plans those cards at their real length', async () => {
    const { body } = await learned();
    const all = cards();
    expect(all).toHaveLength(4);
    for (const card of all) {
      expect(card.source).toBe('exercise');
      const asked = reviewExercise(body, body.review_items.find((r) => r.id === card.reviewItemId));
      expect(asked && isAudioExercise(asked) && asked.node_id === card.nodeKey).toBe(true);
    }
    // Four sound questions at a minute and a half each: more than twice what four typed recalls are counted as.
    const plan = await today();
    expect(plan.reviews).toMatchObject({ count: 4, minutes: 4 * FORM_FLOOR_MINUTES.sound, heldForCalls: false });
    const dto = await start();
    expect(services.db.select().from(reviewSessions).where(eq(reviewSessions.id, dto.id)).get()!.plannedMinutes).toBe(6);
    expect(item(dto)).toMatchObject({ input: 'exercise', phase: 'answer', exercise: { audio: { has_alternative: true } } });
  });

  it('grades a measured answer by code with no AI call, writes a review receipt and reschedules the card', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = speaking(body);
    const before = keepOnly(nodeKey);
    let dto = await start();
    expect(item(dto)).toMatchObject({ input: 'exercise', exercise: { id: exercise.id, type: 'speak_phrase', audio: { phrase: null } } });
    expect(JSON.stringify(dto)).not.toContain(PHRASE);

    const calls = callsOf();
    dto = await acted(dto.id, { type: 'respond', response: fakeAudioResponse(exercise as AudioExercise) }, 42_000);
    // Stored, not yet graded, and nothing of the answer sent while "how sure" is open: only the learner's own words come back.
    expect(item(dto)).toMatchObject({ phase: 'confidence', result: null, explanation_md: null, reteach_md: null });
    expect(JSON.stringify({ ...item(dto), given: null, response: null })).not.toContain(PHRASE);
    expect(receiptsOf(before)).toHaveLength(0);
    dto = await acted(dto.id, { type: 'confidence', value: 90 });

    expect(item(dto)).toMatchObject({ phase: 'graded', canRetry: false, result: { grade: 'recalled', answer_md: PHRASE, nextDueAt: expect.any(Number) } });
    expect(callsOf()).toBe(calls);
    const [receipt] = receiptsOf(before);
    expect(receipt).toMatchObject({ kind: 'review', grade: 'recalled', graderIdentity: 'code', itemId: exercise.id, confidence: 90, production: PHRASE });
    expect(receipt!.rating).not.toBeNull();
    const after = cardById(before.id);
    expect(after.reviewsDone).toBe(1);
    expect(after.dueAt).toBeGreaterThan(before.dueAt);
    expect(logsOf(before)).toMatchObject([{ receiptId: receipt!.id, measuredMs: 42_000 }]);
  });

  it('leaves the card exactly as it was when the answer could not be measured, keeps the answer on the server, and allows another go', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = speaking(body);
    const before = keepOnly(nodeKey);
    const state = stateOfNode(before);
    let dto = await start();

    // No speech recognizer on this device: the learner leaves it for later.
    const later: LessonResponse = { ...fakeAudioResponse(exercise as AudioExercise), transcript: '', postponed: { need: 'stt:en-US', reason: 'This device has no speech recognizer.' } } as LessonResponse;
    dto = await acted(dto.id, { type: 'respond', response: later });
    // Nothing to be sure of, so no "how sure" pick: it is recorded at once as not measured.
    expect(item(dto)).toMatchObject({ phase: 'graded', canRetry: true, explanation_md: null, reteach_md: null, result: { grade: 'ungradable', answer_md: null, nextDueAt: null, askAgain: false } });
    expect(item(dto).result!.ungradableReason).toContain('This device has no speech recognizer.');
    expect(JSON.stringify(dto)).not.toContain(PHRASE);
    // Opened again later, it still shows nothing of the answer.
    expect(JSON.stringify(await (await call(`/api/reviews/${dto.id}`)).json())).not.toContain(PHRASE);

    expect(receiptsOf(before)).toMatchObject([{ kind: 'review', grade: 'ungradable', rating: null, itemId: exercise.id }]);
    expect(cardById(before.id)).toEqual(before);
    expect(logsOf(before)).toHaveLength(0);
    expect(stateOfNode(before)).toBe(state);

    // Another go, measured this time: now it counts, and the answer is shown.
    dto = await acted(dto.id, { type: 'retry' });
    expect(item(dto)).toMatchObject({ phase: 'answer', result: null });
    dto = await respond(dto, fakeAudioResponse(exercise as AudioExercise));
    expect(item(dto)).toMatchObject({ canRetry: false, result: { grade: 'recalled', answer_md: PHRASE } });
    expect(receiptsOf(before).map((r) => r.grade).sort()).toEqual(['recalled', 'ungradable']);
    expect(cardById(before.id)).toMatchObject({ reviewsDone: 1 });
    expect(logsOf(before)).toHaveLength(1);
  });

  it('offers the typed stand-in, grades it with the blind grader, and reschedules the card from it', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = speaking(body);
    const before = keepOnly(nodeKey);
    const standIn = exerciseIn(before, (exercise as AudioExercise).alternative_id!);
    let dto = await start();
    dto = await acted(dto.id, { type: 'alternative' });
    expect(item(dto)).toMatchObject({ input: 'exercise', alternative: true, phase: 'answer', exercise: { id: standIn.id, type: 'free_recall' }, prompt_md: standIn.prompt_md });
    expect(JSON.stringify(dto)).not.toContain(PHRASE);

    const grades = callsOf('answer.grade');
    dto = await respond(dto, { type: 'free_recall', text: FULL });
    expect(callsOf('answer.grade')).toBe(grades + 1);
    expect(item(dto).result).toMatchObject({ grade: 'recalled', nextDueAt: expect.any(Number) });
    // The rubric lines are the stand-in's own, by name.
    expect(item(dto).result!.criteria.map((c) => c.criterion)).toEqual(standIn.rubric.map((r) => r.criterion));
    expect(receiptsOf(before)).toMatchObject([{ kind: 'review', grade: 'recalled', itemId: standIn.id }]);
    expect(cardById(before.id)).toMatchObject({ reviewsDone: 1 });
  });

  it('asks the typed question in the next sitting after a try that could not be measured, so the card is never stuck', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = speaking(body);
    const before = keepOnly(nodeKey);
    let dto = await start();
    dto = await acted(dto.id, { type: 'respond', response: { ...fakeAudioResponse(exercise as AudioExercise), postponed: { need: null, reason: '' } } as LessonResponse });
    expect(item(dto).result!.grade).toBe('ungradable');
    dto = await acted(dto.id, { type: 'continue' });
    expect(dto.view.completed).toBe(true);
    expect(cardById(before.id)).toEqual(before);

    // Still due. This time it is planned and asked as a typed recall.
    const plan = await today();
    expect(plan.reviews.count).toBe(1);
    expect(plan.reviews.minutes).toBeLessThanOrEqual(2);
    dto = await start();
    const typed = body.review_items.find((r) => r.node_id === nodeKey && r.source === 'prompt')!;
    expect(item(dto)).toMatchObject({ input: 'text', prompt_md: typed.prompt_md });
    dto = await acted(dto.id, { type: 'answer', text: FULL });
    dto = await acted(dto.id, { type: 'confidence', value: 90 });
    expect(item(dto).result).toMatchObject({ grade: 'recalled' });
    // The card moved on, and the sound question is next again.
    expect(cardById(before.id)).toMatchObject({ reviewsDone: 1, source: 'exercise', reviewItemId: before.reviewItemId });
  });

  it('takes turns: two reviews in the form it was taught, then the typed question, then the sound question again', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = speaking(body);
    const first = keepOnly(nodeKey);
    const typed = body.review_items.find((r) => r.node_id === nodeKey && r.source === 'prompt')!;
    const asked: string[] = [];
    for (let review = 0; review < 4; review++) {
      const card = cardById(first.id);
      services.clock.offsetMs += Math.max(0, card.dueAt - services.now()) + 60_000;
      let dto = await start();
      asked.push(item(dto).input);
      // What is on screen is what the card named when the sitting was planned.
      expect(card.source).toBe(item(dto).input === 'exercise' ? 'exercise' : 'prompt');
      if (item(dto).input === 'exercise') dto = await respond(dto, fakeAudioResponse(exercise as AudioExercise));
      else {
        expect(item(dto).prompt_md).toBe(typed.prompt_md);
        dto = await acted(dto.id, { type: 'answer', text: FULL });
        dto = await acted(dto.id, { type: 'confidence', value: 90 });
      }
      expect(item(dto).result).toMatchObject({ grade: 'recalled' });
      // The review that just moved the card on does not change the question still on screen.
      expect(item(dto).input).toBe(asked.at(-1));
      await acted(dto.id, { type: 'continue' });
    }
    expect(asked).toEqual(['exercise', 'exercise', 'text', 'exercise']);
    expect(cardById(first.id)).toMatchObject({ reviewsDone: 4, source: 'exercise' });
    expect(receiptsOf(first).map((r) => r.itemId)).toEqual([exercise.id, exercise.id, typed.id, exercise.id]);
  });

  it('counts sound cards at the learner’s own pace once five of them have been timed, and typed answers do not count toward it', async () => {
    const { body } = await learned();
    const fake = (dto: ReviewPlayDto) => fakeAudioResponse(exerciseIn(cardOf(dto), item(dto).exercise!.id) as AudioExercise);
    // The first sitting: four sound answers, four minutes each.
    let dto = await start();
    for (let n = 0; n < 4; n++) {
      dto = await respond(dto, fake(dto), 240_000);
      dto = await acted(dto.id, { type: 'continue' });
    }
    expect(dto.view.completed).toBe(true);
    // All four come due again. Four timed reviews are not yet enough: still a minute and a half each.
    services.clock.offsetMs += Math.max(...cards().map((c) => c.dueAt)) - services.now() + 60_000;
    expect((await today()).reviews).toMatchObject({ count: 4, minutes: 4 * FORM_FLOOR_MINUTES.sound });
    // One answered through the typed stand-in, quickly: a typed answer says nothing about how long a sound question takes.
    dto = await start();
    dto = await acted(dto.id, { type: 'alternative' });
    dto = await respond(dto, { type: 'free_recall', text: FULL }, 5_000);
    dto = await acted(dto.id, { type: 'continue' });
    // Had it counted as a fifth sound review, the three cards still due would now be four minutes each.
    expect((await today()).reviews).toMatchObject({ count: 3, minutes: Math.ceil(3 * FORM_FLOOR_MINUTES.sound) });
    // A fifth sound answer: from now on the two cards still due are counted at this learner's four minutes.
    dto = await respond(dto, fake(dto), 240_000);
    await post(`/api/reviews/${dto.id}/end`);
    const plan = await today();
    expect(plan.reviews.count).toBe(2);
    expect(plan.reviews.minutes).toBe(8);
    expect(body.review_items.filter((r) => r.source === 'exercise')).toHaveLength(4);
  });

  it('tells the tutor the question in words, and nothing of the answer until a measured answer is graded', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = speaking(body);
    keepOnly(nodeKey);
    let dto = await start();
    const tell = async (text: string): Promise<any> => {
      const res = await post(`/api/reviews/${dto.id}/tutor`, { text });
      expect(res.status).toBe(200);
      await res.text();
      return JSON.parse(mock.chatMessages.at(-1)!);
    };
    const closed = await tell('What is the phrase?');
    expect(closed.exercise_state).toMatchObject({ type: 'speak_phrase', assistance: 'after_grading' });
    expect(closed.exercise_state.prompt_md).toContain(exercise.prompt_md);
    expect(closed.exercise_state.prompt_md).toContain('said from memory');
    expect(mock.chatMessages.join('\n')).not.toContain(PHRASE);

    // Not measured, and open to another try: still closed, still nothing of the answer.
    dto = await acted(dto.id, { type: 'respond', response: { ...fakeAudioResponse(exercise as AudioExercise), postponed: { need: null, reason: '' } } as LessonResponse });
    expect((await tell('And now?')).exercise_state.assistance).toBe('after_grading');
    expect(mock.chatMessages.join('\n')).not.toContain(PHRASE);

    // Measured: the tutor may explain, and is told what was said in words only.
    dto = await acted(dto.id, { type: 'retry' });
    dto = await respond(dto, fakeAudioResponse(exercise as AudioExercise));
    const open = await tell('Why does that help?');
    expect(open.exercise_state).toMatchObject({ assistance: 'open', answer_key_md: PHRASE, learner_answer: PHRASE, last_grade: 'recalled' });
    expect(mock.chatMessages.at(-1)).not.toContain('"frames"');
  });
});

describe('a review card that asks a picture question again', () => {
  /** The picture course's first lesson (one idea, one term), taken, three days on. */
  async function learned(): Promise<{ skill: SkillDetailDto; body: LessonOutput }> {
    const skill = await course('Drawing diagrams');
    const body = await take(skill.lessons[0]!.id);
    advance(3);
    return { skill, body };
  }
  const sketching = (body: LessonOutput) => nodeChecked(body, (e) => e.type === 'draw_canvas' && e.answer.kind === 'sketch');
  const uploading = (body: LessonOutput) => nodeChecked(body, (e) => e.type === 'upload_critique');
  const modelAnswer = (e: LessonExercise): string => (isMediaExercise(e) ? e.answer.model_answer_md : '');

  it('books the idea with a card that asks its drawing and the term with one that asks its upload, at their real length', async () => {
    const { body } = await learned();
    const [idea, term] = [sketching(body), uploading(body)];
    const all = cards();
    expect(all.map((c) => c.source)).toEqual(['exercise', 'exercise']);
    expect(reviewExercise(body, body.review_items.find((r) => r.id === all.find((c) => c.nodeKey === idea.nodeKey)!.reviewItemId))!.id).toBe(idea.exercise.id);
    expect(reviewExercise(body, body.review_items.find((r) => r.id === all.find((c) => c.nodeKey === term.nodeKey)!.reviewItemId))!.id).toBe(term.exercise.id);
    // A drawing judged as an image and a task done away from the app: three minutes and five, not two typed recalls.
    const plan = await today();
    const expected = expectedReviewMinutes(idea.exercise) + expectedReviewMinutes(term.exercise);
    expect(expected).toBeGreaterThanOrEqual(FORM_FLOOR_MINUTES.drawing + FORM_FLOOR_MINUTES.upload);
    expect(plan.reviews).toMatchObject({ count: 2, minutes: Math.ceil(expected), heldForCalls: false });
  });

  it('judges a drawing as an image through the picture grader: one AI call, a review receipt, the card rescheduled', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = sketching(body);
    const before = keepOnly(nodeKey);
    let dto = await start();
    expect(item(dto)).toMatchObject({ input: 'exercise', exercise: { id: exercise.id, type: 'draw_canvas', media: { kind: 'draw', mode: 'sketch' } } });
    expect(JSON.stringify(dto)).not.toContain(modelAnswer(exercise));

    const [images, texts] = [callsOf('answer.grade_image'), callsOf('answer.grade')];
    dto = await respond(dto, mediaBotAnswer(exercise as DrawExercise), 95_000);
    expect(callsOf('answer.grade_image')).toBe(images + 1);
    expect(callsOf('answer.grade')).toBe(texts);
    expect(item(dto)).toMatchObject({ canRetry: false, given: { type: 'draw_canvas' }, response: '[A drawing: 2 strokes.]', result: { grade: 'recalled', answer_md: modelAnswer(exercise), nextDueAt: expect.any(Number) } });
    // The rubric lines are the exercise's own, by name.
    expect(item(dto).result!.criteria.map((c) => c.criterion)).toEqual(exercise.rubric.map((r) => r.criterion));
    const [receipt] = receiptsOf(before);
    expect(receipt).toMatchObject({ kind: 'review', grade: 'recalled', itemId: exercise.id });
    expect(receipt!.graderIdentity).toMatch(/^mock:/);
    expect(cardById(before.id)).toMatchObject({ reviewsDone: 1 });
    expect(logsOf(before)).toMatchObject([{ measuredMs: 95_000 }]);
    // The image the grader saw is kept with the answer, as in a lesson.
    expect(services.db.select().from(mediaAssets).all().filter((m) => m.attemptId === receipt!.attemptId && m.kind === 'drawing')).toHaveLength(1);
  });

  it('lets code decide a marked-up picture, with no AI call', async () => {
    const { body } = await learned();
    const { nodeKey } = sketching(body);
    const before = keepOnly(nodeKey);
    // The same idea's other check is a place to mark. Point the card's review item at it.
    const mark = body.exercises.find((e): e is DrawExercise => e.type === 'draw_canvas' && e.answer.kind === 'mark' && body.segments.some((s) => s.kind === 'verify' && s.exercise_ids.includes(e.id)))!;
    const patched = structuredClone(body);
    patched.review_items.find((r) => r.id === before.reviewItemId)!.exercise_id = mark.id;
    services.db.update(contentVersions).set({ body: patched }).where(eq(contentVersions.id, before.contentVersionId)).run();
    const targets = mark.answer.kind === 'mark' ? mark.answer.targets : [];

    let dto = await start();
    expect(item(dto)).toMatchObject({ exercise: { id: mark.id, media: { mode: 'mark', marks_wanted: targets.length } }, media_reveal: null });
    expect(JSON.stringify(dto)).not.toContain('"targets"');
    const calls = callsOf();
    dto = await respond(dto, { type: 'draw_canvas', strokes: targets.map((t, i) => tapOn(t.shape, i * 400)) });
    expect(callsOf()).toBe(calls);
    expect(item(dto)).toMatchObject({ result: { grade: 'recalled' }, media_reveal: { targets } });
    expect(receiptsOf(before)).toMatchObject([{ kind: 'review', grade: 'recalled', graderIdentity: 'code', itemId: mark.id }]);
    expect(cardById(before.id)).toMatchObject({ reviewsDone: 1 });
    // A marked picture is planned as a short card that needs no call.
    expect(FORM_FLOOR_MINUTES.mark).toBeLessThan(FORM_FLOOR_MINUTES.drawing);
  });

  it('takes the answer in words through the text grader, and a skip as not measured: the card is left alone and the skip is final', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = sketching(body);
    const before = keepOnly(nodeKey);
    let dto = await start();
    expect(item(dto).exercise!.media).toMatchObject({ alternative_md: (exercise as DrawExercise).alternative!.prompt_md });

    dto = await acted(dto.id, { type: 'respond', response: { type: 'draw_canvas', strokes: [], skipped: true } });
    expect(item(dto)).toMatchObject({ phase: 'graded', canRetry: false, result: { grade: 'ungradable', nextDueAt: null } });
    expect(item(dto).result!.ungradableReason).toContain('It does not count against you.');
    // The learner chose to skip, so the answer is shown and the question is not offered again in this sitting.
    expect(item(dto).result!.answer_md).toBe(modelAnswer(exercise));
    expect((await act(dto.id, { type: 'retry' })).status).toBe(409);
    expect(receiptsOf(before)).toMatchObject([{ grade: 'ungradable', rating: null }]);
    expect(cardById(before.id)).toEqual(before);
    expect(logsOf(before)).toHaveLength(0);
    await acted(dto.id, { type: 'continue' });

    // Next sitting: the typed question (the last try was not measured). Then, a review later, the drawing again, answered in words.
    dto = await start();
    expect(item(dto).input).toBe('text');
    dto = await acted(dto.id, { type: 'answer', text: FULL });
    dto = await acted(dto.id, { type: 'confidence', value: 90 });
    await acted(dto.id, { type: 'continue' });
    services.clock.offsetMs += cardById(before.id).dueAt - services.now() + 60_000;
    dto = await start();
    expect(item(dto)).toMatchObject({ input: 'exercise', exercise: { id: exercise.id } });
    const [images, texts] = [callsOf('answer.grade_image'), callsOf('answer.grade')];
    dto = await respond(dto, { type: 'draw_canvas', strokes: [], text: 'A triangle with a small square drawn in the corner that is a right angle.' });
    expect(callsOf('answer.grade')).toBe(texts + 1);
    expect(callsOf('answer.grade_image')).toBe(images);
    expect(item(dto)).toMatchObject({ response: 'A triangle with a small square drawn in the corner that is a right angle.', result: { nextDueAt: expect.any(Number) } });
    expect(cardById(before.id)).toMatchObject({ reviewsDone: 2 });
  });

  it('calls a drawing the engine cannot be shown "not measured": the card is untouched, the answer stays hidden, and it can be tried again', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = sketching(body);
    const before = keepOnly(nodeKey);
    let dto = await start();
    mock.supportsImages = false;
    dto = await respond(dto, mediaBotAnswer(exercise as DrawExercise));
    expect(item(dto)).toMatchObject({ canRetry: true, explanation_md: null, media_reveal: null, result: { grade: 'ungradable', answer_md: null, nextDueAt: null } });
    expect(JSON.stringify(dto)).not.toContain(modelAnswer(exercise));
    expect(cardById(before.id)).toEqual(before);
    expect(logsOf(before)).toHaveLength(0);

    mock.supportsImages = true;
    dto = await acted(dto.id, { type: 'retry' });
    dto = await respond(dto, mediaBotAnswer(exercise as DrawExercise));
    expect(item(dto)).toMatchObject({ canRetry: false, result: { grade: 'recalled', answer_md: modelAnswer(exercise) } });
    expect(cardById(before.id)).toMatchObject({ reviewsDone: 1 });
  });

  it('takes an uploaded picture for a card that asks an upload question, and only for the question on screen', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = uploading(body);
    const before = keepOnly(nodeKey);
    let dto = await start();
    expect(item(dto)).toMatchObject({ exercise: { id: exercise.id, type: 'upload_critique', media: { kind: 'upload' } } });

    // Another question's id, another profile, and a file that is not a picture are all refused.
    expect((await upload(dto.id, 'e999', await png())).status).toBe(400);
    expect((await upload(dto.id, exercise.id, await png(), await newProfile('Bo'))).status).toBe(404);
    expect((await upload(dto.id, exercise.id, new TextEncoder().encode('not a picture at all'))).status).toBe(415);

    const sent = await upload(dto.id, exercise.id, await png());
    expect(sent.status).toBe(201);
    const picture: MediaUploadDto = await sent.json();
    expect(picture).toMatchObject({ mime: 'image/png', width: 640, height: 480 });
    const images = callsOf('answer.grade_image');
    dto = await respond(dto, { type: 'upload_critique', image_id: picture.id });
    expect(callsOf('answer.grade_image')).toBe(images + 1);
    expect(item(dto)).toMatchObject({ given: { type: 'upload_critique', image_id: picture.id }, response: '[An uploaded picture.]', result: { grade: 'recalled', nextDueAt: expect.any(Number) } });
    const [receipt] = receiptsOf(before);
    expect(receipt).toMatchObject({ kind: 'review', itemId: exercise.id });
    // The picture now belongs to the answer that named it.
    expect(services.db.select().from(mediaAssets).where(eq(mediaAssets.id, picture.id)).get()).toMatchObject({ attemptId: receipt!.attemptId, kind: 'upload' });
    expect(cardById(before.id)).toMatchObject({ reviewsDone: 1 });
    // Once the answer is in, the sitting takes no more pictures for it.
    expect((await upload(dto.id, exercise.id, await png())).status).toBe(400);
  });

  it('holds a picture card back when no AI call is left to judge it, says so on Today, and says so in a sitting before anything is drawn', async () => {
    const { body } = await learned();
    const [idea, term] = [sketching(body), uploading(body)];
    const used = services.budget.usageToday().calls;
    const cap = (dailyCallCap: number): void => void services.db.update(engineConfig).set({ dailyCallCap }).where(eq(engineConfig.id, 'default')).run();

    // One call left: the better-ranked picture card is planned, the other waits, and Today says so.
    cap(used + 1);
    let plan = await today();
    expect(plan.reviews).toMatchObject({ count: 1, heldForCalls: true, more: false });
    // None left: nothing is planned, and starting says why.
    cap(used);
    plan = await today();
    expect(plan.reviews).toMatchObject({ count: 0, heldForCalls: true, hasCards: true });
    const refused = await post('/api/reviews/start', { mode: 'deep', minutes: 60 });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/picture review is due, but today's limit on AI calls is used up/);
    expect(cards().map((c) => c.reviewsDone)).toEqual([0, 0]);

    // Calls run out after a sitting has started: the card says so before the learner draws.
    cap(5000);
    let dto = await start();
    expect(item(dto).noImageCall).toBeUndefined();
    cap(used);
    dto = await (await call(`/api/reviews/${dto.id}`)).json();
    expect(item(dto)).toMatchObject({ phase: 'answer', noImageCall: true });
    // Answered anyway: the answer is saved, nothing is graded and nothing counts.
    const asked = exerciseIn(cardOf(dto), item(dto).exercise!.id);
    const card = cardOf(dto);
    dto = await acted(dto.id, { type: 'respond', response: asked.type === 'upload_critique' ? { type: 'upload_critique', image_id: null, text: 'three labeled bars' } : mediaBotAnswer(asked as DrawExercise) });
    dto = await acted(dto.id, { type: 'confidence', value: 70 });
    expect(item(dto)).toMatchObject({ phase: 'grading', result: null });
    expect(item(dto).gradingError).toMatch(/limit on AI calls is used up/);
    expect(receiptsOf(card)).toHaveLength(0);
    expect(cardById(card.id)).toEqual(card);
    // With calls again, the saved answer is graded.
    cap(5000);
    dto = await acted(dto.id, { type: 'regrade' });
    expect(item(dto)).toMatchObject({ phase: 'graded' });
    expect(receiptsOf(card)).toHaveLength(1);
    expect([idea.nodeKey, term.nodeKey]).toContain(card.nodeKey);
  });

  it('tells the tutor about a drawing in a few words, never its strokes or the picture', async () => {
    const { body } = await learned();
    const { nodeKey, exercise } = sketching(body);
    keepOnly(nodeKey);
    let dto = await start();
    const tell = async (text: string): Promise<any> => {
      const res = await post(`/api/reviews/${dto.id}/tutor`, { text });
      expect(res.status).toBe(200);
      await res.text();
      return JSON.parse(mock.chatMessages.at(-1)!);
    };
    const closed = await tell('What should it look like?');
    expect(closed.exercise_state).toMatchObject({ type: 'draw_canvas', assistance: 'after_grading' });
    expect(closed.exercise_state.prompt_md).toContain('drawing on a canvas');
    expect(mock.chatMessages.join('\n')).not.toContain(modelAnswer(exercise));
    dto = await respond(dto, mediaBotAnswer(exercise as DrawExercise));
    const open = await tell('What did I miss?');
    expect(open.exercise_state).toMatchObject({ assistance: 'open', learner_answer: '[A drawing: 2 strokes.]', answer_key_md: modelAnswer(exercise) });
    expect(mock.chatMessages.join('\n')).not.toContain('"strokes"');
    expect(mock.chatMessages.join('\n')).not.toContain('"points"');
  });
});

describe('a lesson with no such review item', () => {
  it('is reviewed exactly as before: a typed question every time, and a card that never changes what it asks', async () => {
    const skill = await course('Percentages');
    const body = await take(skill.lessons[0]!.id);
    expect(body.review_items.every((r) => r.source !== 'exercise')).toBe(true);
    const mine = cards()[0]!;
    keepOnly(mine.nodeKey);
    expect(['prompt', 'variant_template']).toContain(mine.source);
    for (let review = 0; review < 4; review++) {
      const card = cardById(mine.id);
      services.clock.offsetMs += Math.max(0, card.dueAt - services.now()) + 60_000;
      let dto = await start();
      expect(['text', 'number']).toContain(item(dto).input);
      expect(item(dto).exercise).toBeUndefined();
      const match = /^What is (\d+)% of (\d+)\?$/.exec(item(dto).prompt_md);
      dto = await acted(dto.id, { type: 'answer', text: match ? String((Number(match[1]) * Number(match[2])) / 100) : FULL });
      if (item(dto).phase === 'confidence') dto = await acted(dto.id, { type: 'confidence', value: 90 });
      expect(item(dto).phase).toBe('graded');
      for (let i = 0; i < 4 && !dto.view.completed; i++) {
        dto = item(dto).phase === 'graded' ? await acted(dto.id, { type: 'continue' }) : await acted(dto.id, { type: 'answer', text: FULL });
      }
      expect(cardById(mine.id)).toMatchObject({ reviewItemId: mine.reviewItemId, source: mine.source, contentVersionId: mine.contentVersionId });
    }
    expect(cardById(mine.id).reviewsDone).toBeGreaterThanOrEqual(3);
    // A sitting planned before this existed (its entries name no item) asks what the card names.
    const card = cardById(mine.id);
    services.clock.offsetMs += Math.max(0, card.dueAt - services.now()) + 60_000;
    const dto = await start();
    const row = services.db.select().from(reviewSessions).where(eq(reviewSessions.id, dto.id)).get()!;
    const state = row.state as { entries: { itemId?: string }[] };
    expect(state.entries[0]!.itemId).toBe(mine.reviewItemId);
    services.db.update(reviewSessions).set({ state: { ...row.state, entries: state.entries.map(({ itemId: _dropped, ...rest }) => rest) } }).where(eq(reviewSessions.id, row.id)).run();
    const reread: ReviewPlayDto = await (await call(`/api/reviews/${dto.id}`)).json();
    expect(item(reread)).toMatchObject({ id: item(dto).id, prompt_md: item(dto).prompt_md, input: item(dto).input });
  });
});
