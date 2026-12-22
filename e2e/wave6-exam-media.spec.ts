import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ExamSittingDto, LessonAction, LessonExercise, LessonOutput, LessonPlayDto, LessonResponse, LevelCheckDto, ReviewPlayDto, SkillDetailDto, TransferOfferDto, TransferPlayDto } from '../packages/core/src/index';
import { fakeAudioResponse } from '../packages/core/src/audio/fake';
import { isAudioExercise } from '../packages/core/src/audio/schema';
import { isMediaExercise } from '../packages/core/src/media/schema';
import { botAction, mediaBotAnswer } from '../packages/core/src/testing';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// A level exam and a transfer question that ask a sound-input or a picture question (Phase 5, Part 5d).
// Two Demo courses, each taken to the point where its level exam is offered:
//
//   - the sound course, whose exam asks one question by singing. It is sat twice: first through the
//     written stand-in (after a pause in the middle of a take, and a take that could not be measured),
//     then, as a new exam, by singing. Its transfer question is then answered in writing, and the
//     next one is put away with "Not now";
//   - the picture course, whose exam asks one question by drawing. It is sat twice: first in words,
//     then, as a new exam, with a drawing that survives a reload and a pause. Its transfer question
//     is answered with a drawing.
//
// No microphone or pen is attached. `window.__paceFakeInput` stands in for the device, as in
// `phase5-audio.spec.ts`; the canvas is drawn on with the mouse. Everything is Demo mode.
//
// Set PACE_EXAM_MEDIA_SHOTS=1 to save the screenshots in docs/screenshots/exam-media.
const SHOTS = process.env.PACE_EXAM_MEDIA_SHOTS ? 'docs/screenshots/exam-media' : null;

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
const FULL = 'The idea holds because of the reason that was given for it.';
const MIDI: Record<string, number> = { D4: 62, E4: 64, F4: 65, G4: 67 };
/** The note the demo exam asks to be sung at each sitting (`demoSoundExamItem`). */
const noteOf = (sittingNo: number): number => MIDI[['D4', 'E4', 'F4', 'G4'][sittingNo % 4]!]!;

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
    for (const [k, v] of Object.entries(c)) w.__paceFakeInput[k] = v;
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

type Rows = Record<string, Record<string, unknown>[]>;
const tables = async (page: Page): Promise<Rows> => {
  const profileId = await page.evaluate(() => localStorage.getItem('pace.profile'));
  const doc = await api<{ tables?: Rows; json?: { tables: Rows } }>(page, 'GET', `/api/profiles/${profileId}/export`);
  return doc.tables ?? doc.json?.tables ?? {};
};
/** Every published lesson of the profile, key and all: read from its own export, so the scripted learner can answer. */
async function lessonBodies(page: Page): Promise<Map<string, LessonOutput>> {
  const rows = ((await tables(page)).content_versions ?? []).filter((r) => r.kind === 'lesson' && r.status === 'published');
  return new Map(rows.map((r) => [String(r.owner_id), JSON.parse(String(r.body_json)) as LessonOutput]));
}

const question = (page: Page): Locator => page.getByTestId('exam-question');
const sittingId = (page: Page): string => new URL(page.url()).pathname.split('/').pop()!;
const sitting = (page: Page): Promise<ExamSittingDto> => api<ExamSittingDto>(page, 'GET', `/api/exams/${sittingId(page)}`);
/** Things that must not reach the browser before an exam is graded: the demo's own keys, rubric lines and explanations. */
const SECRETS = ['A complete answer states the idea', 'States the central idea correctly', 'a full explanation appears here', 'model_answer_md', '"rubric"', 'A closed shape with straight sides'];

/** A new Demo skill for this profile; its first level's lessons are taken over the API and reviewed three days on, so the level is mastered. */
async function masteredCourse(page: Page, profile: string, title: string): Promise<string> {
  await openAs(page, profile);
  // The suite makes more AI calls in a day than the default allowance (Demo mode counts them too).
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(title);
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 30_000 });
  const skillId = new URL(page.url()).pathname.split('/').pop()!;
  const skill = () => api<SkillDetailDto>(page, 'GET', `/api/skills/${skillId}`);
  for (const lesson of (await skill()).lessons.filter((l) => l.levelKey === 'L1')) {
    if (lesson.status !== 'ready') {
      await api(page, 'POST', `/api/skills/${skillId}/lessons/${lesson.id}/generate`, {});
      await expect.poll(async () => (await skill()).lessons.find((l) => l.id === lesson.id)!.status, { timeout: 40_000 }).toBe('ready');
    }
    const body = (await lessonBodies(page)).get(lesson.id)!;
    let dto = await api<LessonPlayDto>(page, 'POST', `/api/lessons/${lesson.id}/start`, {});
    for (let i = 0; i < 400 && !dto.view!.completed; i++) {
      const step = dto.view!.steps.at(-1)!;
      const next = await api<LessonPlayDto & { error?: string }>(page, 'POST', `/api/lessons/${lesson.id}/act`, { action: botAction(step, body) as LessonAction });
      if (next.error) throw new Error(`${step.type}: ${next.error}`);
      dto = next;
    }
    expect(dto.view!.completed).toBe(true);
  }
  await api(page, 'POST', '/api/test/clock', { advanceDays: 3.01 });
  expect(await reviewAll(page)).toBeGreaterThan(0);
  await expect.poll(async () => (await api<LevelCheckDto[]>(page, 'GET', `/api/skills/${skillId}/exams`))[0]!.exam.state).toBe('offer');
  return skillId;
}

/**
 * Answers every review that is due, over the API, as a learner who knows it: a sound question with what a
 * device would have measured, a picture question with a drawing or in words, anything else in full.
 */
async function reviewAll(page: Page): Promise<number> {
  const exercises: LessonExercise[] = [...(await lessonBodies(page)).values()].flatMap((b) => b.exercises);
  let answered = 0;
  for (let round = 0; round < 6; round++) {
    let dto = await api<ReviewPlayDto & { error?: string }>(page, 'POST', '/api/reviews/start', { mode: 'standard', minutes: 60 });
    if (dto.error || !dto.view) break;
    for (let i = 0; i < 120 && !dto.view.completed; i++) {
      const item = dto.view.current!;
      let action: Record<string, unknown>;
      if (item.phase === 'answer' && item.exercise) {
        const shown = item.exercise;
        const e = exercises.find((x) => x.type === shown.type && x.prompt_md === shown.prompt_md);
        const response: LessonResponse = e && isAudioExercise(e) ? fakeAudioResponse(e) : e && isMediaExercise(e) ? mediaBotAnswer(e) : ({ type: shown.type, text: FULL } as LessonResponse);
        action = { type: 'respond', response };
        answered++;
      } else if (item.phase === 'answer') {
        // A generated problem ("What is 20% of 40?") is answered with its number; a recall question in words.
        const sum = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(item.prompt_md);
        action = { type: 'answer', text: item.input === 'number' && sum ? String((Number(sum[1]) * Number(sum[2])) / 100) : FULL };
        answered++;
      } else if (item.phase === 'confidence') action = { type: 'confidence', value: 70 };
      else action = { type: 'continue' };
      dto = await api<ReviewPlayDto & { error?: string }>(page, 'POST', `/api/reviews/${dto.id}/act`, { action });
      if (dto.error) throw new Error(dto.error);
    }
  }
  return answered;
}

/** Moves the clock on and reviews until a transfer question is on offer for this profile. */
async function untilTransferOffered(page: Page): Promise<NonNullable<TransferOfferDto['offer']>> {
  for (let round = 0; round < 10; round++) {
    // The first look has the question checked in the background; the second finds it.
    for (let look = 0; look < 12; look++) {
      const { offer } = await api<TransferOfferDto>(page, 'GET', '/api/transfer/offer');
      if (offer) return offer;
      await page.waitForTimeout(400);
    }
    // On to the day the last card comes due again, and review everything: a memory has to have held for more than three weeks, over three reviews.
    const cards = (await tables(page)).review_cards ?? [];
    const days = Math.max(1, ...cards.map((c) => Number((JSON.parse(String(c.fsrs_json)) as { scheduled_days?: number }).scheduled_days ?? 0)));
    await api(page, 'POST', '/api/test/clock', { advanceDays: days + 0.5 });
    await reviewAll(page);
  }
  throw new Error('No transfer question was ever offered.');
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
/** What a machine can check about a part of the page, at both widths and in both themes. */
async function accessible(page: Page, root: Locator, what: string) {
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    // Two of the shared rules are for widgets only (a widget's state line and its text alternative).
    const problems = (await staticProblems(root)).filter((p) => p !== 'no text description of the state' && p !== 'no text alternative');
    expect(problems, `${what} at ${width} ${scheme}`).toEqual([]);
    await expectNamedControls(root, `${what} at ${width} ${scheme}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${what} at ${width}: sideways scroll`).toBe(true);
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
/** Screenshots of a part of the page, at both widths and in both themes. Only with PACE_EXAM_MEDIA_SHOTS=1. */
async function shot(page: Page, name: string, root: Locator) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    const box = await root.boundingBox();
    await page.setViewportSize({ width, height: Math.max(height, Math.ceil(box?.height ?? 0) + 240) });
    await root.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await root.screenshot({ path: `${SHOTS}/${name}-${width}-${scheme}.png` });
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
const seen = async (page: Page, name: string, root: Locator, what: string) => {
  await accessible(page, root, what);
  await shot(page, name, root);
};
/** Opens every "A full answer" of a result, so that what it holds is on the page when the page is checked. */
const openAnswers = (page: Page) => page.getByTestId('exam-result').evaluate((el) => el.querySelectorAll('details').forEach((d) => (d.open = true)));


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

/** Has the level's exam written and starts a sitting from the course page. */
async function startExam(page: Page, skillId: string, button: 'exam-prepare' | 'exam-retake' | null): Promise<Locator> {
  await page.goto(`/skills/${skillId}#exams`);
  // From the course page itself only the "#exams" part changes, which loads nothing: ask for the page again.
  await page.reload();
  const level = page.getByTestId('level-check-L1');
  if (button) await level.getByTestId(button).click({ timeout: 30_000 });
  await expect(level.getByTestId('exam-start')).toBeVisible({ timeout: 40_000 });
  return level;
}
/** Answers every written question that is left with "I don't know", and hands the exam in. */
async function dontKnowTheRest(page: Page) {
  for (let i = 0; i < 12 && (await page.getByTestId('exam-idk').count()); i++) {
    const at = await page.getByTestId('exam-position').textContent();
    await page.getByTestId('exam-idk').click();
    await expect(page.getByTestId('exam-position')).not.toHaveText(at ?? '');
  }
  await page.getByTestId('exam-submit').click();
}
/** Answers every written question that is left in full, and hands the exam in. */
async function answerTheRest(page: Page) {
  for (let i = 0; i < 12 && (await page.getByTestId('exam-answer').count()); i++) {
    const q = question(page);
    const at = await page.getByTestId('exam-position').textContent();
    const text = (await q.textContent()) ?? '';
    if (await q.getByLabel('Final answer').count()) {
      const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(text);
      await q.getByLabel('Your working').fill('Ten percent first, then build up to it.');
      await q.getByLabel('Final answer').fill(m ? String((Number(m[1]) * Number(m[2])) / 100) : '0');
    } else if (text.includes('Type the missing word')) await q.getByLabel('Your answer').fill('Personalized');
    else await q.getByLabel('Your answer').fill(FULL);
    await page.getByTestId('exam-answer').click();
    await expect(page.getByTestId('exam-position')).not.toHaveText(at ?? '');
  }
  await page.getByTestId('exam-submit').click();
}

test('the sound course’s exam asks a question by singing: sat through the written stand-in, then sung; and its transfer question', async ({ page }) => {
  test.setTimeout(600_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await useFake(page, CAPABLE);
  const skillId = await masteredCourse(page, 'Examinee Sound', 'Singing and speaking aloud');
  // The device says what it can do when a page that uses sound is opened; the exam builder is offered a sung question only for a device with a microphone.
  await page.goto('/settings/sound');
  await expect(page.getByRole('heading', { name: /sound/i }).first()).toBeVisible();
  await page.waitForTimeout(1500);

  // ---- Before the start: the card says a question is answered by sound, and that it can be answered in writing instead ----
  const level = await startExam(page, skillId, 'exam-prepare');
  const note = level.getByTestId('exam-performance-note');
  await expect(note).toContainText('1 question answered by sound');
  await expect(note).toContainText('can be answered in writing instead, and that counts the same');
  await seen(page, 'sound-card', level, 'the exam card with a sound question');
  await level.getByTestId('exam-start').click();

  // ---- The first sitting. Question 1 is sung: no hints, no tutor, no "later", and the written question is one press away ----
  const exam = page.locator('main');
  const sing = question(page).getByTestId('sing-panel');
  await expect(question(page)).toContainText('Question 1 of 5');
  await expect(sing).toBeVisible();
  await expect(question(page).getByTestId('use-alternative')).toBeVisible();
  await expect(question(page).getByTestId('audio-later')).toHaveCount(0);
  await expect(page.getByTestId('tutor-open')).toHaveCount(0);
  for (const secret of SECRETS) expect(JSON.stringify(await sitting(page)), secret).not.toContain(secret);
  await seen(page, 'sound-question', exam, 'a sung exam question');
  expect(await expectKeyboardReach(page, question(page), 'the sung question')).toBeGreaterThan(2);

  // A pause in the middle of a take: the recording stops with the question, and nothing of it is kept.
  await setFake(page, { speed: 1, mic: { kind: 'notes', notes: [{ midi: noteOf(1), startMs: 300, ms: 6000 }] } });
  await sing.getByTestId('audio-start').click();
  await expect(sing.getByTestId('audio-stop')).toBeVisible();
  await page.getByTestId('exam-pause').click();
  await expect(page.getByTestId('exam-paused')).toBeVisible();
  await expect(question(page)).toHaveCount(0);
  expect(await sitting(page)).toMatchObject({ question: null, draft: null, clock: { pause: { paused: true } } });
  await page.getByTestId('exam-resume').click();
  await expect(sing.getByTestId('audio-start')).toBeVisible();
  await expect(page.getByTestId('exam-kept-take')).toHaveCount(0);
  expect((await sitting(page)).draft).toBeNull();
  await setFake(page, { speed: 25 });

  // A take that could not be measured: said at once, without a word about right or wrong, and the question stays open.
  await setFake(page, { mic: { kind: 'noise' } });
  await sing.getByTestId('audio-start').click();
  await expect(sing.getByTestId('take-summary')).toBeVisible({ timeout: 15_000 });
  await sing.getByTestId('audio-submit').click();
  const unmeasured = page.getByTestId('exam-not-measured');
  await expect(unmeasured).toContainText('That take could not be measured');
  await expect(unmeasured).toContainText('never as a wrong answer');
  await expect(question(page)).toContainText('Question 1 of 5');
  expect((await sitting(page)).answered).toBe(0);
  await seen(page, 'sound-not-measured', exam, 'a take that could not be measured');

  // A good take, made and not yet submitted, is saved like typed words: it is still there after a reload.
  await setFake(page, { mic: { kind: 'notes', notes: [{ midi: noteOf(1), startMs: 300, ms: 1500 }] } });
  await sing.getByTestId('audio-again').click();
  await expect(sing.getByTestId('take-summary')).toBeVisible({ timeout: 15_000 });
  await expect(unmeasured).toHaveCount(0);
  await expect.poll(async () => (await sitting(page)).notMeasured === null && (await sitting(page)).draft?.response.type, { timeout: 10_000 }).toBe('sing_pitch');
  await page.reload();
  await expect(page.getByTestId('exam-kept-take')).toContainText('Your last take is saved');
  await seen(page, 'sound-kept-take', exam, 'a saved take after a reload');

  // The learner would rather write: "Do the other question instead", by keyboard. The written question counts in its place.
  await tabTo(page, 'Do the other question instead');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('exam-stand-in')).toContainText('takes the place of the sound question');
  await expect(question(page)).toContainText('in writing');
  await expect(sing).toHaveCount(0);
  await expect(page.getByTestId('exam-kept-take')).toHaveCount(0);
  await seen(page, 'sound-stand-in', exam, 'the written stand-in');
  await question(page).getByLabel('Your answer').focus();
  await page.keyboard.type(FULL);
  await tabTo(page, 'Save and go on');
  await page.keyboard.press('Enter');
  await expect(question(page)).toContainText('Question 2 of 5');
  // The rest is not known this time, so the sitting is not passed and a new exam can be written.
  await dontKnowTheRest(page);
  await expect(page.getByTestId('exam-failed')).toBeVisible({ timeout: 60_000 });
  const first = page.getByTestId('exam-item-1');
  await expect(first).toContainText('Answered in writing instead of by sound');
  await expect(first).toContainText('Got it');
  await expect(page.getByTestId('exam-given-1')).toContainText(FULL);
  await openAnswers(page);
  await seen(page, 'sound-result-stand-in', page.getByTestId('exam-result'), 'the result of a sitting answered in writing');

  // ---- A new exam, and this time the note is sung ----
  await page.getByTestId('exam-retake').first().click();
  const again = await startExam(page, skillId, null);
  await again.getByTestId('exam-start').click();
  await expect(question(page)).toContainText('Question 1 of 5');
  await setFake(page, { mic: { kind: 'notes', notes: [{ midi: noteOf(2) + 12, startMs: 300, ms: 1500, cents: -15 }] } });
  await sing.getByTestId('audio-start').click();
  await expect(sing.getByTestId('take-summary')).toBeVisible({ timeout: 15_000 });
  await sing.getByTestId('audio-submit').click();
  // Measured, so it is the answer: the exam moves on, and nothing says how it went.
  await expect(question(page)).toContainText('Question 2 of 5');
  await expect(page.getByTestId('exam-not-measured')).toHaveCount(0);
  for (const secret of SECRETS) expect(JSON.stringify(await sitting(page)), secret).not.toContain(secret);
  await answerTheRest(page);
  await expect(page.getByTestId('exam-passed')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('exam-given-1')).toContainText('What you sang (measured, not kept).');
  await expect(page.getByTestId('exam-item-1')).toContainText('Got it');
  await expect(page.getByTestId('exam-item-1')).not.toContainText('Answered in writing');
  await openAnswers(page);
  await seen(page, 'sound-result-sung', page.getByTestId('exam-result'), 'the result of a sitting that was sung');

  // ---- Much later: the idea's question in a new setting comes as a sung question, with the written one beside it ----
  const offer = await untilTransferOffered(page);
  await page.goto(`/transfer/${offer.skillId}/${offer.nodeKey}`);
  const transfer = page.getByTestId('transfer');
  await expect(transfer.getByTestId('audio-answer')).toBeVisible();
  await expect(transfer.getByTestId('audio-later')).toHaveCount(0);
  const shown = await api<TransferPlayDto>(page, 'GET', `/api/transfer/${offer.skillId}/${offer.nodeKey}`);
  expect(shown).toMatchObject({ phase: 'answer', exercise: { id: 'tf1' }, written: { id: 't1' } });
  await seen(page, 'transfer-sound', page.locator('main'), 'a transfer question asked by sound');
  // Answered in writing instead, by keyboard.
  await tabTo(page, 'Do the other question instead');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('transfer-written')).toBeVisible();
  await page.getByTestId('transfer-text').focus();
  await page.keyboard.type('I would use it when tuning a guitar string against another, because the two sounds stop wobbling when they match.');
  await tabTo(page, 'Submit my answer');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('transfer-confidence')).toBeVisible();
  await page.getByTestId('transfer-confidence').getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByTestId('transfer-result')).toContainText('You used it in a new setting.', { timeout: 30_000 });

  // The next idea's question is put away with "Not now": nothing is recorded, and it is not offered again.
  const next = await untilTransferOffered(page);
  expect(next.nodeKey).not.toBe(offer.nodeKey);
  await page.goto(`/transfer/${next.skillId}/${next.nodeKey}`);
  // This one is a rhythm, and this device never ran its sound check: the page says so, and offers the written question, never a "later".
  const blocked = page.getByTestId('transfer').getByTestId('audio-missing');
  await expect(blocked).toContainText('has not been measured yet');
  await expect(blocked.getByTestId('use-alternative')).toBeVisible();
  await expect(blocked.getByTestId('audio-later')).toHaveCount(0);
  await seen(page, 'transfer-sound-missing', page.locator('main'), 'a sound transfer question on a device that can’t start it');
  await page.getByTestId('transfer-not-now').click();
  await expect(page.getByTestId('transfer-put-away')).toBeVisible();
  expect((await api<TransferPlayDto>(page, 'GET', `/api/transfer/${next.skillId}/${next.nodeKey}`)).phase).not.toBe('answer');
  expect(errors).toEqual([]);
});

test('the picture course’s exam asks a question by drawing: sat in words, then drawn; and its transfer question is drawn', async ({ page }) => {
  test.setTimeout(600_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const skillId = await masteredCourse(page, 'Examinee Pictures', 'Drawing diagrams');

  const level = await startExam(page, skillId, 'exam-prepare');
  await expect(level.getByTestId('exam-performance-note')).toContainText('1 question answered with a drawing or a picture');
  await seen(page, 'picture-card', level, 'the exam card with a picture question');
  await level.getByTestId('exam-start').click();

  // ---- The first sitting: the drawing question, answered in words by keyboard. No skip is on offer in an exam. ----
  const exam = page.locator('main');
  const surface = question(page).getByTestId('draw-surface');
  await expect(question(page)).toContainText('Question 1 of 4');
  await expect(surface).toBeVisible();
  for (const secret of SECRETS) expect(JSON.stringify(await sitting(page)), secret).not.toContain(secret);
  await seen(page, 'picture-question', exam, 'a drawn exam question');
  expect(await expectKeyboardReach(page, question(page), 'the drawn question')).toBeGreaterThan(3);
  await tabTo(page, 'Can’t draw this?');
  await page.keyboard.press('Enter');
  const words = question(page).getByTestId('media-instead-panel');
  await expect(words).toContainText('Answer in words instead');
  await expect(words.getByTestId('media-skip')).toHaveCount(0);
  await words.getByTestId('media-words').focus();
  await page.keyboard.type('A closed shape with straight sides and square corners, with a small mark inside every corner.');
  await seen(page, 'picture-in-words', exam, 'a drawn question answered in words');
  await tabTo(page, 'Use my answer in words');
  await page.keyboard.press('Enter');
  await expect(question(page)).toContainText('Question 2 of 4');
  await dontKnowTheRest(page);
  await expect(page.getByTestId('exam-failed')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('exam-item-1')).toContainText('Answered in words instead of a picture');
  await expect(page.getByTestId('exam-item-1')).toContainText('Got it');

  // ---- A new exam, drawn this time. What is on the canvas is saved as it is drawn: it survives a reload and a pause. ----
  await page.getByTestId('exam-retake').first().click();
  const again = await startExam(page, skillId, null);
  await again.getByTestId('exam-start').click();
  await expect(question(page)).toContainText('Question 1 of 4');
  await draw(page, surface, [[250, 150], [750, 150], [750, 450]]);
  await draw(page, surface, [[750, 450], [250, 450], [250, 150]]);
  await expect.poll(async () => ((await sitting(page)).draft?.response as { strokes?: unknown[] } | undefined)?.strokes?.length, { timeout: 10_000 }).toBe(2);
  await page.reload();
  await expect(question(page).getByTestId('submit-verify')).toBeEnabled();
  await page.getByTestId('exam-pause').click();
  await expect(page.getByTestId('exam-paused')).toBeVisible();
  await expect(question(page)).toHaveCount(0);
  await page.getByTestId('exam-resume').click();
  await expect(question(page).getByTestId('submit-verify')).toBeEnabled();
  await seen(page, 'picture-drawn', exam, 'a drawing kept through a reload and a pause');
  await question(page).getByTestId('submit-verify').click();
  await expect(question(page)).toContainText('Question 2 of 4');
  for (const secret of SECRETS) expect(JSON.stringify(await sitting(page)), secret).not.toContain(secret);
  await answerTheRest(page);
  await expect(page.getByTestId('exam-passed')).toBeVisible({ timeout: 60_000 });
  // The drawing is shown back with the result, and it was judged as a picture.
  await expect(page.getByTestId('exam-given-1').getByTestId('drawing-shown')).toBeVisible();
  await expect(page.getByTestId('exam-item-1')).toContainText('Got it');
  await openAnswers(page);
  await seen(page, 'picture-result', page.getByTestId('exam-result'), 'the result of a sitting that was drawn');

  // ---- Much later: the idea's question in a new setting is answered with a drawing ----
  const offer = await untilTransferOffered(page);
  await page.goto(`/transfer/${offer.skillId}/${offer.nodeKey}`);
  const transfer = page.getByTestId('transfer');
  const canvas = transfer.getByTestId('draw-surface');
  await expect(canvas).toBeVisible();
  await expect(transfer.getByTestId('media-instead')).toBeVisible();
  await seen(page, 'transfer-picture', page.locator('main'), 'a transfer question asked with a drawing');
  await draw(page, canvas, [[200, 200], [800, 200]]);
  await draw(page, canvas, [[500, 100], [500, 500]]);
  await transfer.getByTestId('submit-verify').click();
  await expect(page.getByTestId('transfer-confidence')).toBeVisible();
  await page.getByTestId('transfer-confidence').getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByTestId('transfer-result')).toContainText('You used it in a new setting.', { timeout: 30_000 });
  await expect(page.getByTestId('transfer-given').getByTestId('drawing-shown')).toBeVisible();
  await seen(page, 'transfer-picture-result', page.locator('main'), 'a drawn transfer answer, graded');
  expect(errors).toEqual([]);
});
