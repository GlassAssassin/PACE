import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {
  ExamSittingDto,
  LessonAction,
  LessonExercise,
  LessonOutput,
  LessonPlayDto,
  LessonResponse,
  LevelCheckDto,
  PlacementDto,
  ReviewPlayDto,
  SkillDetailDto,
  TransferOfferDto,
  TransferPlayDto,
} from '../packages/core/src/index';
import { resample, type Point, type StrokeChar } from '../packages/core/src/handwriting/data';
import { fakeStrokeResponse } from '../packages/core/src/handwriting/fake';
import { isStrokeExercise, strokeCandidates, type StrokeExercise } from '../packages/core/src/handwriting/schema';
import { loadStrokeChar } from '../packages/core/src/handwriting/store';
import { botAction } from '../packages/core/src/testing';
import { expectNamedControls, staticProblems } from './a11y';

// A character written from memory outside a lesson, in the real app window, on the Demo handwriting
// course: a review card (written with the pointer, and by choosing each stroke with the keyboard), a
// level exam's question (a pause in the middle of writing, then chosen stroke by stroke), a transfer
// question (written with the keyboard alone), and a placement question (written with the pointer,
// and answered in writing instead). Everything is Demo mode: no test calls Claude Code. What
// "right" is comes from the installed stroke data, which the test reads for itself.
//
// Set PACE_STROKE_EVERYWHERE_SHOTS=1 to save the screenshots in docs/screenshots/stroke-everywhere.
const SHOTS = process.env.PACE_STROKE_EVERYWHERE_SHOTS ? 'docs/screenshots/stroke-everywhere' : null;
const SKILL = 'Calligraphy: writing characters by hand';
const EXAMINEE = 'Brush Examinee';
const PLACER = 'Brush Placer';
const FULL = 'The idea holds because of the reason behind it.';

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

type Rows = Record<string, Record<string, unknown>[]>;
const tables = async (page: Page): Promise<Rows> => {
  const profileId = await page.evaluate(() => localStorage.getItem('pace.profile'));
  const doc = await api<{ tables?: Rows; json?: { tables: Rows } }>(page, 'GET', `/api/profiles/${profileId}/export`);
  return doc.tables ?? doc.json?.tables ?? {};
};
/** The published content of one kind, key and all, read from the profile's own export: so the test knows which character a question asks for. */
async function bodies<T>(page: Page, kind: string): Promise<[string, T][]> {
  const rows = ((await tables(page)).content_versions ?? []).filter((r) => r.kind === kind && r.status === 'published');
  return rows.map((r) => [String(r.owner_id), JSON.parse(String(r.body_json)) as T]);
}
const lessonBodies = async (page: Page) => new Map(await bodies<LessonOutput>(page, 'lesson'));
const charOf = (e: Pick<StrokeExercise, 'script' | 'characters'>): StrokeChar => loadStrokeChar(e.script, e.characters)!;
/** What must not reach the window before a character's answer is graded: its strokes' outlines, any center line, and the character itself. */
const secretsOf = (e: StrokeExercise): string[] => [...charOf(e).strokes.map((s) => s.outline[0]!.slice(0, 24)), '"median"', e.characters];

/** Everything the server says on some routes, so the test can check that nothing of a character travels early. */
function listen(page: Page, part: string): { sent: string[]; settled: () => Promise<void> } {
  const sent: string[] = [];
  const reading: Promise<void>[] = [];
  page.on('response', (r) => {
    if (!r.url().includes(part)) return;
    reading.push(
      r
        .text()
        .then((text) => void sent.push(text))
        .catch(() => undefined),
    );
  });
  return { sent, settled: async () => void (await Promise.all(reading)) };
}
const leaked = (sent: string[], secrets: string[]): string[] => secrets.filter((s) => sent.some((body) => body.includes(s)));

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
/** Screenshots of a part of the page, at both widths and in both themes. Only with PACE_STROKE_EVERYWHERE_SHOTS=1. */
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

// ---- Writing on the square ----

const surface = (root: Locator): Locator => root.getByTestId('stroke-surface').first();
/** A point of the writing square (1000 units a side), as a place in the window. */
async function place(root: Locator, [x, y]: Point): Promise<{ x: number; y: number }> {
  await surface(root).scrollIntoViewIfNeeded();
  const box = (await surface(root).boundingBox())!;
  return { x: box.x + (box.width * x) / 1000, y: box.y + (box.height * y) / 1000 };
}
/** Draws one stroke with the mouse along a line of the square. */
async function draw(page: Page, root: Locator, line: readonly Point[]) {
  const points = resample(line, 10);
  const first = await place(root, points[0]!);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const p of points.slice(1)) {
    const at = await place(root, p);
    await page.mouse.move(at.x, at.y, { steps: 3 });
  }
  await page.mouse.up();
}
const soFar = (n: number): string => `Writing square. ${n} ${n === 1 ? 'stroke' : 'strokes'} so far.`;
/** Writes a whole character with the mouse, one stroke at a time, as its data has it. */
async function write(page: Page, root: Locator, c: StrokeChar, from = 0) {
  for (let i = from; i < c.strokes.length; i++) {
    await draw(page, root, c.strokes[i]!.median);
    await expect(surface(root)).toHaveAttribute('aria-label', soFar(i + 1));
  }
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
/** Focuses a control and presses Enter: the keyboard's way of pressing it. */
const press = async (page: Page, control: Locator) => {
  await control.focus();
  await page.keyboard.press('Enter');
};
/** Chooses every stroke of a character in turn and the right way around, with the keyboard, from where the list stands. */
async function choose(page: Page, root: Locator, e: StrokeExercise, seed: string, from = 0) {
  const c = charOf(e);
  // The same shuffle the server made, read with its key: which candidate is which stroke, and which of its two ways is right.
  const inOrder = [...strokeCandidates(c, seed, e.id, 0, true)].sort((a, b) => a.index! - b.index!);
  for (let i = from; i < inOrder.length; i++) {
    await press(page, root.getByTestId(`stroke-candidate-${inOrder[i]!.key}`));
    await expect(root.getByTestId('stroke-way')).toBeVisible();
    await press(page, root.getByTestId(`stroke-way-${inOrder[i]!.forward}`));
    await expect(root.getByTestId('stroke-status')).toContainText(`${i + 1} of ${inOrder.length} ${inOrder.length === 1 ? 'stroke' : 'strokes'} placed.`);
    // Nothing is said about whether a choice was right.
    await expect(root.getByTestId('stroke-status')).not.toContainText(/right|wrong/i);
  }
}

// ---- Getting there ----

/** A new Demo handwriting skill for this profile, with the lessons of its first level taken over the API. Three days later its reviews are due. */
async function taughtCourse(page: Page, profile: string): Promise<string> {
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
  return skillId;
}
/** The skill a profile already has, found again in a new window. */
async function resume(page: Page, profile: string): Promise<string> {
  await openAs(page, profile);
  return (await api<{ id: string; title: string }[]>(page, 'GET', '/api/skills')).find((s) => s.title.includes('Calligraphy'))!.id;
}
/** The lesson exercise a review card on screen asks, key and all. */
async function askedBy(page: Page, shown: { type: string; prompt_md: string }): Promise<LessonExercise | undefined> {
  return [...(await lessonBodies(page)).values()].flatMap((b) => b.exercises).find((x) => x.type === shown.type && x.prompt_md === shown.prompt_md);
}
/** One step of a review over the API, as a learner who knows the answer: a character is written as its data has it. */
async function reviewStep(page: Page, dto: ReviewPlayDto): Promise<ReviewPlayDto> {
  const item = dto.view.current!;
  let action: Record<string, unknown>;
  if (item.phase === 'answer' && item.exercise) {
    const e = await askedBy(page, item.exercise);
    action = { type: 'respond', response: e && isStrokeExercise(e) ? fakeStrokeResponse(e) : ({ type: item.exercise.type, text: FULL } as LessonResponse) };
  } else if (item.phase === 'answer') {
    const sum = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(item.prompt_md);
    action = { type: 'answer', text: item.input === 'number' && sum ? String((Number(sum[1]) * Number(sum[2])) / 100) : FULL };
  } else if (item.phase === 'confidence') action = { type: 'confidence', value: 70 };
  else action = { type: 'continue' };
  const next = await api<ReviewPlayDto & { error?: string }>(page, 'POST', `/api/reviews/${dto.id}/act`, { action });
  if (next.error) throw new Error(next.error);
  return next;
}
/** Answers every review that is due, over the API. */
async function reviewAll(page: Page): Promise<void> {
  for (let round = 0; round < 6; round++) {
    let dto = await api<ReviewPlayDto & { error?: string }>(page, 'POST', '/api/reviews/start', { mode: 'deep', minutes: 120 });
    if (dto.error || !dto.view) return;
    for (let i = 0; i < 200 && !dto.view.completed; i++) dto = await reviewStep(page, dto);
  }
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

test('a review card and a level exam ask for a character: written with the pointer, and chosen stroke by stroke with the keyboard', async ({ page }) => {
  test.setTimeout(480_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const window = watch(page);
  const skillId = await taughtCourse(page, EXAMINEE);

  // ---- The reviews: three ideas were checked by writing a character, so three cards ask for one again. ----
  const reviews = listen(page, '/api/reviews/');
  const started = await api<ReviewPlayDto>(page, 'POST', '/api/reviews/start', { mode: 'deep', minutes: 60 });
  const card = page.getByTestId('review-item');
  let written = 0;
  for (let dto = started, i = 0; i < 80 && !dto.view.completed; i++) {
    const item = dto.view.current!;
    const e = item.phase === 'answer' && item.exercise?.stroke ? ((await askedBy(page, item.exercise)) as StrokeExercise) : null;
    if (!e || written >= 2) {
      dto = await reviewStep(page, dto);
      continue;
    }
    written++;
    const c = charOf(e);
    const n = c.strokes.length;
    reviews.sent.length = 0;
    await page.goto(`/review/${dto.id}`);
    await expect(card.getByTestId('stroke-answer')).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText('From memory');
    await expect(surface(card)).toHaveAttribute('aria-label', soFar(0));
    // The card carries nothing of the character: no outline to trace, and no order to play.
    await expect(card.getByTestId('stroke-outline')).toHaveCount(0);
    await expect(card.getByTestId('stroke-show-order')).toHaveCount(0);

    if (written === 1) {
      // ---- First card: written with the pointer. ----
      await seen(page, 'review-question', card, 'a review card that asks for a character');
      await write(page, card, c);
      await card.getByTestId('submit-verify').click();
      await expect(card.getByTestId('review-confidence')).toBeVisible();
      // Up to here the window has been sent nothing of the character.
      await reviews.settled();
      expect(leaked(reviews.sent, secretsOf(e))).toEqual([]);
      await card.getByTestId('review-confidence').getByRole('button').first().click();
      const result = card.getByTestId('review-result');
      await expect(result).toContainText('Every stroke is there, in the right order and the right way around.', { timeout: 20_000 });
      // Now the character is shown as its data has it, with its order to play and each stroke in words.
      await expect(card.getByTestId('stroke-given')).toBeVisible();
      await expect(card.getByTestId('stroke-shown').getByRole('img')).toHaveAttribute('aria-label', new RegExp(`^${c.char}: ${n} ${n === 1 ? 'stroke' : 'strokes'}, numbered where each one starts`));
      await expect(card.getByTestId('stroke-shown').getByTestId('stroke-list').locator('li')).toHaveCount(n);
      await expect(card.getByTestId('next-due')).toBeVisible();
      // No score, no stars: the result is words.
      await expect(card).not.toContainText(/\bpoints?\b|\bscore\b|streak|%/i);
      await seen(page, 'review-graded', card, 'a character graded in a review');
    } else {
      // ---- Second card: "Can't draw this?", then each stroke chosen in turn, with the keyboard alone. ----
      await press(page, card.getByTestId('stroke-instead'));
      await expect(card.getByTestId('stroke-instead-panel')).toContainText('It shows you the shape of the character, so it checks the order and the direction only.');
      await expect(card.getByTestId('stroke-skip')).toHaveText('Skip this one');
      await press(page, card.getByTestId('stroke-use-choices'));
      await expect(card.getByTestId('stroke-choose')).toBeVisible();
      await expect(card.getByTestId('stroke-choose').getByRole('img')).toHaveAttribute('aria-label', new RegExp(`^The finished character\\. 0 of ${n} ${n === 1 ? 'stroke' : 'strokes'} placed\\.`));
      // The shapes are here now; the order, the directions and the center lines are not.
      await reviews.settled();
      expect(leaked(reviews.sent, ['"index"', '"forward"', '"median"'])).toEqual([]);
      await seen(page, 'review-choosing', card, 'the strokes to choose from in a review');
      await choose(page, card, e, dto.id);
      await press(page, card.getByTestId('submit-verify'));
      await expect(card.getByTestId('review-confidence')).toBeVisible();
      await press(page, card.getByTestId('review-confidence').getByRole('button').first());
      await expect(card.getByTestId('review-result')).toContainText('Every stroke is there', { timeout: 20_000 });
      await expect(card.getByTestId('stroke-given')).toContainText(`You chose the strokes in turn: ${n} ${n === 1 ? 'choice' : 'choices'}.`);
      await expect(card.getByTestId('stroke-shown')).toBeVisible();
      await accessible(page, card, 'a review card answered by choosing');
    }
    dto = await api<ReviewPlayDto>(page, 'GET', `/api/reviews/${dto.id}`);
  }
  expect(written).toBe(2);

  // ---- The level exam: every idea is mastered, and the exam is written with a character to write as its first question. ----
  await expect.poll(async () => (await api<LevelCheckDto[]>(page, 'GET', `/api/skills/${skillId}/exams`))[0]!.exam.state, { timeout: 20_000 }).toBe('offer');
  await api(page, 'POST', `/api/skills/${skillId}/levels/L1/exam/prepare`, {});
  await expect.poll(async () => (await api<LevelCheckDto[]>(page, 'GET', `/api/skills/${skillId}/exams`))[0]!.exam.state, { timeout: 60_000 }).toBe('ready');
  await page.goto(`/skills/${skillId}`);
  await expect(page.getByTestId('exam-performance-note')).toContainText('answered by writing a character from memory', { timeout: 20_000 });
  await expect(page.getByTestId('exam-performance-note')).toContainText('you can choose each stroke from a list instead');
  const exams = listen(page, '/api/exams/');
  await page.getByTestId('exam-start').click();
  const question = page.getByTestId('exam-question');
  await expect(question.getByTestId('stroke-answer')).toBeVisible({ timeout: 20_000 });
  const attemptId = new URL(page.url()).pathname.split('/').pop()!;
  const exam = (await bodies<{ exercises: LessonExercise[] }>(page, 'exam')).at(-1)![1];
  const e = exam.exercises.find(isStrokeExercise)!;
  const c = charOf(e);
  const n = c.strokes.length;
  await expect(question).toContainText('Question 1 of');
  // No skip in an exam, and no outline: an empty square, and "I don't know".
  await expect(question.getByTestId('stroke-outline')).toHaveCount(0);
  await expect(question.getByTestId('dont-know')).toBeVisible();
  await seen(page, 'exam-question', question, 'an exam question that asks for a character');

  // One stroke is written, saved as the learner goes, and the sitting is paused: the question leaves the page.
  const saved = page.waitForResponse((r) => r.url().includes(`/api/exams/${attemptId}/draft`) && r.request().method() === 'POST', { timeout: 20_000 });
  await draw(page, question, c.strokes[0]!.median);
  await expect(surface(question)).toHaveAttribute('aria-label', soFar(1));
  await saved;
  await page.getByTestId('exam-pause').click();
  await expect(page.getByTestId('exam-paused')).toBeVisible();
  await expect(question).toHaveCount(0);
  await page.getByTestId('exam-resume').click();
  // Carried on with: the stroke is back on the square.
  await expect(question.getByTestId('stroke-answer')).toBeVisible({ timeout: 20_000 });
  await expect(surface(question)).toHaveAttribute('aria-label', soFar(1));
  await exams.settled();
  expect(leaked(exams.sent, secretsOf(e))).toEqual([]);

  // "Can't draw this?" offers the strokes to choose from, with the exam's own rule, and nothing else: there is no skip.
  await press(page, question.getByTestId('stroke-instead'));
  const panel = question.getByTestId('stroke-instead-panel');
  await expect(panel).toContainText('counts only when every stroke is in the right order and the right way around');
  await expect(panel).toContainText('you can’t go back to drawing');
  await expect(panel.getByTestId('stroke-skip')).toHaveCount(0);
  await seen(page, 'exam-instead', question, 'what an exam offers in place of drawing');
  await press(page, panel.getByTestId('stroke-use-choices'));
  await expect(question.getByTestId('stroke-choose')).toBeVisible({ timeout: 20_000 });
  // From here on the question is answered by choosing: no way back to the square, and still no skip.
  await expect(question.getByTestId('stroke-instead')).toHaveCount(0);
  await expect(question.getByTestId('stroke-pad')).toHaveCount(0);
  await expect(question).toContainText('You are choosing the strokes for this question.');
  await exams.settled();
  expect(leaked(exams.sent, ['"index"', '"forward"', '"median"'])).toEqual([]);
  await seen(page, 'exam-choosing', question, 'the strokes to choose from in an exam');

  // The first stroke is chosen and saved. The page is opened again: the choice is still placed.
  const inOrder = [...strokeCandidates(c, attemptId, e.id, 0, true)].sort((a, b) => a.index! - b.index!);
  const kept = page.waitForResponse((r) => r.url().includes(`/api/exams/${attemptId}/draft`) && r.request().method() === 'POST' && (r.request().postData() ?? '').includes('"picks":[{'), { timeout: 20_000 });
  await press(page, question.getByTestId(`stroke-candidate-${inOrder[0]!.key}`));
  await press(page, question.getByTestId(`stroke-way-${inOrder[0]!.forward}`));
  await kept;
  await page.reload();
  await expect(question.getByTestId('stroke-status')).toContainText(`1 of ${n} ${n === 1 ? 'stroke' : 'strokes'} placed.`, { timeout: 20_000 });
  await choose(page, question, e, attemptId, 1);
  await press(page, question.getByTestId('submit-verify'));
  await expect(question).toContainText('Question 2 of', { timeout: 20_000 });
  // Nothing about the answer came back.
  await expect(page.getByText(/Got it|Not yet|Partly there|Every stroke is there/)).toHaveCount(0);

  // The written questions are answered over the API, the exam is handed in, and the result is read.
  for (let i = 0; i < 12; i++) {
    const q = (await api<ExamSittingDto>(page, 'GET', `/api/exams/${attemptId}`)).question;
    if (!q) break;
    const sum = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(q.exercise.prompt_md);
    const response = q.exercise.type === 'short_answer' ? { type: 'short_answer', text: 'Personalized' } : q.exercise.type === 'worked_problem' ? { type: 'worked_problem', text: 'ten percent first, then build up to it', final: sum ? String((Number(sum[1]) * Number(sum[2])) / 100) : '0' } : { type: q.exercise.type, text: FULL };
    await api(page, 'POST', `/api/exams/${attemptId}/answer`, { itemId: q.exercise.id, response });
  }
  await api(page, 'POST', `/api/exams/${attemptId}/submit`, {});
  await expect.poll(async () => (await api<ExamSittingDto>(page, 'GET', `/api/exams/${attemptId}`)).status, { timeout: 60_000 }).toBe('graded');
  await page.goto(`/exam/${attemptId}`);
  const first = page.getByTestId('exam-item-1');
  await expect(first).toContainText('Answered by choosing the strokes instead of drawing them', { timeout: 20_000 });
  await expect(first.getByTestId('exam-given-1').getByTestId('stroke-given')).toContainText(`You chose the strokes in turn: ${n} ${n === 1 ? 'choice' : 'choices'}.`);
  await expect(first.getByTestId('stroke-shown').getByTestId('stroke-list').locator('li')).toHaveCount(n);
  await expect(first).toContainText('Got it');
  // The stroke order is said once, beside the character. What is left under "About this" is opened so that it is on the page when the page is checked.
  await first.evaluate((el) => el.querySelectorAll('details').forEach((d) => (d.open = true)));
  await expect(first.locator('details summary')).toHaveText('About this');
  await expect(first).not.toContainText(`has ${n} ${n === 1 ? 'stroke' : 'strokes'}:`);
  await seen(page, 'exam-result', first, 'a character in an exam result');
  expect((await api<ExamSittingDto>(page, 'GET', `/api/exams/${attemptId}`)).result!.outcome).toBe('passed');

  expect(window.errors).toEqual([]);
  expect(window.outside).toEqual([]);
});

test('a transfer question asks for a character: written with the keyboard alone, at phone width in the dark theme', async ({ page }) => {
  test.setTimeout(480_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const window = watch(page);
  const skillId = await resume(page, EXAMINEE);
  await reviewAll(page);
  const offer = await untilTransferOffered(page);
  expect(offer.skillId).toBe(skillId);
  const transfers = listen(page, '/api/transfer/');
  await page.goto(`/transfer/${skillId}/${offer.nodeKey}`);
  const card = page.getByTestId('transfer');
  await expect(card.getByTestId('stroke-answer')).toBeVisible({ timeout: 20_000 });
  const item = (await bodies<{ exercises: LessonExercise[] }>(page, 'transfer')).flatMap(([, b]) => b.exercises).find((x): x is StrokeExercise => isStrokeExercise(x) && x.node_id === offer.nodeKey)!;
  const c = charOf(item);
  const n = c.strokes.length;
  // The question in a new setting, on an empty square. The written question is the other way through; the strokes are not offered as a list.
  await expect(card).toContainText('Demo mode, a new setting');
  await press(page, card.getByTestId('stroke-instead'));
  await expect(card.getByTestId('stroke-use-choices')).toHaveCount(0);
  await expect(card.getByTestId('stroke-skip')).toHaveText('Do the written question instead');
  await seen(page, 'transfer-question', card, 'a transfer question that asks for a character');
  await press(page, card.getByTestId('stroke-skip'));
  await expect(card.getByTestId('transfer-written')).toContainText('This is the written form of the question.');
  await expect(card.getByTestId('transfer-text')).toBeVisible();
  await press(page, card.getByTestId('transfer-written').getByRole('button', { name: 'Go back to writing the character' }));
  await expect(card.getByTestId('stroke-answer')).toBeVisible();

  // ---- Written with the keyboard alone, on a phone-sized window in the dark theme. ----
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await tabToSquare(page);
  await expect(card.getByTestId('key-cursor')).toBeVisible();
  let pen: Point = [500, 500];
  for (let i = 0; i < n; i++) {
    const line = resample(c.strokes[i]!.median, 7);
    pen = await keyTo(page, pen, line[0]!);
    await page.keyboard.press('Space');
    await expect(card.getByTestId('stroke-status')).toContainText('Pen down at');
    for (const p of line.slice(1)) pen = await keyTo(page, pen, p);
    await page.keyboard.press('Space');
    await expect(surface(card)).toHaveAttribute('aria-label', soFar(i + 1));
  }
  const [request] = await Promise.all([page.waitForRequest((r) => r.url().endsWith('/answer') && r.method() === 'POST'), press(page, card.getByTestId('submit-verify'))]);
  const sentAnswer = request.postDataJSON() as { itemId: string; response: { type: string; characters: { strokes: { device: string }[] }[] } };
  expect(sentAnswer.itemId).toBe('tf1');
  expect(sentAnswer.response.characters[0]!.strokes.map((s) => s.device)).toEqual(Array.from({ length: n }, () => 'keyboard'));
  // Nothing in it says what was right: the server works that out from the points.
  expect(Object.keys(sentAnswer.response).sort()).toEqual(['characters', 'type']);
  await expect(card.getByTestId('transfer-confidence')).toBeVisible();
  await transfers.settled();
  expect(leaked(transfers.sent, secretsOf(item))).toEqual([]);
  await press(page, card.getByTestId('transfer-confidence').getByRole('button').first());
  const result = card.getByTestId('transfer-result');
  await expect(result).toContainText('You used it in a new setting.', { timeout: 20_000 });
  await expect(result).toContainText('Your review dates are unchanged.');
  // What was written is shown back. How the character is written is not: a transfer question never shows its answer.
  await expect(card.getByTestId('transfer-given').getByTestId('stroke-given')).toBeVisible();
  await expect(card.getByTestId('stroke-shown')).toHaveCount(0);
  await transfers.settled();
  expect(leaked(transfers.sent, secretsOf(item))).toEqual([]);
  await seen(page, 'transfer-graded', card, 'a character graded in a transfer question');
  const dto = await api<TransferPlayDto>(page, 'GET', `/api/transfer/${skillId}/${offer.nodeKey}`);
  expect(dto).toMatchObject({ phase: 'graded', answeredWritten: false, result: { grade: 'recalled' } });

  expect(window.errors).toEqual([]);
  expect(window.outside).toEqual([]);
});

test('placement asks for a character on the strand about writing: written with the pointer, then answered in writing instead', async ({ page }) => {
  test.setTimeout(360_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const window = watch(page);
  await openAs(page, PLACER);
  const engine = await api<{ config: Record<string, unknown>; usageToday: { calls: number } }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(SKILL);
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await expect(page.getByTestId('approve-outline')).toBeVisible({ timeout: 20_000 });
  const skillId = new URL(page.url()).pathname.split('/').pop()!;
  // "Find my level first", then "yes" to everything in the first level: the questions start one level up.
  await api(page, 'POST', `/api/skills/${skillId}/outline/approve`, { placement: true });
  const sent = listen(page, '/placement');
  const first = await api<PlacementDto>(page, 'GET', `/api/skills/${skillId}/placement`);
  const ratings = Object.fromEntries(first.checklist.filter((l) => l.levelKey === 'L1').flatMap((l) => l.statements.map((s) => [s.id, 'yes'])));
  await api(page, 'POST', `/api/skills/${skillId}/placement/ratings`, { ratings });
  const placement = () => api<PlacementDto>(page, 'GET', `/api/skills/${skillId}/placement`);
  await expect.poll(async () => ((await placement()).status === 'walking' ? ((await placement()).job?.status ?? 'none') : 'writing'), { timeout: 60_000 }).not.toMatch(/queued|running|paused|writing/);
  /** The characters this placement asks for, by question id, read from the profile's own export. */
  const doing = (await bodies<{ items: { doing?: LessonExercise | null }[] }>(page, 'placement')).flatMap(([, b]) => b.items.map((i) => i.doing)).filter((d): d is StrokeExercise => !!d && isStrokeExercise(d));
  expect(doing.length).toBeGreaterThan(0);
  /** Answers typed questions over the API until the question on screen asks for a character. */
  const untilWriting = async (): Promise<StrokeExercise> => {
    for (let i = 0; i < 20; i++) {
      const q = (await placement()).question;
      if (!q) throw new Error('The walk ended before a character was asked for.');
      if (q.exercise.stroke) return doing.find((d) => d.id === q.exercise.id)!;
      await api(page, 'POST', `/api/skills/${skillId}/placement/answer`, { itemId: q.exercise.id, response: q.exercise.type === 'short_answer' ? { type: 'short_answer', text: 'ready' } : { type: 'free_recall', text: FULL } });
    }
    throw new Error('No character was ever asked for.');
  };
  const card = page.getByTestId('placement');
  const question = card.getByTestId('placement-question');

  // ---- A cell of the "Terms" strand: a character to write from memory, with the pointer. ----
  let e = await untilWriting();
  let number = (await placement()).question!.number;
  await page.goto(`/skills/${skillId}`);
  const writing = card.getByTestId('placement-writing');
  await expect(writing.getByTestId('stroke-answer')).toBeVisible({ timeout: 20_000 });
  await expect(question).toContainText(`Question ${number}`);
  await expect(question).toContainText('Terms');
  // An empty square, "I don't know" and "Stop here" as on every question; the strokes are not offered as a list here.
  await expect(writing.getByTestId('stroke-outline')).toHaveCount(0);
  await expect(card.getByTestId('placement-idk')).toBeVisible();
  await expect(card.getByTestId('placement-stop')).toBeVisible();
  await seen(page, 'placement-question', card, 'a placement question that asks for a character');
  const calls = (await api<{ usageToday: { calls: number } }>(page, 'GET', '/api/engine')).usageToday.calls;
  await write(page, writing, charOf(e));
  await writing.getByTestId('submit-verify').click();
  // The next question follows at once, and nothing says how the character went. Code checked it: no AI call.
  await expect(question).toContainText(`Question ${number + 1}`, { timeout: 20_000 });
  await expect(card.getByText(/Got it|Not yet|Partly there|Every stroke is there/)).toHaveCount(0);
  expect((await api<{ usageToday: { calls: number } }>(page, 'GET', '/api/engine')).usageToday.calls).toBe(calls);
  await sent.settled();
  expect(leaked(sent.sent, [...secretsOf(e), '"candidates":[', '"outcome"'])).toEqual([]);

  // ---- The same strand one level up: this time by keyboard, "Can't draw this?", and the question is asked in writing. ----
  e = await untilWriting();
  number = (await placement()).question!.number;
  await page.reload();
  await expect(writing.getByTestId('stroke-answer')).toBeVisible({ timeout: 20_000 });
  await press(page, writing.getByTestId('stroke-instead'));
  await expect(writing.getByTestId('stroke-use-choices')).toHaveCount(0);
  await expect(writing.getByTestId('stroke-skip')).toHaveText('Answer in writing instead');
  await expect(writing.getByTestId('stroke-instead-panel')).toContainText('The character does not count either way.');
  await seen(page, 'placement-instead', card, 'what placement offers in place of drawing');
  await press(page, writing.getByTestId('stroke-skip'));
  const stoodIn = card.getByTestId('placement-stood-in');
  await expect(stoodIn).toContainText('Asked in writing instead', { timeout: 20_000 });
  await expect(stoodIn).toContainText('You skipped this one, so it was not measured. It does not count against you.');
  // The same question number and the same cell: nothing was used up.
  await expect(question).toContainText(`Question ${number}`);
  await expect(card.getByTestId('placement-writing')).toHaveCount(0);
  await seen(page, 'placement-stood-in', card, 'the written question standing in for a character');
  await sent.settled();
  expect(leaked(sent.sent, [...secretsOf(e), '"candidates":['])).toEqual([]);

  expect(window.errors).toEqual([]);
  expect(window.outside).toEqual([]);
});
