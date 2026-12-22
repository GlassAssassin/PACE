// Sound input through the real routes (spec/10 §10.0, §10.2 to §10.4, §10.9): a sung, clapped,
// played or spoken answer is graded by code from what the device measured; a measurement that can't
// be trusted is `ungradable`, which never lowers mastery and never books or moves a review; the
// declared alternative can stand in; and the asset manager fetches only what was confirmed, verifies
// it, serves it from the app's own origin and deletes it. Everything is Demo mode and local fixtures:
// no test calls Claude Code and none reaches the internet.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import {
  ASSET_MANIFEST,
  assetDir,
  assetPresent,
  fakeAudioResponse,
  isAudioExercise,
  NO_CONSENTS,
  noiseFrames,
  resolvePaths,
  type AssetDto,
  type AssetEntry,
  type AssetsDto,
  type AudioExercise,
  type DeviceRecord,
  type LessonAction,
  type LessonOutput,
  type LessonPlayDto,
  type SkillDetailDto,
  type SkillInput,
  type StepView,
} from '@pace/core';
import { aiCallLog, and, attempts, contentVersions, devices, engineConfig, eq, lessons, nodes, receipts, reviewCards } from '@pace/db';
import { botAction } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { AssetManager, fileFetcher, type AssetFetcher } from './assets';
import { createServices, type Services } from './services';

const PORT = 5317;
const EPOCH = Date.UTC(2026, 10, 2, 9);
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let app: Hono;
let profileId: string;
let home: string;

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
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** A Demo course whose name asks for the sound-input course. */
async function course(): Promise<SkillDetailDto> {
  const input: SkillInput = { requestText: 'Singing and speaking aloud', goal: '', targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
  const created: SkillDetailDto = await (await post('/api/skills', input)).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  await post(`/api/skills/${created.id}/outline/approve`);
  return settled(created.id);
}
const act = (lessonId: string, action: LessonAction): Promise<LooseResponse> => post(`/api/lessons/${lessonId}/act`, { action });
const current = (dto: LessonPlayDto): StepView => dto.view!.steps.at(-1)!;
const bodyOf = (lessonId: string): LessonOutput => {
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
};
async function play(lessonId: string, dto: LessonPlayDto, stop: (v: StepView) => boolean = () => false): Promise<LessonPlayDto> {
  const body = bodyOf(lessonId);
  for (let i = 0; i < 400 && !dto.view!.completed && !stop(current(dto)); i++) {
    const res = await act(lessonId, botAction(current(dto), body));
    if (res.status !== 200) throw new Error(`${current(dto).type}: ${(await res.json()).error}`);
    dto = await res.json();
  }
  return dto;
}
const start = async (lessonId: string): Promise<LessonPlayDto> => (await post(`/api/lessons/${lessonId}/start`)).json();
const gradeCalls = (): number => services.db.select().from(aiCallLog).all().filter((c) => c.taskId === 'answer.grade').length;
const receiptsOf = (itemId: string) => services.db.select().from(receipts).where(eq(receipts.itemId, itemId)).all();
const cardOf = (skillId: string, nodeKey: string) => services.db.select().from(reviewCards).where(and(eq(reviewCards.skillId, skillId), eq(reviewCards.nodeKey, nodeKey))).get();
const stateOf = (skillId: string, nodeKey: string) => services.db.select().from(nodes).where(and(eq(nodes.skillId, skillId), eq(nodes.nodeKey, nodeKey))).get()!.state;
const exerciseOf = (body: LessonOutput, id: string): AudioExercise => {
  const e = body.exercises.find((x) => x.id === id);
  if (!e || !isAudioExercise(e)) throw new Error(`${id} is not a sound-input exercise`);
  return e;
};
/** A step as sent, without the random ids of stored answers (which can spell anything by chance). */
const sentText = (view: StepView): string => JSON.stringify(view).replace(/"attemptId":"[^"]*"/g, '');
const atVerify = (type: string) => (v: StepView) => v.type === 'verify' && v.exercise.type === type;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'pace-audio-'));
  services = createServices({ paths: resolvePaths(home), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock', dailyCallCap: 2000 }).where(eq(engineConfig.id, 'default')).run();
  services.now = () => EPOCH + services.clock.offsetMs;
  app = createApp({ launchSecret: null, services, port: PORT, testClock: true });
  profileId = '';
  profileId = (await (await post('/api/profiles', { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
});
afterEach(() => services.close());

describe('a sound-input skill in Demo mode', () => {
  it('publishes a lesson holding every sound-input type, each check with a stand-in, after the usual checks and review', async () => {
    const skill = await course();
    expect(skill.lessons[0]!.status).toBe('ready');
    const body = bodyOf(skill.lessons[0]!.id);
    const types = body.exercises.map((e) => e.type);
    for (const type of ['sing_pitch', 'rhythm_tap', 'play_along_mic', 'play_along_midi', 'speak_phrase', 'dictation']) expect(types, type).toContain(type);
    const lesson = services.db.select().from(lessons).where(eq(lessons.id, skill.lessons[0]!.id)).get()!;
    expect(services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.status).toBe('published');
    // Every sound-input check names a typed question about the same concept.
    const checks = body.segments.flatMap((s) => (s.kind === 'verify' ? s.exercise_ids : [])).map((id) => body.exercises.find((e) => e.id === id)!);
    expect(checks.length).toBeGreaterThanOrEqual(4);
    for (const e of checks) {
      if (!isAudioExercise(e)) throw new Error('expected a sound-input check');
      const alt = body.exercises.find((x) => x.id === e.alternative_id);
      expect(alt).toMatchObject({ type: 'free_recall', node_id: e.node_id });
    }
  });

  it('sends what the activity needs and never the phrase to be said from memory', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'exercise' && v.exercise.type === 'sing_pitch');
    const sing = current(dto);
    if (sing.type !== 'exercise') throw new Error('expected practice');
    expect(sing.exercise.audio).toMatchObject({ kind: 'sing_pitch', requires: ['mic'], has_alternative: false });
    expect(sing.exercise.audio!.sound).toEqual({ tempo: 72, events: [{ at: 0, beats: 2, midi: [57] }] });
    expect(sing).toMatchObject({ answer_md: null, explanation_md: null });

    dto = await play(lessonId, dto, atVerify('speak_phrase'));
    const speak = current(dto);
    if (speak.type !== 'verify') throw new Error('expected the speaking check');
    expect(speak.exercise.audio).toMatchObject({ kind: 'speak_phrase', requires: ['mic', 'stt:en-US'], has_alternative: true, phrase: null });
    expect(JSON.stringify(speak).toLowerCase()).not.toContain('practice makes progress');
  });

  it('grades practice by code with no receipt and no AI call: right, a trusted miss, and noise that is not a miss', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = bodyOf(lessonId);
    let dto = await play(lessonId, await start(lessonId), (v) => v.type === 'exercise' && v.exercise.type === 'sing_pitch');
    const step = current(dto);
    if (step.type !== 'exercise') throw new Error('expected practice');
    const e = exerciseOf(body, step.exercise.id);
    const before = gradeCalls();

    // Noise: not counted, and the answer is not given away because of it.
    dto = await (await act(lessonId, { type: 'answer', response: { type: 'sing_pitch', frames: noiseFrames(1500), duration_ms: 1500 } })).json();
    let now = current(dto);
    if (now.type !== 'exercise') throw new Error('expected practice');
    expect(now.attempts.at(-1)).toMatchObject({ correct: false, grade: 'ungradable' });
    // The line that is safe before the answer is shown says why, and what to do about it.
    expect(now.attempts.at(-1)!.note).toContain('No clear single note could be heard.');
    expect(now.attempts.at(-1)!.note).toContain('closer to the microphone');
    expect(now).toMatchObject({ answer_md: null, canContinue: true });
    expect(sentText(now)).not.toContain('A3');

    // A clearly wrong note is a miss; the right one is right.
    dto = await (await act(lessonId, { type: 'answer', response: fakeAudioResponse(e, { wrong: true }) })).json();
    now = current(dto);
    if (now.type !== 'exercise') throw new Error('expected practice');
    expect(now.attempts.at(-1)).toMatchObject({ correct: false, grade: 'lapsed' });
    expect(now.attempts.at(-1)!.note).toContain('300 cents above the one asked for');
    expect(sentText(now)).not.toContain('A3');
    dto = await (await act(lessonId, { type: 'answer', response: fakeAudioResponse(e) })).json();
    now = current(dto);
    if (now.type !== 'exercise') throw new Error('expected practice');
    expect(now.attempts.at(-1)).toMatchObject({ correct: true, grade: 'recalled' });
    expect(now.answer_md).toBe('A3');
    // The readings are kept with the stored answer, where the grader reads them, and are not sent back with the lesson.
    expect(now.attempts.every((a) => 'frames' in a.response && (a.response.frames ?? []).length === 0)).toBe(true);
    const kept = services.db.select().from(attempts).all().map((a) => (a.response as { frames: unknown[] }).frames.length);
    expect(kept.every((n) => n > 30)).toBe(true);
    expect(services.db.select().from(receipts).all()).toHaveLength(0);
    expect(gradeCalls()).toBe(before);
    // Text is not an answer to a singing question.
    expect((await act(lessonId, { type: 'answer', response: { type: 'free_recall', text: 'la' } })).status).toBe(409);
  });

  it('writes a code receipt for a check, and books the concept for review only from a measured answer', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = bodyOf(lessonId);
    let dto = await play(lessonId, await start(lessonId), atVerify('sing_pitch'));
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('expected the check');
    const e = exerciseOf(body, step.exercise.id);
    const nodeKey = e.node_id!;
    const stateBefore = stateOf(skill.id, nodeKey);
    const graded = gradeCalls();

    // 1. Noise. Stored, never asked "how sure", and recorded as not measured.
    dto = await (await act(lessonId, { type: 'answer', response: { type: 'sing_pitch', frames: noiseFrames(2000), duration_ms: 2000 } })).json();
    let now = current(dto);
    if (now.type !== 'verify') throw new Error('expected the check');
    expect(now).toMatchObject({ phase: 'graded', canRetry: true, confidence: null, result: { grade: 'ungradable' } });
    // It can be tried again, so its answer and explanation stay on the server: "not measured" is not a way to read the answer first.
    expect(now).toMatchObject({ answer_md: null, explanation_md: null, assistance: 'after_grading' });
    expect(sentText(now)).not.toContain('C4');
    // The tutor is held to the same: no help with the answer while the check can still be tried.
    expect((await (await call(`/api/lessons/${lessonId}/tutor`)).json()).assistance).toBe('after_grading');
    expect(now.result!.ungradableReason).toContain('No clear single note could be heard.');
    expect(now.result!.ungradableReason).toContain('closer to the microphone');
    const first = receiptsOf(e.id);
    expect(first).toEqual([expect.objectContaining({ kind: 'encode', grade: 'ungradable', rating: null, score: 0, graderIdentity: 'code' })]);
    // It never lowers mastery and never books or moves a review (spec/10 §10.9).
    expect(cardOf(skill.id, nodeKey)).toBeUndefined();
    expect(stateOf(skill.id, nodeKey)).toBe(stateBefore);

    // 2. Try again: the same question, a clear and right note this time.
    dto = await (await act(lessonId, { type: 'retry' })).json();
    expect(current(dto)).toMatchObject({ type: 'verify', phase: 'answer', result: null });
    dto = await (await act(lessonId, { type: 'answer', response: fakeAudioResponse(e) })).json();
    expect(current(dto)).toMatchObject({ type: 'verify', phase: 'confidence', result: null, answer_md: null });
    dto = await (await act(lessonId, { type: 'confidence', value: 70 })).json();
    now = current(dto);
    if (now.type !== 'verify') throw new Error('expected the check');
    expect(now).toMatchObject({ phase: 'graded', answer_md: 'C4', result: { grade: 'recalled', ungradableReason: null } });
    const all = receiptsOf(e.id);
    expect(all).toHaveLength(2);
    expect(all.find((r) => r.grade === 'recalled')).toMatchObject({ kind: 'encode', rating: 'easy', confidence: 70, graderIdentity: 'code', score: 1 });
    expect(all.find((r) => r.grade === 'recalled')!.production).toMatch(/^\[sung: \d+ pitch readings/);
    expect(cardOf(skill.id, nodeKey)).toBeTruthy();
    // Code graded both; the AI grader was never asked.
    expect(gradeCalls()).toBe(graded);
  });

  it('leaves an existing review card exactly where it was when a later check can’t be measured', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = bodyOf(lessonId);
    // The first concept is checked and booked for review.
    let dto = await play(lessonId, await start(lessonId), atVerify('rhythm_tap'));
    const firstCard = services.db.select().from(reviewCards).where(eq(reviewCards.skillId, skill.id)).all();
    expect(firstCard).toHaveLength(1);
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('expected the rhythm check');
    const e = exerciseOf(body, step.exercise.id);

    // A device whose delay was never measured: timing is not judged, so nothing is recorded as a miss.
    dto = await (await act(lessonId, { type: 'answer', response: fakeAudioResponse(e, { latencyMs: null }) })).json();
    let now = current(dto);
    if (now.type !== 'verify') throw new Error('expected the rhythm check');
    expect(now.result).toMatchObject({ grade: 'ungradable' });
    expect(now.result!.ungradableReason).toContain('has not been measured');
    // Steadily late against a stale delay: also not measured.
    dto = await (await act(lessonId, { type: 'retry' })).json();
    dto = await (await act(lessonId, { type: 'answer', response: fakeAudioResponse(e, { delayMs: 150, latencyMs: 0 }) })).json();
    now = current(dto);
    if (now.type !== 'verify') throw new Error('expected the rhythm check');
    expect(now.result!.ungradableReason).toContain('150 ms late');
    expect(receiptsOf(e.id).map((r) => [r.grade, r.rating])).toEqual([['ungradable', null], ['ungradable', null]]);
    expect(services.db.select().from(reviewCards).where(eq(reviewCards.skillId, skill.id)).all()).toEqual(firstCard);
    expect(cardOf(skill.id, e.node_id!)).toBeUndefined();

    // With the delay taken off, the same playing is in time.
    dto = await (await act(lessonId, { type: 'retry' })).json();
    dto = await (await act(lessonId, { type: 'answer', response: fakeAudioResponse(e, { delayMs: 150 }) })).json();
    dto = await (await act(lessonId, { type: 'confidence', value: null })).json();
    expect(current(dto)).toMatchObject({ type: 'verify', result: { grade: 'recalled' } });
    // The learner can carry on after any of these: a measurement failure never blocks the lesson.
    expect((await act(lessonId, { type: 'continue' })).status).toBe(200);
  });

  it('asks the declared alternative instead, graded like any recall question, when the sensor is missing', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = bodyOf(lessonId);
    let dto = await play(lessonId, await start(lessonId), atVerify('sing_pitch'));
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('expected the check');
    const e = exerciseOf(body, step.exercise.id);
    const before = gradeCalls();

    dto = await (await act(lessonId, { type: 'alternative' })).json();
    const alt = current(dto);
    if (alt.type !== 'verify') throw new Error('expected the stand-in');
    expect(alt).toMatchObject({ phase: 'answer', alternative: true, exercise: { id: e.alternative_id, type: 'free_recall' } });
    expect(alt.exercise.audio).toBeUndefined();
    dto = await (await act(lessonId, { type: 'answer', response: { type: 'free_recall', text: 'the idea holds because of the reason' } })).json();
    dto = await (await act(lessonId, { type: 'confidence', value: 70 })).json();
    const graded = current(dto);
    if (graded.type !== 'verify') throw new Error('expected the stand-in');
    expect(graded).toMatchObject({ phase: 'graded', alternative: true });
    expect(graded.result!.criteria.map((c) => c.criterion)).toEqual(['States the central idea correctly', 'Gives the reason it holds']);
    // The tutor is now told about the question that was asked, the stand-in, and may help with it.
    expect((await (await call(`/api/lessons/${lessonId}/tutor`)).json())).toMatchObject({ available: true, assistance: 'open' });
    // The receipt is for the stand-in, by the blind grader; the singing question has none.
    expect(receiptsOf(e.alternative_id!)).toHaveLength(1);
    expect(receiptsOf(e.id)).toHaveLength(0);
    expect(gradeCalls()).toBeGreaterThan(before);
    expect(cardOf(skill.id, e.node_id!)).toBeTruthy();
    // There is no way back to a second answer, and no stand-in for a stand-in.
    expect((await act(lessonId, { type: 'alternative' })).status).toBe(409);
  });

  it('records a postponed check as not measured with its reason, and still offers the alternative afterwards', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = bodyOf(lessonId);
    let dto = await play(lessonId, await start(lessonId), atVerify('sing_pitch'));
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('expected the check');
    const e = exerciseOf(body, step.exercise.id);
    dto = await (await act(lessonId, { type: 'answer', response: { type: 'sing_pitch', frames: [], duration_ms: 0, postponed: { need: 'mic', reason: 'No microphone was found.' } } })).json();
    expect(current(dto)).toMatchObject({ type: 'verify', phase: 'graded', answer_md: null, explanation_md: null, result: { grade: 'ungradable', ungradableReason: 'No microphone was found.' } });
    expect(receiptsOf(e.id)).toEqual([expect.objectContaining({ grade: 'ungradable', rating: null, production: '[left for later]' })]);
    expect(cardOf(skill.id, e.node_id!)).toBeUndefined();
    dto = await (await act(lessonId, { type: 'alternative' })).json();
    expect(current(dto)).toMatchObject({ type: 'verify', phase: 'answer', alternative: true });
  });

  it('keeps a phrase to be said from memory hidden through "not measured" and a retry, and shows it only once it is graded', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = bodyOf(lessonId);
    let dto = await play(lessonId, await start(lessonId), atVerify('speak_phrase'));
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('expected the speaking check');
    const e = exerciseOf(body, step.exercise.id);
    const hidden = (view: StepView) => expect(JSON.stringify(view).toLowerCase()).not.toContain('practice makes progress');
    hidden(step);
    // Left for later, misheard, nothing recognized: each is not measured, and none shows the phrase or what to listen for.
    const unmeasured: LessonAction[] = [
      { type: 'answer', response: { type: 'speak_phrase', transcript: '', engine: 'web_speech_local', misheard: false, timing: null, postponed: { need: null, reason: '' } } },
      { type: 'answer', response: { type: 'speak_phrase', transcript: 'practise makes process', engine: 'web_speech_local', misheard: true, timing: null } },
      { type: 'answer', response: { type: 'speak_phrase', transcript: '', engine: 'web_speech_local', misheard: false, timing: null } },
    ];
    for (const action of unmeasured) {
      dto = await (await act(lessonId, action)).json();
      const now = current(dto);
      if (now.type !== 'verify') throw new Error('expected the speaking check');
      expect(now).toMatchObject({ phase: 'graded', canRetry: true, answer_md: null, explanation_md: null, result: { grade: 'ungradable' } });
      expect(now.audio_detail).toBeUndefined();
      hidden(now);
      dto = await (await act(lessonId, { type: 'retry' })).json();
      hidden(current(dto));
    }
    // Other words, said and confirmed: a real answer, and a miss. Now the phrase is shown, with what to listen for.
    dto = await (await act(lessonId, { type: 'answer', response: { type: 'speak_phrase', transcript: 'practice makes perfect', engine: 'web_speech_local', misheard: false, timing: null } })).json();
    dto = await (await act(lessonId, { type: 'confidence', value: 50 })).json();
    const graded = current(dto);
    if (graded.type !== 'verify') throw new Error('expected the speaking check');
    expect(graded).toMatchObject({ phase: 'graded', canRetry: false, answer_md: 'Practice makes progress', result: { grade: 'partial' } });
    expect(graded.audio_detail).toEqual(['The recognizer heard “perfect” where the phrase has “progress”.']);
    // A graded answer can't be tried again for a better mark.
    expect((await act(lessonId, { type: 'retry' })).status).toBe(409);
    expect((await act(lessonId, { type: 'alternative' })).status).toBe(409);
    expect(receiptsOf(e.id).map((r) => [r.grade, r.rating])).toEqual([['ungradable', null], ['ungradable', null], ['ungradable', null], ['partial', 'hard']]);
  });

  it('takes a whole lesson with the scripted learner: every check gets one receipt by code and nothing is asked of the AI grader', async () => {
    const skill = await course();
    const lessonId = skill.lessons[0]!.id;
    const body = bodyOf(lessonId);
    const before = gradeCalls();
    const done = await play(lessonId, await start(lessonId));
    expect(done.view!.completed).toBe(true);
    const checks = body.segments.flatMap((s) => (s.kind === 'verify' ? s.exercise_ids : []));
    for (const id of checks) expect(receiptsOf(id), id).toEqual([expect.objectContaining({ kind: 'encode', grade: 'recalled', graderIdentity: 'code' })]);
    expect(gradeCalls()).toBe(before);
    // Every concept of the lesson is booked for review.
    expect(services.db.select().from(reviewCards).where(eq(reviewCards.skillId, skill.id)).all()).toHaveLength(new Set(body.segments.map((s) => s.node_id)).size);
  });
});

describe('per-device capabilities', () => {
  const record: DeviceRecord = {
    capabilities: { mic: 'granted', audio_out: true, audio_worklet: true, midi: 'no_devices', midi_inputs: [], browser: 'chromium', stt: { web_speech_local: [], web_speech_cloud: true }, tts: { local: { 'en-US': 3 }, remote: {} }, pronunciation_tier: 1, webgpu: true, reported_output_ms: 10 },
    calibration: { mic_offset_ms: 92, tap_offset_ms: 35, measured_at: EPOCH },
    consents: NO_CONSENTS,
  };

  it('stores what a device reports and hands it back; one row per device', async () => {
    expect(await (await call('/api/devices/device-abc12345')).json()).toEqual({ record: null });
    expect((await call('/api/devices/device-abc12345', { method: 'PUT', body: JSON.stringify(record) })).status).toBe(200);
    await call('/api/devices/device-abc12345', { method: 'PUT', body: JSON.stringify({ ...record, consents: { cloud_speech: true, remote_voices: false } }) });
    expect((await (await call('/api/devices/device-abc12345')).json()).record.consents).toEqual({ cloud_speech: true, remote_voices: false });
    expect(services.db.select().from(devices).all()).toHaveLength(1);
  });

  it('refuses a malformed id or record', async () => {
    expect((await call('/api/devices/x', { method: 'PUT', body: JSON.stringify(record) })).status).toBe(400);
    expect((await call('/api/devices/device-abc12345', { method: 'PUT', body: JSON.stringify({ ...record, calibration: { mic_offset_ms: 99999, tap_offset_ms: null, measured_at: null } }) })).status).toBe(400);
    expect((await call('/api/devices/device-abc12345', { method: 'PUT', body: JSON.stringify({ capabilities: {} }) })).status).toBe(400);
  });

  it('gives the lesson builder a summary of the device most recently seen', async () => {
    await call('/api/devices/device-abc12345', { method: 'PUT', body: JSON.stringify(record) });
    const mock = services.mock;
    const seen: any[] = [];
    const original = mock.runStructured.bind(mock);
    vi.spyOn(mock, 'runStructured').mockImplementation(async (req) => {
      if (req.taskId === 'lesson.build') seen.push(JSON.parse(req.inputJson));
      return original(req);
    });
    await course();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0].capabilities.device).toEqual({ microphone: true, midi_keyboard: false, speech_to_text_languages: [], online_speech_to_text_allowed: false, local_voices: { 'en-US': 3 }, pronunciation_tier: 1, latency_measured: true });
    expect(seen[0].capabilities.exercise_types).toContain('sing_pitch');
  });
});

describe('the model and asset manager', () => {
  const sha = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
  /** A fixture asset in a local folder: two small files, pinned by size and hash. */
  function fixture(id: string, over: (files: AssetEntry['files']) => AssetEntry['files'] = (f) => f): AssetEntry {
    const dir = mkdtempSync(join(tmpdir(), 'pace-asset-src-'));
    mkdirSync(join(dir, 'onnx'), { recursive: true });
    const files = [
      ['config.json', '{"name":"fixture","sample_rate":16000}'],
      ['onnx/model.bin', Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251))],
    ] as const;
    for (const [path, data] of files) writeFileSync(join(dir, path), data);
    return {
      id,
      name: 'Fixture voice model',
      version: '1.0.0',
      enables: 'Nothing real: it stands in for a model in tests.',
      license: { spdx: 'CC0-1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
      homepage: 'https://example.org/fixture',
      usedBy: 'Tests',
      files: over(files.map(([path, data]) => ({ path, url: pathToFileURL(join(dir, path)).href, bytes: Buffer.byteLength(data), sha256: sha(data) }))),
    };
  }
  const list = async (): Promise<AssetsDto> => (await call('/api/assets')).json();
  const one = async (id: string): Promise<AssetDto> => (await list()).assets.find((a) => a.id === id)!;
  /** Lets a running download finish. The manager works on its own; the routes only start it. */
  const finished = async (id: string): Promise<AssetDto> => {
    for (let i = 0; i < 200; i++) {
      const a = await one(id);
      if (a.state !== 'downloading') return a;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('the download did not finish');
  };

  it('lists every asset with its name, size, license and what it enables, and none of the shipped ones can be fetched yet', async () => {
    const dto = await list();
    expect(dto.assets.map((a) => a.id)).toEqual(ASSET_MANIFEST.map((a) => a.id));
    expect(dto.folder).toBe(join(home, 'models'));
    for (const a of dto.assets) {
      expect(a.name && a.enables && a.license.spdx && a.license.url.startsWith('https://') && a.bytes > 0, a.id).toBeTruthy();
      expect(a).toMatchObject({ state: 'absent', canDownload: false, approximate: true, served: [] });
      expect(a.blocked).toContain('not been checked and pinned');
    }
    expect((await post('/api/assets/whisper-base/download', { confirm: true })).status).toBe(409);
    expect(existsSync(join(home, 'models', 'whisper-base'))).toBe(false);
  });

  it('fetches nothing without the learner’s confirmation of that one download', async () => {
    const entry = fixture('fixture-voice');
    expect((await post('/api/test/assets', entry)).status).toBe(201);
    expect(await one('fixture-voice')).toMatchObject({ state: 'absent', canDownload: true, approximate: false, bytes: 5038, blocked: null });
    for (const body of [{}, { confirm: false }, { confirm: 'yes' }]) expect((await post('/api/assets/fixture-voice/download', body)).status).toBe(400);
    expect(await one('fixture-voice')).toMatchObject({ state: 'absent' });
    expect(existsSync(assetDir(home, 'fixture-voice'))).toBe(false);
    expect((await post('/api/assets/no-such-thing/download', { confirm: true })).status).toBe(404);
  });

  it('downloads a confirmed asset, verifies it, serves it from the app’s own origin, and deletes it', async () => {
    const entry = fixture('fixture-voice');
    await post('/api/test/assets', entry);
    const started = await post('/api/assets/fixture-voice/download', { confirm: true });
    expect(started.status).toBe(202);
    const done = await finished('fixture-voice');
    expect(done).toMatchObject({ state: 'present', canDownload: false, error: null, served: ['/models/fixture-voice/config.json', '/models/fixture-voice/onnx/model.bin'] });
    expect((await list()).bytesOnDisk).toBe(5038);
    expect(assetPresent(home, 'fixture-voice', [entry])).toBe(true);
    // A second download is refused: it is already here.
    expect((await post('/api/assets/fixture-voice/download', { confirm: true })).status).toBe(409);

    // Served as its own files, to the app's own origin, and nothing else from that folder.
    const served = await call('/models/fixture-voice/onnx/model.bin');
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('application/octet-stream');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(sha(Buffer.from(await served.arrayBuffer()))).toBe(entry.files[1]!.sha256);
    expect((await call('/models/fixture-voice/config.json')).headers.get('content-type')).toContain('application/json');
    for (const path of ['/models/fixture-voice/asset.json', '/models/fixture-voice/..%2f..%2fpace.db', '/models/fixture-voice/onnx', '/models/whisper-base/config.json', '/models/nope/x']) {
      expect((await call(path)).status, path).toBe(404);
    }

    // Deleted: gone from disk, no longer served, and it can be fetched again.
    expect((await call('/api/assets/fixture-voice', { method: 'DELETE' })).status).toBe(200);
    expect(await one('fixture-voice')).toMatchObject({ state: 'absent', canDownload: true, served: [] });
    expect(existsSync(assetDir(home, 'fixture-voice'))).toBe(false);
    expect((await call('/models/fixture-voice/config.json')).status).toBe(404);
  });

  it('keeps nothing when what arrives does not match its checksum', async () => {
    const entry = fixture('fixture-bad-hash', (files) => files.map((f, i) => (i === 1 ? { ...f, sha256: '0'.repeat(64) } : f)));
    await post('/api/test/assets', entry);
    await post('/api/assets/fixture-bad-hash/download', { confirm: true });
    const done = await finished('fixture-bad-hash');
    expect(done).toMatchObject({ state: 'failed', canDownload: true, served: [] });
    expect(done.error).toContain('does not match its checksum');
    expect(done.error).toContain('Nothing was kept.');
    expect(existsSync(assetDir(home, 'fixture-bad-hash'))).toBe(false);
    expect((await call('/models/fixture-bad-hash/config.json')).status).toBe(404);
  });

  it('keeps nothing when a file is larger or smaller than was promised', async () => {
    const big = fixture('fixture-too-big', (files) => files.map((f, i) => (i === 1 ? { ...f, bytes: 100 } : f)));
    const small = fixture('fixture-too-small', (files) => files.map((f, i) => (i === 0 ? { ...f, bytes: f.bytes + 7 } : f)));
    await post('/api/test/assets', big);
    await post('/api/test/assets', small);
    await post('/api/assets/fixture-too-big/download', { confirm: true });
    await post('/api/assets/fixture-too-small/download', { confirm: true });
    expect((await finished('fixture-too-big')).error).toContain('larger than expected');
    expect((await finished('fixture-too-small')).error).toMatch(/arrived as \d+ bytes/);
    expect(existsSync(assetDir(home, 'fixture-too-big'))).toBe(false);
    expect(existsSync(assetDir(home, 'fixture-too-small'))).toBe(false);
  });

  it('stops being present when a file is changed or removed behind its back', async () => {
    const entry = fixture('fixture-voice');
    await post('/api/test/assets', entry);
    await post('/api/assets/fixture-voice/download', { confirm: true });
    await finished('fixture-voice');
    // Rewritten to the very same length: still no longer what was verified, so no longer served.
    const config = join(assetDir(home, 'fixture-voice'), 'config.json');
    writeFileSync(config, '{"name":"fixturE","sample_rate":16000}');
    const later = new Date(Date.now() + 5000);
    utimesSync(config, later, later);
    expect(await one('fixture-voice')).toMatchObject({ state: 'absent', served: [] });
    expect((await call('/models/fixture-voice/config.json')).status).toBe(404);
    writeFileSync(config, 'tampered with, and a different length');
    expect(await one('fixture-voice')).toMatchObject({ state: 'absent', served: [] });
    expect((await call('/models/fixture-voice/onnx/model.bin')).status).toBe(404);
    expect(readFileSync(join(assetDir(home, 'fixture-voice'), 'asset.json'), 'utf8')).toContain('fixture-voice');
  });

  it('fails the download, keeps nothing and carries on when a file can’t be written to disk', async () => {
    const entry = fixture('fixture-unwritable');
    const manager = new AssetManager({ home, manifest: [] });
    // The source opens, and by then something else is sitting where the first file should be written: a folder.
    const blocked: AssetFetcher = async (url, signal) => {
      mkdirSync(join(assetDir(home, entry.id), '.incoming', 'config.json'), { recursive: true });
      return fileFetcher(url, signal);
    };
    expect(manager.register(entry, blocked)).toEqual([]);
    expect(manager.start(entry.id)).toEqual({ ok: true });
    await manager.idle();
    const after = manager.one(entry.id)!;
    expect(after).toMatchObject({ state: 'failed', canDownload: true });
    expect(after.error).toContain('could not be written to this computer’s disk');
    expect(after.error).toContain('Nothing was kept.');
    expect(existsSync(assetDir(home, entry.id))).toBe(false);
    // The manager is still there and a good download still works.
    const good = fixture('fixture-after');
    manager.register(good, fileFetcher);
    manager.start(good.id);
    await manager.idle();
    expect(manager.one(good.id)).toMatchObject({ state: 'present' });
  });

  it('stops a download when asked, and deleting one that is running stops it first', async () => {
    const entry = fixture('fixture-slow');
    const manager = new AssetManager({ home, manifest: [] });
    // A source that hands over a little and then waits until it is told to stop.
    const slow: AssetFetcher = async (_url, signal) =>
      (async function* () {
        yield new Uint8Array(4);
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
        yield new Uint8Array(4);
      })();
    manager.register(entry, slow);
    manager.start(entry.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(manager.one(entry.id)).toMatchObject({ state: 'downloading' });
    expect(manager.start(entry.id)).toMatchObject({ ok: false, status: 409 });
    expect(manager.cancel(entry.id)).toBe(true);
    await manager.idle();
    expect(manager.one(entry.id)!.error).toBe('The download was stopped. Nothing was kept.');
    expect(existsSync(assetDir(home, entry.id))).toBe(false);
    manager.start(entry.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(await manager.remove(entry.id)).toBe(true);
    expect(manager.one(entry.id)).toMatchObject({ state: 'absent', error: null });
    expect(existsSync(assetDir(home, entry.id))).toBe(false);
  });

  it('refuses a fixture that is not a sound manifest entry, and has no fixture route outside tests', async () => {
    expect((await post('/api/test/assets', { ...fixture('Bad Id') })).status).toBe(400);
    expect((await post('/api/test/assets', { ...fixture('gpl-thing'), license: { spdx: 'GPL-3.0', url: 'https://www.gnu.org/licenses/gpl-3.0.html' } })).status).toBe(400);
    expect((await post('/api/test/assets', fixture('whisper-base'))).status).toBe(400);
    const plain = createApp({ launchSecret: null, services, port: PORT });
    const res = await plain.request(`http://127.0.0.1:${PORT}/api/test/assets`, { method: 'POST', headers: { host: `127.0.0.1:${PORT}`, 'x-pace-token': services.token, 'content-type': 'application/json' }, body: JSON.stringify(fixture('fixture-voice')) });
    expect(res.status).toBe(404);
  });
});
