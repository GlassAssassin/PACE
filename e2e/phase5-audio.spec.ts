import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { LessonAction, LessonPlayDto, StepView } from '../packages/core/src/index';
import { botAction } from '../packages/core/src/testing';
import { expectKeyboardReach, expectNamedControls, movingParts, staticProblems } from './a11y';

// Sound input in a Demo lesson (spec/10 §10.0, §10.2 to §10.4, §10.9): the sound check, singing,
// a clapped rhythm, a tune on a keyboard and to the microphone, speaking and dictation, the
// alternative when something is missing, and the download manager.
//
// No microphone, keyboard or speaker is attached here, and none is pretended to be measured.
// `window.__paceFakeInput` stands in: synthesized sound goes through the same detectors the
// microphone's samples would, and scripted MIDI notes and a transcript arrive where a device's
// would. What these tests show is that the app does the right thing with what it is given.
// Everything is Demo mode: no test calls Claude Code, and none reaches the internet.

type Fake = Record<string, unknown>;
const VOICE = { name: 'Test voice', lang: 'en-US', localService: true };
/** A device that has everything, runs 25 times faster than real time, and is 90 ms late on the microphone and 40 ms on a tap. */
const CAPABLE: Fake = {
  speed: 25,
  delays: { mic_ms: 90, tap_ms: 40 },
  capabilities: { mic: 'granted', audio_out: true, audio_worklet: true, midi: 'ready', midi_inputs: ['Test keyboard'], stt: { web_speech_local: ['en-US'], web_speech_cloud: true }, tts: { local: { 'en-US': 1 }, remote: {} } },
  voices: [VOICE],
  midi: { inputs: ['Test keyboard'], events: [] },
  speech: { transcript: '' },
};
const CALIBRATED = { mic_offset_ms: 90, tap_offset_ms: 40, measured_at: 1 };

/** Installs the stand-in device for every page load, and lets a test change it as it goes. */
async function useFake(page: Page, fake: Fake) {
  await page.addInitScript((f) => {
    const saved = sessionStorage.getItem('fake');
    (window as unknown as { __paceFakeInput: unknown }).__paceFakeInput = saved ? JSON.parse(saved) : f;
  }, fake);
}
/** Changes parts of the stand-in device now, and for later page loads too. */
async function setFake(page: Page, change: Fake) {
  await page.evaluate((c) => {
    const w = window as unknown as { __paceFakeInput: Record<string, unknown> };
    const merge = (into: Record<string, unknown>, from: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(from)) {
        if (k === 'capabilities' && v && typeof v === 'object') into[k] = { ...(into[k] as object), ...v };
        else into[k] = v;
      }
    };
    merge(w.__paceFakeInput, c);
    sessionStorage.setItem('fake', JSON.stringify(w.__paceFakeInput));
  }, change);
}

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([m, p, b]) => {
      const session = await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json();
      const headers: Record<string, string> = { 'x-pace-token': session.token, 'x-pace-profile': localStorage.getItem('pace.profile') ?? '' };
      if (b !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(p as string, { method: m as string, headers, body: b === undefined ? undefined : JSON.stringify(b) });
      return res.json();
    },
    [method, path, body] as const,
  ) as Promise<T>;
}

async function openAs(page: Page, name: string) {
  await page.goto('/');
  const picker = page.getByTestId('profile-picker');
  const welcome = page.getByRole('heading', { name: 'Welcome to PACE' });
  await expect(picker.or(welcome)).toBeVisible({ timeout: 30_000 });
  if (await welcome.isVisible()) {
    if ((await page.getByTestId('toggle-demo').textContent())?.includes('Use Demo mode')) await page.getByTestId('toggle-demo').click();
    await expect(page.getByText('Demo mode is on')).toBeVisible();
  } else if (await picker.getByRole('button', { name, exact: true }).count()) {
    await picker.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
    return;
  } else {
    await page.getByRole('button', { name: 'Add a profile' }).click();
  }
  await page.getByPlaceholder('What should the app call you?').fill(name);
  await page.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
}

const current = (page: Page): Locator => page.locator('[aria-current="step"]');
const receipts = async (page: Page): Promise<Record<string, unknown>[]> => {
  const profileId = await page.evaluate(() => localStorage.getItem('pace.profile'));
  const doc = await api<{ tables?: Record<string, Record<string, unknown>[]>; json?: { tables: Record<string, Record<string, unknown>[]> } }>(page, 'GET', `/api/profiles/${profileId}/export`);
  return (doc.tables ?? doc.json?.tables ?? {}).receipts ?? [];
};
/** The receipts of answers that were actually given. Getting to a step leaves the sound checks before it for later; each of those has a receipt that says so. */
const given = async (page: Page): Promise<Record<string, unknown>[]> => (await receipts(page)).filter((r) => r.production !== '[left for later]');
/** The step in front of the learner, exactly as the server sends it. */
const stepSent = async (page: Page, lessonId: string): Promise<string> =>
  // Without the random ids of stored answers, which can spell anything by chance.
  JSON.stringify((await api<LessonPlayDto>(page, 'GET', `/api/lessons/${lessonId}`)).view!.steps.at(-1)).replace(/"attemptId":"[^"]*"/g, '');
const deviceKey = (page: Page): Promise<string> => page.evaluate(() => localStorage.getItem('pace.device') ?? '');

/** Stores a sound check for this browser, as if it had been run: tests that are not about the check start here. */
async function calibrate(page: Page) {
  // Opening the sound settings makes the device report itself; then its delays are written in.
  await page.goto('/settings/sound');
  await expect(page.getByTestId('capabilities')).toBeVisible();
  const key = await deviceKey(page);
  const { record } = await api<{ record: Record<string, unknown> }>(page, 'GET', `/api/devices/${key}`);
  await api(page, 'PUT', `/api/devices/${key}`, { ...record, calibration: CALIBRATED });
}

/** A Demo skill whose name asks for the sound-input course, with its first lesson started. Returns the lesson's id. */
async function startLesson(page: Page, profile: string): Promise<string> {
  await openAs(page, profile);
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Singing and speaking aloud');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await page.getByTestId('start-lesson').click();
  await expect(current(page)).toBeVisible();
  return page.url().split('/lessons/')[1]!.split(/[?#]/)[0]!;
}

const EMPTY: Record<string, Record<string, unknown>> = {
  sing_pitch: { frames: [], duration_ms: 0 },
  rhythm_tap: { onsets_ms: [], input: 'tap', latency_ms: null },
  play_along_mic: { frames: [], latency_ms: null },
  play_along_midi: { events: [], source: 'device', latency_ms: null },
  speak_phrase: { transcript: '', engine: 'web_speech_local', misheard: false, timing: null },
  dictation: { text: '', plays: 0 },
};

/**
 * Moves the lesson forward through the server until `until` says stop, then shows that step. A
 * sound question on the way is left for later, which is allowed and never a miss; everything else
 * is answered by the scripted learner.
 */
async function advanceTo(page: Page, lessonId: string, until: (v: StepView) => boolean) {
  for (let i = 0; i < 200; i++) {
    const dto = await api<LessonPlayDto>(page, 'GET', `/api/lessons/${lessonId}`);
    const step = dto.view!.steps.at(-1)!;
    if (dto.view!.completed) throw new Error('the lesson ended before the step was reached');
    if (until(step)) break;
    let action: LessonAction;
    const sound = (step.type === 'exercise' || step.type === 'verify') && step.exercise.audio;
    if (sound && step.type === 'exercise' && !step.canContinue) action = { type: 'answer', response: { type: step.exercise.type, ...EMPTY[step.exercise.type], postponed: { need: null, reason: '' } } as never };
    else if (sound && step.type === 'verify' && step.phase === 'answer') action = { type: 'answer', response: { type: step.exercise.type, ...EMPTY[step.exercise.type], postponed: { need: null, reason: '' } } as never };
    else if (sound) action = { type: 'continue' };
    else action = botAction(step, { exercises: [] } as never);
    const res = await api<{ error?: string }>(page, 'POST', `/api/lessons/${lessonId}/act`, { action });
    if (res.error) throw new Error(`${step.type}: ${res.error}`);
  }
  await page.goto(`/lessons/${lessonId}`);
  await expect(current(page)).toBeVisible();
}
const practice = (type: string) => (v: StepView) => v.type === 'exercise' && v.exercise.type === type && !v.canContinue;
const check = (type: string) => (v: StepView) => v.type === 'verify' && v.exercise.type === type && v.phase === 'answer';

/** Fails the test if the page asks anything of a host that is not this app. */
function watchOutside(page: Page): string[] {
  const outside: string[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) && !['data:', 'blob:', 'about:'].includes(url.protocol)) outside.push(r.url());
  });
  return outside;
}

const beat = (bpm: number) => 60_000 / bpm;
/** When each sounded step of a rhythm begins, in ms. */
const onsets = (pattern: string[], bpm: number): number[] => {
  const beats: Record<string, number> = { h: 2, q: 1, e: 0.5 };
  const out: number[] = [];
  let at = 0;
  for (const step of pattern) {
    out.push(at);
    at += beats[step]! * beat(bpm);
  }
  return out;
};
const CLICKS = Array.from({ length: 8 }, (_, i) => i * 600);

/**
 * A standard MIDI file, written byte by byte: C, E and G a quarter note apart at 80 to the minute,
 * then the three together. 480 ticks to the quarter at the default tempo, so 720 ticks is 750 ms.
 */
function midiFile(): Buffer {
  const gap = [0x82, 0x68]; // 360 ticks, as a variable-length number
  const on = (delta: number[], note: number) => [...delta, 0x90, note, 77];
  const off = (delta: number[], note: number) => [...delta, 0x80, note, 0];
  const track = [
    ...on([0], 60), ...off(gap, 60),
    ...on(gap, 64), ...off(gap, 64),
    ...on(gap, 67), ...off(gap, 67),
    ...on(gap, 60), ...on([0], 64), ...on([0], 67),
    ...off([0x83, 0x60], 60), ...off([0], 64), ...off([0], 67),
    0, 0xff, 0x2f, 0,
  ];
  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0];
  return Buffer.from([...header, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track]);
}

test('the sound check measures this device, and timing is never judged before it', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const outside = watchOutside(page);
  await useFake(page, CAPABLE);
  const lessonId = await startLesson(page, 'Drummer');

  // ---- Before the sound check: a timed activity can't start, says why, and offers a way on. ----
  await advanceTo(page, lessonId, practice('rhythm_tap'));
  const missing = current(page).getByTestId('audio-missing');
  await expect(missing).toContainText('The sound delay of this device has not been measured yet');
  await expect(missing).toContainText('Nothing here counts against you.');
  await expect(missing.getByTestId('audio-later')).toBeVisible();
  await expect(current(page).getByTestId('rhythm-panel')).toHaveCount(0);
  await missing.getByTestId('go-sound-check').click();

  // ---- Settings: what this device can do, and nothing online unless turned on. ----
  const settings = page.getByTestId('sound-settings');
  await expect(settings.getByTestId('capabilities')).toContainText('Microphone');
  await expect(settings.getByTestId('capabilities')).toContainText('Allowed');
  await expect(settings.getByTestId('capabilities')).toContainText('Test keyboard');
  await expect(settings.getByTestId('capabilities')).toContainText('never as a score');
  await expect(settings.getByTestId('consent-cloud-speech')).not.toBeChecked();
  await expect(settings.getByTestId('consent-remote-voices')).not.toBeChecked();
  await expect(settings.getByTestId('mic-offset')).toHaveText('Not measured yet');
  await expect(settings.getByTestId('tap-offset')).toHaveText('Not measured yet');

  // ---- A microphone test that hears nothing stores nothing, and says what to change. ----
  await setFake(page, { mic: { kind: 'silence' } });
  await settings.getByTestId('start-mic-test').click();
  await expect(settings.getByText('The microphone heard 0 of the 8 clicks.')).toBeVisible({ timeout: 15_000 });
  await expect(settings.getByTestId('mic-offset')).toHaveText('Not measured yet');

  // ---- The two tests, on a device that is 40 ms late on a tap and 90 ms on the microphone. ----
  await setFake(page, { taps_ms: CLICKS });
  await settings.getByTestId('start-tap-test').click();
  await expect(settings.getByTestId('tap-offset')).toHaveText('40 ms', { timeout: 15_000 });
  await setFake(page, { mic: { kind: 'clicks', times_ms: CLICKS } });
  await settings.getByTestId('start-mic-test').click();
  await expect(settings.getByTestId('mic-offset')).toHaveText(/^(8[7-9]|9[0-3]) ms$/, { timeout: 15_000 });
  const key = await deviceKey(page);
  const stored = await api<{ record: { calibration: { mic_offset_ms: number; tap_offset_ms: number } } }>(page, 'GET', `/api/devices/${key}`);
  expect(stored.record.calibration.tap_offset_ms).toBe(40);
  expect(Math.abs(stored.record.calibration.mic_offset_ms - 90)).toBeLessThanOrEqual(3);
  // The count was placed on the clock, not timed by the page: three runs of four count-in beats and eight clicks.
  expect(await page.evaluate(() => (window as unknown as { __paceCounts?: { clicks: number }[] }).__paceCounts?.map((c) => c.clicks))).toEqual([12, 12, 12]);

  // ---- Back in the lesson the rhythm can start. Tapped in time on a device 40 ms late: right. ----
  await page.goto(`/lessons/${lessonId}`);
  const rhythm = current(page).getByTestId('rhythm-panel');
  await expect(rhythm.getByTestId('staff')).toBeVisible();
  await expect(rhythm).toContainText('measured delay of 40 ms is taken off your timing');
  await setFake(page, { taps_ms: onsets(['q', 'q', 'e', 'e', 'q'], 90) });
  await rhythm.getByTestId('audio-start').click();
  await expect(rhythm.getByTestId('take-summary')).toHaveText('Got it: 5 taps.', { timeout: 15_000 });
  await rhythm.getByTestId('audio-submit').click();
  await expect(current(page).getByTestId('attempt-result')).toContainText('All 5 beats were in time');
  await page.getByTestId('continue').click();

  // ---- The check, clapped to the microphone this time: the same detector, the microphone's own delay. ----
  await expect(current(page).getByTestId('verify')).toBeVisible();
  const clap = current(page).getByTestId('rhythm-panel');
  await clap.getByRole('radio', { name: 'Clap' }).click();
  await expect(clap.getByTestId('mic-note')).toContainText('measured on this computer and not kept or sent anywhere');
  await setFake(page, { mic: { kind: 'clicks', times_ms: onsets(['q', 'e', 'e', 'q', 'q'], 90) } });
  await clap.getByTestId('audio-start').click();
  await expect(clap.getByTestId('take-summary')).toHaveText('Got it: 5 claps.', { timeout: 15_000 });
  await clap.getByTestId('audio-submit').click();
  await current(page).getByTestId('confidence-row').getByRole('button', { name: 'Pretty sure' }).click();
  await expect(current(page).getByTestId('verify-result')).toContainText('Got it');
  await expect(current(page).getByTestId('verify-result')).toContainText('All 5 beats were in time');

  // One receipt, by code, for the clapped check; the practice left none.
  const all = await given(page);
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({ kind: 'encode', grade: 'recalled', grader_identity: 'code', production: '[clapped: 5 onsets]' });
  expect(outside, 'nothing is fetched from outside the app').toEqual([]);
  expect(errors).toEqual([]);
});

test('singing: noise is not a miss, a blocked microphone offers the other question, and a clear note is graded', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await useFake(page, CAPABLE);
  const lessonId = await startLesson(page, 'Singer');
  await calibrate(page);

  // ---- Practice. The microphone is asked for when the learner starts, with a word about what happens to the sound. ----
  await advanceTo(page, lessonId, practice('sing_pitch'));
  const sing = current(page).getByTestId('sing-panel');
  await expect(sing.getByTestId('mic-note')).toContainText('measured on this computer and not kept or sent anywhere');
  await expect(sing.getByTestId('play-sound')).toHaveText(/Play the note/);

  // Noise: not counted, and the answer is not given away because of it.
  await setFake(page, { mic: { kind: 'noise' } });
  await sing.getByTestId('audio-start').click();
  await expect(sing.getByTestId('take-summary')).toBeVisible({ timeout: 15_000 });
  await sing.getByTestId('audio-submit').click();
  const noisy = current(page).getByTestId('attempt-result').last();
  await expect(noisy).toContainText('Not counted');
  await expect(noisy).toContainText('No clear single note could be heard.');
  await expect(noisy).toContainText('closer to the microphone');
  await expect(current(page).getByText('The answer', { exact: true })).toHaveCount(0);
  // The note to be sung is sent as a sound to play, never as a name, until its answer is shown.
  expect(await stepSent(page, lessonId)).not.toMatch(/A3|A 3/);

  // The right note, an octave up and a little flat: right, as far as a microphone can tell.
  await setFake(page, { mic: { kind: 'notes', notes: [{ midi: 69, startMs: 300, ms: 1500, cents: -20 }] } });
  await current(page).getByTestId('audio-start').click();
  await expect(current(page).getByTestId('take-summary')).toBeVisible({ timeout: 15_000 });
  await current(page).getByTestId('audio-submit').click();
  await expect(current(page).getByTestId('attempt-result').last()).toContainText('as far as the microphone can tell');
  await expect(current(page).getByText('The answer', { exact: true })).toBeVisible();

  // ---- The check, with the microphone's permission taken back since the lesson began. ----
  await setFake(page, { capabilities: { mic: 'denied' } });
  await page.getByTestId('continue').click();
  const missing = current(page).getByTestId('audio-missing');
  await expect(missing).toContainText('The microphone is blocked for this app.');
  await expect(missing).toContainText('Allow it in the browser’s site settings');
  await expect(missing.getByTestId('use-alternative')).toBeVisible();
  await expect(missing.getByTestId('audio-later')).toBeVisible();
  // Nothing has been recorded: a missing microphone is not an attempt.
  expect(await given(page)).toHaveLength(0);

  // Allowed again: "Check again" finds it, and the activity starts.
  await setFake(page, { capabilities: { mic: 'granted' } });
  await missing.getByTestId('check-again').click();
  await expect(current(page).getByTestId('sing-panel')).toBeVisible();

  // Noise on a check: recorded as not measured, with a retry and the other question on offer.
  await setFake(page, { mic: { kind: 'noise' } });
  await current(page).getByTestId('audio-start').click();
  await expect(current(page).getByTestId('take-summary')).toBeVisible({ timeout: 15_000 });
  await current(page).getByTestId('audio-submit').click();
  const result = current(page).getByTestId('verify-result');
  await expect(result).toContainText('Couldn’t be graded');
  await expect(result).toContainText('No clear single note could be heard.');
  // It is never asked how sure the learner is: there is nothing to be sure of.
  await expect(current(page).getByTestId('confidence-row')).toHaveCount(0);
  // It can be tried again, so the answer is not shown, and was not sent.
  await expect(current(page).getByText('A full answer', { exact: true })).toHaveCount(0);
  expect(await stepSent(page, lessonId)).not.toMatch(/C4|C 4/);
  await expect(result.getByTestId('retry-code')).toBeVisible();
  await expect(result.getByTestId('use-alternative')).toBeVisible();
  let all = await given(page);
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({ grade: 'ungradable', rating: null, grader_identity: 'code' });

  // The other question: typed, graded like any recall question, and it says what it stands in for.
  await result.getByTestId('use-alternative').click();
  await expect(current(page)).toContainText('This question stands in for the one that needed sound.');
  await expect(current(page)).toContainText('what does it mean to match a pitch');
  await current(page).getByLabel('Your answer').fill('Your voice sits at the same height as the note, because then the two blend with no wobble.');
  await page.getByTestId('submit-verify').click();
  await current(page).getByTestId('confidence-row').getByRole('button', { name: 'Pretty sure' }).click();
  await expect(current(page).getByTestId('verify-result')).toBeVisible({ timeout: 20_000 });
  all = await given(page);
  expect(all).toHaveLength(2);
  expect(all.filter((r) => r.grade !== 'ungradable')).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('a keyboard: Safari’s message and a MIDI file, free and strict playing, and steady lateness is not a miss', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const outside = watchOutside(page);
  await useFake(page, CAPABLE);
  const lessonId = await startLesson(page, 'Keyboard player');
  await calibrate(page);

  // ---- Practice at any speed, on the keyboard. ----
  await advanceTo(page, lessonId, practice('play_along_midi'));
  let midi = current(page).getByTestId('midi-panel');
  await expect(midi.getByTestId('midi-status')).toContainText('Test keyboard');
  await expect(midi.getByTestId('staff')).toBeVisible();
  await setFake(page, { midi: { inputs: ['Test keyboard'], events: [{ t_ms: 0, midi: 60, velocity: 70 }, { t_ms: 1900, midi: 62, velocity: 64 }, { t_ms: 4100, midi: 64, velocity: 80 }] } });
  await midi.getByTestId('audio-start').click();
  await midi.getByTestId('audio-stop').click();
  await expect(midi.getByTestId('take-summary')).toHaveText('Got it: 3 notes.');
  await midi.getByTestId('audio-submit').click();
  await expect(current(page).getByTestId('attempt-result')).toContainText('Every note was right.');
  await page.getByTestId('continue').click();

  // ---- Practice with the count, to the microphone: four notes, one on each beat at 72. ----
  const mic = current(page).getByTestId('play-mic-panel');
  await expect(mic).toContainText('One note at a time.');
  const b = beat(72);
  await setFake(page, { mic: { kind: 'notes', notes: [60, 62, 64, 60].map((m, i) => ({ midi: m, startMs: i * b, ms: b - 90 })) } });
  await mic.getByTestId('audio-start').click();
  await expect(mic.getByTestId('take-summary')).toBeVisible({ timeout: 15_000 });
  await mic.getByTestId('audio-submit').click();
  await expect(current(page).getByTestId('attempt-result')).toContainText('All 4 notes were right and in time, as far as the microphone can tell.');

  // ---- The check, in a browser with no Web MIDI: a friendly message, a file, the other question. ----
  await setFake(page, { capabilities: { midi: 'unsupported', midi_inputs: [] } });
  await page.getByTestId('continue').click();
  midi = current(page).getByTestId('midi-panel');
  await expect(midi.getByTestId('midi-missing')).toContainText('This browser has no MIDI support');
  await expect(midi.getByTestId('midi-missing')).toContainText('Use Edge or Chrome for keyboard play-along.');
  // This piece ends on a chord, so the microphone can't stand in for it.
  await expect(midi.getByTestId('midi-use-mic')).toHaveCount(0);
  await expect(current(page).getByTestId('use-alternative')).toBeVisible();

  // A MIDI file of the playing is read in the page: C, E, G, then the chord, at 80 to the minute.
  await midi.getByTestId('midi-file').setInputFiles({ name: 'take.mid', mimeType: 'audio/midi', buffer: midiFile() });
  await expect(midi.getByTestId('take-summary')).toHaveText('Got it: 6 notes from the file.');
  await midi.getByTestId('audio-again').click();

  // ---- The keyboard is back. Played with the count, every note 150 ms later than the stored delay explains. ----
  await setFake(page, { capabilities: { midi: 'ready', midi_inputs: ['Test keyboard'] } });
  await page.reload();
  midi = current(page).getByTestId('midi-panel');
  await expect(midi.getByTestId('midi-status')).toContainText('Test keyboard');
  const chord = (t: number) => [60, 64, 67].map((m) => ({ t_ms: t, midi: m, velocity: 72 }));
  const late = 150;
  await setFake(page, { midi: { inputs: ['Test keyboard'], events: [{ t_ms: late, midi: 60, velocity: 70 }, { t_ms: beat(80) + late, midi: 64, velocity: 71 }, { t_ms: 2 * beat(80) + late, midi: 67, velocity: 73 }, ...chord(3 * beat(80) + late)] } });
  await midi.getByTestId('audio-start').click();
  await expect(midi.getByTestId('take-summary')).toHaveText('Got it: 6 notes.', { timeout: 15_000 });
  await midi.getByTestId('audio-submit').click();
  const result = current(page).getByTestId('verify-result');
  await expect(result).toContainText('Couldn’t be graded');
  await expect(result).toContainText('Your timing was steady, but every note landed about 150 ms late.');
  await expect(result).toContainText('Run the short sound check in Settings again');

  // Tried again, in time: graded, and right.
  await result.getByTestId('retry-code').click();
  midi = current(page).getByTestId('midi-panel');
  await setFake(page, { midi: { inputs: ['Test keyboard'], events: [{ t_ms: 0, midi: 60, velocity: 70 }, { t_ms: beat(80), midi: 64, velocity: 71 }, { t_ms: 2 * beat(80), midi: 67, velocity: 73 }, ...chord(3 * beat(80))] } });
  await midi.getByTestId('audio-start').click();
  await expect(midi.getByTestId('take-summary')).toHaveText('Got it: 6 notes.', { timeout: 15_000 });
  await midi.getByTestId('audio-submit').click();
  await current(page).getByTestId('confidence-row').getByRole('button', { name: 'Certain' }).click();
  await expect(current(page).getByTestId('verify-result')).toContainText('Every note was right and in time.');
  const all = await given(page);
  expect(all.map((r) => r.grade).sort()).toEqual(['recalled', 'ungradable']);
  expect(all.find((r) => r.grade === 'ungradable')).toMatchObject({ rating: null });
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

test('speaking and dictation: recognized on this computer, things to listen for and never a score, a local voice', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const outside = watchOutside(page);
  await useFake(page, CAPABLE);
  const lessonId = await startLesson(page, 'Speaker');
  await calibrate(page);

  // ---- Reading aloud. It says where the voice is recognized, before the learner speaks. ----
  await advanceTo(page, lessonId, practice('speak_phrase'));
  const speak = current(page).getByTestId('speak-panel');
  await expect(speak.getByTestId('phrase')).toHaveText('The quick brown fox jumps over the lazy dog.');
  await expect(speak.getByTestId('stt-engine')).toContainText('recognized on this computer');
  await expect(speak.getByTestId('stt-engine')).toContainText('not sent anywhere');

  // The recognizer hears one word differently, after a long pause. Not a miss: things to listen for.
  await setFake(page, { speech: { transcript: 'the quick brown box jumps over the lazy dog', spans: [[0, 900], [2300, 4200]] } });
  await speak.getByTestId('audio-start').click();
  await expect(speak.getByTestId('transcript')).toContainText('the quick brown box jumps over the lazy dog', { timeout: 15_000 });
  await speak.getByTestId('audio-submit').click();
  const first = current(page).getByTestId('attempt-result').last();
  await expect(first).toContainText('Not counted');
  await expect(first).toContainText('That can be the recognizer, not you.');
  const listen = first.getByTestId('listen-for');
  await expect(listen).toContainText('Possible issues to listen for');
  await expect(listen).toContainText('The recognizer heard “box” where the phrase has “fox”.');
  await expect(listen).toContainText('There was a pause of about 1.4 s partway through.');
  await expect(listen).toContainText('Treat these as things to listen for, not as a mark.');
  // No number and no percentage anywhere in it.
  expect(await listen.textContent()).not.toMatch(/\d+\s?%|score of|out of 10/i);

  // Said again and heard whole.
  await setFake(page, { speech: { transcript: 'The quick brown fox jumps over the lazy dog' } });
  await current(page).getByTestId('audio-start').click();
  await expect(current(page).getByTestId('transcript')).toContainText('fox', { timeout: 15_000 });
  await current(page).getByTestId('audio-submit').click();
  await expect(current(page).getByTestId('attempt-result').last()).toContainText('The recognizer heard the whole phrase.');
  await page.getByTestId('continue').click();

  // ---- Dictation: a voice on this computer says it; the words are not on the page. ----
  const dictation = current(page).getByTestId('dictation-panel');
  await expect(dictation.getByTestId('voice-info')).toHaveText('Voice: Test voice, on this computer. Nothing is sent anywhere.');
  expect(await page.evaluate(() => (window as unknown as { __paceSpeech?: unknown }).__paceSpeech)).toBeUndefined();
  await dictation.getByTestId('speak-sentence').click();
  await expect(dictation.getByTestId('speak-state')).toHaveText('Played 1 time.', { timeout: 10_000 });
  expect(await page.evaluate(() => (window as unknown as { __paceSpeech: { spoken: unknown[] } }).__paceSpeech.spoken)).toEqual([{ text: 'The train leaves at seven.', lang: 'en-US', voice: 'Test voice', local: true }]);
  expect(await current(page).innerText()).not.toContain('The train leaves at seven');
  await dictation.getByTestId('dictation-text').fill('the train leaves at seven');
  await dictation.getByTestId('audio-submit').click();
  await expect(current(page).getByTestId('attempt-result')).toContainText('That is what was said.');
  await page.getByTestId('continue').click();

  // ---- The check: a phrase said from memory. It is nowhere in what the browser was sent. ----
  await expect(current(page).getByTestId('verify')).toBeVisible();
  const memory = current(page).getByTestId('speak-panel');
  await expect(memory.getByTestId('phrase')).toHaveCount(0);
  expect((await stepSent(page, lessonId)).toLowerCase()).not.toContain('practice makes progress');
  // The recognizer gets it wrong once, and the learner says so: nothing is counted.
  await setFake(page, { speech: { transcript: 'practise makes process' } });
  await memory.getByTestId('audio-start').click();
  await expect(memory.getByTestId('transcript')).toContainText('practise makes process', { timeout: 15_000 });
  await memory.getByTestId('misheard').click();
  await expect(current(page).getByTestId('verify-result')).toContainText('You said the recognizer misheard you, so this was not measured.');
  await current(page).getByTestId('retry-code').click();
  await setFake(page, { speech: { transcript: 'Practice makes progress.' } });
  await current(page).getByTestId('audio-start').click();
  await expect(current(page).getByTestId('transcript')).toContainText('Practice makes progress', { timeout: 15_000 });
  await current(page).getByTestId('audio-submit').click();
  await current(page).getByTestId('confidence-row').getByRole('button', { name: 'Certain' }).click();
  await expect(current(page).getByTestId('verify-result')).toContainText('The recognizer heard the whole phrase.');
  const all = await given(page);
  expect(all.map((r) => r.grade).sort()).toEqual(['recalled', 'ungradable']);
  expect(all.find((r) => r.grade === 'recalled')).toMatchObject({ production: 'Practice makes progress.', grader_identity: 'code' });
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

test('nothing goes online without consent: online recognition and online voices are labeled, off, and switched on per device', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  // This device can recognize nothing by itself and has only an online voice.
  await useFake(page, { ...CAPABLE, capabilities: { ...(CAPABLE.capabilities as object), stt: { web_speech_local: [], web_speech_cloud: true }, tts: { local: {}, remote: { 'en-US': 1 } } }, voices: [{ name: 'Online voice', lang: 'en-US', localService: false }] });
  const lessonId = await startLesson(page, 'Careful');
  await calibrate(page);

  // ---- Speaking can't start: nothing local can listen. The online way is offered, and named for what it is. ----
  await advanceTo(page, lessonId, practice('speak_phrase'));
  let missing = current(page).getByTestId('audio-missing');
  await expect(missing).toContainText('Nothing on this computer can recognize spoken English by itself.');
  await expect(missing).toContainText('it sends your voice to your browser’s maker');
  await expect(current(page).getByTestId('speak-panel')).toHaveCount(0);
  await missing.getByTestId('go-sound-settings').click();
  const cloud = page.getByTestId('consent-cloud-speech');
  await expect(cloud).not.toBeChecked();
  await expect(page.getByTestId('sound-settings')).toContainText('Online speech recognition sends the sound of your voice to the maker of your browser');
  await cloud.check();
  await expect.poll(async () => (await api<{ record: { consents: { cloud_speech: boolean } } }>(page, 'GET', `/api/devices/${await deviceKey(page)}`)).record.consents.cloud_speech).toBe(true);

  // Now it can start, and it says, at the point of use, that the voice goes online.
  await page.goto(`/lessons/${lessonId}`);
  const speak = current(page).getByTestId('speak-panel');
  await expect(speak.getByTestId('stt-engine')).toContainText('sends the sound of your voice to the maker of your browser');
  await expect(speak.getByTestId('stt-engine')).toContainText('You turned it on for this device');
  await setFake(page, { speech: { transcript: 'the quick brown fox jumps over the lazy dog' } });
  await speak.getByTestId('audio-start').click();
  await expect(speak.getByTestId('transcript')).toBeVisible({ timeout: 15_000 });
  await speak.getByTestId('audio-submit').click();
  await page.getByTestId('continue').click();

  // ---- Dictation can't start either: the only voice is an online one, and that was not agreed to. ----
  missing = current(page).getByTestId('audio-missing');
  await expect(missing).toContainText('This computer has no built-in English voice that works offline.');
  await expect(missing).toContainText('they send the words to be spoken to Microsoft or Google');
  expect(await page.evaluate(() => (window as unknown as { __paceSpeech?: unknown }).__paceSpeech)).toBeUndefined();
  await missing.getByTestId('go-sound-settings').click();
  await page.getByTestId('consent-remote-voices').check();
  await expect.poll(async () => (await api<{ record: { consents: { remote_voices: boolean } } }>(page, 'GET', `/api/devices/${await deviceKey(page)}`)).record.consents.remote_voices).toBe(true);
  await page.goto(`/lessons/${lessonId}`);
  await expect(current(page).getByTestId('dictation-panel').getByTestId('voice-info')).toContainText('Voice: Online voice. An online voice sends the words to be spoken');

  // Turned off again, the activity is back to offering another way.
  await page.goto('/settings/sound');
  await page.getByTestId('consent-remote-voices').uncheck();
  await expect.poll(async () => (await api<{ record: { consents: { remote_voices: boolean } } }>(page, 'GET', `/api/devices/${await deviceKey(page)}`)).record.consents.remote_voices).toBe(false);
  await page.goto(`/lessons/${lessonId}`);
  await expect(current(page).getByTestId('audio-missing')).toContainText('no built-in English voice');
  // Left for later: allowed, and not a miss.
  await current(page).getByTestId('audio-later').click();
  await expect(current(page).getByTestId('attempt-result')).toContainText('Left for later');
  await expect(page.getByTestId('continue')).toBeVisible();
});

test('the download manager: lists what each download is, fetches only what was confirmed, verifies it, and deletes it', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const outside = watchOutside(page);
  const downloads: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/assets\/[^/]+\/download$/.test(new URL(r.url()).pathname)) downloads.push(`${new URL(r.url()).pathname} ${r.postData()}`);
  });
  await openAs(page, 'Downloader');

  // Two fixtures in a local folder stand in for a download source: one good, one whose checksum is wrong.
  const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
  const dir = mkdtempSync(join(tmpdir(), 'pace-e2e-asset-'));
  mkdirSync(join(dir, 'onnx'), { recursive: true });
  const model = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 31) % 251));
  writeFileSync(join(dir, 'config.json'), '{"name":"fixture"}');
  writeFileSync(join(dir, 'onnx', 'model.bin'), model);
  const files = [
    { path: 'config.json', url: pathToFileURL(join(dir, 'config.json')).href, bytes: 18, sha256: sha('{"name":"fixture"}') },
    { path: 'onnx/model.bin', url: pathToFileURL(join(dir, 'onnx', 'model.bin')).href, bytes: model.length, sha256: sha(model) },
  ];
  const entry = { id: 'fixture-voice', name: 'Fixture voice model', version: '1.0.0', enables: 'Nothing real: it stands in for a speech model in this test.', license: { spdx: 'CC0-1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' }, homepage: 'https://example.org/fixture', usedBy: 'This test', files };
  expect(await api<{ id?: string }>(page, 'POST', '/api/test/assets', entry)).toMatchObject({ id: 'fixture-voice' });
  expect(await api<{ id?: string }>(page, 'POST', '/api/test/assets', { ...entry, id: 'fixture-broken', name: 'Fixture with a wrong checksum', files: [files[0], { ...files[1], sha256: '0'.repeat(64) }] })).toMatchObject({ id: 'fixture-broken' });

  await page.goto('/settings/downloads');
  const list = page.getByTestId('downloads');
  await expect(list).toContainText('Nothing is downloaded unless you ask for it');
  await expect(list.getByTestId('downloads-used')).toHaveText('Nothing downloaded yet.');

  // ---- A real entry: listed with its size, license and purpose, and it can't be fetched yet. ----
  const whisper = list.getByTestId('asset-whisper-base');
  await expect(whisper).toContainText('Speech recognition on this computer for speaking exercises');
  await expect(whisper.getByTestId('asset-size')).toHaveText('about 80.0 MB');
  await expect(whisper).toContainText('MIT');
  await expect(whisper).toContainText('has not been checked and pinned for this version yet');
  await expect(whisper.getByTestId('asset-download')).toBeDisabled();

  // ---- The fixture: opening it asks first. Nothing has been requested yet. ----
  const card = list.getByTestId('asset-fixture-voice');
  await expect(card.getByTestId('asset-size')).toHaveText('293 KB');
  await expect(card).toContainText('CC0-1.0');
  await card.getByTestId('asset-download').click();
  const confirm = card.getByTestId('asset-confirm');
  await expect(confirm).toContainText('Download Fixture voice model?');
  await expect(confirm).toContainText('293 KB will be fetched');
  await expect(confirm).toContainText('you can delete it here at any time');
  expect(downloads, 'opening the question fetches nothing').toEqual([]);
  // "Not now" closes it, and still nothing was asked for.
  await confirm.getByTestId('asset-confirm-no').click();
  await expect(card.getByTestId('asset-confirm')).toHaveCount(0);
  expect(downloads).toEqual([]);
  expect((await api<{ assets: { id: string; state: string }[] }>(page, 'GET', '/api/assets')).assets.find((a) => a.id === 'fixture-voice')!.state).toBe('absent');

  // ---- Confirmed: one request, for this item, saying it was confirmed. It arrives, is verified, and is served by the app. ----
  await card.getByTestId('asset-download').click();
  await card.getByTestId('asset-confirm-yes').click();
  await expect(page.getByTestId('asset-fixture-voice')).toContainText('On this computer', { timeout: 20_000 });
  expect(downloads).toEqual(['/api/assets/fixture-voice/download {"confirm":true}']);
  await expect(list.getByTestId('downloads-used')).toHaveText('293 KB in use.');
  const served = await page.evaluate(async () => {
    const res = await fetch('/models/fixture-voice/onnx/model.bin');
    return { status: res.status, bytes: (await res.arrayBuffer()).byteLength, type: res.headers.get('content-type') };
  });
  expect(served).toEqual({ status: 200, bytes: 300_000, type: 'application/octet-stream' });
  expect(await page.evaluate(async () => (await fetch('/models/fixture-voice/asset.json')).status)).toBe(404);

  // ---- A download whose checksum is wrong is not kept, and the page says so. ----
  const broken = list.getByTestId('asset-fixture-broken');
  await broken.getByTestId('asset-download').click();
  await broken.getByTestId('asset-confirm-yes').click();
  await expect(page.getByTestId('asset-fixture-broken')).toContainText('Did not arrive', { timeout: 20_000 });
  await expect(page.getByTestId('asset-fixture-broken')).toContainText('does not match its checksum');
  await expect(page.getByTestId('asset-fixture-broken')).toContainText('Nothing was kept.');
  expect(await page.evaluate(async () => (await fetch('/models/fixture-broken/config.json')).status)).toBe(404);

  // ---- Deleted: asked first, then gone from the list's "in use" and no longer served. ----
  await page.getByTestId('asset-fixture-voice').getByTestId('asset-delete').click();
  await expect(page.getByTestId('asset-fixture-voice').getByTestId('asset-delete-confirm')).toContainText('Delete Fixture voice model from this computer?');
  await page.getByTestId('asset-fixture-voice').getByTestId('asset-delete-yes').click();
  await expect(page.getByTestId('asset-fixture-voice')).toContainText('Not downloaded');
  await expect(list.getByTestId('downloads-used')).toHaveText('Nothing downloaded yet.');
  expect(await page.evaluate(async () => (await fetch('/models/fixture-voice/onnx/model.bin')).status)).toBe(404);
  expect(outside, 'the page fetched nothing from outside the app').toEqual([]);
  expect(errors).toEqual([]);
});

test('sound input with the keyboard alone, on a phone, in the dark, with reduced motion', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await useFake(page, CAPABLE);
  const lessonId = await startLesson(page, 'Keys only');
  await calibrate(page);
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const problems = async (root: Locator): Promise<string[]> => (await staticProblems(root)).filter((p) => p !== 'no text description of the state' && p !== 'no text alternative');

  // ---- The settings pages. ----
  const settings = page.getByTestId('sound-settings');
  await expect(settings.getByTestId('capabilities')).toBeVisible();
  expect(await problems(settings), 'sound settings').toEqual([]);
  await expectNamedControls(settings, 'sound settings');
  expect(await sideways()).toBeLessThanOrEqual(1);
  await page.goto('/settings/downloads');
  const downloads = page.getByTestId('downloads');
  await expect(downloads.getByTestId('asset-whisper-base')).toBeVisible();
  expect(await problems(downloads), 'downloads').toEqual([]);
  await expectNamedControls(downloads, 'downloads');
  expect(await sideways()).toBeLessThanOrEqual(1);

  /** The form as drawn at this size: contrast, names, focus order, no sideways scroll. */
  const panelChecks = async (type: string, testId: string) => {
    await advanceTo(page, lessonId, practice(type));
    await expect(current(page).getByTestId(testId)).toBeVisible();
    const form = current(page).getByTestId('audio-answer');
    expect(await problems(form), type).toEqual([]);
    await expectNamedControls(form, type);
    await expectKeyboardReach(page, form, type);
    expect(await sideways(), type).toBeLessThanOrEqual(1);
  };
  await panelChecks('sing_pitch', 'sing-panel');

  // ---- A rhythm, tapped with the space bar. The count is words, not motion. ----
  await advanceTo(page, lessonId, practice('rhythm_tap'));
  const rhythm = current(page).getByTestId('rhythm-panel');
  await expect(rhythm.getByTestId('staff').locator('svg')).toBeVisible();
  expect(await problems(rhythm), 'the rhythm question').toEqual([]);
  await expectNamedControls(rhythm, 'the rhythm question');
  await expectKeyboardReach(page, rhythm, 'the rhythm question');
  expect(await movingParts(rhythm)).toEqual([]);
  expect(await sideways()).toBeLessThanOrEqual(1);
  // Slowed down so a person's (or a test's) key presses fall inside the take.
  await setFake(page, { speed: 4, taps_ms: onsets(['q', 'q', 'e', 'e', 'q'], 90) });
  await rhythm.getByTestId('audio-start').focus();
  await page.keyboard.press('Enter');
  const pad = rhythm.getByTestId('tap-pad');
  await expect(pad).toBeFocused();
  await expect(rhythm.getByTestId('count')).toHaveAttribute('aria-live', 'assertive');
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect(pad).toContainText('(2)');
  await expect(rhythm.getByTestId('take-summary')).toBeVisible({ timeout: 20_000 });
  await rhythm.getByTestId('audio-submit').focus();
  await page.keyboard.press('Enter');
  await expect(current(page).getByTestId('attempt-result')).toContainText('All 5 beats were in time');
  await setFake(page, { speed: 25 });

  // ---- The other panels, as drawn at this size. ----
  await panelChecks('play_along_midi', 'midi-panel');
  await panelChecks('play_along_mic', 'play-mic-panel');
  await panelChecks('speak_phrase', 'speak-panel');
  await panelChecks('dictation', 'dictation-panel');

  // ---- When something is missing: the reasons and the ways on, also as drawn. ----
  await setFake(page, { capabilities: { mic: 'absent' } });
  await advanceTo(page, lessonId, check('speak_phrase'));
  const missing = current(page).getByTestId('audio-missing');
  await expect(missing).toBeVisible();
  expect(await problems(missing), 'the missing-capability notice').toEqual([]);
  await expectKeyboardReach(page, missing, 'the missing-capability notice');
  expect(await sideways()).toBeLessThanOrEqual(1);
});

// ---- Screenshots (docs/screenshots/audio). Run with PACE_AUDIO_SHOTS=1 (a name of its own: other specs act on PACE_SHOTS). ----

test('screenshots of the download manager, the sound check and each exercise', async ({ page }) => {
  test.skip(!process.env.PACE_AUDIO_SHOTS, 'Set PACE_AUDIO_SHOTS=1 to write the screenshots.');
  test.setTimeout(400_000);
  const dir = 'docs/screenshots/audio';
  mkdirSync(dir, { recursive: true });
  const views = [
    { width: 1360, height: 900, scheme: 'light', profile: 'Shots wide audio' },
    { width: 390, height: 844, scheme: 'dark', profile: 'Shots phone audio' },
  ] as const;
  await useFake(page, CAPABLE);
  for (const view of views) {
    await page.setViewportSize({ width: view.width, height: view.height });
    await page.emulateMedia({ colorScheme: view.scheme });
    await page.goto('/');
    await page.evaluate(() => localStorage.removeItem('pace.profile'));
    await page.evaluate(() => sessionStorage.removeItem('fake'));
    const lessonId = await startLesson(page, view.profile);
    const shot = async (name: string, target: Locator) => {
      await target.scrollIntoViewIfNeeded();
      await page.locator('body').click({ position: { x: 2, y: 2 } });
      await target.screenshot({ path: `${dir}/${name}-${view.width}-${view.scheme}.png` });
    };
    // The download manager, with one item asking for confirmation.
    await page.goto('/settings/downloads');
    await expect(page.getByTestId('asset-whisper-base')).toBeVisible();
    await shot('downloads', page.getByTestId('downloads'));
    // The sound settings and the sound check, before and after measuring.
    await page.goto('/settings/sound');
    await expect(page.getByTestId('capabilities')).toBeVisible();
    await shot('sound-settings', page.getByTestId('sound-settings'));
    await setFake(page, { taps_ms: CLICKS, mic: { kind: 'clicks', times_ms: CLICKS } });
    await page.getByTestId('start-tap-test').click();
    await expect(page.getByTestId('tap-offset')).toHaveText('40 ms', { timeout: 15_000 });
    await page.getByTestId('start-mic-test').click();
    // Wait for the test itself to finish: an earlier size's measurement is already on the page.
    await expect(page.getByTestId('sound-check').getByText('Sound takes about')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('count')).toHaveCount(0);
    await shot('sound-check-measured', page.getByTestId('sound-check'));

    // Singing: the form, and a take that could not be measured.
    await advanceTo(page, lessonId, practice('sing_pitch'));
    await expect(current(page).getByTestId('sing-panel')).toBeVisible();
    await shot('sing-pitch', current(page));
    await setFake(page, { mic: { kind: 'noise' } });
    await current(page).getByTestId('audio-start').click();
    await expect(current(page).getByTestId('take-summary')).toBeVisible({ timeout: 15_000 });
    await current(page).getByTestId('audio-submit').click();
    await expect(current(page).getByTestId('attempt-result').last()).toContainText('Not counted');
    await shot('sing-pitch-not-counted', current(page));

    // A rhythm: the form, and the result.
    await advanceTo(page, lessonId, practice('rhythm_tap'));
    await expect(current(page).getByTestId('staff').locator('svg')).toBeVisible();
    await shot('rhythm-tap', current(page));
    await setFake(page, { taps_ms: onsets(['q', 'q', 'e', 'e', 'q'], 90) });
    await current(page).getByTestId('audio-start').click();
    await expect(current(page).getByTestId('take-summary')).toBeVisible({ timeout: 15_000 });
    await current(page).getByTestId('audio-submit').click();
    await expect(current(page).getByTestId('attempt-result')).toContainText('in time');
    await shot('rhythm-tap-result', current(page));

    // A keyboard, then the microphone.
    await advanceTo(page, lessonId, practice('play_along_midi'));
    await expect(current(page).getByTestId('staff').locator('svg')).toBeVisible();
    await shot('play-along-midi', current(page));
    await advanceTo(page, lessonId, practice('play_along_mic'));
    await expect(current(page).getByTestId('staff').locator('svg')).toBeVisible();
    await shot('play-along-mic', current(page));

    // Speaking: the form, and what to listen for.
    await advanceTo(page, lessonId, practice('speak_phrase'));
    await expect(current(page).getByTestId('speak-panel')).toBeVisible();
    await shot('speak-phrase', current(page));
    await setFake(page, { speech: { transcript: 'the quick brown box jumps over the lazy dog', spans: [[0, 900], [2300, 4200]] } });
    await current(page).getByTestId('audio-start').click();
    await expect(current(page).getByTestId('transcript')).toBeVisible({ timeout: 15_000 });
    await current(page).getByTestId('audio-submit').click();
    await expect(current(page).getByTestId('listen-for')).toBeVisible();
    await shot('speak-phrase-listen-for', current(page));

    // Dictation.
    await advanceTo(page, lessonId, practice('dictation'));
    await expect(current(page).getByTestId('dictation-panel')).toBeVisible();
    await current(page).getByTestId('dictation-text').fill('the train leaves at seven');
    await shot('dictation', current(page));

    // A check with a keyboard that is not there: the reason and the ways on.
    await setFake(page, { capabilities: { mic: 'denied' } });
    await advanceTo(page, lessonId, check('speak_phrase'));
    await expect(current(page).getByTestId('audio-missing')).toBeVisible();
    await shot('missing-capability', current(page));
    await setFake(page, { capabilities: { mic: 'granted' } });
  }
});
