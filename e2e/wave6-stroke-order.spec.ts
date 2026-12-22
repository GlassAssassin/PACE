import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { LessonAction, LessonPlayDto, StepView } from '../packages/core/src/index';
import { directionWords, placeWords, resample, type Point, type StrokeChar } from '../packages/core/src/handwriting/data';
import { loadStrokeChar } from '../packages/core/src/handwriting/store';
import { expectNamedControls, staticProblems } from './a11y';

// Stroke-order practice in a Demo lesson (spec/10 §10.7), in the real app window: tracing a
// character with the pointer, a stroke made out of turn and one drawn backwards (each named, and
// the right one shown), the stroke order played and listed, a character written with the keyboard
// alone, a check from memory, and the same check answered by choosing each stroke in turn.
// Everything is Demo mode: no test calls Claude Code. What "right" is comes from the installed
// stroke data, which the test reads for itself.
//
// Set PACE_STROKE_SHOTS=1 to save the screenshots in docs/screenshots/stroke-order.
const SHOTS = process.env.PACE_STROKE_SHOTS ? 'docs/screenshots/stroke-order' : null;
const SKILL = 'Chinese handwriting: stroke order';
/** The characters the sample course teaches, by node: the first node the first character. */
const TAUGHT = ['人', '大', '口', '木', '山', '日'];
const taught = (nodeKey: string): StrokeChar => loadStrokeChar('zh', TAUGHT[(Number(nodeKey.replace(/\D/g, '')) - 1) % TAUGHT.length]!)!;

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
const strokeOf = (v: StepView) => (v.type === 'exercise' || v.type === 'verify' ? v.exercise.stroke : undefined);
const practice = (guide: 'outline' | 'none', nodeKey = 'n1') => (v: StepView) => v.type === 'exercise' && v.nodeKey === nodeKey && strokeOf(v)?.guide === guide;
const check = (nodeKey: string) => (v: StepView) => v.type === 'verify' && v.phase === 'answer' && v.nodeKey === nodeKey && !!strokeOf(v);
const along = (c: StrokeChar) => ({ type: 'handwriting_stroke' as const, characters: [{ strokes: c.strokes.map((s, i) => ({ device: 'mouse' as const, points: resample(s.median, 12).map(([x, y], n) => [Math.min(1000, Math.max(0, Math.round(x))), Math.min(1000, Math.max(0, Math.round(y))), i * 900 + n * 20, 0.5]) })) }] });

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
      if (strokeOf(v)) return { type: 'answer', response: along(taught(v.nodeKey)) as never };
      return { type: 'answer', response: { type: 'free_recall', text: words } };
    }
    case 'verify':
      if (v.phase === 'graded') return { type: 'continue' };
      if (v.phase === 'confidence') return { type: 'confidence', value: 70 };
      if (v.phase === 'grading') return { type: 'regrade' };
      if (strokeOf(v)) return { type: 'answer', response: along(taught(v.nodeKey)) as never };
      return { type: 'answer', response: { type: 'free_recall', text: words } };
    default:
      return { type: 'continue' };
  }
}

const stepNow = async (page: Page, lessonId: string): Promise<StepView> => (await api<LessonPlayDto>(page, 'GET', `/api/lessons/${lessonId}`)).view!.steps.at(-1)!;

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

/** A Demo skill whose name asks for stroke-order practice, with its first lesson started. Returns the lesson's id. */
async function startStrokeLesson(page: Page, profile: string): Promise<string> {
  await openAs(page, profile);
  // The suite makes more AI calls in a day than the default allowance (Demo mode counts them too).
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(SKILL);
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
  const skill = await api<{ lessons: { id: string }[] }>(page, 'GET', `/api/skills/${skills.find((s) => s.title === SKILL)!.id}`);
  return skill.lessons[0]!.id;
}

const surface = (page: Page): Locator => current(page).getByTestId('stroke-surface').first();
const status = (page: Page): Locator => current(page).getByTestId('stroke-status').first();
const written = (page: Page): Locator => surface(page).locator('[data-written]');

/** A point of the writing square (1000 units a side), as a place in the window. */
async function place(page: Page, [x, y]: Point): Promise<{ x: number; y: number }> {
  await surface(page).scrollIntoViewIfNeeded();
  const box = (await surface(page).boundingBox())!;
  return { x: box.x + (box.width * x) / 1000, y: box.y + (box.height * y) / 1000 };
}
/** Draws one stroke with the mouse along a line of the square. */
async function draw(page: Page, line: readonly Point[]) {
  const points = resample(line, 10);
  const first = await place(page, points[0]!);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const p of points.slice(1)) {
    const at = await place(page, p);
    await page.mouse.move(at.x, at.y, { steps: 3 });
  }
  await page.mouse.up();
}

/** Tabs until the writing square has the keyboard. */
async function tabToSquare(page: Page) {
  for (let i = 0; i < 80; i++) {
    if (await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid === 'stroke-surface')) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('The writing square was never reached with Tab.');
}
/** Moves the keyboard's pen to a point: big steps with Shift, then ordinary ones, then small ones with Alt. Returns where it ended. */
async function keyTo(page: Page, from: Point, to: Point): Promise<Point> {
  const at: Point = [from[0], from[1]];
  for (const axis of [0, 1] as const) {
    for (const [size, mod] of [[100, 'Shift+'], [25, ''], [5, 'Alt+']] as const) {
      const steps = Math.trunc((to[axis] - at[axis]) / size);
      const key = `${mod}${axis === 0 ? (steps > 0 ? 'ArrowRight' : 'ArrowLeft') : steps > 0 ? 'ArrowDown' : 'ArrowUp'}`;
      for (let i = 0; i < Math.abs(steps); i++) await page.keyboard.press(key);
      at[axis] += steps * size;
    }
  }
  return at;
}

/** The answer the page sends when a button is pressed. */
async function sending(page: Page, press: () => Promise<void>): Promise<{ type: string; response: { type: string; characters: { strokes: { device: string; points: number[][] }[]; picks?: { key: string; way: string }[] }[]; shown?: number; skipped?: boolean } }> {
  const [request] = await Promise.all([page.waitForRequest((r) => r.url().endsWith('/act') && r.method() === 'POST'), press()]);
  return (request.postDataJSON() as { action: never }).action;
}

const VIEWS = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;

/** Screenshots of the step on screen at both widths, in both themes. */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, scheme] of VIEWS) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(300);
    const box = await current(page).boundingBox();
    await page.setViewportSize({ width, height: Math.max(height, Math.ceil(box?.height ?? 0) + 240) });
    await current(page).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await current(page).screenshot({ path: `${SHOTS}/${name}-${width}-${scheme}.png` });
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

/** What a machine can check about the step on screen, at both widths and in both themes. */
async function accessible(page: Page, what: string) {
  for (const [width, height, scheme] of VIEWS) {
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
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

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

test('tracing a character with the pointer: a stroke out of turn and a stroke drawn backwards are each named, and the order is played and listed', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const seen = watch(page);
  const lessonId = await startStrokeLesson(page, 'Calligrapher');
  const view = await skipTo(page, lessonId, practice('outline'));
  const c = taught('n1');
  const n = c.strokes.length;
  // While practicing, the browser is given the strokes: the same ones the installed data holds.
  expect(strokeOf(view)!.characters[0]!.data).toEqual(c);

  const step = current(page);
  await expect(step.getByTestId('stroke-pad')).toBeVisible();
  await expect(surface(page)).toHaveAttribute('role', 'application');
  await expect(surface(page)).toHaveAttribute('aria-roledescription', 'writing square');
  await expect(surface(page)).toHaveAttribute('aria-label', `Writing square. 0 of ${n} strokes written.`);
  await expect(step.getByTestId('stroke-outline').locator('g')).toHaveCount(n);
  await expect(step.getByTestId('check-answer')).toBeDisabled();
  await accessible(page, 'a character to trace');
  await shot(page, 'trace');

  // ---- The stroke order, on request: played on the square, and every stroke listed in words. ----
  await step.getByTestId('stroke-show-order').click();
  await expect(step.getByTestId('stroke-order-playing')).toBeVisible();
  await expect(step.getByTestId('stroke-list').locator('li')).toHaveCount(n);
  await expect(step.getByTestId('stroke-list').locator('li').first()).toHaveText(`${directionWords(c.strokes[0]!.median)}, ${placeWords(c.strokes[0]!.median)}`);
  await expect(status(page)).toContainText('Showing the stroke order.');
  await expect(step.getByTestId('stroke-order-playing')).toHaveCount(0, { timeout: 15_000 });

  // ---- A deliberate mistake: the second stroke first. It is named, the right one is shown, and nothing is filled in. ----
  await draw(page, c.strokes[1]!.median);
  await expect(status(page)).toContainText(`That is stroke 2. Stroke 1 comes first: ${directionWords(c.strokes[0]!.median)}, ${placeWords(c.strokes[0]!.median)}.`);
  await expect(step.getByTestId('stroke-hint')).toBeVisible();
  await expect(written(page)).toHaveCount(0);
  await expect(status(page)).toContainText(`0 of ${n} strokes written.`);
  await accessible(page, 'a stroke that missed');
  await shot(page, 'trace-missed');

  // ---- The first stroke backwards: named as that stroke, drawn the wrong way around. ----
  await draw(page, [...c.strokes[0]!.median].reverse());
  await expect(status(page)).toContainText(`That is stroke 1, drawn the wrong way around. It goes ${directionWords(c.strokes[0]!.median)}.`);
  await expect(written(page)).toHaveCount(0);

  // ---- Then each stroke in turn. A right stroke is filled in at once. ----
  for (let i = 0; i < n; i++) {
    await draw(page, c.strokes[i]!.median);
    await expect(written(page)).toHaveCount(i + 1);
    await expect(status(page)).toContainText(`Stroke ${i + 1} of ${n} is right.`);
  }
  await expect(status(page)).toContainText('The character is finished.');
  await expect(surface(page)).toHaveAttribute('aria-label', `Writing square. ${n} of ${n} strokes written.`);

  // ---- What is sent is everything that was drawn, the two misses included, and how often the order was shown. ----
  const action = await sending(page, () => step.getByTestId('check-answer').click());
  expect(action.response.type).toBe('handwriting_stroke');
  const drawn = action.response.characters[0]!.strokes;
  expect(drawn).toHaveLength(n + 2);
  expect(drawn.every((s) => s.device === 'mouse' && s.points.every((p) => p.length === 4 && p[3] === 0.5))).toBe(true);
  expect(action.response.shown).toBe(1);
  // Nothing in it says what was right: the server works that out from the points.
  expect(Object.keys(action.response).sort()).toEqual(['characters', 'shown', 'type']);

  const result = step.getByTestId('attempt-result').last();
  await expect(result).toContainText(`All ${n} strokes are written. 2 tries missed on the way.`);
  await expect(result.getByTestId('stroke-findings').locator('li')).toHaveCount(2);
  await expect(result.getByTestId('stroke-findings')).toContainText('That is stroke 2. Stroke 1 comes first');
  await expect(result.getByTestId('stroke-findings')).toContainText('drawn the wrong way around');
  // No score, no stars: the result is words.
  await expect(step).not.toContainText(/\bpoints?\b|\bscore\b|streak|%/i);
  await expect(step.getByTestId('stroke-shown')).toBeVisible();
  await expect(step.getByTestId('stroke-shown').getByRole('img')).toHaveAttribute('aria-label', new RegExp(`^${c.char}: ${n} strokes, numbered where each one starts`));
  await accessible(page, 'a character that was traced');
  await shot(page, 'trace-done');

  expect(seen.errors).toEqual([]);
  expect(seen.outside).toEqual([]);
});

test('writing a character with the keyboard alone, at phone width in the dark theme', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const seen = watch(page);
  const lessonId = await resumeLesson(page, 'Calligrapher');
  await skipTo(page, lessonId, practice('none'));
  const c = taught('n1');
  const n = c.strokes.length;
  const step = current(page);
  // An empty square: no outline to trace.
  await expect(step.getByTestId('stroke-outline')).toHaveCount(0);

  await tabToSquare(page);
  await expect(step.getByTestId('key-cursor')).toBeVisible();
  let pen: Point = [500, 500];
  for (let i = 0; i < n; i++) {
    const line = resample(c.strokes[i]!.median, 7);
    pen = await keyTo(page, pen, line[0]!);
    await page.keyboard.press('Space');
    await expect(status(page)).toContainText('Pen down at');
    for (const p of line.slice(1)) pen = await keyTo(page, pen, p);
    await page.keyboard.press('Space');
    await expect(status(page)).toContainText(`Stroke ${i + 1} of ${n} is right.`);
    await expect(written(page)).toHaveCount(i + 1);
  }
  await shot(page, 'keyboard');
  // On to the button, and Enter.
  for (let i = 0; i < 12 && !(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid === 'check-answer')); i++) await page.keyboard.press('Tab');
  const action = await sending(page, () => page.keyboard.press('Enter'));
  expect(action.response.characters[0]!.strokes).toHaveLength(n);
  expect(action.response.characters[0]!.strokes.every((s) => s.device === 'keyboard')).toBe(true);
  await expect(step.getByTestId('attempt-result').last()).toContainText(`All ${n} strokes, in order and the right way around.`);
  await accessible(page, 'a character written with the keyboard');

  expect(seen.errors).toEqual([]);
  expect(seen.outside).toEqual([]);
});

test('a check from memory: nothing of the character is sent before the answer, and a stroke drawn backwards is named afterwards', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const seen = watch(page);
  const lessonId = await resumeLesson(page, 'Calligrapher');
  const view = await skipTo(page, lessonId, check('n1'));
  const c = taught('n1');
  const n = c.strokes.length;

  // ---- Before the answer the browser has no strokes, no candidates and not the character itself. ----
  expect(strokeOf(view)).toEqual({ script: 'zh', scriptName: 'Chinese characters', guide: 'none', count: 1, available: true, check: 'memory', choosing: false, characters: [{ data: null, candidates: null }] });
  const before = JSON.stringify(view);
  expect(before).not.toContain('"median"');
  expect(before).not.toContain('"outline"');
  expect(before).not.toContain(c.char);
  const step = current(page);
  await expect(step.getByText('From memory', { exact: true })).toBeVisible();
  await expect(step.getByTestId('stroke-outline')).toHaveCount(0);
  await expect(step.getByTestId('stroke-show-order')).toHaveCount(0);
  await expect(step.getByTestId('submit-verify')).toBeDisabled();
  await accessible(page, 'a check from memory');
  await shot(page, 'check');

  // ---- Written smaller than the square and a little off center, with the first stroke backwards. Nothing is said while writing. ----
  const small = (line: readonly Point[]): Point[] => line.map(([x, y]): Point => [x * 0.7 + 120, y * 0.7 + 180]);
  await draw(page, small([...c.strokes[0]!.median].reverse()));
  await expect(status(page)).toHaveText(/^1 stroke so far\.\s*$/);
  for (let i = 1; i < n; i++) await draw(page, small(c.strokes[i]!.median));
  await expect(status(page)).toHaveText(new RegExp(`^${n} strokes so far\\.\\s*$`));
  await expect(surface(page).locator('[data-stroke=""]')).toHaveCount(n);
  // One more by mistake, taken back with Undo.
  await draw(page, [[850, 850], [950, 950]]);
  await expect(status(page)).toContainText(`${n + 1} strokes so far.`);
  await step.getByTestId('stroke-undo').click();
  await expect(status(page)).toContainText(`${n} strokes so far.`);

  await step.getByTestId('submit-verify').click();
  // How sure, before any feedback: still nothing of the character on the page or in what was sent.
  await expect(step.getByTestId('confidence-row')).toBeVisible();
  const waiting = JSON.stringify(await stepNow(page, lessonId));
  expect(waiting).not.toContain('"median"');
  expect(waiting).not.toContain('"outline"');
  await step.getByTestId('confidence-row').getByRole('button', { name: 'Pretty sure' }).click();

  // ---- Graded by code: the stroke that went wrong is named, drawn in red on what was written, and the right order is shown. ----
  const result = step.getByTestId('verify-result');
  await expect(result).toContainText('Partly there', { timeout: 20_000 });
  await expect(result).toContainText(`${n - 1} of ${n} strokes ${n - 1 === 1 ? 'is' : 'are'} right: in turn and the right way around.`);
  const given = step.getByTestId('stroke-given');
  await expect(given.getByTestId('stroke-findings')).toHaveText(`Stroke 1 was drawn the wrong way around. It goes ${directionWords(c.strokes[0]!.median)}.`);
  await expect(given.getByRole('img').first()).toHaveAttribute('aria-label', new RegExp(`What you wrote: ${n} strokes, numbered in the order you made them\\. 1 stroke is marked in red`));
  await expect(given.getByTestId('stroke-shown')).toBeVisible();
  await expect(given.getByTestId('stroke-list').locator('li')).toHaveCount(n);
  await expect(step).not.toContainText(/\bpoints?\b|\bscore\b|streak|%/i);
  // The order can be played here too.
  await given.getByTestId('stroke-play').click();
  await expect(given.getByTestId('stroke-order-playing')).toBeVisible();
  await expect(given.getByTestId('stroke-order-playing')).toHaveCount(0, { timeout: 15_000 });
  await accessible(page, 'a check that was graded');
  await shot(page, 'check-graded');

  expect(seen.errors).toEqual([]);
  expect(seen.outside).toEqual([]);
});

test('the same check answered by choosing each stroke in turn, with the keyboard alone; and a skip that is not counted', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const seen = watch(page);
  const lessonId = await resumeLesson(page, 'Calligrapher');
  const c = taught('n2');
  const n = c.strokes.length;

  // ---- First, on the next character's practice: a skip is recorded as not measured, and the order is then shown. ----
  await skipTo(page, lessonId, practice('outline', 'n2'));
  const first = current(page);
  await first.getByTestId('stroke-instead').click();
  await first.getByTestId('stroke-skip').click();
  await expect(first.getByTestId('attempt-result').last()).toContainText('Not counted. How the character is written is shown below.');
  await expect(first.getByTestId('stroke-shown').getByTestId('stroke-list').locator('li')).toHaveCount(n);

  await skipTo(page, lessonId, check('n2'));
  const step = current(page);

  // ---- "Can't draw this?" offers the choices and a skip. Asking for the choices is what brings the strokes' shapes. ----
  await step.getByTestId('stroke-instead').click();
  await expect(step.getByTestId('stroke-instead-panel')).toContainText('It shows you the shape of the character, so it checks the order and the direction only.');
  await accessible(page, 'what is offered in place of drawing');
  await step.getByTestId('stroke-use-choices').click();
  await expect(step.getByTestId('stroke-choose')).toBeVisible();
  const choosing = await stepNow(page, lessonId);
  const candidates = strokeOf(choosing)!.characters[0]!.candidates!;
  expect(candidates).toHaveLength(n);
  // The shapes are here now; the order and the directions are not.
  expect(JSON.stringify(choosing)).not.toContain('"index"');
  expect(JSON.stringify(choosing)).not.toContain('"forward"');
  expect(JSON.stringify(choosing)).not.toContain('"median"');
  await expect(step.getByTestId('stroke-choose').getByRole('img')).toHaveAttribute('aria-label', new RegExp(`^The finished character\\. 0 of ${n} strokes placed\\.`));
  await accessible(page, 'the strokes to choose from');
  await shot(page, 'choose');

  // The test works the right choices out from the stroke data it reads itself: each candidate is the stroke whose middle it sits on.
  const middle = (i: number): Point => resample(c.strokes[i]!.median, 3)[1]!;
  const candidateFor = (i: number) => candidates.find((x) => Math.hypot(x.at[0] - middle(i)[0], x.at[1] - middle(i)[1]) < 1)!;
  const wayFor = (i: number): 'a' | 'b' => (candidateFor(i).ways.a === directionWords(c.strokes[i]!.median) ? 'a' : 'b');
  const other = (way: 'a' | 'b'): 'a' | 'b' => (way === 'a' ? 'b' : 'a');
  const focusAndPress = async (testId: string) => {
    await step.getByTestId(testId).focus();
    await page.keyboard.press('Enter');
  };
  for (let i = 0; i < n; i++) {
    await focusAndPress(`stroke-candidate-${candidateFor(i).key}`);
    await expect(step.getByTestId('stroke-way')).toBeVisible();
    if (i === 0) await shot(page, 'choose-way');
    // The last stroke is said to be drawn the other way: a deliberate mistake, of which nothing is said yet.
    await focusAndPress(`stroke-way-${i === n - 1 ? other(wayFor(i)) : wayFor(i)}`);
    await expect(status(page)).toContainText(`${i + 1} of ${n} strokes placed.`);
    await expect(status(page)).not.toContainText(/right|wrong/i);
  }
  const action = await sending(page, () => focusAndPress('submit-verify'));
  expect(action.response.characters[0]!.strokes).toEqual([]);
  expect(action.response.characters[0]!.picks).toHaveLength(n);
  await step.getByTestId('confidence-row').getByRole('button', { name: 'Skip' }).click();
  const result = step.getByTestId('verify-result');
  await expect(result).toContainText('Partly there', { timeout: 20_000 });
  await expect(step.getByTestId('stroke-given')).toContainText(`You chose the strokes in turn: ${n} choices.`);
  await expect(step.getByTestId('stroke-findings')).toHaveText(`Stroke ${n} was drawn the wrong way around. It goes ${directionWords(c.strokes[n - 1]!.median)}.`);
  await expect(step.getByTestId('stroke-shown')).toBeVisible();
  await accessible(page, 'a check answered by choosing');
  await shot(page, 'choose-graded');

  expect(seen.errors).toEqual([]);
  expect(seen.outside).toEqual([]);
});
