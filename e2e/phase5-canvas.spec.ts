import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { LessonAction, LessonPlayDto, StepView } from '../packages/core/src/index';
import { expectNamedControls, staticProblems } from './a11y';

// The drawing canvas and picture uploads in a Demo lesson (spec/10 §10.7 to §10.9), in the real
// app window: drawing with the pointer and with the keyboard alone, marking a picture, uploading a
// good file and each kind of bad one, answering in words or skipping instead, and seeing the
// picture that was sent under "What was sent". Everything is Demo mode: no test calls Claude Code.
//
// Set PACE_CANVAS_SHOTS=1 to save the screenshots in docs/screenshots/canvas.
const SHOTS = process.env.PACE_CANVAS_SHOTS ? 'docs/screenshots/canvas' : null;

// The server's own image library, to make real picture files to upload.
const sharp = createRequire(resolve('apps/server/package.json'))('sharp') as typeof import('sharp');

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

/** Opens the app as a named profile, creating it on first use. On a fresh data folder it turns Demo mode on first. */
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
// A grade that needs a picture can take a while on a busy computer: the first one in a server's life loads the image
// library, and the answer is only shown once the grade is in.
const GRADED = { timeout: 30_000 };
const mediaOf = (v: StepView) => (v.type === 'exercise' || v.type === 'verify' ? v.exercise.media : undefined);
const isDraw = (v: StepView, mode: 'mark' | 'sketch') => mediaOf(v)?.kind === 'draw' && (mediaOf(v) as { mode: string }).mode === mode;
const practice = (kind: 'mark' | 'sketch' | 'upload') => (v: StepView) => v.type === 'exercise' && (kind === 'upload' ? mediaOf(v)?.kind === 'upload' : isDraw(v, kind));
const check = (kind: 'mark' | 'sketch' | 'upload') => (v: StepView) => v.type === 'verify' && v.phase === 'answer' && (kind === 'upload' ? mediaOf(v)?.kind === 'upload' : isDraw(v, kind));

const tap = (x: number, y: number) => ({ device: 'mouse', points: [[x, y, 0, 0.5]] });
const stroke = (y: number, t: number) => ({ device: 'mouse', points: [[150, y, t, 0.5], [500, y + 50, t + 120, 0.5], [850, y, t + 240, 0.5]] });

/** What a learner who knows the sample lesson would do on a step, for getting to the step under test quickly. */
function auto(v: StepView): LessonAction {
  const words = 'the idea holds because of the reason it was given';
  switch (v.type) {
    case 'predict':
      return v.attempts.length === 0 ? { type: 'commit', text: 'a first guess' } : { type: 'continue' };
    case 'self_explain':
    case 'analogy':
      return v.text === null ? { type: 'commit', text: 'because it follows from the idea before it' } : { type: 'continue' };
    case 'exercise': {
      if (v.canContinue && (v.told || v.attempts.some((a) => a.correct || a.skipped))) return { type: 'continue' };
      if (v.exercise.type === 'mcq') return { type: 'answer', response: { type: 'mcq', option_ids: ['a'] } };
      if (v.exercise.type === 'short_answer') return { type: 'answer', response: { type: 'short_answer', text: 'Personalized' } };
      if (isDraw(v, 'mark')) return { type: 'answer', response: { type: 'draw_canvas', strokes: [tap(500, 450)] } as never };
      if (isDraw(v, 'sketch')) return { type: 'answer', response: { type: 'draw_canvas', strokes: [stroke(150, 0), stroke(350, 900)] } as never };
      if (mediaOf(v)?.kind === 'upload') return { type: 'answer', response: { type: 'upload_critique', image_id: null, text: 'three labeled bars, and the plums bar is the tallest' } };
      return { type: 'answer', response: { type: 'free_recall', text: words } };
    }
    case 'verify':
      if (v.phase === 'graded') return { type: 'continue' };
      if (v.phase === 'confidence') return { type: 'confidence', value: 70 };
      if (v.phase === 'grading') return { type: 'regrade' };
      if (isDraw(v, 'mark')) return { type: 'answer', response: { type: 'draw_canvas', strokes: [tap(500, 450)] } as never };
      if (isDraw(v, 'sketch')) return { type: 'answer', response: { type: 'draw_canvas', strokes: [stroke(150, 0), stroke(350, 900)] } as never };
      if (mediaOf(v)?.kind === 'upload') return { type: 'answer', response: { type: 'upload_critique', image_id: null, text: 'three labeled bars, and the tallest bar is the largest count' } };
      return { type: 'answer', response: { type: 'free_recall', text: words } };
    default:
      return { type: 'continue' };
  }
}

/** Takes the lesson forward through the app's own routes until `stop` is true of the step on screen, then shows that step. */
async function skipTo(page: Page, lessonId: string, stop: (v: StepView) => boolean): Promise<StepView> {
  for (let i = 0; i < 200; i++) {
    const dto = await api<LessonPlayDto>(page, 'GET', `/api/lessons/${lessonId}`);
    const step = dto.view!.steps.at(-1)!;
    if (dto.view!.completed) throw new Error('The lesson ended before the step that was wanted.');
    if (stop(step)) {
      await page.goto(`/lessons/${lessonId}`);
      await expect(current(page)).toBeVisible();
      return step;
    }
    const res = await api<LessonPlayDto & { error?: string }>(page, 'POST', `/api/lessons/${lessonId}/act`, { action: auto(step) });
    if (res.error) throw new Error(`${step.type}: ${res.error}`);
  }
  throw new Error('The step that was wanted never came.');
}

/** A Demo skill whose name asks for picture exercises, with its first lesson started. Returns the lesson's id. */
async function startPictureLesson(page: Page, profile: string): Promise<string> {
  await openAs(page, profile);
  // The suite makes more AI calls in a day than the default allowance (Demo mode counts them too).
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Drawing diagrams');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await page.getByTestId('start-lesson').click();
  await expect(current(page)).toBeVisible();
  return new URL(page.url()).pathname.split('/').pop()!;
}

/** The lesson a profile already started, found again in a new window. */
async function resumeLesson(page: Page, profile: string): Promise<string> {
  await openAs(page, profile);
  const skills = await api<{ id: string; title: string }[]>(page, 'GET', '/api/skills');
  const skill = await api<{ lessons: { id: string }[] }>(page, 'GET', `/api/skills/${skills.find((s) => s.title === 'Drawing diagrams')!.id}`);
  return skill.lessons[0]!.id;
}

/** A point of the drawing surface (1000 units wide), as a place in the window. */
async function point(page: Page, x: number, y: number, height = 600): Promise<{ x: number; y: number }> {
  const surface = current(page).getByTestId('draw-surface');
  await surface.scrollIntoViewIfNeeded();
  const box = (await surface.boundingBox())!;
  return { x: box.x + (box.width * x) / 1000, y: box.y + (box.height * y) / height };
}
/** Draws one stroke with the mouse through the given points of the surface. */
async function draw(page: Page, points: [number, number][]) {
  const first = await point(page, points[0]![0], points[0]![1]);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const [x, y] of points.slice(1)) {
    const p = await point(page, x, y);
    await page.mouse.move(p.x, p.y, { steps: 6 });
  }
  await page.mouse.up();
}
const inked = (page: Page) => current(page).getByTestId('draw-surface').locator('path[data-stroke=""]');
const status = (page: Page) => current(page).getByTestId('draw-status');
/** The answer the page sends when a button is pressed. */
async function sending(page: Page, press: () => Promise<void>): Promise<{ type: string; response: { type: string; strokes: { device: string; points: number[][] }[]; image_id?: string | null; text?: string; skipped?: boolean } }> {
  const [request] = await Promise.all([page.waitForRequest((r) => r.url().endsWith('/act') && r.method() === 'POST'), press()]);
  return (request.postDataJSON() as { action: never }).action;
}

/** Screenshots of the step on screen: a wide light window and a phone-width dark one. */
async function shot(page: Page, name: string, target: (page: Page) => Locator = current) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, scheme] of [[1360, 900, 'light'], [390, 844, 'dark']] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(300);
    const box = await target(page).boundingBox();
    await page.setViewportSize({ width, height: Math.max(height, Math.ceil(box?.height ?? 0) + 240) });
    await target(page).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await target(page).screenshot({ path: `${SHOTS}/${name}-${width}-${scheme}.png` });
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

/** What a machine can check about the step on screen, at both sizes and in both themes. */
async function accessible(page: Page, what: string) {
  for (const [width, height, scheme] of [[1360, 900, 'light'], [390, 844, 'dark']] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    // The shared checks: contrast, target size, structure, pictures, nothing spilling sideways. Two of its rules are
    // for widgets only (a widget's state line and its text alternative) and do not apply to a lesson step.
    const problems = (await staticProblems(current(page))).filter((p) => p !== 'no text description of the state' && p !== 'no text alternative');
    expect(problems, `${what} at ${width} ${scheme}`).toEqual([]);
    await expectNamedControls(current(page), `${what} at ${width} ${scheme}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${what} at ${width}: sideways scroll`).toBe(true);
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

const receiptsFor = async (page: Page, itemId: string): Promise<Record<string, unknown>[]> => {
  const profileId = await page.evaluate(() => localStorage.getItem('pace.profile'));
  const doc = await api<{ json: { tables: Record<string, Record<string, unknown>[]> } }>(page, 'GET', `/api/profiles/${profileId}/export`);
  return (doc.json.tables.receipts ?? []).filter((r) => r.item_id === itemId).sort((a, b) => Number(a.created_at) - Number(b.created_at));
};

/** Watches the window: nothing may be fetched from outside the app, and no script may fail. */
function watch(page: Page) {
  const errors: string[] = [];
  const outside: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) && !['data:', 'blob:', 'about:'].includes(url.protocol)) outside.push(r.url());
  });
  return { errors, outside };
}

test('marking a picture and drawing with the pointer: wrong then right, undo, redo, eraser and clear, and the picture that was sent', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const seen = watch(page);
  // Everything the server sends about the lesson, to check the place to mark never arrives before the answer.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/lessons/')) sent.push(await r.text().catch(() => ''));
  });

  const lessonId = await startPictureLesson(page, 'Artist');
  await skipTo(page, lessonId, practice('mark'));

  // ---- A picture to mark. The picture is there, described in words; where the answer is, is not. ----
  const step = current(page);
  await expect(step.getByTestId('draw-canvas')).toBeVisible();
  await expect(step.getByTestId('canvas-background').locator('img')).toHaveAttribute('alt', /U-shaped curve on a pair of axes/);
  await expect(step.getByText('There is one place to mark.')).toBeVisible();
  await expect(step.getByTestId('draw-surface')).toHaveAttribute('role', 'application');
  await expect(step.getByTestId('draw-surface')).toHaveAttribute('aria-label', /^Picture to mark\. A U-shaped curve .* 0 marks so far\.$/);
  await expect(step.getByTestId('mark-targets')).toHaveCount(0);
  await expect(step.getByTestId('check-answer')).toBeDisabled();
  expect(sent.join('\n')).not.toContain('"cx"');
  await accessible(page, 'a picture to mark');
  await shot(page, 'mark-a-picture');

  // A click in the wrong place: one mark, told that it is wrong and nothing about where.
  const wrong = await point(page, 220, 150);
  await page.mouse.click(wrong.x, wrong.y);
  await expect(status(page)).toContainText('1 mark.');
  await expect(inked(page)).toHaveCount(1);
  let action = await sending(page, () => step.getByTestId('check-answer').click());
  expect(action.response.strokes).toHaveLength(1);
  expect(action.response.strokes[0]!.device).toBe('mouse');
  await expect(step.getByTestId('attempt-result').last()).toContainText('That mark is not in the right place.', GRADED);
  await expect(step.getByTestId('mark-targets')).toHaveCount(0);
  expect(sent.join('\n')).not.toContain('"cx"');

  // The wrong mark is still on the picture to be put right: undo it, then mark the turning point.
  await expect(inked(page)).toHaveCount(1);
  await step.getByTestId('draw-clear').click();
  await expect(status(page)).toContainText('0 marks.');
  const right = await point(page, 505, 445);
  await page.mouse.click(right.x, right.y);
  await expect(status(page)).toContainText('1 mark.');
  await step.getByTestId('check-answer').click();
  await expect(step.getByTestId('attempt-result').last()).toContainText('Right', GRADED);
  await expect(step.getByTestId('attempt-result').last()).toContainText('Your mark is in the right place.', GRADED);
  // Now the answer is shown: the place outlined on the learner's own drawing, and said in words.
  await expect(step.getByTestId('drawing-shown').getByTestId('mark-targets')).toBeVisible();
  await expect(step.getByTestId('drawing-shown')).toContainText('Outlined in green: the lowest point of the curve.');
  await expect(step.getByText('the bottom of the U')).toBeVisible();
  await shot(page, 'mark-answered');
  await page.getByTestId('continue').click();

  // ---- A drawing. Each stroke is kept with where, when and how hard for every point. ----
  await expect(current(page).getByText('Draw a triangle with one right angle')).toBeVisible();
  await expect(current(page).getByTestId('draw-surface')).toHaveAttribute('aria-label', /^Drawing area\. 0 strokes so far\.$/);
  await draw(page, [[200, 450], [700, 450]]);
  await expect(status(page)).toContainText('1 stroke.');
  await draw(page, [[700, 450], [700, 150]]);
  await draw(page, [[700, 150], [200, 450]]);
  await expect(status(page)).toContainText('3 strokes.');
  await expect(inked(page)).toHaveCount(3);

  // Undo and redo, one stroke at a time.
  await current(page).getByTestId('draw-undo').click();
  await expect(status(page)).toContainText('2 strokes.');
  await current(page).getByTestId('draw-redo').click();
  await expect(status(page)).toContainText('3 strokes.');
  await expect(current(page).getByTestId('draw-redo')).toBeDisabled();

  // The eraser takes away the stroke it touches, anywhere along its line.
  await current(page).getByTestId('tool-eraser').click();
  await expect(current(page).getByTestId('tool-eraser')).toHaveAttribute('aria-pressed', 'true');
  const onBase = await point(page, 450, 450);
  await page.mouse.click(onBase.x, onBase.y);
  await expect(status(page)).toContainText('2 strokes.');
  // Nothing under the eraser: nothing happens.
  const empty = await point(page, 100, 100);
  await page.mouse.click(empty.x, empty.y);
  await expect(status(page)).toContainText('2 strokes.');
  await current(page).getByTestId('draw-undo').click();
  await expect(status(page)).toContainText('3 strokes.');

  // Clear, and a clear can be undone.
  await current(page).getByTestId('draw-clear').click();
  await expect(status(page)).toContainText('0 strokes.');
  await expect(current(page).getByTestId('check-answer')).toBeDisabled();
  await current(page).getByTestId('draw-undo').click();
  await expect(status(page)).toContainText('3 strokes.');

  // The right-angle mark, with the pen again.
  await current(page).getByTestId('tool-pen').click();
  await draw(page, [[660, 450], [660, 410], [700, 410]]);
  await expect(status(page)).toContainText('4 strokes.');
  await accessible(page, 'a drawing');
  await shot(page, 'drawing');

  action = await sending(page, () => current(page).getByTestId('check-answer').click());
  expect(action.response.type).toBe('draw_canvas');
  expect(action.response.strokes).toHaveLength(4);
  for (const s of action.response.strokes) {
    expect(s.device).toBe('mouse');
    expect(s.points.length).toBeGreaterThan(3);
    for (const p of s.points) {
      // x, y, time and pressure, inside the surface; a mouse has no pressure of its own.
      expect(p).toHaveLength(4);
      expect(p[0]).toBeGreaterThanOrEqual(0);
      expect(p[0]).toBeLessThanOrEqual(1000);
      expect(p[1]).toBeLessThanOrEqual(600);
      expect(p[3]).toBe(0.5);
    }
    const times = s.points.map((p) => p[2]!);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  }
  // Time runs on through the whole drawing: each stroke begins after the one before it.
  const starts = action.response.strokes.map((s) => s.points[0]![2]!);
  expect([...starts].sort((a, b) => a - b)).toEqual(starts);
  expect(starts[0]).toBe(0);
  // The first stroke went from the left of the base to the right, along the same height.
  const base = action.response.strokes[0]!.points;
  expect(Math.abs(base[0]![0]! - 200)).toBeLessThan(6);
  expect(Math.abs(base.at(-1)![0]! - 700)).toBeLessThan(6);
  expect(Math.abs(base.at(-1)![1]! - 450)).toBeLessThan(6);

  await expect(current(page).getByTestId('attempt-result').last()).toContainText('The sample grader does not look at the picture', GRADED);
  await expect(current(page).getByTestId('drawing-shown')).toBeVisible();

  // ---- What was sent: the picture made from those strokes, listed with its call. ----
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'What was sent', exact: true }).click();
  const calls = page.getByTestId('calls-list');
  await calls.getByRole('button', { name: /answer\.grade_image/ }).first().click();
  const detail = page.getByTestId('call-detail');
  await expect(detail.getByTestId('call-images')).toContainText('Picture sent');
  const picture = detail.getByTestId('stored-picture');
  await expect(picture).toBeVisible();
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([1000, 600]);
  await expect(detail.getByTestId('call-images')).toContainText('PNG, 1000 by 600 pixels');
  // The data that was sent names the picture by its id; the picture itself is not written into the text.
  await expect(detail).toContainText('"made_with": "canvas"');
  await shot(page, 'what-was-sent', (p) => p.getByTestId('call-detail'));

  expect(seen.errors).toEqual([]);
  expect(seen.outside).toEqual([]);
});

test('the keyboard alone, on a phone-sized dark window: mark a picture, draw, and be checked from memory', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const seen = watch(page);
  const lessonId = await resumeLesson(page, 'Artist');
  const asked = await skipTo(page, lessonId, check('mark'));
  const markItem = asked.type === 'verify' ? asked.exercise.id : '';

  // ---- Mark the picture without a pointer: tab to it, move the cross, press Enter. ----
  const surface = () => current(page).getByTestId('draw-surface');
  await current(page).getByTestId('draw-clear').focus();
  await page.keyboard.press('Tab');
  // Clear is disabled while nothing is drawn, so focus moves on from the last enabled tool to the picture itself.
  await surface().focus();
  await expect(surface()).toBeFocused();
  await expect(current(page).getByTestId('key-cursor')).toBeVisible();
  // The cross starts in the middle (500, 300). Three big steps down is the turning point.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowDown');
  await expect(status(page)).toContainText('500 across, 450 down.');
  // A step too far and back again, in small steps.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('1 mark.');
  await expect(status(page)).toContainText('Mark placed at 500 across, 450 down.');
  // Backspace takes it back; Enter puts it down again.
  await page.keyboard.press('Backspace');
  await expect(status(page)).toContainText('0 marks.');
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('1 mark.');
  await accessible(page, 'marking with the keyboard');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'keyboard-mark');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });

  // Tab leaves the picture (it is not a trap) and reaches the button that hands the answer in.
  await surface().focus();
  await page.keyboard.press('Tab');
  await expect(current(page).getByTestId('submit-verify')).toBeFocused();
  let action = await sending(page, () => page.keyboard.press('Enter'));
  expect(action.response.strokes).toEqual([{ device: 'keyboard', points: [[500, 450, expect.any(Number), 0.5]] }]);
  // How sure, before anything is said about the answer.
  await expect(current(page).getByTestId('confidence-row')).toBeVisible();
  await expect(current(page).getByTestId('verify-result')).toHaveCount(0);
  await current(page).getByRole('button', { name: 'Pretty sure' }).focus();
  await page.keyboard.press('Enter');
  await expect(current(page).getByTestId('verify-result')).toContainText('Got it', GRADED);
  await expect(current(page).getByTestId('verify-result')).toContainText('Your mark is in the right place.');
  await expect(current(page).getByTestId('drawing-shown').getByTestId('mark-targets')).toBeVisible();
  const [markReceipt] = await receiptsFor(page, markItem);
  expect(markReceipt).toMatchObject({ kind: 'encode', grade: 'recalled', grader_identity: 'code', confidence: 70, rating: 'easy' });
  await page.getByTestId('continue').click();

  // ---- Draw with the keyboard: Space puts the pen down, the arrows draw, Space lifts it. ----
  await expect(current(page).getByText('From memory: draw a triangle with one right angle')).toBeVisible();
  const sketchItem = (await api<LessonPlayDto>(page, 'GET', `/api/lessons/${lessonId}`)).view!.steps.at(-1)!;
  await surface().focus();
  await page.keyboard.press('Space');
  await expect(status(page)).toContainText('Pen down at 500 across, 300 down.');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect(status(page)).toContainText('Drawing. 700 across, 300 down.');
  await page.keyboard.press('Space');
  await expect(status(page)).toContainText('1 stroke.');
  await expect(status(page)).toContainText('Pen lifted. The stroke is added.');
  // A second stroke, straight up from where the first ended.
  await page.keyboard.press('Space');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Space');
  await expect(status(page)).toContainText('2 strokes.');
  // A stroke begun by mistake is dropped with Backspace before it is finished; a finished one is undone the same way.
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  await expect(status(page)).toContainText('2 strokes.');
  await expect(status(page)).toContainText('That stroke was dropped.');
  await page.keyboard.press('Backspace');
  await expect(status(page)).toContainText('1 stroke.');
  // The third side, closing the shape.
  await page.keyboard.press('Space');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Space');
  await expect(status(page)).toContainText('2 strokes.');
  await expect(inked(page)).toHaveCount(2);
  // The eraser works from the keyboard too: choose it, and Space erases what is under the cross.
  await current(page).getByTestId('tool-eraser').focus();
  await page.keyboard.press('Enter');
  await expect(current(page).getByTestId('tool-eraser')).toHaveAttribute('aria-pressed', 'true');
  await surface().focus();
  await page.keyboard.press('Space');
  await expect(status(page)).toContainText('1 stroke.');
  await expect(status(page)).toContainText('Erased 1 stroke at');
  // Nothing is left under the cross now, and the app says so instead of drawing.
  await page.keyboard.press('Space');
  await expect(status(page)).toContainText('Nothing to erase at');
  await expect(status(page)).toContainText('1 stroke.');
  // Backspace brings the erased stroke back; then the pen again.
  await page.keyboard.press('Backspace');
  await expect(status(page)).toContainText('2 strokes.');
  await current(page).getByTestId('tool-pen').focus();
  await page.keyboard.press('Enter');
  await shot(page, 'keyboard-drawing');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  // Nothing runs off the side of the phone-sized window.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  await surface().focus();
  await page.keyboard.press('Tab');
  await expect(current(page).getByTestId('submit-verify')).toBeFocused();
  action = await sending(page, () => page.keyboard.press('Enter'));
  expect(action.response.strokes.map((s) => s.device)).toEqual(['keyboard', 'keyboard']);
  // The first stroke: from the middle, 200 to the right, in steps of 50, every point kept with its time.
  expect(action.response.strokes[0]!.points.map((p) => [p[0], p[1]])).toEqual([[500, 300], [550, 300], [600, 300], [650, 300], [700, 300]]);
  await current(page).getByRole('button', { name: 'Certain' }).click();
  await expect(current(page).getByTestId('verify-result')).toContainText('Got it', GRADED);
  const [sketchReceipt] = await receiptsFor(page, sketchItem.type === 'verify' ? sketchItem.exercise.id : '');
  expect(sketchReceipt).toMatchObject({ kind: 'encode', grade: 'recalled', production: '[A drawing: 2 strokes.]' });
  expect(String(sketchReceipt!.grader_identity)).toMatch(/^mock:/);

  expect(seen.errors).toEqual([]);
  expect(seen.outside).toEqual([]);
});

// ---- Files to upload ----

/** One PNG chunk: length, name, data, checksum. */
const chunk = (name: string, data: Buffer): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(name, 4, 'latin1');
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, sum]);
};
/** A valid one-colour PNG of any size, a few kilobytes long whatever its size: at 20,000 by 20,000, a decompression bomb. */
function plainPng(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([1, 0, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc((1 + Math.ceil(width / 8)) * height), { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
/** A picture of a hand-drawn-looking bar chart, as a camera would save it: with the camera, the photographer and a place written inside the file. */
const photo = (width: number, height: number): Promise<Buffer> =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 640 480"><rect width="640" height="480" fill="#f6f1e4"/><line x1="70" y1="400" x2="590" y2="400" stroke="#2b2b2b" stroke-width="5"/><rect x="120" y="200" width="90" height="200" fill="#c0392b"/><rect x="275" y="300" width="90" height="100" fill="#7f9a3a"/><rect x="430" y="100" width="90" height="300" fill="#6c3483"/><text x="165" y="440" font-size="26" text-anchor="middle" fill="#2b2b2b">apples</text><text x="320" y="440" font-size="26" text-anchor="middle" fill="#2b2b2b">pears</text><text x="475" y="440" font-size="26" text-anchor="middle" fill="#2b2b2b">plums</text></svg>`,
    ),
  )
    .withExif({ IFD0: { Artist: 'Secret Person', Make: 'TellTaleCam' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 2640/100' } })
    .jpeg()
    .toBuffer();

test('uploading a picture: each kind of bad file is refused with what to do, a good one is kept without its hidden details; then words, a skip, and a picture too small to grade', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const seen = watch(page);
  const lessonId = await resumeLesson(page, 'Artist');
  await skipTo(page, lessonId, practice('upload'));
  const step = current(page);
  const file = () => current(page).getByTestId('upload-file');
  const problem = () => current(page).getByTestId('upload-problem');
  const uploads: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/media/uploads')) uploads.push(r.method());
  });

  await expect(step.getByTestId('upload-drop')).toContainText('A photo or screenshot of your bar chart');
  await expect(step.getByTestId('upload-drop')).toContainText('One PNG, JPEG or WebP picture, 15 MB at most.');
  await expect(step.getByText('To check it, the app sends the picture to the AI engine chosen in Settings.')).toBeVisible();
  await expect(step.getByTestId('check-answer')).toBeDisabled();
  await accessible(page, 'the upload box');
  await shot(page, 'upload-empty');

  // ---- Each kind of bad file. The name and the type the browser gives are a lie in every case. ----
  const refused = async (name: string, mimeType: string, buffer: Buffer, error: string, fix: RegExp) => {
    await file().setInputFiles({ name, mimeType, buffer });
    await expect(problem(), name).toContainText(error);
    await expect(problem(), name).toContainText(fix);
    await expect(current(page).getByTestId('upload-ready')).toHaveCount(0);
    await expect(current(page).getByTestId('check-answer')).toBeDisabled();
  };
  // Not a picture at all, called one.
  await refused('holiday.png', 'image/png', Buffer.from('This is a text file that somebody renamed.'), 'That file is not a PNG, JPEG or WebP picture.', /take a screenshot/);
  // A picture of a kind that is not taken.
  await refused('animation.jpg', 'image/jpeg', await sharp({ create: { width: 20, height: 20, channels: 3, background: '#000' } }).gif().toBuffer(), 'That file is not a PNG, JPEG or WebP picture.', /Save or export it as PNG or JPEG/);
  // An SVG, with a script in it, called a PNG.
  await refused('logo.png', 'image/png', Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'SVG files can’t be uploaded.', /Export it as a PNG/);
  // The first bytes of a PNG and then something else.
  await refused('broken.png', 'image/png', Buffer.concat([plainPng(40, 40).subarray(0, 33), Buffer.alloc(600, 9)]), 'That picture could not be opened. The file may be damaged.', /Save it again/);
  // A decompression bomb: a few kilobytes that would unpack to 400 megapixels.
  await refused('huge.png', 'image/png', plainPng(20_000, 20_000), 'That picture has too many pixels to open safely.', /64 megapixels at most/);
  await shot(page, 'upload-refused');
  // Too large: over 15 MB. The window says so without sending it.
  const before = uploads.length;
  const big = Buffer.alloc(15 * 1024 * 1024 + 10);
  plainPng(10, 10).copy(big);
  await refused('poster.png', 'image/png', big, 'That file is too large. The limit is 15 MB.', /Save it smaller/);
  expect(uploads.length).toBe(before);
  // The server refuses the same file by itself if it is sent anyway. It answers before the file has all arrived, so a
  // browser may see either the refusal or a closed connection; what it never sees is the file accepted. (The route
  // tests read the refusal itself: 413, "too_large".)
  const direct = await page.evaluate(async (lesson) => {
    const session = await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json();
    const body = new Uint8Array(15 * 1024 * 1024 + 10);
    body.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    try {
      const res = await fetch(`/api/media/uploads?lesson=${lesson}&item=x`, { method: 'POST', headers: { 'x-pace-token': session.token, 'x-pace-profile': localStorage.getItem('pace.profile') ?? '', 'content-type': 'application/octet-stream' }, body });
      return String(res.status);
    } catch {
      return 'closed';
    }
  }, lessonId);
  expect(['413', 'closed']).toContain(direct);

  // ---- A good file: a photo with the camera's name, the photographer and a place written inside it. ----
  const original = await photo(640, 480);
  expect(original.includes('Secret Person')).toBe(true);
  const [accepted] = await Promise.all([page.waitForResponse((r) => r.url().includes('/api/media/uploads')), file().setInputFiles({ name: 'IMG_0042.JPG', mimeType: 'image/jpeg', buffer: original })]);
  expect(accepted.status()).toBe(201);
  const keptId: string = (await accepted.json()).id;
  const ready = current(page).getByTestId('upload-ready');
  await expect(ready).toContainText('Kept as a JPEG, 640 by 480 pixels');
  await expect(ready).toContainText('where and when a photo was taken, have been removed');
  await expect(problem()).toHaveCount(0);
  const preview = ready.getByTestId('stored-picture');
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([640, 480]);
  // What the app kept and shows is the picture alone: none of what was written inside the file is in it.
  const kept = await page.evaluate(async (id) => {
    const session = await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json();
    const res = await fetch(`/api/media/${id}`, { headers: { 'x-pace-token': session.token, 'x-pace-profile': localStorage.getItem('pace.profile') ?? '' } });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const text = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
    return { length: bytes.length, artist: text.includes('Secret Person'), camera: text.includes('TellTaleCam'), exif: text.includes('Exif'), jpeg: bytes[0] === 0xff && bytes[1] === 0xd8 };
  }, keptId);
  // The preview is shown from memory (a blob), never from an address another page could open.
  expect(await preview.evaluate((img: HTMLImageElement) => img.src.startsWith('blob:'))).toBe(true);
  expect(kept).toMatchObject({ artist: false, camera: false, exif: false, jpeg: true });
  expect(kept.length).not.toBe(original.byteLength);
  await accessible(page, 'a picture ready to hand in');
  await shot(page, 'upload-ready');

  // Change of mind: a different, smaller picture. The sample grader calls a small one partly there.
  await current(page).getByTestId('upload-another').click();
  await expect(current(page).getByTestId('upload-ready')).toHaveCount(0);
  await file().setInputFiles({ name: 'small.webp', mimeType: 'image/webp', buffer: await sharp({ create: { width: 150, height: 100, channels: 3, background: '#335577' } }).webp().toBuffer() });
  await expect(current(page).getByTestId('upload-ready')).toContainText('Kept as a WebP, 150 by 100 pixels');
  let action = await sending(page, () => current(page).getByTestId('check-answer').click());
  expect(action.response).toMatchObject({ type: 'upload_critique', image_id: expect.stringMatching(/^[0-9A-Z]{26}$/) });
  await expect(current(page).getByTestId('attempt-result').last()).toContainText('Partly there', GRADED);
  // Another go, with the photo.
  await file().setInputFiles({ name: 'IMG_0042.JPG', mimeType: 'image/jpeg', buffer: original });
  await expect(current(page).getByTestId('upload-ready')).toBeVisible();
  await current(page).getByTestId('check-answer').click();
  await expect(current(page).getByTestId('attempt-result').last()).toContainText('Right', GRADED);
  await expect(current(page).getByTestId('stored-picture')).toBeVisible();

  // ---- From memory. A picture too small to make out is not graded, and that is not a miss. ----
  const asked = await skipTo(page, lessonId, check('upload'));
  const item = asked.type === 'verify' ? asked.exercise.id : '';
  await file().setInputFiles({ name: 'tiny.png', mimeType: 'image/png', buffer: plainPng(20, 12) });
  await expect(current(page).getByTestId('upload-ready')).toContainText('20 by 12 pixels');
  await current(page).getByTestId('submit-verify').click();
  await current(page).getByRole('button', { name: 'Pretty sure' }).click();
  const result = () => current(page).getByTestId('verify-result');
  await expect(result()).toContainText('Couldn’t be graded', GRADED);
  await expect(result()).toContainText('The picture is too small to make out (20 by 12 pixels), so this was not graded. Upload a larger one and try again. It does not count against you.');
  // It can be tried again, so the right answer is not shown yet: an unreadable picture is not a way to see it first.
  await expect(result()).not.toContainText('A full answer');
  await shot(page, 'upload-not-graded');

  // Try again. What is offered instead of a picture: the same question in words, or a skip. (A skip is final and shows
  // the answer; the route tests cover it.) Answer in words: judged by the same rubric, as words.
  await current(page).getByTestId('retry-code').click();
  await current(page).getByTestId('media-instead').click();
  await expect(current(page).getByTestId('media-instead-panel')).toContainText('A skip is recorded as not measured, and it does not count against you.');
  await accessible(page, 'what is offered instead of a picture');
  await expect(current(page).getByTestId('media-instead-panel')).toContainText('describe the bar chart you would draw');
  await current(page).getByTestId('media-words').fill('Three labeled bars standing on one line, and the tallest one is for the largest count.');
  action = await sending(page, () => current(page).getByTestId('media-words-submit').click());
  expect(action.response).toMatchObject({ type: 'upload_critique', image_id: null, text: 'Three labeled bars standing on one line, and the tallest one is for the largest count.' });
  await current(page).getByRole('button', { name: 'Certain' }).click();
  await expect(result()).toContainText('Got it', GRADED);
  await expect(current(page).getByTestId('retry-code')).toHaveCount(0);

  // Two answers, two receipts: one not measured (no rating, so nothing was booked or lowered), then the one that counted.
  const receipts = await receiptsFor(page, item);
  expect(receipts.map((r) => [r.grade, r.rating])).toEqual([['ungradable', null], ['recalled', 'easy']]);
  expect(receipts[0]!.ungradable_reason).toContain('too small to make out');

  expect(seen.errors).toEqual([]);
  expect(seen.outside).toEqual([]);
});
