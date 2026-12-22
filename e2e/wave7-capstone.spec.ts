import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ExamSittingDto, LessonAction, LessonExercise, LessonOutput, LessonPlayDto, LessonResponse, LevelCheckDto, ReviewPlayDto, SkillDetailDto, TodayDto } from '../packages/core/src/index';
import { isMediaExercise } from '../packages/core/src/media/schema';
import { botAction, mediaBotAnswer } from '../packages/core/src/testing';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// A level's project handed in as pictures, and one handed in as a program (Phase 3, Part 3h).
// Two Demo courses, each taken over the API to the point where its exam is passed:
//
//   - the picture course, whose project is a drawing. It is handed in as one small picture (the
//     sample grader calls that partly there: "not yet"), then again with larger pictures, and passes;
//   - the code course, whose project is a program. It is written in the editor, run in the real
//     sandbox, and handed in with what that run printed.
//
// The forms are worked by keyboard wherever a form allows it: a file cannot be chosen by keyboard in
// a test, so the files are set on the file input directly; everything else is typed and pressed.
// Everything is Demo mode.
//
// Set PACE_CAPSTONE_SHOTS=1 to save the screenshots in docs/screenshots/capstone-handin.
// The server's own image library, used here only to make the test's pictures.
const sharp = createRequire(resolve('apps/server/package.json'))('sharp') as typeof import('sharp');
const SHOTS = process.env.PACE_CAPSTONE_SHOTS ? 'docs/screenshots/capstone-handin' : null;

const FULL = 'The idea holds because of the reason that was given for it.';
/** A result in words holds no count of points and no share. (The program handed in may hold any word, so the word alone is not looked for.) */
const NO_SCORE = /\d+ (?:of|out of) \d+|points|%/i;
const PROGRAM = ['scores = [4, 9, 7]', 'print("lowest", min(scores))', 'print("highest", max(scores))', 'print("average", round(sum(scores) / len(scores), 2))'].join('\n');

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
const checks = (page: Page, skillId: string): Promise<LevelCheckDto[]> => api<LevelCheckDto[]>(page, 'GET', `/api/skills/${skillId}/exams`);

/** Answers every review that is due, over the API, as a learner who knows it. */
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
        const response: LessonResponse = e && isMediaExercise(e) ? mediaBotAnswer(e) : ({ type: shown.type, text: FULL } as LessonResponse);
        action = { type: 'respond', response };
        answered++;
      } else if (item.phase === 'answer') {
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

/**
 * A new Demo skill for this profile, taken over the API until its first level's exam is passed and the result opened:
 * the lessons played and reviewed three days on, the exam written, sat in writing and graded. The project is then on offer.
 */
async function examPassed(page: Page, profile: string, title: string): Promise<string> {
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
      // A lesson that holds code is published only once this window has run that code in its sandbox, which it does because it is open.
      await expect.poll(async () => (await skill()).lessons.find((l) => l.id === lesson.id)!.status, { timeout: 120_000 }).toBe('ready');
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
  await expect.poll(async () => (await checks(page, skillId))[0]!.exam.state).toBe('offer');

  // The exam: written, then every question answered in writing (a picture question in words, which counts the same).
  await api(page, 'POST', `/api/skills/${skillId}/levels/L1/exam/prepare`, {});
  await expect.poll(async () => (await checks(page, skillId))[0]!.exam.state, { timeout: 90_000 }).toBe('ready');
  let sitting = await api<ExamSittingDto & { error?: string }>(page, 'POST', `/api/skills/${skillId}/levels/L1/exam/start`, {});
  for (let i = 0; i < 40 && sitting.question; i++) {
    const e = sitting.question.exercise;
    const sum = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(e.prompt_md);
    const response =
      e.type === 'short_answer'
        ? { type: e.type, text: 'Personalized' }
        : e.type === 'worked_problem'
          ? { type: e.type, text: 'Ten percent first, then build up to it step by step.', final: sum ? String((Number(sum[1]) * Number(sum[2])) / 100) : '0' }
          : e.type === 'draw_canvas'
            ? { type: e.type, strokes: [], text: FULL }
            : e.type === 'upload_critique'
              ? { type: e.type, image_id: null, text: FULL }
              : { type: e.type, text: FULL };
    sitting = await api<ExamSittingDto & { error?: string }>(page, 'POST', `/api/exams/${sitting.id}/answer`, { itemId: e.id, response });
    if (sitting.error) throw new Error(sitting.error);
  }
  await api(page, 'POST', `/api/exams/${sitting.id}/submit`, {});
  // Reading the sitting once it is graded opens its result, so Today moves on to the project.
  await expect.poll(async () => (await api<ExamSittingDto>(page, 'GET', `/api/exams/${sitting.id}`)).status, { timeout: 90_000 }).toBe('graded');
  expect((await checks(page, skillId))[0]).toMatchObject({ exam: { state: 'passed' }, capstone: { state: 'offer' } });
  return skillId;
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
/** Screenshots of a part of the page, at both widths and in both themes. Only with PACE_CAPSTONE_SHOTS=1. */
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
  // "How it is judged" is opened first, so that what it holds is on the page when the page is checked and pictured.
  await root.evaluate((el) => el.querySelectorAll('details').forEach((d) => (d.open = true)));
  await accessible(page, root, what);
  await shot(page, name, root);
};

const picture = (width: number, height: number, colour: string): Promise<Buffer> => sharp({ create: { width, height, channels: 3, background: colour } }).png().toBuffer();
const project = (page: Page): Locator => page.getByTestId('capstone-L1');
/** The control that has the keyboard's focus, by its test id. */
const focused = (page: Page): Promise<string | null> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? null);
/** Presses Tab until the control with this test id has the focus. */
async function tabTo(page: Page, testId: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if ((await focused(page)) === testId) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached "${testId}".`);
}
/** Has the project's brief written, from its card on the course page. */
async function briefWritten(page: Page, skillId: string): Promise<void> {
  await page.goto(`/skills/${skillId}#exams`);
  // The course page was open all the while and does not ask again by itself: a reload shows the level as it now stands.
  await page.reload();
  await expect(project(page).getByTestId('capstone-prepare')).toBeVisible({ timeout: 30_000 });
  await project(page).getByTestId('capstone-prepare').focus();
  await page.keyboard.press('Enter');
  await expect(project(page).getByTestId('project-how')).toBeVisible({ timeout: 60_000 });
}

test('the picture course’s project is handed in as pictures: “not yet” with a small one, then again and passed', async ({ page }) => {
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const skillId = await examPassed(page, 'Project Pictures', 'Sketching charts');
  // Today says the project can be started, with no word about any result.
  expect(((await api<TodayDto>(page, 'GET', '/api/today')).exams ?? []).map((l) => `${l.subject}:${l.kind}`)).toEqual(['project:offer']);
  await briefWritten(page, skillId);
  const card = project(page);

  // ---- The brief says plainly how the project is handed in, and what the pictures must show ----
  await expect(card.getByTestId('project-how')).toContainText('As pictures: one to 4 photos or screenshots of your work, with a short note.');
  await expect(card.getByTestId('project-how')).toContainText('If you cannot make or photograph it, you can describe it in words instead');
  await expect(card.getByTestId('project-pictures-show')).toContainText('The whole drawing in one picture, with every label readable');
  await expect(card.getByTestId('project-no-pictures')).toBeVisible();
  await expect(card.getByTestId('project-pictures-submit')).toBeDisabled();
  await seen(page, 'pictures-brief', card, 'the picture project before anything is added');

  // ---- A file that is not a picture is refused in plain words, and nothing is added ----
  const file = () => card.getByTestId('project-picture-file');
  await file().setInputFiles({ name: 'chart.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') });
  await expect(card.getByTestId('project-upload-problem')).toContainText('SVG files can’t be uploaded.');
  await expect(card.getByTestId('project-picture')).toHaveCount(0);

  // ---- One small picture. It is on the server once added, so a reload shows it again ----
  await file().setInputFiles({ name: 'chart-small.png', mimeType: 'image/png', buffer: await picture(150, 150, '#335577') });
  await expect(card.getByTestId('project-picture')).toHaveCount(1);
  await expect(card.getByTestId('project-upload-problem')).toHaveCount(0);
  await expect(card.getByTestId('stored-picture')).toHaveCount(1);
  // Leaving the course page for Today and coming straight back, with no reload: the page has not asked the server again, and the picture is there.
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hello, Project Pictures' })).toBeVisible();
  await page.goBack();
  await expect(project(page).getByTestId('project-picture')).toHaveCount(1, { timeout: 30_000 });
  await page.reload();
  await expect(project(page).getByTestId('project-picture')).toHaveCount(1, { timeout: 30_000 });
  await expect(project(page).getByTestId('stored-picture')).toHaveCount(1);

  // The way through for a learner who cannot make or photograph it, opened by keyboard.
  await card.getByTestId('project-in-words').focus();
  await page.keyboard.press('Enter');
  await expect(card.getByTestId('project-in-words-panel')).toContainText('describe your chart or diagram in words instead');
  await expect(card.getByTestId('project-in-words-panel')).toContainText('judged by the same rubric and the same pass mark as pictures');
  await card.getByTestId('project-words').focus();
  await page.keyboard.type('Three bars.');
  await expect(card.getByTestId('project-words-submit')).toBeDisabled();
  await expect(card.getByTestId('project-in-words-panel')).toContainText('At least 200 characters and at most 6,000; you have written 11.');
  await seen(page, 'pictures-form', card, 'the picture project with one picture and the way in words open');
  expect(await expectKeyboardReach(page, card.getByTestId('project-pictures-form'), 'the picture form')).toBeGreaterThanOrEqual(5);
  // Closed again, and its few words with it: the pictures are what is handed in.
  await card.getByTestId('project-in-words').focus();
  await page.keyboard.press('Enter');
  await expect(card.getByTestId('project-in-words-panel')).toHaveCount(0);

  // ---- Handed in by keyboard: a note typed, then Tab to the button and Enter ----
  await card.getByTestId('project-note').focus();
  await page.keyboard.type('My first try at the chart.');
  await tabTo(page, 'project-pictures-submit');
  await expect(card.getByTestId('project-pictures-submit')).toHaveText('Hand in 1 picture');
  const [handed] = await Promise.all([page.waitForResponse((r) => r.url().includes('/capstone/submit')), page.keyboard.press('Enter')]);
  expect(handed.status()).toBe(200);
  expect(handed.request().postDataJSON()).toMatchObject({ handIn: { type: 'capstone_pictures', note: 'My first try at the chart.' } });

  // ---- "Not yet": what was found, in words, with the picture that was handed in, and no score ----
  const result = card.getByTestId('capstone-result');
  await expect(result).toContainText('Not yet', { timeout: 60_000 });
  await expect(result).toContainText('Present: The drawing shows the main ideas of the level correctly');
  await expect(result).toContainText('Missing: Every part is labeled');
  await expect(result).toContainText('The picture you handed in');
  await expect(result).toContainText('Your note: My first try at the chart.');
  await expect(result.getByTestId('stored-picture')).toHaveCount(1);
  await expect(result).not.toContainText(NO_SCORE);
  await expect(page.getByTestId('level-achieved')).toHaveCount(0);
  await seen(page, 'pictures-not-yet', card, 'the picture project after a “not yet”');
  // Today: the project is in progress, with no word about how it went.
  const today = (await api<TodayDto>(page, 'GET', '/api/today')).exams ?? [];
  expect(today.map((l) => `${l.subject}:${l.kind}`)).toEqual(['project:open']);

  // ---- Again. The form starts from what was handed in; the small picture is taken away by keyboard and two larger ones are added ----
  const form = card.getByTestId('project-pictures-form');
  await expect(form.getByTestId('project-picture')).toHaveCount(1);
  await expect(form.getByTestId('project-note')).toHaveValue('My first try at the chart.');
  await form.getByTestId('project-picture-remove').focus();
  await page.keyboard.press('Enter');
  await expect(form.getByTestId('project-picture')).toHaveCount(0);
  // The button that was pressed went with its picture; the keyboard is put where a picture is added.
  await expect.poll(() => focused(page)).toBe('project-picture-file');
  await file().setInputFiles([
    { name: 'chart.png', mimeType: 'image/png', buffer: await picture(640, 480, '#5577aa') },
    { name: 'labels.png', mimeType: 'image/png', buffer: await picture(480, 360, '#aa7755') },
  ]);
  await expect(form.getByTestId('project-picture')).toHaveCount(2, { timeout: 30_000 });
  await expect(form.getByTestId('project-pictures-submit')).toHaveText('Hand in 2 pictures again');
  await form.getByTestId('project-note').focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('The whole chart, and a closer look at its labels.');
  await tabTo(page, 'project-pictures-submit');
  await page.keyboard.press('Enter');

  // ---- Passed, and the level with it ----
  await expect(result).toContainText('Passed', { timeout: 60_000 });
  await expect(result).toContainText('The 2 pictures you handed in');
  await expect(result).toContainText('Your note: The whole chart, and a closer look at its labels.');
  await expect(result.getByTestId('stored-picture')).toHaveCount(2);
  await expect(result).not.toContainText(NO_SCORE);
  await expect(card.getByTestId('project-pictures-form')).toHaveCount(0);
  await expect(page.getByTestId('level-achieved')).toBeVisible();
  await seen(page, 'pictures-passed', card, 'the picture project once passed');

  // The second hand-in replaced the first: only its two pictures are left for this project.
  const rows = ((await tables(page)).media_assets ?? []).filter((r) => String(r.scope ?? '').startsWith('capstone:'));
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map((r) => r.attempt_id)).size).toBe(1);
  expect(rows.map((r) => [r.width, r.height]).sort()).toEqual([[480, 360], [640, 480]]);
  expect((await api<TodayDto>(page, 'GET', '/api/today')).exams ?? []).toEqual([]);
  expect(errors).toEqual([]);
});

test('the code course’s project is a program: written in the editor, run in the sandbox, and handed in with what the run printed', async ({ page }) => {
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const skillId = await examPassed(page, 'Project Code', 'Python programming projects');
  await briefWritten(page, skillId);
  const card = project(page);
  const form = card.getByTestId('project-code-form');
  const editor = form.locator('.cm-content[data-testid="code-editor"]');

  // ---- The brief says plainly how the project is handed in ----
  await expect(card.getByTestId('project-how')).toContainText('As a program in Python, written in the app’s editor (up to 6,000 characters). You can run it here before you hand it in.');
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await expect(form.getByTestId('project-run-note')).toHaveText('You can hand it in without running it. The graders read the program as you wrote it.');
  await expect(form.getByTestId('project-code-submit')).toBeDisabled();
  await seen(page, 'code-brief', card, 'the code project before anything is written');

  // ---- Written, then run in the real sandbox, by keyboard: Esc and Tab leave the editor, Enter presses Run ----
  await editor.fill(PROGRAM);
  await expect(form).toContainText(`${PROGRAM.length} of 6,000 characters`);
  await editor.focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  expect(await focused(page)).toBe('project-run-code');
  await page.keyboard.press('Enter');
  const run = form.getByTestId('project-run');
  await expect(run).toHaveAttribute('data-outcome', 'finished', { timeout: 120_000 });
  await expect(form.getByTestId('project-run-stdout')).toHaveText('lowest 4\nhighest 9\naverage 6.67\n');
  await expect(form.getByTestId('project-run-line')).toHaveText('Your program ran to the end.');
  await expect(form.getByTestId('project-run-note')).toContainText('What this run printed is handed in with your program, as your own run.');
  // The program was run in the sandbox frame, on the sandbox's own origin, never on this page.
  await expect(page.locator('iframe[data-testid="code-sandbox"]')).toHaveCount(1);
  await seen(page, 'code-run', card, 'the code project after a run');

  // A change after the run: that run no longer goes with the program. Put back, it does again.
  await editor.fill(`${PROGRAM}\nprint("done")`);
  await expect(form.getByTestId('project-run-note')).toContainText('You changed the program after this run, so the run is not handed in with it.');
  await editor.fill(PROGRAM);
  await expect(form.getByTestId('project-run-note')).toContainText('What this run printed is handed in with your program');

  // ---- Handed in by keyboard, with the run ----
  await editor.focus();
  await page.keyboard.press('Escape');
  await tabTo(page, 'project-code-submit');
  const [handed] = await Promise.all([page.waitForResponse((r) => r.url().includes('/capstone/submit')), page.keyboard.press('Enter')]);
  expect(handed.status()).toBe(200);
  expect(handed.request().postDataJSON()).toMatchObject({ handIn: { type: 'capstone_code', language: 'python', code: PROGRAM, run: { outcome: 'finished', stdout: 'lowest 4\nhighest 9\naverage 6.67\n', error: null } } });

  // ---- The result: what was found, in words, beside the program and its run, with no score ----
  const result = card.getByTestId('capstone-result');
  await expect(result).toContainText('Passed', { timeout: 60_000 });
  await expect(result).toContainText('Present: The program does what the brief asks');
  await expect(result).toContainText('The Python program you handed in');
  await expect(result.getByTestId('project-given-code').locator('pre').first()).toHaveText(PROGRAM);
  await expect(result.getByTestId('project-run-stdout')).toHaveText('lowest 4\nhighest 9\naverage 6.67\n');
  await expect(result).toContainText('The graders were shown this as your own run. The app did not run your program.');
  await expect(result).not.toContainText(NO_SCORE);
  await expect(card.getByTestId('project-code-form')).toHaveCount(0);
  await expect(page.getByTestId('level-achieved')).toBeVisible();
  await seen(page, 'code-passed', card, 'the code project once passed');

  // The program is stored as text with the hand-in, and no picture was made of anything.
  const all = await tables(page);
  const handedIn = (all.attempts ?? []).filter((r) => r.context === 'capstone');
  expect(handedIn).toHaveLength(1);
  expect(JSON.parse(String(handedIn[0]!.response_json))).toMatchObject({ type: 'capstone_code', language: 'python', code: PROGRAM });
  expect((all.media_assets ?? []).filter((r) => String(r.scope ?? '').startsWith('capstone:'))).toHaveLength(0);
  expect(errors).toEqual([]);
});
