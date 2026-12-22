import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { LessonAction, LessonExercise, LessonOutput, LessonPlayDto, LessonResponse, ReviewPlayDto, StepView, TodayDto } from '../packages/core/src/index';
import { fakeAudioResponse } from '../packages/core/src/audio/fake';
import { botAction, mediaBotAnswer } from '../packages/core/src/testing';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// Reviews that ask a sound question or a picture question again, in the form the lesson checked it in
// (Phase 5, Part 5c). Two Demo courses: one whose lesson is checked by singing, clapping, playing and
// speaking, one whose lesson is checked by a drawing and an upload. Each lesson is taken, the clock is
// moved on, and its reviews are answered in the window: once with the sensor (a stand-in microphone,
// the pointer on the canvas, a picture file) and once through what is offered instead (the typed
// stand-in for a sound question, the answer in words or a skip for a picture).
//
// No microphone, pen or phone is attached here. `window.__paceFakeInput` stands in for the device, as
// in `phase5-audio.spec.ts`. Everything is Demo mode: no test calls Claude Code.
//
// Set PACE_REVIEW_MEDIA_SHOTS=1 to save the screenshots in docs/screenshots/review-media.
const SHOTS = process.env.PACE_REVIEW_MEDIA_SHOTS ? 'docs/screenshots/review-media' : null;
// The image library is the server's own dependency; a test file outside it has to ask for it by that path.
const sharp = createRequire(resolve('apps/server/package.json'))('sharp') as typeof import('sharp');

type Fake = Record<string, unknown>;
/** A device that has everything and runs 25 times faster than real time. */
const CAPABLE: Fake = {
  speed: 25,
  delays: { mic_ms: 90, tap_ms: 40 },
  capabilities: { mic: 'granted', audio_out: true, audio_worklet: true, midi: 'ready', midi_inputs: ['Test keyboard'], stt: { web_speech_local: ['en-US'], web_speech_cloud: true }, tts: { local: { 'en-US': 1 }, remote: {} } },
  voices: [{ name: 'Test voice', lang: 'en-US', localService: true }],
  midi: { inputs: ['Test keyboard'], events: [] },
  speech: { transcript: '' },
};
const PHRASE = 'Practice makes progress';
const WORDS = 'the idea holds because of the reason it was given';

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
    for (const [k, v] of Object.entries(c)) w.__paceFakeInput[k] = k === 'capabilities' && v && typeof v === 'object' ? { ...(w.__paceFakeInput[k] as object), ...v } : v;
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
const card = (page: Page): Locator => page.getByTestId('review-item');
const GRADED = { timeout: 30_000 };
type Rows = Record<string, Record<string, unknown>[]>;
const tables = async (page: Page): Promise<Rows> => {
  const profileId = await page.evaluate(() => localStorage.getItem('pace.profile'));
  const doc = await api<{ tables?: Rows; json?: { tables: Rows } }>(page, 'GET', `/api/profiles/${profileId}/export`);
  return doc.tables ?? doc.json?.tables ?? {};
};
/** The lesson as it was published, key and all: read from the profile's own export, so the scripted learner can answer it. */
async function lessonBody(page: Page, lessonId: string): Promise<LessonOutput> {
  const rows = (await tables(page)).content_versions ?? [];
  const row = rows.find((r) => r.owner_id === lessonId && r.status === 'published')!;
  return JSON.parse(String(row.body_json)) as LessonOutput;
}
const setCallCap = async (page: Page, dailyCallCap: number): Promise<void> => {
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap });
};
const callsToday = async (page: Page): Promise<number> => (await api<{ usageToday: { calls: number } }>(page, 'GET', '/api/engine')).usageToday.calls;

/** A Demo skill by name, with its first lesson started. Returns the lesson's id. */
async function startCourse(page: Page, profile: string, skill: string): Promise<string> {
  await openAs(page, profile);
  // The suite makes more AI calls in a day than the default allowance (Demo mode counts them too).
  await setCallCap(page, 5000);
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(skill);
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await page.getByTestId('start-lesson').click();
  await expect(current(page)).toBeVisible();
  return new URL(page.url()).pathname.split('/').pop()!;
}

/**
 * Takes the lesson forward through the app's own routes with the scripted learner, who answers every
 * question right (a sound question with what a device would have measured), until `stop` is true of the
 * step in front of the learner or the lesson ends. Then shows the lesson.
 */
async function playTo(page: Page, lessonId: string, body: LessonOutput, stop: (v: StepView) => boolean = () => false): Promise<void> {
  for (let i = 0; i < 400; i++) {
    const dto = await api<LessonPlayDto>(page, 'GET', `/api/lessons/${lessonId}`);
    const step = dto.view!.steps.at(-1)!;
    if (dto.view!.completed || stop(step)) break;
    const res = await api<{ error?: string }>(page, 'POST', `/api/lessons/${lessonId}/act`, { action: botAction(step, body) as LessonAction });
    if (res.error) throw new Error(`${step.type}: ${res.error}`);
  }
  await page.goto(`/lessons/${lessonId}`);
}
const checkOf = (pick: (v: Extract<StepView, { type: 'verify' }>) => boolean) => (v: StepView) => v.type === 'verify' && v.phase === 'answer' && pick(v);

const sitting = (page: Page): string => new URL(page.url()).pathname.split('/').pop()!;
const review = (page: Page): Promise<ReviewPlayDto> => api<ReviewPlayDto>(page, 'GET', `/api/reviews/${sitting(page)}`);
const reviewAct = async (page: Page, action: unknown): Promise<ReviewPlayDto> => {
  const dto = await api<ReviewPlayDto & { error?: string }>(page, 'POST', `/api/reviews/${sitting(page)}/act`, { action });
  if (dto.error) throw new Error(dto.error);
  return dto;
};
/** Answers the card on screen through the app's own route, as a learner who knows it would, and moves to the next one. */
async function answerByRoute(page: Page, response: LessonResponse): Promise<void> {
  let dto = await reviewAct(page, { type: 'respond', response });
  if (dto.view.current!.phase === 'confidence') dto = await reviewAct(page, { type: 'confidence', value: 70 });
  expect(dto.view.current!.phase).toBe('graded');
  await reviewAct(page, { type: 'continue' });
  await page.reload();
}
/** Presses Tab until the control with this name has the focus. The keyboard is the only thing used. */
async function tabTo(page: Page, name: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return (el?.getAttribute('aria-label') ?? el?.textContent ?? '').trim();
    });
    if (at === name) return;
  }
  throw new Error(`Tab never reached "${name}".`);
}

const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;
/** What a machine can check about the review card on screen, at both widths and in both themes. */
async function accessible(page: Page, what: string) {
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    // Two of the shared rules are for widgets only (a widget's state line and its text alternative).
    const problems = (await staticProblems(card(page))).filter((p) => p !== 'no text description of the state' && p !== 'no text alternative');
    expect(problems, `${what} at ${width} ${scheme}`).toEqual([]);
    await expectNamedControls(card(page), `${what} at ${width} ${scheme}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${what} at ${width}: sideways scroll`).toBe(true);
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
/** Screenshots of the review card on screen, at both widths and in both themes. Only with PACE_REVIEW_MEDIA_SHOTS=1. */
async function shot(page: Page, name: string, target: (page: Page) => Locator = card) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    const box = await target(page).boundingBox();
    await page.setViewportSize({ width, height: Math.max(height, Math.ceil(box?.height ?? 0) + 240) });
    await target(page).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await target(page).screenshot({ path: `${SHOTS}/${name}-${width}-${scheme}.png` });
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

/** A point of a drawing surface (1000 units wide, 600 tall), as a place in the window. */
async function point(surface: Locator, x: number, y: number): Promise<{ x: number; y: number }> {
  await surface.scrollIntoViewIfNeeded();
  const box = (await surface.boundingBox())!;
  return { x: box.x + (box.width * x) / 1000, y: box.y + (box.height * y) / 600 };
}
/** Draws one stroke with the mouse through the given points of the surface. */
async function draw(page: Page, surface: Locator, points: [number, number][]) {
  const first = await point(surface, points[0]![0], points[0]![1]);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const [x, y] of points.slice(1)) {
    const p = await point(surface, x, y);
    await page.mouse.move(p.x, p.y, { steps: 6 });
  }
  await page.mouse.up();
}

test('a sound lesson, then its reviews in the same form: said to the microphone, and through the typed stand-in', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await useFake(page, CAPABLE);
  const lessonId = await startCourse(page, 'Reviewer Sound', 'Singing and speaking aloud');
  const body = await lessonBody(page, lessonId);
  const exercise = (id: string): LessonExercise => body.exercises.find((e) => e.id === id)!;

  // ---- The lesson. Its last check is said aloud in the window; the rest is the scripted learner. ----
  await playTo(page, lessonId, body, checkOf((v) => v.exercise.type === 'speak_phrase'));
  const speak = current(page).getByTestId('speak-panel');
  await expect(speak).toBeVisible();
  await setFake(page, { speech: { transcript: `${PHRASE}.` } });
  await speak.getByTestId('audio-start').click();
  await expect(speak.getByTestId('transcript')).toContainText(PHRASE, { timeout: 15_000 });
  await speak.getByTestId('audio-submit').click();
  await current(page).getByRole('button', { name: 'Certain' }).click();
  await expect(current(page).getByTestId('verify-result')).toContainText('Got it');
  await playTo(page, lessonId, body);
  expect((await api<LessonPlayDto>(page, 'GET', `/api/lessons/${lessonId}`)).view!.completed).toBe(true);

  // ---- Three days on: four ideas, each to be reviewed by its own sound question, counted at their real length. ----
  await api(page, 'POST', '/api/test/clock', { advanceDays: 3.01 });
  await page.goto('/');
  await expect(page.getByTestId('today-reviews')).toContainText('4 reviews are ready');
  const plan = await api<TodayDto>(page, 'GET', '/api/today');
  // A minute and a half each: four typed recalls would be counted as under three minutes.
  expect(plan.reviews).toMatchObject({ count: 4, minutes: 6 });
  await page.getByTestId('start-reviews').click();
  await expect(card(page)).toBeVisible();

  const done = new Set<string>();
  for (let n = 0; n < 4; n++) {
    await expect(card(page)).toBeVisible();
    const dto = await review(page);
    const item = dto.view.current!;
    expect(item).toMatchObject({ input: 'exercise', phase: 'answer' });
    const asked = exercise(item.exercise!.id);
    done.add(asked.type);

    if (asked.type === 'speak_phrase') {
      // ---- With the sensor: the phrase is said from memory to the (stand-in) microphone. ----
      await expect(card(page)).toContainText('From memory');
      const panel = card(page).getByTestId('speak-panel');
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId('stt-engine')).toContainText('recognized on this computer');
      // Nothing of the phrase is in the window or in what was sent.
      await expect(card(page)).not.toContainText(PHRASE);
      expect(JSON.stringify(dto)).not.toContain(PHRASE);
      await accessible(page, 'a spoken review card');
      await expectKeyboardReach(page, card(page), 'a spoken review card');
      await shot(page, 'sound-card');

      await setFake(page, { speech: { transcript: `${PHRASE}.` } });
      await panel.getByTestId('audio-start').click();
      await expect(panel.getByTestId('transcript')).toContainText(PHRASE, { timeout: 15_000 });
      await panel.getByTestId('audio-submit').click();
      // How sure comes first, and nothing says right or wrong yet.
      await expect(page.getByTestId('review-confidence')).toBeVisible();
      await expect(page.getByTestId('review-result')).toHaveCount(0);
      await page.getByRole('button', { name: 'Certain' }).click();
      await expect(page.getByTestId('review-result')).toContainText('Got it');
      await expect(page.getByTestId('review-answer')).toContainText(PHRASE);
      await expect(page.getByTestId('next-due')).toBeVisible();
      await accessible(page, 'a graded spoken review card');
      await shot(page, 'sound-result');
      await page.getByTestId('review-continue').click();
    } else if (asked.type === 'sing_pitch') {
      // ---- A device without the sensor: the microphone is blocked, so the typed stand-in is taken, by keyboard alone. ----
      await setFake(page, { capabilities: { mic: 'denied' } });
      await page.reload();
      const missing = card(page).getByTestId('audio-missing');
      await expect(missing).toContainText('The microphone is blocked for this app.');
      await expect(missing.getByTestId('use-alternative')).toBeVisible();
      await expect(missing.getByTestId('audio-later')).toBeVisible();
      await accessible(page, 'a review card with no microphone');
      await shot(page, 'sound-no-microphone');

      await missing.getByTestId('use-alternative').focus();
      await page.keyboard.press('Enter');
      await expect(card(page)).toContainText('This question stands in for the one that needed sound.');
      const standIn = await review(page);
      expect(standIn.view.current).toMatchObject({ input: 'exercise', alternative: true, exercise: { type: 'free_recall' } });
      await expect(card(page).getByRole('textbox', { name: 'Your answer' })).toBeVisible();
      await expectKeyboardReach(page, card(page), 'the typed stand-in');
      await accessible(page, 'the typed stand-in');
      await shot(page, 'sound-stand-in');
      await card(page).getByRole('textbox', { name: 'Your answer' }).focus();
      await page.keyboard.type(WORDS);
      await tabTo(page, 'Submit my answer');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('review-confidence')).toBeVisible();
      await tabTo(page, 'Pretty sure');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('review-result')).toContainText('Got it', GRADED);
      await expect(page.getByTestId('next-due')).toBeVisible();
      await tabTo(page, n === 3 ? 'Finish' : 'Next');
      await page.keyboard.press('Enter');
      await setFake(page, { capabilities: { mic: 'granted' } });
    } else {
      // The other two (a clapped rhythm, a tune on the keyboard) are answered with what a device would have measured.
      await answerByRoute(page, fakeAudioResponse(asked as never));
    }
  }
  expect([...done].sort()).toEqual(['play_along_midi', 'rhythm_tap', 'sing_pitch', 'speak_phrase']);
  await expect(page.getByTestId('review-summary')).toContainText('4 ideas looked at');

  // Each review left one receipt: the spoken one graded by code under the sound exercise, the stand-in under the typed one.
  const receipts = ((await tables(page)).receipts ?? []).filter((r) => r.kind === 'review');
  expect(receipts).toHaveLength(4);
  const spoken = body.exercises.find((e) => e.type === 'speak_phrase' && e.answer.shown === false)!;
  expect(receipts.find((r) => r.item_id === spoken.id)).toMatchObject({ grade: 'recalled', grader_identity: 'code' });
  const sung = body.exercises.find((e) => e.type === 'sing_pitch' && e.alternative_id && body.segments.some((s) => s.kind === 'verify' && s.exercise_ids.includes(e.id)))!;
  expect(receipts.find((r) => r.item_id === (sung as { alternative_id: string }).alternative_id)).toMatchObject({ grade: 'recalled' });
  expect(receipts.every((r) => r.rating !== null)).toBe(true);
  expect(errors).toEqual([]);
});

test('a picture lesson, then its reviews in the same form: drawn and uploaded, and through the answer in words or a skip', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const lessonId = await startCourse(page, 'Reviewer Pictures', 'Drawing diagrams');
  const body = await lessonBody(page, lessonId);
  const exercise = (id: string): LessonExercise => body.exercises.find((e) => e.id === id)!;
  const modelAnswers = body.exercises.flatMap((e) => (e.type === 'draw_canvas' || e.type === 'upload_critique' ? [e.answer.model_answer_md] : []));

  // ---- The lesson. Its check from memory that asks for a drawing is drawn in the window. ----
  await playTo(page, lessonId, body, checkOf((v) => v.exercise.media?.kind === 'draw' && v.exercise.media.mode === 'sketch'));
  const lessonSurface = current(page).getByTestId('draw-surface');
  await draw(page, lessonSurface, [[200, 450], [800, 450]]);
  await draw(page, lessonSurface, [[200, 450], [200, 150], [800, 450]]);
  await current(page).getByTestId('submit-verify').click();
  await current(page).getByRole('button', { name: 'Certain' }).click();
  await expect(current(page).getByTestId('verify-result')).toContainText('Got it', GRADED);
  await playTo(page, lessonId, body);
  expect((await api<LessonPlayDto>(page, 'GET', `/api/lessons/${lessonId}`)).view!.completed).toBe(true);

  // ---- Three days on. With no AI call left today, a picture review is held back, and Today says so. ----
  await api(page, 'POST', '/api/test/clock', { advanceDays: 3.01 });
  await setCallCap(page, await callsToday(page));
  await page.goto('/');
  await expect(page.getByTestId('held-for-calls')).toContainText('today’s limit is used up');
  await expect(page.getByTestId('start-reviews')).toHaveCount(0);
  await shot(page, 'today-held-for-calls', (p) => p.getByTestId('today-reviews'));
  await setCallCap(page, 5000);
  await page.reload();
  // A drawing and an upload: counted at their real length, not as two typed recalls.
  await expect(page.getByTestId('today-reviews')).toContainText('2 reviews are ready');
  expect((await api<TodayDto>(page, 'GET', '/api/today')).reviews.minutes).toBeGreaterThanOrEqual(8);
  await expect(page.getByTestId('held-for-calls')).toHaveCount(0);
  await page.getByTestId('start-reviews').click();

  // ---- The first sitting: the drawing is drawn with the pointer; the upload is answered in words, by keyboard alone. ----
  for (let n = 0; n < 2; n++) {
    await expect(card(page)).toBeVisible();
    const dto = await review(page);
    const item = dto.view.current!;
    expect(item).toMatchObject({ input: 'exercise', phase: 'answer' });
    // Nothing of any model answer, and no place to mark, is in what was sent.
    for (const answer of modelAnswers) expect(JSON.stringify(dto)).not.toContain(answer);
    const asked = exercise(item.exercise!.id);

    if (asked.type === 'draw_canvas') {
      // The calls run out while the card is on screen: it says so before anything is drawn.
      await setCallCap(page, await callsToday(page));
      await page.reload();
      await expect(card(page).getByTestId('no-image-call')).toContainText('a picture needs one to be judged');
      await shot(page, 'picture-no-call');
      await setCallCap(page, 5000);
      await page.reload();
      await expect(card(page).getByTestId('no-image-call')).toHaveCount(0);

      const surface = card(page).getByTestId('draw-surface');
      await expect(surface).toHaveAttribute('aria-label', /^Drawing area\. 0 strokes so far\.$/);
      await accessible(page, 'a drawing review card');
      await draw(page, surface, [[200, 450], [800, 450]]);
      await draw(page, surface, [[200, 450], [200, 150], [800, 450]]);
      await expect(surface).toHaveAttribute('aria-label', /^Drawing area\. 2 strokes so far\.$/);
      await shot(page, 'picture-card');
      await card(page).getByTestId('submit-verify').click();
      await expect(page.getByTestId('review-confidence')).toBeVisible();
      await expect(page.getByTestId('review-result')).toHaveCount(0);
      await page.getByRole('button', { name: 'Pretty sure' }).click();
      await expect(page.getByTestId('review-result')).toContainText('Got it', GRADED);
      await expect(page.getByTestId('review-answer')).toContainText(asked.answer.model_answer_md.slice(0, 30));
      // The drawing is shown back as it was drawn.
      await expect(page.getByTestId('review-given').locator('svg')).toBeVisible();
      await expect(page.getByTestId('next-due')).toBeVisible();
      await accessible(page, 'a graded drawing review card');
      await shot(page, 'picture-result');
      await page.getByTestId('review-continue').click();
    } else {
      expect(asked.type).toBe('upload_critique');
      await expect(card(page).getByTestId('upload-drop')).toBeVisible();
      await card(page).getByTestId('media-instead').focus();
      await page.keyboard.press('Enter');
      await expect(card(page).getByTestId('media-instead-panel')).toContainText('Answer in words instead');
      await accessible(page, 'an upload review card with the words alternative open');
      await expectKeyboardReach(page, card(page), 'an upload review card');
      await shot(page, 'picture-words');
      await card(page).getByTestId('media-words').focus();
      await page.keyboard.type('Three labeled bars, and the tallest bar stands for the largest count.');
      await tabTo(page, 'Use my answer in words');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('review-confidence')).toBeVisible();
      await tabTo(page, 'Certain');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('review-result')).toContainText('Got it', GRADED);
      await expect(page.getByTestId('review-given')).toContainText('Three labeled bars');
      await tabTo(page, n === 1 ? 'Finish' : 'Next');
      await page.keyboard.press('Enter');
    }
  }
  await expect(page.getByTestId('review-summary')).toContainText('2 ideas looked at');

  // ---- The next sitting, nine days on: the upload is a real picture file; the drawing is skipped. ----
  await api(page, 'POST', '/api/test/clock', { advanceDays: 9.5 });
  await page.goto('/');
  await expect(page.getByTestId('start-reviews')).toBeVisible();
  await page.getByTestId('start-reviews').click();
  for (let n = 0; n < 2; n++) {
    await expect(card(page)).toBeVisible();
    const item = (await review(page)).view.current!;
    expect(item).toMatchObject({ input: 'exercise', phase: 'answer' });
    const asked = exercise(item.exercise!.id);
    if (asked.type === 'upload_critique') {
      const file = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#88aacc' } }).png().toBuffer();
      await card(page).getByTestId('upload-file').setInputFiles({ name: 'chart.png', mimeType: 'image/png', buffer: file });
      await expect(card(page).getByTestId('upload-ready')).toContainText('640 by 480 pixels');
      await expect(card(page).getByTestId('stored-picture')).toBeVisible();
      await accessible(page, 'an upload review card with a picture chosen');
      await shot(page, 'picture-upload');
      await card(page).getByTestId('submit-verify').click();
      await page.getByRole('button', { name: 'Certain' }).click();
      await expect(page.getByTestId('review-result')).toContainText('Got it', GRADED);
      await expect(page.getByTestId('review-given').getByTestId('stored-picture')).toBeVisible();
      await page.getByTestId('review-continue').click();
    } else {
      await card(page).getByTestId('media-instead').click();
      await card(page).getByTestId('media-skip').click();
      // A skip is not measured: no "how sure", nothing counted, and the card is left where it was.
      await expect(page.getByTestId('review-result')).toContainText('Skipped', GRADED);
      await expect(page.getByTestId('review-result')).toContainText('It does not count against you');
      await expect(page.getByTestId('next-due')).toHaveCount(0);
      await expect(page.getByTestId('review-retry')).toHaveCount(0);
      await accessible(page, 'a skipped drawing review card');
      await shot(page, 'picture-skipped');
      await page.getByTestId('review-continue').click();
    }
  }
  await expect(page.getByTestId('review-summary')).toBeVisible();

  const rows = await tables(page);
  const receipts = (rows.receipts ?? []).filter((r) => r.kind === 'review');
  // Two sittings of two cards: three rated answers and the skip, which has no rating.
  expect(receipts).toHaveLength(4);
  expect(receipts.filter((r) => r.rating === null).map((r) => r.grade)).toEqual(['ungradable']);
  const skippedCard = (rows.review_cards ?? []).find((c) => c.reviews_done === 1)!;
  expect(skippedCard.source).toBe('exercise');
  expect((rows.review_cards ?? []).map((c) => c.reviews_done).sort()).toEqual([1, 2]);
  // The scripted learner answers an upload in words; `mediaBotAnswer` is here so that stays true if the sample changes.
  expect(mediaBotAnswer(body.exercises.find((e) => e.type === 'upload_critique') as never)).toMatchObject({ image_id: null });
  expect(errors).toEqual([]);
});
