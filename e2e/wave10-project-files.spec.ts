import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ExamSittingDto, LessonAction, LessonExercise, LessonOutput, LessonPlayDto, LessonResponse, LevelCheckDto, ReviewPlayDto, SkillDetailDto } from '../packages/core/src/index';
import { botAction } from '../packages/core/src/testing';
import { expectNamedControls, staticProblems } from './a11y';

// A level's project handed in as several files (Phase 3, Part 3j), in Demo mode, in each of the
// four languages whose files the code runner runs together:
//
//   - Python: the whole journey by keyboard. Files are written, added, renamed, switched between
//     and taken away; a name that cannot be a file's is refused in words; the run starts in the
//     entry file with the others beside it, in the real sandbox; the entry file is changed and
//     changed back; the draft keeps every file across a reload; the files are handed in with the
//     run and the result is shown in words, file by file, with no score;
//   - JavaScript and TypeScript: files that import one another as modules are run and handed in;
//   - HTML and CSS: a page and its style sheets, drawn in the sandbox with the sheets the page
//     links, with no run, handed in.
//
// A project in SQL stays one file; that is tested in `wave8-exams.spec.ts`, unchanged.
//
// Set PACE_PROJECT_FILES_SHOTS=1 to save the screenshots in docs/screenshots/project-files.
const SHOTS = process.env.PACE_PROJECT_FILES_SHOTS ? 'docs/screenshots/project-files' : null;

const FULL = 'The idea holds because of the reason that was given for it.';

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
async function lessonBodies(page: Page): Promise<Map<string, LessonOutput>> {
  const rows = ((await tables(page)).content_versions ?? []).filter((r) => r.kind === 'lesson' && r.status === 'published');
  return new Map(rows.map((r) => [String(r.owner_id), JSON.parse(String(r.body_json)) as LessonOutput]));
}
const checks = (page: Page, skillId: string): Promise<LevelCheckDto[]> => api<LevelCheckDto[]>(page, 'GET', `/api/skills/${skillId}/exams`);
const sittingOf = (page: Page, id: string): Promise<ExamSittingDto> => api<ExamSittingDto>(page, 'GET', `/api/exams/${id}`);
const percent = (prompt: string): string => {
  const sum = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(prompt);
  return sum ? String((Number(sum[1]) * Number(sum[2])) / 100) : '0';
};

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
        // A code or SQL exercise asked again is answered with its own solution and no run; everything else in words.
        const response = (e?.type === 'sql' ? { type: 'sql', code: e.answer.solution_sql, run: null } : e?.type === 'code' ? { type: 'code', code: e.answer.solution_code, run: null } : { type: shown.type, text: FULL }) as LessonResponse;
        action = { type: 'respond', response };
        answered++;
      } else if (item.phase === 'answer') {
        action = { type: 'answer', text: item.input === 'number' ? percent(item.prompt_md) : FULL };
        answered++;
      } else if (item.phase === 'confidence') action = { type: 'confidence', value: 70 };
      else action = { type: 'continue' };
      dto = await api<ReviewPlayDto & { error?: string }>(page, 'POST', `/api/reviews/${dto.id}/act`, { action });
      if (dto.error) throw new Error(dto.error);
    }
  }
  return answered;
}

/** A new Demo skill for this profile, taken over the API until its first level's exam has been passed and the project is on offer. */
async function projectOnOffer(page: Page, profile: string, title: string): Promise<string> {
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
  // The exam, sat over the API with every question answered in writing.
  await api(page, 'POST', `/api/skills/${skillId}/levels/L1/exam/prepare`, {});
  await expect.poll(async () => (await checks(page, skillId))[0]!.exam.state, { timeout: 90_000 }).toBe('ready');
  let sitting = await api<ExamSittingDto & { error?: string }>(page, 'POST', `/api/skills/${skillId}/levels/L1/exam/start`, {});
  for (let i = 0; i < 40 && sitting.question; i++) {
    const e = sitting.question.exercise;
    const response = e.type === 'short_answer' ? { type: e.type, text: 'Personalized' } : e.type === 'worked_problem' ? { type: e.type, text: 'Ten percent first, then build up to it step by step.', final: percent(e.prompt_md) } : { type: e.type, text: FULL };
    sitting = await api<ExamSittingDto & { error?: string }>(page, 'POST', `/api/exams/${sitting.id}/answer`, { itemId: e.id, response });
    if (sitting.error) throw new Error(sitting.error);
  }
  await api(page, 'POST', `/api/exams/${sitting.id}/submit`, {});
  await expect.poll(async () => (await sittingOf(page, sitting.id)).status, { timeout: 90_000 }).toBe('graded');
  expect((await checks(page, skillId))[0]).toMatchObject({ exam: { state: 'passed' }, capstone: { state: 'offer' } });
  return skillId;
}

const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;
/** What a machine can check about a part of the page, at both widths and in both themes; and, with PACE_PROJECT_FILES_SHOTS=1, a picture of each. */
async function seen(page: Page, name: string, root: Locator, what: string) {
  // Anything folded away is opened first, so that what it holds is on the page when the page is checked and pictured.
  await root.evaluate((el) => el.querySelectorAll('details').forEach((d) => (d.open = true)));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    // Two of the shared rules are for widgets only (a widget's state line and its text alternative).
    const problems = (await staticProblems(root)).filter((p) => p !== 'no text description of the state' && p !== 'no text alternative');
    expect(problems, `${what} at ${width} ${scheme}`).toEqual([]);
    await expectNamedControls(root, `${what} at ${width} ${scheme}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${what} at ${width}: sideways scroll`).toBe(true);
    if (SHOTS) {
      const box = await root.boundingBox();
      await page.setViewportSize({ width, height: Math.max(height, Math.ceil(box?.height ?? 0) + 240) });
      await root.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await root.screenshot({ path: `${SHOTS}/${name}-${width}-${scheme}.png` });
    }
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

/** The control the keyboard is on: its test id and, for a file's button, the file's name. */
const focused = (page: Page): Promise<[string | null, string | null]> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return [el?.getAttribute('data-testid') ?? null, el?.getAttribute('data-name') ?? null] as [string | null, string | null];
  });
/** Presses Tab (or Shift+Tab) until the control with this test id, and this file name if one is given, has the focus. */
async function tabTo(page: Page, testId: string, opts: { name?: string; back?: boolean } = {}): Promise<void> {
  for (let i = 0; i < 80; i++) {
    const [id, name] = await focused(page);
    if (id === testId && (opts.name === undefined || name === opts.name)) return;
    await page.keyboard.press(opts.back ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`Tab never reached "${testId}"${opts.name ? ` for ${opts.name}` : ''}.`);
}
const project = (page: Page): Locator => page.getByTestId('capstone-L1');
const editorOf = (form: Locator): Locator => form.locator('.cm-content[data-testid="code-editor"]');
/** The files as the row of buttons shows them: name, whether it is open, whether a run starts in it. */
const fileRow = (form: Locator): Promise<string[]> =>
  form.getByTestId('project-file').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-name')}${e.getAttribute('aria-pressed') === 'true' ? ' open' : ''}${e.getAttribute('data-entry') === 'true' ? ' entry' : ''}`));

/** From the editor, by keyboard: Esc lets go of Tab, then the keyboard walks back to a file's button and opens it. */
async function openFile(page: Page, form: Locator, name: string): Promise<void> {
  await editorOf(form).focus();
  await page.keyboard.press('Escape');
  await tabTo(page, 'project-file', { name, back: true });
  await page.keyboard.press('Enter');
  await expect(form.getByTestId('project-file').and(form.locator(`[data-name="${name}"]`))).toHaveAttribute('aria-pressed', 'true');
  await expect(editorOf(form)).toHaveAttribute('aria-label', new RegExp(`^${name.replace('.', '\\.')}, a file of your`));
}
/** Opens a file and writes it. The text is put in whole (typing it key by key would be indented again by the editor). */
async function writeFile(page: Page, form: Locator, name: string, content: string): Promise<void> {
  await openFile(page, form, name);
  await editorOf(form).fill(content);
}
/** From the editor, by keyboard, to a button of the form, and Enter. */
async function pressFromEditor(page: Page, form: Locator, testId: string, back = false): Promise<void> {
  await editorOf(form).focus();
  await page.keyboard.press('Escape');
  await tabTo(page, testId, { back });
  await page.keyboard.press('Enter');
}
/** Adds a file by keyboard: the panel is opened, the name typed, Enter pressed. */
async function addFile(page: Page, form: Locator, name: string): Promise<void> {
  await pressFromEditor(page, form, 'project-file-add', true);
  await expect(form.getByTestId('project-file-name')).toBeFocused();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
}
async function runByKeyboard(page: Page, form: Locator, outcome: string): Promise<void> {
  await pressFromEditor(page, form, 'project-run-code');
  await expect(form.getByTestId('project-run')).toHaveAttribute('data-outcome', outcome, { timeout: 120_000 });
  await expect(form.getByTestId('project-running')).toHaveCount(0);
}
/** Has the brief written from its card, by keyboard, and waits for the form of several files. */
async function briefWritten(page: Page, skillId: string): Promise<{ card: Locator; form: Locator }> {
  await page.goto(`/skills/${skillId}#exams`);
  await page.reload();
  const prepare = project(page).getByTestId('capstone-prepare');
  await expect(prepare).toBeVisible({ timeout: 60_000 });
  await prepare.focus();
  await page.keyboard.press('Enter');
  const card = project(page);
  const form = card.getByTestId('project-files-form');
  await expect(editorOf(form)).toBeVisible({ timeout: 90_000 });
  return { card, form };
}
/** Hands the files in by keyboard and returns what was sent. */
async function handInByKeyboard(page: Page, form: Locator): Promise<Record<string, any>> {
  await editorOf(form).focus();
  await page.keyboard.press('Escape');
  await tabTo(page, 'project-code-submit');
  const [handed] = await Promise.all([page.waitForResponse((r) => r.url().includes('/capstone/submit')), page.keyboard.press('Enter')]);
  expect(handed.status()).toBe(200);
  return handed.request().postDataJSON() as Record<string, any>;
}
/** A result is in words: no score, no share, no points. (The files shown back are the learner's own text and are looked at apart.) */
async function inWordsOnly(result: Locator): Promise<void> {
  const text = await result.evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('pre').forEach((pre) => pre.remove());
    return copy.textContent ?? '';
  });
  expect(text).not.toMatch(/\d+ (?:of|out of) \d+|points|%|score/i);
}

const PY_MAIN = ['from stats import lowest, highest, average', 'from words import LABELS', '', 'numbers = [4, 9, 7]', 'print(LABELS[0], lowest(numbers))', 'print(LABELS[1], highest(numbers))', 'print(LABELS[2], average(numbers))', ''].join('\n');
const PY_STATS = ['def lowest(xs):', '    return min(xs) if xs else None', '', 'def highest(xs):', '    return max(xs) if xs else None', '', 'def average(xs):', '    return round(sum(xs) / len(xs), 2) if xs else None', ''].join('\n');
const PY_WORDS = 'LABELS = ["lowest:", "highest:", "average:"]\n';
const PY_OUT = 'lowest: 4\nhighest: 9\naverage: 6.67\n';

test('Python: a project of several files is written, run together and handed in, with files added, renamed, switched and taken away by keyboard', async ({ page }) => {
  test.setTimeout(900_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const skillId = await projectOnOffer(page, 'Files Python', 'Python programming in several files');
  const { card, form } = await briefWritten(page, skillId);

  // ---- The brief says how it is handed in, and starts with the files it names ----
  await expect(card.getByTestId('project-how')).toContainText('As a program in Python made of several files, written in the app’s editor: up to 5 files, and up to 5,400 characters over all of them.');
  await expect(card.getByTestId('project-how')).toContainText('the run starts in the file you choose, with the others beside it');
  expect(await fileRow(form)).toEqual(['main.py open entry', 'stats.py']);
  await expect(form.getByTestId('project-files-count')).toContainText('This file: 0 of 4,000 characters. All 2 files: 0 of 5,400.');
  await expect(form.getByTestId('project-run-code')).toHaveText('Run, starting in main.py');
  await expect(form.getByTestId('project-run-code')).toBeDisabled();
  await expect(form.getByTestId('project-code-submit')).toBeDisabled();
  await seen(page, 'python-brief', card, 'the project of several files before anything is written');

  // ---- Two files written, and a third added by keyboard ----
  await editorOf(form).fill(PY_MAIN);
  await writeFile(page, form, 'stats.py', PY_STATS);
  expect(await fileRow(form)).toEqual(['main.py entry', 'stats.py open']);
  await addFile(page, form, 'labels.py');
  expect(await fileRow(form)).toEqual(['main.py entry', 'stats.py', 'labels.py open']);
  // The keyboard's place is on the new file, and what happened is said for a screen reader.
  expect(await focused(page)).toEqual(['project-file', 'labels.py']);
  await expect(form.getByTestId('project-files-said')).toHaveText('Added labels.py. It is open in the editor.');
  // An empty file cannot be handed in, and the form says which one.
  await expect(form.getByTestId('project-files-problem')).toHaveText('“labels.py” is empty. Write something in it, or take the file away.');
  await expect(form.getByTestId('project-code-submit')).toBeDisabled();
  await editorOf(form).fill(PY_WORDS);
  await expect(form.getByTestId('project-files-problem')).toHaveCount(0);
  await expect(form.getByTestId('project-code-submit')).toHaveText('Hand in 3 files');

  // ---- A name that cannot be a file's is refused in words; Esc puts the panel away ----
  await pressFromEditor(page, form, 'project-file-add', true);
  for (const [name, words] of [
    ['../secrets.py', 'A file name cannot hold a folder or "..".'],
    ['notes.txt', 'A file in this project ends in .py.'],
    ['my notes.py', 'A file name here is letters, digits and underscores'],
    ['MAIN.py', 'Two files are called “MAIN.py”.'],
    ['class.py', '"class" is a word Python keeps for itself'],
  ] as const) {
    await page.keyboard.press('Control+A');
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
    await expect(form.getByTestId('project-file-problem'), name).toContainText(words);
    await expect(form.getByTestId('project-file-name')).toHaveAttribute('aria-invalid', 'true');
  }
  await seen(page, 'python-name-refused', card, 'the project with a file name refused');
  await form.getByTestId('project-file-name').focus();
  await page.keyboard.press('Escape');
  await expect(form.getByTestId('project-file-add-panel')).toHaveCount(0);
  expect(await focused(page)).toEqual(['project-file', 'labels.py']);
  expect(await fileRow(form)).toEqual(['main.py entry', 'stats.py', 'labels.py open']);

  // ---- Run together in the real sandbox: main.py imports a file that is not there yet, and the run says so ----
  await runByKeyboard(page, form, 'error');
  await expect(form.getByTestId('project-run-line')).toContainText("Your program stopped with an error: ModuleNotFoundError: No module named 'words' (main.py, line 2)");

  // ---- Renamed by keyboard to the name main.py imports; then the three files run together ----
  await expect(form.getByTestId('project-file-rename')).toHaveText('Rename labels.py');
  await pressFromEditor(page, form, 'project-file-rename', true);
  await expect(form.getByTestId('project-file-name')).toBeFocused();
  await expect(form.getByTestId('project-file-name')).toHaveValue('labels.py');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('words.py');
  await page.keyboard.press('Enter');
  expect(await fileRow(form)).toEqual(['main.py entry', 'stats.py', 'words.py open']);
  expect(await focused(page)).toEqual(['project-file', 'words.py']);
  await expect(form.getByTestId('project-files-said')).toHaveText('labels.py is now called words.py.');
  await runByKeyboard(page, form, 'finished');
  await expect(form.getByTestId('project-run-line')).toHaveText('Your program ran to the end.');
  await expect(form.getByTestId('project-run-stdout')).toHaveText(PY_OUT);
  await expect(form.getByTestId('project-run-note')).toContainText('What this run printed is handed in with your files, as your own run.');
  await expect(page.locator('iframe[data-testid="code-sandbox"]')).toHaveCount(1);
  await seen(page, 'python-run', card, 'the project of several files after a run');

  // ---- The run starts where the learner says: in stats.py it prints nothing; then back to main.py ----
  await openFile(page, form, 'stats.py');
  await pressFromEditor(page, form, 'project-file-entry', true);
  expect(await fileRow(form)).toEqual(['main.py', 'stats.py open entry', 'words.py']);
  await expect(form.getByTestId('project-files-said')).toHaveText('A run now starts in stats.py.');
  await expect(form.getByTestId('project-run-code')).toHaveText('Run, starting in stats.py');
  // The run that was made of the earlier arrangement is no longer the one that would be handed in.
  await expect(form.getByTestId('project-run-note')).toContainText('You changed a file after this run');
  await runByKeyboard(page, form, 'finished');
  await expect(form.getByTestId('project-run-line')).toHaveText('Your program ran to the end and printed nothing.');
  await openFile(page, form, 'main.py');
  await pressFromEditor(page, form, 'project-file-entry', true);
  expect(await fileRow(form)).toEqual(['main.py open entry', 'stats.py', 'words.py']);

  // ---- A file added and taken away again by keyboard: asked first, kept, asked again, taken ----
  await addFile(page, form, 'scratch.py');
  expect(await fileRow(form)).toEqual(['main.py entry', 'stats.py', 'words.py', 'scratch.py open']);
  await editorOf(form).fill('# to be taken away\n');
  await pressFromEditor(page, form, 'project-file-remove', true);
  await expect(form.getByTestId('project-file-remove-panel')).toContainText('Take scratch.py away? What is written in it goes with it.');
  await expect(form.getByTestId('project-file-remove-yes')).toBeFocused();
  await seen(page, 'python-take-away', card, 'the project with "take this file away?" asked');
  await form.getByTestId('project-file-remove-yes').focus();
  await tabTo(page, 'project-file-remove-no');
  await page.keyboard.press('Enter');
  await expect(form.getByTestId('project-file-remove-panel')).toHaveCount(0);
  expect(await fileRow(form)).toHaveLength(4);
  await tabTo(page, 'project-file-remove');
  await page.keyboard.press('Enter');
  await expect(form.getByTestId('project-file-remove-yes')).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await fileRow(form)).toEqual(['main.py open entry', 'stats.py', 'words.py']);
  expect(await focused(page)).toEqual(['project-file', 'main.py']);
  await expect(form.getByTestId('project-files-said')).toHaveText('Took scratch.py away.');

  // ---- The draft keeps every file: saved, and there after a reload ----
  const state = form.getByTestId('project-draft-state');
  await expect(state).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  const draft = { files: [{ name: 'main.py', content: PY_MAIN }, { name: 'stats.py', content: PY_STATS }, { name: 'words.py', content: PY_WORDS }], entry: 'main.py' };
  expect((await checks(page, skillId))[0]!.capstone.brief!.handIn.draft).toEqual(draft);
  await page.reload();
  await expect(editorOf(form)).toBeVisible({ timeout: 60_000 });
  expect(await fileRow(form)).toEqual(['main.py open entry', 'stats.py', 'words.py']);
  await expect(editorOf(form)).toContainText('from words import LABELS');
  await expect(state).toHaveAttribute('data-state', 'saved');
  await openFile(page, form, 'words.py');
  await expect(editorOf(form)).toContainText('LABELS = ["lowest:", "highest:", "average:"]');
  await expect(form.getByTestId('project-files-count')).toContainText(`This file: ${PY_WORDS.length} of 4,000 characters. All 3 files: ${PY_MAIN.length + PY_STATS.length + PY_WORDS.length} of 5,400.`);

  // ---- Run once more, and handed in by keyboard with that run ----
  await runByKeyboard(page, form, 'finished');
  await expect(form.getByTestId('project-run-stdout')).toHaveText(PY_OUT);
  const sent = await handInByKeyboard(page, form);
  expect(sent).toMatchObject({ handIn: { type: 'capstone_files', language: 'python', entry: 'main.py', files: draft.files, run: { outcome: 'finished', stdout: PY_OUT, error: null } } });

  // ---- The result: in words, with every file shown back and the run, and no score; the draft is gone ----
  const result = card.getByTestId('capstone-result');
  await expect(result).toContainText('Passed', { timeout: 60_000 });
  await expect(result.getByTestId('project-given-files')).toContainText('The Python program you handed in: 3 files');
  await expect(result.getByTestId('project-given-file')).toHaveCount(3);
  expect(await result.getByTestId('project-given-file').evaluateAll((els) => els.map((e) => e.getAttribute('data-name')))).toEqual(['main.py', 'stats.py', 'words.py']);
  await expect(result.getByTestId('project-given-file').first()).toContainText('main.py (the run starts here)');
  await expect(result.getByTestId('project-given-file').nth(2).locator('pre')).toHaveText(PY_WORDS);
  await expect(result.getByTestId('project-run-stdout')).toHaveText(PY_OUT);
  await expect(result).toContainText('The graders were shown this as your own run. The app did not run your program.');
  await inWordsOnly(result);
  await expect(page.getByTestId('level-achieved')).toBeVisible();
  await expect(card.getByTestId('project-files-form')).toHaveCount(0);
  await seen(page, 'python-passed', card, 'the project of several files once passed');
  const all = await tables(page);
  expect((all.exams ?? []).map((r) => r.draft_json)).toEqual([null, null]);
  const stored = (all.attempts ?? []).find((r) => r.context === 'capstone')!;
  expect(JSON.parse(String(stored.response_json))).toMatchObject({ type: 'capstone_files', entry: 'main.py', files: draft.files });
  expect(errors).toEqual([]);
});

const JS_MAIN = ['import { lowest, highest, average } from "./stats.js";', '', 'const numbers = [4, 9, 7];', 'console.log("lowest:", lowest(numbers));', 'console.log("highest:", highest(numbers));', 'console.log("average:", average(numbers));', ''].join('\n');
const JS_STATS = ['export const lowest = (xs) => (xs.length ? Math.min(...xs) : null);', 'export const highest = (xs) => (xs.length ? Math.max(...xs) : null);', 'export const average = (xs) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);', ''].join('\n');

test('JavaScript: two files that import one another as modules are run together and handed in', async ({ page }) => {
  test.setTimeout(900_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const skillId = await projectOnOffer(page, 'Files Script', 'JavaScript in several files');
  const { card, form } = await briefWritten(page, skillId);
  await expect(card.getByTestId('project-how')).toContainText('As a program in JavaScript made of several files');
  expect(await fileRow(form)).toEqual(['main.js open entry', 'stats.js']);

  // An import of something that is not a file of the project is refused by the runner, in words.
  await editorOf(form).fill('import { lowest } from "./helpers.js";\nconsole.log(lowest([1]));\n');
  await writeFile(page, form, 'stats.js', JS_STATS);
  await runByKeyboard(page, form, 'error');
  await expect(form.getByTestId('project-run-line')).toContainText('"./helpers.js" is not one of this project\'s files');
  await expect(form.getByTestId('project-run-line')).toContainText('The files are: main.js, stats.js.');

  await writeFile(page, form, 'main.js', JS_MAIN);
  await runByKeyboard(page, form, 'finished');
  await expect(form.getByTestId('project-run-stdout')).toHaveText('lowest: 4\nhighest: 9\naverage: 6.67\n');
  await seen(page, 'javascript-run', card, 'the JavaScript project of several files after a run');

  const sent = await handInByKeyboard(page, form);
  expect(sent).toMatchObject({ handIn: { type: 'capstone_files', language: 'javascript', entry: 'main.js', files: [{ name: 'main.js', content: JS_MAIN }, { name: 'stats.js', content: JS_STATS }], run: { outcome: 'finished', stdout: 'lowest: 4\nhighest: 9\naverage: 6.67\n' } } });
  const result = card.getByTestId('capstone-result');
  await expect(result).toContainText('Passed', { timeout: 60_000 });
  await expect(result.getByTestId('project-given-files')).toContainText('The JavaScript program you handed in: 2 files');
  await inWordsOnly(result);
  await expect(page.getByTestId('level-achieved')).toBeVisible();
  expect(errors).toEqual([]);
});

const TS_MAIN = ['import { average, type Scores } from "./stats";', '', 'const scores: Scores = [4, 9, 7];', 'const label: string = "average:";', 'console.log(label, average(scores));', ''].join('\n');
const TS_STATS = ['export type Scores = number[];', '', 'export function average(xs: Scores): number | null {', '  if (xs.length === 0) return null;', '  return Math.round((xs.reduce((a: number, b: number) => a + b, 0) / xs.length) * 100) / 100;', '}', ''].join('\n');

test('TypeScript: two files with types, one importing the other, are run together and handed in', async ({ page }) => {
  test.setTimeout(900_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const skillId = await projectOnOffer(page, 'Files Types', 'TypeScript in several files');
  const { card, form } = await briefWritten(page, skillId);
  await expect(card.getByTestId('project-how')).toContainText('As a program in TypeScript made of several files');
  expect(await fileRow(form)).toEqual(['main.ts open entry', 'stats.ts']);
  await editorOf(form).fill(TS_MAIN);
  await writeFile(page, form, 'stats.ts', TS_STATS);
  await runByKeyboard(page, form, 'finished');
  await expect(form.getByTestId('project-run-stdout')).toHaveText('average: 6.67\n');
  await seen(page, 'typescript-run', card, 'the TypeScript project of several files after a run');
  const sent = await handInByKeyboard(page, form);
  expect(sent).toMatchObject({ handIn: { type: 'capstone_files', language: 'typescript', entry: 'main.ts', files: [{ name: 'main.ts', content: TS_MAIN }, { name: 'stats.ts', content: TS_STATS }], run: { outcome: 'finished', stdout: 'average: 6.67\n' } } });
  const result = card.getByTestId('capstone-result');
  await expect(result).toContainText('Passed', { timeout: 60_000 });
  await expect(result.getByTestId('project-given-files')).toContainText('The TypeScript program you handed in: 2 files');
  await inWordsOnly(result);
  expect(errors).toEqual([]);
});

const HTML_PAGE = ['<!DOCTYPE html>', '<html lang="en">', '  <head>', '    <title>Fern care</title>', '    <link rel="stylesheet" href="styles.css">', '  </head>', '  <body>', '    <h1>Fern care</h1>', '    <p class="note">Keep it out of direct sun.</p>', '    <ul><li>Water weekly</li><li>Mist the leaves</li><li>Feed in spring</li></ul>', '  </body>', '</html>', ''].join('\n');
const CSS_MAIN = 'h1 { color: rgb(0, 128, 0); }\n.note { margin: 8px 0; }\n';
const CSS_PRINT = 'h1 { text-decoration-line: underline; }\n';

test('HTML and CSS: a page and its style sheets are drawn together in the sandbox, with no run, and handed in', async ({ page }) => {
  test.setTimeout(900_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const skillId = await projectOnOffer(page, 'Files Page', 'HTML and CSS in several files');
  const { card, form } = await briefWritten(page, skillId);
  await expect(card.getByTestId('project-how')).toContainText('As a web page and its style sheets, written in the app’s editor: up to 5 files');
  expect(await fileRow(form)).toEqual(['index.html open entry', 'styles.css']);
  await expect(form.getByTestId('project-file').first()).toContainText('the page');
  // A page is drawn, not run; and the page itself can be neither taken away nor replaced as the start.
  await expect(form.getByTestId('project-run-code')).toHaveCount(0);
  await expect(form.getByTestId('project-file-remove')).toHaveCount(0);
  await expect(form.getByTestId('project-file-entry')).toHaveCount(0);

  // ---- The page, then its style sheet: the preview is drawn in the sandbox with the sheet the page links ----
  await editorOf(form).fill(HTML_PAGE);
  const drawn = page.frameLocator('[data-testid="code-preview"]').frameLocator('#stage iframe');
  await expect(drawn.locator('h1')).toHaveText('Fern care', { timeout: 60_000 });
  await expect(drawn.locator('h1')).not.toHaveCSS('color', 'rgb(0, 128, 0)');
  await writeFile(page, form, 'styles.css', CSS_MAIN);
  await expect(drawn.locator('h1')).toHaveCSS('color', 'rgb(0, 128, 0)', { timeout: 30_000 });
  // The style sheet can be taken away, and still no file but the page can be where the project starts.
  await expect(form.getByTestId('project-file-remove')).toHaveText('Take styles.css away');
  await expect(form.getByTestId('project-file-entry')).toHaveCount(0);

  // ---- A second style sheet by keyboard; a second page or a script file is refused in words ----
  await pressFromEditor(page, form, 'project-file-add', true);
  await expect(form.getByTestId('project-file-name')).toHaveValue('file2.css');
  for (const [name, words] of [
    ['about.html', 'exactly one page'],
    ['app.js', 'A file in this project ends in .html or .css.'],
  ] as const) {
    await page.keyboard.press('Control+A');
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
    await expect(form.getByTestId('project-file-problem'), name).toContainText(words);
  }
  await page.keyboard.press('Control+A');
  await page.keyboard.type('print.css');
  await page.keyboard.press('Enter');
  expect(await fileRow(form)).toEqual(['index.html entry', 'styles.css', 'print.css open']);
  await editorOf(form).fill(CSS_PRINT);
  // The page does not link it yet, so it changes nothing; once the page links it, it applies.
  await page.waitForTimeout(800);
  await expect(drawn.locator('h1')).not.toHaveCSS('text-decoration-line', 'underline');
  await writeFile(page, form, 'index.html', HTML_PAGE.replace('    <link rel="stylesheet" href="styles.css">', '    <link rel="stylesheet" href="styles.css">\n    <link rel="stylesheet" href="print.css">'));
  await expect(drawn.locator('h1')).toHaveCSS('text-decoration-line', 'underline', { timeout: 30_000 });
  await expect(drawn.locator('h1')).toHaveCSS('color', 'rgb(0, 128, 0)');
  await seen(page, 'html-preview', card, 'the page and its style sheets with the preview');

  // ---- Kept as a draft across a reload, and handed in by keyboard with no run ----
  await expect(form.getByTestId('project-draft-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  await page.reload();
  await expect(editorOf(form)).toBeVisible({ timeout: 60_000 });
  expect(await fileRow(form)).toEqual(['index.html open entry', 'styles.css', 'print.css']);
  await expect(drawn.locator('h1')).toHaveCSS('color', 'rgb(0, 128, 0)', { timeout: 60_000 });
  const sent = await handInByKeyboard(page, form);
  expect(sent).toMatchObject({ handIn: { type: 'capstone_files', language: 'html', entry: 'index.html', run: null } });
  expect(sent.handIn.files.map((f: { name: string }) => f.name)).toEqual(['index.html', 'styles.css', 'print.css']);
  const result = card.getByTestId('capstone-result');
  await expect(result).toContainText('Passed', { timeout: 60_000 });
  await expect(result.getByTestId('project-given-files')).toContainText('The page and style sheets you handed in: 3 files');
  await expect(result.getByTestId('project-given-file').first()).toContainText('index.html (the page)');
  await expect(result).toContainText('The graders read the files as you wrote them. They do not see the page drawn.');
  await inWordsOnly(result);
  await seen(page, 'html-passed', card, 'the page and its style sheets once passed');
  expect(errors).toEqual([]);
});
