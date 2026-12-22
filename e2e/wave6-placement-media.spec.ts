import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { PlacementDto } from '../packages/core/src/index';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// Placement questions answered by doing (Phase 5, Part 5e). Two Demo courses are placed in the
// window: one with a strand that is sung, said and clapped, and one with a strand that is a picture
// to mark. Each is answered once in its own form and once through the written question that stands
// in for it.
//
// No microphone or pen is attached here. `window.__paceFakeInput` stands in for the device, as in
// `phase5-audio.spec.ts`. Everything is Demo mode: no test calls Claude Code.
//
// Set PACE_PLACEMENT_MEDIA_SHOTS=1 to save the screenshots in docs/screenshots/placement-media.
const SHOTS = process.env.PACE_PLACEMENT_MEDIA_SHOTS ? 'docs/screenshots/placement-media' : null;

type Fake = Record<string, unknown>;
/** A first-time learner's device: the browser would have to ask for the microphone, and nothing was ever set up. */
const FRESH: Fake = {
  speed: 25,
  delays: { mic_ms: 90, tap_ms: 40 },
  capabilities: { mic: 'prompt', audio_out: true, audio_worklet: true, midi: 'prompt', midi_inputs: [], stt: { web_speech_local: [], web_speech_cloud: true }, tts: { local: {}, remote: {} } },
  voices: [],
  speech: { transcript: '' },
};
/** The same device once sound has been set up. */
const READY = { mic: 'granted', midi: 'ready', midi_inputs: ['Test keyboard'], stt: { web_speech_local: ['en-US'], web_speech_cloud: true }, tts: { local: { 'en-US': 1 }, remote: {} } };
const CALIBRATED = { mic_offset_ms: 90, tap_offset_ms: 40, measured_at: 1 };
const PHRASE = 'Good morning';
const WORDS = 'I already know this because of the reason behind it.';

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

/** A new Demo skill by name, its outline approved with "find my level first". Returns the skill's id. */
async function placing(page: Page, profile: string, what: string): Promise<string> {
  await openAs(page, profile);
  // The suite makes more AI calls in a day than the default allowance (Demo mode counts them too).
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(what);
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-with-placement').click({ timeout: 20_000 });
  await expect(page.getByTestId('placement-checklist')).toBeVisible();
  return new URL(page.url()).pathname.split('/').pop()!;
}

const card = (page: Page): Locator => page.getByTestId('placement');
const question = (page: Page): Locator => card(page).getByTestId('placement-question');
const callsToday = async (page: Page): Promise<number> => (await api<{ usageToday: { calls: number } }>(page, 'GET', '/api/engine')).usageToday.calls;
/** Waits until every question has been written and checked, so that a call counted later can only be an answer's. */
async function questionsWritten(page: Page, skillId: string): Promise<void> {
  await expect
    .poll(async () => (await api<PlacementDto>(page, 'GET', `/api/skills/${skillId}/placement`)).job?.status ?? 'none', { timeout: 60_000 })
    .not.toMatch(/queued|running|paused/);
}
/** The question on screen is number `n`, about this strand at this level. */
async function asks(page: Page, n: number, where: string): Promise<void> {
  await expect(question(page)).toContainText(`Question ${n}`, { timeout: 30_000 });
  await expect(question(page)).toContainText(where);
  // Nothing on the card says how an earlier answer went.
  await expect(card(page).getByText(/Got it|Not yet|Partly there|in the right place|were in time|heard the whole phrase/)).toHaveCount(0);
}
/** Answers the typed question on screen as a learner who knows it. */
async function answerTyped(page: Page): Promise<void> {
  const typed = (await question(page).innerText()).includes('type the word');
  await question(page).getByLabel('Your answer').fill(typed ? 'ready' : WORDS);
  await card(page).getByTestId('placement-submit').click();
}
/** Presses Tab until the control with this name has the focus. The keyboard is the only thing used. */
async function tabTo(page: Page, name: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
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
/** What a machine can check about the placement card on screen, at both widths and in both themes. */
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
/** Screenshots of the placement card, at both widths and in both themes. Only with PACE_PLACEMENT_MEDIA_SHOTS=1. */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    const box = await card(page).boundingBox();
    await page.setViewportSize({ width, height: Math.max(height, Math.ceil(box?.height ?? 0) + 240) });
    await card(page).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await card(page).screenshot({ path: `${SHOTS}/${name}-${width}-${scheme}.png` });
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

/** Everything the server says about a placement, to check that nothing protected travels. */
function listen(page: Page): string[] {
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/placement')) sent.push(await r.text().catch(() => ''));
  });
  return sent;
}

test('placement by sound: setting sound up is offered once, a phrase is said to the microphone, and a rhythm is answered in writing instead', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const sent = listen(page);
  await useFake(page, FRESH);
  const skillId = await placing(page, 'Placer Sound', 'Singing in tune');

  // ---- The checklist, on a device that was never set up for sound: the offer is made here, before any question exists. ----
  const setup = card(page).getByTestId('placement-sound-setup');
  await expect(setup).toContainText('Some questions here can be answered by sound');
  await expect(setup).toContainText('The microphone has not been allowed for this app yet.');
  await expect(setup).toContainText('The sound check has not been run on this device');
  await expect(setup).toContainText('those questions are asked in writing instead, and nothing counts against you');
  await expect(setup.getByTestId('placement-sound-settings')).toHaveAttribute('href', '/settings/sound');
  await accessible(page, 'the checklist with the sound setup offer');
  await expectKeyboardReach(page, setup, 'the sound setup offer');
  await shot(page, 'checklist-sound-setup');

  // ---- Sound is set up (the sound check itself is covered in phase5-audio.spec.ts), and the card is asked to look again. ----
  const key = await page.evaluate(() => localStorage.getItem('pace.device'));
  const stored = await api<{ record: Record<string, unknown> }>(page, 'GET', `/api/devices/${key}`);
  await api(page, 'PUT', `/api/devices/${key}`, { ...stored.record, calibration: CALIBRATED });
  await setFake(page, { capabilities: READY, voices: [{ name: 'Test voice', lang: 'en-US', localService: true }] });
  await setup.getByTestId('placement-sound-again').click();
  await expect(card(page).getByTestId('placement-sound-ready')).toContainText('You can always choose to answer in writing instead');
  await expect(setup).toHaveCount(0);
  await shot(page, 'checklist-sound-ready');

  // "Yes" to everything in the first level starts the questions one level up.
  for (const yes of await card(page).locator('fieldset').first().getByRole('radio', { name: 'Yes' }).all()) await yes.click();
  await card(page).getByTestId('placement-ratings').click();
  await expect(question(page)).toBeVisible({ timeout: 30_000 });
  await questionsWritten(page, skillId);

  // ---- Question 1: an ordinary typed question, as before. ----
  await asks(page, 1, 'Key ideas · Building up');
  await card(page).getByTestId('placement-idk').click();

  // ---- Question 2: the "Methods" strand is about doing it, so it is asked by sound. ----
  await asks(page, 2, 'Methods · Building up');
  const sound = card(page).getByTestId('placement-sound');
  await expect(sound.getByTestId('speak-panel')).toBeVisible();
  await expect(sound.getByTestId('stt-engine')).toContainText('recognized on this computer');
  // One other way on, the written question. "I don't know" and "Stop here" are the card's own, as on every question.
  await expect(sound.getByTestId('use-alternative')).toHaveText('Answer in writing instead');
  await expect(sound.getByTestId('audio-later')).toHaveCount(0);
  await expect(sound.getByTestId('dont-know')).toHaveCount(0);
  await expect(card(page).getByTestId('placement-idk')).toBeVisible();
  await expect(card(page).getByTestId('placement-stop')).toBeVisible();
  // The phrase to be said from memory is not in the window.
  await expect(card(page)).not.toContainText(PHRASE);
  await accessible(page, 'a placement question answered by speaking');
  await expectKeyboardReach(page, question(page), 'a placement question answered by speaking');
  await shot(page, 'sound-question');

  // If the microphone has been blocked since the questions were written, the card says so and offers the written question.
  await setFake(page, { capabilities: { mic: 'denied' } });
  await page.reload();
  const missing = card(page).getByTestId('audio-missing');
  await expect(missing).toContainText('The microphone is blocked for this app.');
  await expect(missing.getByTestId('use-alternative')).toHaveText('Answer in writing instead');
  await expect(missing.getByTestId('audio-later')).toHaveCount(0);
  await accessible(page, 'a placement sound question with the microphone blocked');
  await shot(page, 'sound-no-microphone');
  await setFake(page, { capabilities: { mic: 'granted' } });
  await page.reload();

  // Said to the (stand-in) microphone. Code grades it from the transcript: no AI call, and nothing said about how it went.
  const calls = await callsToday(page);
  const speak = card(page).getByTestId('speak-panel');
  await setFake(page, { speech: { transcript: `${PHRASE}.` } });
  await speak.getByTestId('audio-start').click();
  await expect(speak.getByTestId('transcript')).toContainText(PHRASE, { timeout: 15_000 });
  await speak.getByTestId('audio-submit').click();

  // ---- Question 3 follows at once. ----
  await asks(page, 3, 'Terms · Building up');
  expect(await callsToday(page)).toBe(calls);
  await card(page).getByTestId('placement-idk').click();
  await asks(page, 4, 'Key ideas · Foundations');
  await answerTyped(page);

  // ---- Question 5: the phrase was right, so "Methods" moved up a level, to a rhythm to tap. This time, by keyboard alone, in writing. ----
  await asks(page, 5, 'Methods · Using it');
  await expect(card(page).getByTestId('rhythm-panel')).toBeVisible();
  await card(page).getByTestId('use-alternative').focus();
  await page.keyboard.press('Enter');
  const stoodIn = card(page).getByTestId('placement-stood-in');
  await expect(stoodIn).toContainText('Asked in writing instead');
  await expect(stoodIn).toContainText('You chose to answer this one in writing. The sound question does not count either way.');
  // The same question number and the same cell: nothing was used up.
  await asks(page, 5, 'Methods · Using it');
  await expect(card(page).getByTestId('placement-sound')).toHaveCount(0);
  await accessible(page, 'the written question standing in for a sound question');
  await expectKeyboardReach(page, question(page), 'the written question standing in for a sound question');
  await shot(page, 'sound-stand-in');
  const typed = (await question(page).innerText()).includes('type the word');
  await question(page).getByLabel('Your answer').focus();
  await page.keyboard.type(typed ? 'ready' : WORDS);
  await tabTo(page, 'Submit');
  await page.keyboard.press('Enter');

  await asks(page, 6, 'Terms · Foundations');
  await answerTyped(page);

  // ---- The result is code's. "Methods" was shown at every level asked; the other two strands start at the second level. ----
  const result = card(page).getByTestId('placement-result');
  await expect(result).toContainText('Building up', { timeout: 30_000 });
  await expect(result).toContainText('Your starting point');
  await expect(result).toContainText('You showed everything that was asked. Starts at Using it.');
  await expect(result).toContainText('Demo mode: you start at', { timeout: 20_000 });

  // The six answers: what was said, the sound question left unmeasured, and four typed ones. None is a miss by sensor.
  const done = await api<PlacementDto>(page, 'GET', `/api/skills/${skillId}/placement`);
  expect(done.asked).toBe(6);
  // Nothing protected was in anything the server sent while the questions were being asked.
  for (const secret of ['canonical', 'model_answer_md', '"rubric"', '"outcome"', '"answer"', '"accept"', '"alternative_id"', 'tolerance_ms', PHRASE]) {
    expect(sent.some((body) => body.includes(secret)), secret).toBe(false);
  }
  expect(errors).toEqual([]);
});

test('placement by marking a picture: marked from the keyboard, and then answered in writing instead', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const sent = listen(page);
  const skillId = await placing(page, 'Placer Pictures', 'Reading graphs and diagrams');

  // A course with nothing to sing or say: the checklist makes no offer about sound.
  await expect(card(page).getByTestId('placement-sound-setup')).toHaveCount(0);
  await expect(card(page).getByTestId('placement-sound-ready')).toHaveCount(0);
  await card(page).getByTestId('placement-ratings').click();
  await expect(question(page)).toBeVisible({ timeout: 30_000 });
  await questionsWritten(page, skillId);

  // ---- Question 1: "Key ideas" is the strand about finding a place on a picture. ----
  await asks(page, 1, 'Key ideas · Foundations');
  const picture = card(page).getByTestId('placement-picture');
  const surface = picture.getByTestId('draw-surface');
  await expect(surface).toHaveAttribute('aria-label', /^Picture to mark\. A U-shaped curve .* 0 marks so far\.$/);
  await expect(picture).toContainText('There is one place to mark.');
  // Where the mark goes is not in the window, and the only other way on is the written question.
  await expect(picture.getByTestId('mark-targets')).toHaveCount(0);
  await expect(picture.getByTestId('media-instead')).toHaveCount(0);
  await expect(picture.getByTestId('dont-know')).toHaveCount(0);
  await expect(picture.getByTestId('media-stand-in')).toHaveText('Answer in writing instead');
  await expect(picture.getByTestId('submit-verify')).toBeDisabled();
  await accessible(page, 'a placement question answered by marking a picture');
  await expectKeyboardReach(page, question(page), 'a placement question answered by marking a picture');
  await shot(page, 'picture-question');

  // Marked without a pointer: the cross starts in the middle, goes down to the bottom of the curve, and Enter places the mark.
  const calls = await callsToday(page);
  await surface.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Enter');
  await expect(surface).toHaveAttribute('aria-label', /1 mark so far\.$/);
  await shot(page, 'picture-marked');
  await tabTo(page, 'Submit my marks');
  await page.keyboard.press('Enter');

  // ---- The next question follows at once: code decided the mark, with no AI call, and the card does not say how it went. ----
  await asks(page, 2, 'Methods · Foundations');
  expect(await callsToday(page)).toBe(calls);
  await answerTyped(page);
  await asks(page, 3, 'Terms · Foundations');
  await answerTyped(page);

  // ---- Question 4: the mark was right, so "Key ideas" moved up. This time the picture is answered in writing instead. ----
  await asks(page, 4, 'Key ideas · Building up');
  await expect(card(page).getByTestId('placement-picture')).toBeVisible();
  await card(page).getByTestId('media-stand-in').focus();
  await page.keyboard.press('Enter');
  const stoodIn = card(page).getByTestId('placement-stood-in');
  await expect(stoodIn).toContainText('Asked in writing instead');
  await expect(stoodIn).toContainText('it was not measured. It does not count against you.');
  await asks(page, 4, 'Key ideas · Building up');
  await expect(card(page).getByTestId('placement-picture')).toHaveCount(0);
  await accessible(page, 'the written question standing in for a picture');
  await shot(page, 'picture-stand-in');
  await answerTyped(page);

  // The rest is "I don't know", which is always there.
  for (let i = 0; i < 12 && (await question(page).isVisible()); i++) {
    const number = /Question \d+/.exec(await question(page).innerText())?.[0] ?? '';
    await card(page).getByTestId('placement-idk').click();
    await expect(question(page).getByText(number, { exact: true })).toHaveCount(0, { timeout: 15_000 });
  }
  const result = card(page).getByTestId('placement-result');
  await expect(result).toContainText('Your starting point', { timeout: 30_000 });
  await expect(result).toContainText('Demo mode: you start at', { timeout: 20_000 });

  // No picture was ever sent to be judged, and where the marks go never reached the browser.
  const done = await api<{ recent?: unknown }>(page, 'GET', `/api/skills/${skillId}/placement`);
  expect(JSON.stringify(done)).not.toContain('"targets"');
  for (const secret of ['canonical', 'model_answer_md', '"rubric"', '"outcome"', '"answer"', '"targets"', '"cx"']) {
    expect(sent.some((body) => body.includes(secret)), secret).toBe(false);
  }
  expect(errors).toEqual([]);
});
