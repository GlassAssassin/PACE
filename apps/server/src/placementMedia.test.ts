// Placement questions answered by sound or by marking a picture (spec/09 §9.4, spec/10 §10.0, §10.9).
// Everything runs on the mock engine. A "device" here is a stored device record: what a browser
// reported about its microphone, its sound check and its voices.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { demoPlacementItems, demoVerify, MockAdapter } from '@pace/ai';
import {
  AUDIO_TYPES,
  blankDoingResponse,
  doingOf,
  fakeAudioResponse,
  noiseFrames,
  placementItems,
  resolvePaths,
  SKETCH_EXAMPLE,
  UPLOAD_EXAMPLE,
  type AudioExercise,
  type DeviceRecord,
  type DoingExercise,
  type PlacementDto,
  type SkillDetailDto,
  type SkillInput,
} from '@pace/core';
import { attempts, contentVersions, engineConfig, eq, nodes, placementSessions, receipts, reviewCards, taskInstances } from '@pace/db';
import { createApp } from './app';
import { createServices, type Services } from './services';

const PORT = 5318;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const FULL = 'I already know this because of the reason behind it.';
const DEVICE = 'device-placement1';
let services: Services;
let app: Hono;
let mock: MockAdapter;
let profileId: string;
/** Every reply the server gave about a placement, to look for anything that should not have traveled. */
let sent: string[];

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = async (path: string, init: RequestInit = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  if (profileId) headers.set('x-pace-profile', profileId);
  if (init.body) headers.set('content-type', 'application/json');
  const res = await app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers });
  if (path.includes('/placement')) sent.push(await res.clone().text());
  return res as LooseResponse;
};
const post = (path: string, body: unknown = {}) => call(path, { method: 'POST', body: JSON.stringify(body) });

const SOUND = 'Singing in tune';
const PICTURES = 'Reading graphs and diagrams';
const PLAIN = 'Percentages and ratios';
const skillBody = (requestText: string): SkillInput => ({ requestText, goal: '', targetLevel: null, deadline: null, dailyMinutes: 60, daysPerWeek: 5, equipmentReported: '', priorExperience: '' });

/** A device with everything allowed, measured and connected. */
const READY: DeviceRecord = {
  capabilities: {
    mic: 'granted',
    audio_out: true,
    audio_worklet: true,
    midi: 'ready',
    midi_inputs: ['Keys'],
    browser: 'chromium',
    stt: { web_speech_local: ['en-US'], web_speech_cloud: true },
    tts: { local: { 'en-US': 2 }, remote: {} },
    pronunciation_tier: 1,
    webgpu: false,
    reported_output_ms: 10,
  },
  calibration: { mic_offset_ms: 90, tap_offset_ms: 30, measured_at: 1 },
  consents: { cloud_speech: false, remote_voices: false },
};
/** A first-time learner's device: the browser would have to ask for the microphone, and no sound check was run. */
const FRESH: DeviceRecord = { ...READY, capabilities: { ...READY.capabilities, mic: 'prompt', midi: 'prompt', tts: { local: {}, remote: {} } }, calibration: { mic_offset_ms: null, tap_offset_ms: null, measured_at: null } };
const saveDevice = async (record: DeviceRecord, key = DEVICE) => expect((await call(`/api/devices/${key}`, { method: 'PUT', body: JSON.stringify(record) })).status).toBe(200);

const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`)).json();
};
/** A skill whose outline is approved with "find my level first". The demo outline has levels L1 to L3 and the strands ideas, methods and terms. */
async function placing(what: string): Promise<SkillDetailDto> {
  const created: SkillDetailDto = await (await post('/api/skills', skillBody(what))).json();
  await settled(created.id);
  await post(`/api/skills/${created.id}/confirm`);
  await settled(created.id);
  const approved = await post(`/api/skills/${created.id}/outline/approve`, { placement: true });
  expect(approved.status).toBe(200);
  return approved.json();
}
const placement = async (id: string): Promise<PlacementDto> => (await call(`/api/skills/${id}/placement`)).json();
/** Rates every statement of the given levels "yes", names the device (or none), and waits for the questions. */
async function rate(id: string, yes: string[] = [], deviceKey: string | null = DEVICE): Promise<PlacementDto> {
  const p = await placement(id);
  const ratings = Object.fromEntries(p.checklist.filter((l) => yes.includes(l.levelKey)).flatMap((l) => l.statements.map((s) => [s.id, 'yes'])));
  const res = await post(`/api/skills/${id}/placement/ratings`, deviceKey ? { ratings, deviceKey } : { ratings });
  expect(res.status).toBe(200);
  await services.jobs.idle();
  return placement(id);
}
const session = (skillId: string) => services.db.select().from(placementSessions).where(eq(placementSessions.skillId, skillId)).get()!;
const stored = (skillId: string) => placementItems(services.db, session(skillId));
const doingFor = (skillId: string, exerciseId: string): DoingExercise => stored(skillId).map(doingOf).find((d) => d?.id === exerciseId)!;
const receiptOf = (skillId: string, at = -1) => {
  const answer = session(skillId).answers.at(at)!;
  return { answer, receipt: services.db.select().from(receipts).where(eq(receipts.id, answer.receiptId!)).get()! };
};
const calls = () => mock.requests.length;

/** How a question is answered: rightly, wrongly, "I don't know", by choosing the written question, or in a way nothing can be measured from. */
type How = 'right' | 'wrong' | 'idk' | 'standin' | 'noise';
/** A take the device could make nothing of: noise, silence, no claps. */
function unmeasurable(d: AudioExercise): unknown {
  switch (d.type) {
    case 'sing_pitch':
      return { type: d.type, frames: noiseFrames(2000), duration_ms: 2000 };
    case 'speak_phrase':
      return { type: d.type, transcript: '', engine: 'fake', misheard: false, timing: null };
    case 'rhythm_tap':
      return { type: d.type, onsets_ms: [], input: 'mic', latency_ms: 90 };
    default:
      return { ...blankDoingResponse(d), blank: undefined };
  }
}
const mark = (x: number, y: number) => ({ type: 'draw_canvas', strokes: [{ device: 'mouse', points: [[x, y, 0, 0.5]] }] });
function bodyFor(id: string, p: PlacementDto, how: How): Record<string, unknown> {
  const e = p.question!.exercise;
  if (how === 'idk') return { idk: true };
  if (e.audio) {
    const d = doingFor(id, e.id) as AudioExercise;
    if (how === 'standin') return { response: { ...blankDoingResponse(d), blank: undefined, postponed: { need: null, reason: 'You chose to answer this one in writing.' } } };
    return { response: how === 'noise' ? unmeasurable(d) : fakeAudioResponse(d, { wrong: how === 'wrong' }) };
  }
  if (e.media) {
    if (how === 'standin' || how === 'noise') return { response: { type: 'draw_canvas', strokes: [], skipped: true } };
    return { response: how === 'right' ? mark(500, 450) : mark(200, 200) };
  }
  const right = how === 'right';
  return { response: e.type === 'short_answer' ? { type: 'short_answer', text: right ? 'ready' : 'nope' } : { type: 'free_recall', text: right ? FULL : 'no' } };
}
async function give(id: string, p: PlacementDto, how: How): Promise<PlacementDto> {
  const res = await post(`/api/skills/${id}/placement/answer`, { itemId: p.question!.exercise.id, ...bodyFor(id, p, how) });
  expect(res.status, JSON.stringify(p.question).slice(0, 300)).toBe(200);
  return res.json();
}
/** Walks to the end, answering each question as `how` says. Returns the placement once its write-up is in. */
async function walk(id: string, p: PlacementDto, how: (p: PlacementDto) => How): Promise<PlacementDto> {
  for (let i = 0; i < 60 && p.status === 'walking' && p.question; i++) p = await give(id, p, how(p));
  await services.jobs.idle();
  return placement(id);
}
/** Answers until the question on screen is one answered by doing (or the walk ends). */
async function untilDoing(id: string, p: PlacementDto): Promise<PlacementDto> {
  for (let i = 0; i < 20 && p.status === 'walking' && p.question && !p.question.exercise.audio && !p.question.exercise.media; i++) p = await give(id, p, 'right');
  expect(p.question?.exercise.audio ?? p.question?.exercise.media, 'a question answered by doing').toBeTruthy();
  return p;
}
const isDoing = (p: PlacementDto): boolean => !!p.question && !!(p.question.exercise.audio ?? p.question.exercise.media);
const itemsInputs = () => mock.requests.filter((r) => r.taskId === 'placement.items').map((r) => JSON.parse(r.inputJson));

const SECRETS = ['model_answer_md', 'canonical', '"rubric"', 'explanation_md', '"outcome"', '"answer"', '"accept"', '"alternative_id"', '"targets"', '"cx"', 'tolerance_cents', 'Good morning'];
const leaked = () => SECRETS.filter((secret) => sent.some((body) => body.includes(secret)));

beforeEach(async () => {
  mock = new MockAdapter();
  sent = [];
  profileId = '';
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-placement-media-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  app = createApp({ launchSecret: null, services, port: PORT });
  const body = { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
  profileId = (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify(body) })).json()).id;
});
afterEach(() => services.close());

describe('which placements get a question answered by doing', () => {
  it('places a course with no strand about doing exactly as before, whatever the device', async () => {
    await saveDevice(READY);
    const withDevice = await placing(PLAIN);
    expect((await placement(withDevice.id)).soundTypes).toEqual([]);
    let a = await rate(withDevice.id, ['L1'], DEVICE);
    // The course uses no sound add-on, so no sound form was offered; a picture to mark was, and the questions did not use it.
    expect(itemsInputs().every((input) => JSON.stringify(input.doing_catalog.types) === '["draw_canvas"]')).toBe(true);
    expect(stored(withDevice.id).length).toBeGreaterThan(0);
    expect(stored(withDevice.id).every((i) => !('doing' in i) || i.doing === null)).toBe(true);
    const knows = (p: PlacementDto): How => (p.question!.levelName === 'Foundations' ? 'right' : 'idk');
    const seenA: string[] = [];
    a = await walk(withDevice.id, a, (p) => (seenA.push(`${p.question!.number} ${p.question!.strandLabel} ${p.question!.levelName} ${p.question!.exercise.type} ${isDoing(p)} ${p.question!.standsInFor}`), knows(p)));

    const without = await placing(PLAIN);
    let b = await rate(without.id, ['L1'], null);
    const seenB: string[] = [];
    b = await walk(without.id, b, (p) => (seenB.push(`${p.question!.number} ${p.question!.strandLabel} ${p.question!.levelName} ${p.question!.exercise.type} ${isDoing(p)} ${p.question!.standsInFor}`), knows(p)));

    expect(seenA).toEqual(seenB);
    expect(seenA.every((line) => line.endsWith('false null'))).toBe(true);
    expect(a.result).toEqual(b.result);
    expect(a.result).toMatchObject({ startLevelKey: 'L2', provisional: false });
    expect(session(withDevice.id).answers.every((x) => x.outcome !== 'unmeasured')).toBe(true);
  });

  it('says on the checklist which sound forms the course could use, and stops saying so once the questions are ordered', async () => {
    const skill = await placing(SOUND);
    expect((await placement(skill.id)).soundTypes).toEqual([...AUDIO_TYPES]);
    await saveDevice(READY);
    expect((await rate(skill.id)).soundTypes).toEqual([]);
  });

  it('writes a sound question only for a device that can take one now, with nothing to ask and nothing to set up', async () => {
    // No device named: nothing is known, so every question is typed.
    const unknown = await placing(SOUND);
    await rate(unknown.id, [], null);
    expect(stored(unknown.id).some((i) => doingOf(i))).toBe(false);
    expect(itemsInputs().at(-1).doing_catalog).toEqual({ types: ['draw_canvas'], device: { speech_to_text_languages: [], online_speech_to_text_allowed: false, voice_languages: [] } });

    // A first-time learner: the microphone was never allowed and the sound check never run.
    await saveDevice(FRESH, 'device-fresh0001');
    const fresh = await placing(SOUND);
    await rate(fresh.id, [], 'device-fresh0001');
    expect(stored(fresh.id).some((i) => doingOf(i))).toBe(false);

    // The same course on a device that is ready.
    await saveDevice(READY);
    const ready = await placing(SOUND);
    await rate(ready.id, [], DEVICE);
    expect(itemsInputs().at(-1).doing_catalog).toEqual({ types: [...AUDIO_TYPES, 'draw_canvas'], device: { speech_to_text_languages: ['en-US'], online_speech_to_text_allowed: false, voice_languages: ['en-US'] } });
    const doing = stored(ready.id).filter((i) => doingOf(i));
    // The sample sound course has one strand about doing: "Methods", one cell at each level.
    expect(doing.map((i) => `${i.target_id} ${i.doing!.type}`).sort()).toEqual(['L1:methods sing_pitch', 'L2:methods speak_phrase', 'L3:methods rhythm_tap']);
    // Each names its own typed question as the stand-in, after the ids were made unique across batches.
    for (const i of doing) expect((i.doing as AudioExercise).alternative_id).toBe(i.exercise.id);
    expect(new Set(stored(ready.id).flatMap((i) => [i.exercise.id, ...(i.doing ? [i.doing.id] : [])])).size).toBe(stored(ready.id).length + doing.length);
  });

  it('gives a doing question an id of its own, however the model named it', async () => {
    // Two 24-character ids that differ only in their last letter: cut to fit a batch prefix, they would have been the same id.
    mock = new MockAdapter({
      fixtures: {
        'placement.items': (input) => {
          const out = demoPlacementItems(input) as { items: { exercise: { id: string }; doing?: { id: string; alternative_id?: string } }[] };
          const long = (n: number, tail: string) => `q${n}_abcdefghijklmnopqrs_${tail}`;
          return { ...out, items: out.items.map((item, n) => ({ ...item, exercise: { ...item.exercise, id: long(n, 'e') }, ...(item.doing ? { doing: { ...item.doing, id: long(n, 'd'), alternative_id: long(n, 'e') } } : {}) })) };
        },
      },
    });
    services.close();
    services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-placement-media-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
    services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
    app = createApp({ launchSecret: null, services, port: PORT });
    profileId = '';
    profileId = (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify({ displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 }) })).json()).id;
    await saveDevice(READY);
    const skill = await placing(SOUND);
    let p = await untilDoing(skill.id, await rate(skill.id));
    const items = stored(skill.id);
    const ids = items.flatMap((i) => [i.exercise.id, ...(i.doing ? [i.doing.id] : [])]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(items.filter((i) => doingOf(i)).length).toBe(3);
    for (const i of items.filter((x) => doingOf(x))) expect((i.doing as AudioExercise).alternative_id).toBe(i.exercise.id);
    // And the sound question is the one asked, answered and filed.
    const asked = p.question!.exercise.id;
    p = await give(skill.id, p, 'right');
    expect(receiptOf(skill.id)).toMatchObject({ answer: { itemId: asked, outcome: 'shown' }, receipt: { itemId: asked, graderIdentity: 'code' } });
  });

  it('keeps what the placement was offered when writing the questions is tried again', async () => {
    await saveDevice(READY);
    const skill = await placing(SOUND);
    mock.mode = 'adapter_error';
    const failed = await rate(skill.id);
    expect(failed.status).toBe('preparing');
    expect(failed.job?.status).toBe('failed');
    mock.mode = 'valid';
    // The retry names no device: what the stopped job was offered still holds.
    expect((await post(`/api/skills/${skill.id}/placement/retry`)).status).toBe(200);
    await services.jobs.idle();
    expect((await placement(skill.id)).status).toBe('walking');
    expect(stored(skill.id).some((i) => doingOf(i)?.type === 'sing_pitch')).toBe(true);
  });

  it('never stores a drawing or an upload that would have to be judged as an image', async () => {
    for (const bad of [
      { ...structuredClone(SKETCH_EXAMPLE), node_id: null, hints: [] },
      { ...structuredClone(UPLOAD_EXAMPLE), node_id: null, hints: [] },
    ]) {
      mock = new MockAdapter({
        fixtures: {
          'placement.items': (input) => {
            const out = demoPlacementItems(input) as { items: Record<string, unknown>[] };
            return { ...out, items: out.items.map((item, i) => (i === 0 ? { ...item, doing: { ...bad, id: 'p1d' } } : item)) };
          },
        },
      });
      services.close();
      services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-placement-media-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
      services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
      app = createApp({ launchSecret: null, services, port: PORT });
      profileId = '';
      profileId = (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify({ displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 }) })).json()).id;
      const skill = await placing(PICTURES);
      const p = await rate(skill.id, [], null);
      // The checks sent it back, the repair came back the same, and nothing was kept: no question reached the learner.
      expect(p.status).toBe('preparing');
      expect(p.job?.status).toBe('failed');
      expect(services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, session(skill.id).id)).all()).toEqual([]);
      // What the checks said went back to the model: that is why nothing was stored.
      const refusals = services.db.select().from(taskInstances).all().filter((t) => t.taskId === 'placement.items').flatMap((t) => t.errors ?? []);
      expect(refusals.join(' ')).toMatch(/judged as an image/);
    }
  });

  it('asks a cell in writing only when the blind solver contradicts what was to be said or marked', async () => {
    mock = new MockAdapter({
      fixtures: {
        'content.verify': (input) => {
          const out = demoVerify(input) as { resolutions?: { item_id: string; my_answer_md: string }[] };
          // The solver reads the picture differently, and would say something else.
          return { ...out, resolutions: (out.resolutions ?? []).map((r) => (/_d\d+$/.test(r.item_id) ? { ...r, my_answer_md: /^\d/.test(r.my_answer_md) ? '180, 130' : 'Good evening' } : r)) };
        },
      },
    });
    services.close();
    services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-placement-media-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
    services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
    app = createApp({ launchSecret: null, services, port: PORT });
    profileId = '';
    profileId = (await (await call('/api/profiles', { method: 'POST', body: JSON.stringify({ displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 }) })).json()).id;
    await saveDevice(READY);

    const pictures = await placing(PICTURES);
    let p = await rate(pictures.id);
    // Every picture to mark was contradicted, so none is asked; every cell still has its typed question.
    expect(stored(pictures.id).length).toBe(9);
    expect(stored(pictures.id).every((i) => i.doing === null || i.doing === undefined)).toBe(true);
    const notes = services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, session(pictures.id).id)).all().map((v) => v.verification?.rejected ?? '');
    expect(notes.join(' ')).toMatch(/asked in writing only: a blind solver contradicted what was to be said or marked/);
    p = await walk(pictures.id, p, (q) => (expect(isDoing(q)).toBe(false), 'right'));
    expect(p.result?.startLevelKey).toBe('L3');

    const sound = await placing(SOUND);
    await rate(sound.id);
    const kept = stored(sound.id).filter((i) => doingOf(i)).map((i) => i.doing!.type).sort();
    // The phrase was contradicted and is gone. A note to sing back and a rhythm to tap hold their own key: nothing to contradict.
    expect(kept).toEqual(['rhythm_tap', 'sing_pitch']);
  });
});

describe('a placement question answered by sound', () => {
  beforeEach(() => saveDevice(READY));

  it('is asked first, sends nothing protected, and a measured answer is graded by code with no AI call', async () => {
    const skill = await placing(SOUND);
    let p = await untilDoing(skill.id, await rate(skill.id));
    const q = p.question!;
    expect(q.strandLabel).toBe('Methods');
    expect(q.exercise.type).toBe('sing_pitch');
    expect(q.exercise.audio).toMatchObject({ kind: 'sing_pitch', requires: ['mic'], has_alternative: true });
    expect(q.standsInFor).toBeNull();
    const number = q.number;

    const before = calls();
    p = await give(skill.id, p, 'right');
    expect(calls()).toBe(before);
    const { answer, receipt } = receiptOf(skill.id);
    expect(answer).toMatchObject({ cellId: 'L1:methods', itemId: q.exercise.id, outcome: 'shown' });
    expect(receipt).toMatchObject({ kind: 'pretest', grade: 'recalled', graderIdentity: 'code', nodeKey: 'L1:methods', itemId: q.exercise.id });
    expect(receipt.production).toMatch(/^\[sung: \d+ pitch readings/);
    // The stored answer holds what the device measured, and nothing of the sound itself.
    const attempt = services.db.select().from(attempts).where(eq(attempts.id, answer.attemptId)).get()!;
    expect(attempt).toMatchObject({ context: 'placement', itemId: q.exercise.id });
    expect(Object.keys(attempt.response as object).sort()).toEqual(['duration_ms', 'frames', 'type']);
    // The walk moved on, with the next number, and said nothing of how that went.
    expect(p.question?.number ?? number + 1).toBe(number + 1);
    expect(p.pendingError).toBeNull();

    // Placement answers set a starting point and nothing else: no concept is started and no review is booked.
    expect(services.db.select().from(nodes).all()).toEqual([]);
    expect(services.db.select().from(reviewCards).all()).toEqual([]);
    await walk(skill.id, p, (x) => (isDoing(x) ? 'right' : 'idk'));
    expect(leaked()).toEqual([]);
  });

  it('counts a measured wrong answer as not shown, and "I don’t know" as a miss by code', async () => {
    const skill = await placing(SOUND);
    const p = await untilDoing(skill.id, await rate(skill.id));
    const before = calls();
    await give(skill.id, p, 'wrong');
    expect(receiptOf(skill.id)).toMatchObject({ answer: { outcome: 'not_shown' }, receipt: { grade: 'lapsed', graderIdentity: 'code', kind: 'pretest' } });

    const other = await placing(SOUND);
    let o = await untilDoing(other.id, await rate(other.id));
    const asked = o.question!.exercise.id;
    o = await give(other.id, o, 'idk');
    expect(receiptOf(other.id)).toMatchObject({ answer: { outcome: 'idk', itemId: asked }, receipt: { grade: 'lapsed', graderIdentity: 'code', ungradableReason: null } });
    // The two typed questions that came before were short answers and "I don't know": none of this took a call.
    expect(mock.requests.slice(before).filter((r) => r.taskId.startsWith('answer.'))).toEqual([]);
  });

  it.each(['noise', 'standin'] as const)('treats an answer nothing could be measured from (%s) as no evidence, and asks the typed question for the same cell', async (how) => {
    const skill = await placing(SOUND);
    let p = await untilDoing(skill.id, await rate(skill.id));
    const q = p.question!;
    const counted = session(skill.id).answers.length;
    const before = calls();
    p = await give(skill.id, p, how);
    expect(calls()).toBe(before);

    // Recorded, with a receipt that has no rating: never a miss.
    const { answer, receipt } = receiptOf(skill.id);
    expect(answer).toMatchObject({ cellId: 'L1:methods', itemId: q.exercise.id, outcome: 'unmeasured' });
    expect(receipt).toMatchObject({ kind: 'pretest', grade: 'ungradable', rating: null, graderIdentity: 'code' });
    expect(receipt.ungradableReason).toBeTruthy();

    // The same cell, the same number, now as its typed question, with a line saying why.
    expect(p.status).toBe('walking');
    expect(p.asked).toBe(counted);
    expect(p.question).toMatchObject({ number: q.number, strandLabel: 'Methods', levelName: q.levelName, standsInFor: { form: 'sound', reason: receipt.ungradableReason } });
    expect(p.question!.exercise.audio).toBeUndefined();
    const standIn = stored(skill.id).find((i) => i.target_id === 'L1:methods')!.exercise;
    expect(p.question!.exercise.id).toBe(standIn.id);
    expect(p.question!.standsInFor!.reason).toMatch(how === 'noise' ? /No clear single note could be heard/ : /You chose to answer this one in writing/);
    // Reopening the page shows the same thing.
    expect((await placement(skill.id)).question).toEqual(p.question);

    // A late answer to the sound question is refused, not re-aimed at the typed one.
    const late = await post(`/api/skills/${skill.id}/placement/answer`, { itemId: q.exercise.id, response: fakeAudioResponse(doingFor(skill.id, q.exercise.id) as AudioExercise) });
    expect(late.status).toBe(409);

    // The typed answer is the one that counts for the cell.
    p = await give(skill.id, p, 'right');
    expect(receiptOf(skill.id).answer).toMatchObject({ cellId: 'L1:methods', itemId: standIn.id, outcome: 'shown' });
    expect(p.asked).toBe(counted + 1);
    expect(p.question?.standsInFor ?? null).toBeNull();
    expect(leaked()).toEqual([]);
  });

  it('never lets a missing sensor lower a starting level', async () => {
    const knows = (p: PlacementDto): boolean => p.question!.levelName !== 'Using it';
    const outcome = async (deviceKey: string | null, how: (p: PlacementDto) => How) => {
      const skill = await placing(SOUND);
      const p = await walk(skill.id, await rate(skill.id, ['L1'], deviceKey), how);
      return { result: p.result, answers: session(skill.id).answers };
    };
    // Sings, says and taps every doing question; knows the first two levels.
    const bySound = await outcome(DEVICE, (p) => (knows(p) ? 'right' : 'idk'));
    expect(bySound.answers.some((a) => a.outcome === 'shown' && /_d\d+$/.test(a.itemId))).toBe(true);
    // The same learner in a noisy room: nothing can be measured, so each such cell is answered in writing.
    const noisy = await outcome(DEVICE, (p) => (isDoing(p) ? 'noise' : knows(p) ? 'right' : 'idk'));
    expect(noisy.answers.filter((a) => a.outcome === 'unmeasured').length).toBeGreaterThan(0);
    // The same learner who would rather not use sound.
    const inWriting = await outcome(DEVICE, (p) => (isDoing(p) ? 'standin' : knows(p) ? 'right' : 'idk'));
    // The same learner on a device with no microphone set up: never asked by sound at all.
    const noSensor = await outcome(null, (p) => (knows(p) ? 'right' : 'idk'));
    expect(noSensor.answers.every((a) => a.outcome !== 'unmeasured')).toBe(true);

    expect(bySound.result).toMatchObject({ startLevelKey: 'L3', provisional: false });
    expect(noisy.result).toEqual(bySound.result);
    expect(inWriting.result).toEqual(bySound.result);
    expect(noSensor.result).toEqual(bySound.result);
  });

  it('leaves an answer that was not measured out of the write-up, and out of the strand’s result when the learner stops there', async () => {
    const skill = await placing(SOUND);
    let p = await untilDoing(skill.id, await rate(skill.id));
    p = await give(skill.id, p, 'noise');
    expect((await post(`/api/skills/${skill.id}/placement/stop`)).status).toBe(200);
    await services.jobs.idle();
    p = await placement(skill.id);
    // "Methods" was asked once, by sound, and nothing was measured: it is not tested, not a miss.
    expect(p.result!.strands.find((s) => s.label === 'Methods')).toMatchObject({ status: 'not_tested', levelName: null });
    const summary = JSON.parse(mock.requests.findLast((r) => r.taskId === 'placement.summary')!.inputJson);
    expect(summary.targets.map((t: { target_id: string }) => t.target_id)).not.toContain('L1:methods');
    expect(summary.targets.every((t: { outcome: string }) => t.outcome !== 'unmeasured')).toBe(true);
    expect(summary.receipts.every((r: { grade: string }) => r.grade !== 'ungradable')).toBe(true);
    expect(summary.strands.find((s: { strand: string }) => s.strand === 'methods')).toMatchObject({ status: 'not_tested', level_id: null });
  });

  it('refuses an answer in the wrong shape for the question on screen', async () => {
    const skill = await placing(SOUND);
    const p = await untilDoing(skill.id, await rate(skill.id));
    const typed = await post(`/api/skills/${skill.id}/placement/answer`, { itemId: p.question!.exercise.id, response: { type: 'short_answer', text: 'ready' } });
    expect(typed.status).toBe(400);
    const other = await post(`/api/skills/${skill.id}/placement/answer`, { itemId: p.question!.exercise.id, response: { type: 'dictation', text: 'ready', plays: 1 } });
    expect(other.status).toBe(400);
    expect(session(skill.id).pending).toBeNull();
  });
});

describe('a placement question answered by marking a picture', () => {
  it('is graded by code from where the marks are, with no AI call and nothing protected sent', async () => {
    const skill = await placing(PICTURES);
    // No device is named: a picture to mark needs no sensor.
    let p = await untilDoing(skill.id, await rate(skill.id, [], null));
    const q = p.question!;
    expect(q.strandLabel).toBe('Key ideas');
    expect(q.exercise.type).toBe('draw_canvas');
    expect(q.exercise.media).toMatchObject({ kind: 'draw', mode: 'mark', marks_wanted: 1, alternative_md: null, height: 600 });
    expect(q.exercise.media && 'background_svg' in q.exercise.media && q.exercise.media.background_svg).toMatch(/^<svg/);

    const before = calls();
    p = await give(skill.id, p, 'right');
    expect(calls()).toBe(before);
    expect(receiptOf(skill.id)).toMatchObject({ answer: { cellId: 'L1:ideas', outcome: 'shown' }, receipt: { kind: 'pretest', grade: 'recalled', graderIdentity: 'code' } });
    expect(mock.requests.some((r) => r.taskId === 'answer.grade_image')).toBe(false);
    expect(services.db.select().from(reviewCards).all()).toEqual([]);
    await walk(skill.id, p, (x) => (isDoing(x) ? 'right' : 'idk'));
    expect(mock.requests.some((r) => r.taskId === 'answer.grade_image')).toBe(false);
    expect(leaked()).toEqual([]);
  });

  it('counts a mark in the wrong place as not shown, a skip as no evidence, and "I don’t know" as a miss', async () => {
    const wrong = await placing(PICTURES);
    let p = await untilDoing(wrong.id, await rate(wrong.id, [], null));
    await give(wrong.id, p, 'wrong');
    expect(receiptOf(wrong.id)).toMatchObject({ answer: { outcome: 'not_shown' }, receipt: { grade: 'lapsed', graderIdentity: 'code' } });

    const skipped = await placing(PICTURES);
    p = await untilDoing(skipped.id, await rate(skipped.id, [], null));
    const q = p.question!;
    const before = calls();
    p = await give(skipped.id, p, 'standin');
    expect(calls()).toBe(before);
    expect(receiptOf(skipped.id)).toMatchObject({ answer: { outcome: 'unmeasured', cellId: 'L1:ideas' }, receipt: { grade: 'ungradable', rating: null } });
    expect(p.question).toMatchObject({ number: q.number, strandLabel: 'Key ideas', standsInFor: { form: 'picture' } });
    expect(p.question!.exercise.media).toBeUndefined();
    p = await give(skipped.id, p, 'right');
    expect(receiptOf(skipped.id).answer).toMatchObject({ cellId: 'L1:ideas', outcome: 'shown' });

    const unknown = await placing(PICTURES);
    p = await untilDoing(unknown.id, await rate(unknown.id, [], null));
    const at = calls();
    await give(unknown.id, p, 'idk');
    expect(calls()).toBe(at);
    expect(receiptOf(unknown.id)).toMatchObject({ answer: { outcome: 'idk' }, receipt: { grade: 'lapsed', graderIdentity: 'code' } });
  });

  it('takes marks or a skip and nothing else: an answer in words belongs to the typed question', async () => {
    const skill = await placing(PICTURES);
    const p = await untilDoing(skill.id, await rate(skill.id, [], null));
    const words = await post(`/api/skills/${skill.id}/placement/answer`, { itemId: p.question!.exercise.id, response: { type: 'draw_canvas', strokes: [], text: 'It is at the bottom of the curve.' } });
    expect(words.status).toBe(400);
    expect((await words.json()).error).toMatch(/can’t be answered in words/);
    const upload = await post(`/api/skills/${skill.id}/placement/answer`, { itemId: p.question!.exercise.id, response: { type: 'upload_critique', image_id: null } });
    expect(upload.status).toBe(400);
    expect(session(skill.id).answers.filter((a) => a.cellId === 'L1:ideas')).toEqual([]);
  });

  it('places a learner the same by marking as by writing', async () => {
    const run = async (how: (p: PlacementDto) => How) => {
      const skill = await placing(PICTURES);
      return (await walk(skill.id, await rate(skill.id, ['L1'], null), how)).result;
    };
    const knows = (p: PlacementDto): boolean => p.question!.levelName !== 'Using it';
    const byMarking = await run((p) => (knows(p) ? 'right' : 'idk'));
    const inWriting = await run((p) => (isDoing(p) ? 'standin' : knows(p) ? 'right' : 'idk'));
    expect(byMarking).toMatchObject({ startLevelKey: 'L3', provisional: false });
    expect(inWriting).toEqual(byMarking);
  });
});
