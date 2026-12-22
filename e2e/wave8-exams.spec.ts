import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ExamSittingDto, LessonAction, LessonExercise, LessonOutput, LessonPlayDto, LessonResponse, LevelCheckDto, ReviewPlayDto, SkillDetailDto, TodayDto } from '../packages/core/src/index';
import { botAction } from '../packages/core/src/testing';
import { expectNamedControls, staticProblems } from './a11y';

// The loose ends of level exams and the project (Phase 3, Part 3i), in Demo mode:
//
//   - a sitting is given up, which closes that written exam; a new exam is written, started, left
//     (the page is simply closed) and come back to: it is the same sitting, with less time left
//     and the words that were being typed; it is finished and passed;
//   - the project is partly written, the page is reloaded, the draft is there, and it is handed in;
//   - a course about SQL gets a project in SQL: the queries are run in the real sandbox against the
//     tables the brief names, kept as a draft across a reload, and handed in with that run.
//
// The forms are worked by keyboard wherever a form allows it. Everything is Demo mode.
//
// Set PACE_LOOSE_ENDS_SHOTS=1 to save the screenshots in docs/screenshots/exam-loose-ends.
const SHOTS = process.env.PACE_LOOSE_ENDS_SHOTS ? 'docs/screenshots/exam-loose-ends' : null;

const FULL = 'The idea holds because of the reason that was given for it.';
const MIN = 60_000;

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
/** Moves the server's clock on. The browser's own clock is left alone. */
const advanceMs = (page: Page, ms: number) => api(page, 'POST', '/api/test/clock', { advanceDays: ms / 86_400_000 });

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

/** A new Demo skill for this profile, taken over the API until its first level's exam can be written. */
async function examOnOffer(page: Page, profile: string, title: string): Promise<string> {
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
  return skillId;
}

/** Has the exam written and sits it over the API, every question answered in writing, until its result has been opened. */
async function examPassed(page: Page, skillId: string): Promise<void> {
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
}

const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;
/** What a machine can check about a part of the page, at both widths and in both themes; and, with PACE_LOOSE_ENDS_SHOTS=1, a picture of each. */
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

const focused = (page: Page): Promise<string | null> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? null);
/** Presses Tab until the control with this test id has the focus. */
async function tabTo(page: Page, testId: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if ((await focused(page)) === testId) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached "${testId}".`);
}
/** Presses the control with this test id by keyboard: the focus is put on it and Enter is pressed. */
async function press(page: Page, root: Locator, testId: string): Promise<void> {
  await root.getByTestId(testId).focus();
  expect(await focused(page)).toBe(testId);
  await page.keyboard.press('Enter');
}
/** The whole minutes a line such as "About 14 minutes left" names. */
const minutesIn = (text: string | null): number => Number(/About (\d+) minutes?/.exec(text ?? '')?.[1] ?? Number.NaN);
const level = (page: Page): Locator => page.getByTestId('level-check-L1');
const project = (page: Page): Locator => page.getByTestId('capstone-L1');

/** Waits for question `n`, types its answer by keyboard and presses "Save this answer" by keyboard. */
async function answerByKeyboard(page: Page, n: number): Promise<void> {
  const q = page.getByTestId('exam-question');
  await expect(q).toContainText(`Question ${n} of 4`);
  const text = (await q.textContent()) ?? '';
  if (await q.getByLabel('Final answer').count()) {
    await q.getByLabel('Your working').focus();
    await page.keyboard.type('Ten percent first, then build up to it.');
    await q.getByLabel('Final answer').focus();
    await page.keyboard.type(percent(text));
  } else {
    await q.getByLabel('Your answer').focus();
    await page.keyboard.press('Control+A');
    await page.keyboard.type(text.includes('Type the missing word') ? 'Personalized' : FULL);
  }
  await tabTo(page, 'exam-answer');
  await page.keyboard.press('Enter');
}

test('a sitting that is left is come back to with less time and finished; a given-up sitting closes its exam; a project’s draft survives a reload', async ({ page }) => {
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const skillId = await examOnOffer(page, 'Loose Ends Exam', 'Fractions of a recipe');

  // ---- The exam is written from its card; the card says before the start that it is sat once ----
  await page.goto(`/skills/${skillId}#exams`);
  await page.reload();
  await press(page, level(page), 'exam-prepare');
  await expect(level(page).getByTestId('exam-start')).toBeVisible({ timeout: 90_000 });
  await expect(level(page).getByTestId('exam-one-sitting')).toHaveText('A written exam is sat once. If you leave the page you come back to the same sitting, where you left it.');
  await seen(page, 'exam-ready', level(page), 'the exam card before the start');

  // ---- A first sitting, given up by keyboard ----
  await press(page, level(page), 'exam-start');
  await expect(page.getByTestId('exam-question')).toContainText('Question 1 of 4');
  const givenUpId = new URL(page.url()).pathname.split('/').pop()!;
  const main = page.locator('main');
  await expect(main).toContainText('If you leave, you come back to this same sitting.');
  await press(page, main, 'exam-abandon');
  await expect(page.getByTestId('exam-abandon-ask')).toContainText('Give this sitting up? It ends here for good. Nothing is graded and nothing counts against you, but this exam can’t be sat again');
  await seen(page, 'exam-give-up-ask', main, 'the sitting with "give up" asked');
  // "Keep going" keeps it; asked again and confirmed, it is over.
  await press(page, main, 'exam-abandon-cancel');
  await expect(page.getByTestId('exam-abandon-ask')).toHaveCount(0);
  await press(page, main, 'exam-abandon');
  await press(page, main, 'exam-abandon-confirm');
  await expect(page.getByTestId('exam-given-up')).toContainText('You gave this sitting up');
  await expect(page.getByTestId('exam-given-up')).toContainText('Nothing was graded and nothing counts against you. This exam is closed.');
  await seen(page, 'exam-given-up', main, 'the sitting once given up');
  // Nothing was graded: no receipt of an exam answer exists.
  expect(((await tables(page)).receipts ?? []).filter((r) => r.kind === 'exam')).toHaveLength(0);

  // ---- That exam is closed: the card offers a new one, and no way back into the old one ----
  await page.getByRole('link', { name: 'course page' }).click();
  await expect(level(page).getByTestId('exam-left')).toContainText('The last sitting ended with nothing to grade');
  await expect(level(page).getByTestId('exam-state-L1')).toHaveText('Closed with no result');
  await expect(level(page).getByTestId('exam-start')).toHaveCount(0);
  await seen(page, 'exam-closed', level(page), 'the exam card after a sitting was given up');
  const before = await api<{ error?: string }>(page, 'POST', `/api/skills/${skillId}/levels/L1/exam/start`, {});
  expect(before.error).toBe('There is no written exam to start right now.');
  await press(page, level(page), 'exam-retake');
  await expect(level(page).getByTestId('exam-start')).toBeVisible({ timeout: 90_000 });

  // ---- The second exam: started, one answer given and another begun, by keyboard ----
  await press(page, level(page), 'exam-start');
  await expect(page.getByTestId('exam-question')).toContainText('Question 1 of 4');
  const attemptId = new URL(page.url()).pathname.split('/').pop()!;
  expect(attemptId).not.toBe(givenUpId);
  const left = page.getByTestId('exam-time-left');
  const atStart = minutesIn(await left.textContent());
  expect(atStart).toBeGreaterThanOrEqual(14);
  await answerByKeyboard(page, 1);
  await expect(page.getByTestId('exam-position')).toHaveText('1 of 4 answered');
  await expect(page.getByTestId('exam-question')).toContainText('Question 2 of 4');
  const second = page.getByTestId('exam-question');
  const box = (await second.getByLabel('Final answer').count()) ? second.getByLabel('Your working') : second.getByLabel('Your answer');
  await box.focus();
  await page.keyboard.type('Half an answer');
  // The words are saved a moment after they are typed.
  await expect.poll(async () => JSON.stringify((await sittingOf(page, attemptId)).draft ?? null), { timeout: 15_000 }).toContain('Half an answer');
  const stored = await sittingOf(page, attemptId);

  // ---- The page is left: nothing is pressed, the learner just goes elsewhere, and six minutes pass ----
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await advanceMs(page, 6 * MIN);
  // Today and the course page both lead back to the sitting; neither offers a start.
  await page.reload();
  const line = page.getByTestId('today-exam-open');
  await expect(line).toBeVisible({ timeout: 30_000 });
  const today = await api<TodayDto>(page, 'GET', '/api/today');
  expect(today.exams).toMatchObject([{ subject: 'exam', kind: 'open', attemptId }]);
  expect(today.exams![0]!.minutesLeft).toBeLessThanOrEqual(atStart - 6);
  await seen(page, 'today-sitting-under-way', page.getByTestId('today-exams'), 'Today with a sitting under way');
  await page.goto(`/skills/${skillId}#exams`);
  await page.reload();
  await expect(level(page).getByTestId('exam-state-L1')).toHaveText('Under way');
  await expect(level(page).getByTestId('exam-start')).toHaveCount(0);

  // ---- Come back to, by keyboard: the same sitting, less time left, the same place, the same words ----
  await press(page, level(page), 'exam-open');
  await expect(page).toHaveURL(new RegExp(`/exam/${attemptId}$`));
  await expect(page.getByTestId('exam-position')).toHaveText('1 of 4 answered');
  await expect(page.getByTestId('exam-question')).toContainText('Question 2 of 4');
  await expect(box).toHaveValue('Half an answer');
  const back = minutesIn(await left.textContent());
  expect(back).toBeLessThanOrEqual(atStart - 6);
  expect(back).toBeGreaterThanOrEqual(atStart - 8);
  const again = await sittingOf(page, attemptId);
  expect(again.clock!.remainingMs).toBeLessThanOrEqual(stored.clock!.remainingMs - 6 * MIN);
  expect(again).toMatchObject({ id: attemptId, status: 'open', answered: 1, oneSitting: true, clock: { pause: { used: 0 } } });
  // Asking to start the exam gives the same sitting back: there is one sitting and no more.
  expect((await api<ExamSittingDto>(page, 'POST', `/api/skills/${skillId}/levels/L1/exam/start`, {})).id).toBe(attemptId);
  expect(((await tables(page)).exam_attempts ?? []).map((r) => [r.id, r.status]).sort()).toEqual([[attemptId, 'open'], [givenUpId, 'abandoned']].sort());
  await seen(page, 'sitting-come-back-to', main, 'the sitting after coming back to it');

  // ---- Finished by keyboard, handed in, and passed ----
  for (const n of [2, 3, 4]) await answerByKeyboard(page, n);
  await expect(page.getByTestId('exam-hand-in')).toBeVisible();
  await press(page, main, 'exam-submit');
  await expect(page.getByTestId('exam-passed')).toBeVisible({ timeout: 90_000 });
  expect((await checks(page, skillId))[0]).toMatchObject({ exam: { state: 'passed', sittings: 1, attemptId }, capstone: { state: 'offer' } });

  // ---- The project: its brief is written, and part of it is typed ----
  await page.goto(`/skills/${skillId}#exams`);
  await page.reload();
  await press(page, project(page), 'capstone-prepare');
  const text = project(page).getByTestId('capstone-text');
  await expect(text).toBeVisible({ timeout: 60_000 });
  const state = project(page).getByTestId('project-draft-state');
  await expect(state).toHaveAttribute('data-state', 'none');
  await expect(state).toContainText('What you write here is saved on this computer as you go');
  await seen(page, 'project-before-writing', project(page), 'the project before anything is written');
  await text.focus();
  await page.keyboard.type('My example is a soup recipe for six people.');
  // It says it is saved, and the server holds it.
  await expect(state).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  await expect(state).toContainText('Saved on this computer. It stays here until you hand it in');
  expect((await checks(page, skillId))[0]!.capstone.brief!.handIn.draft).toEqual({ text: 'My example is a soup recipe for six people.' });
  await seen(page, 'project-draft-saved', project(page), 'the project with a draft kept');

  // ---- The page is reloaded: the draft is there, and says so ----
  await page.reload();
  await expect(text).toHaveValue('My example is a soup recipe for six people.', { timeout: 30_000 });
  await expect(state).toHaveAttribute('data-state', 'saved');
  // Going to another page of the app and coming back, with no reload, shows it too.
  await text.focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' I halve it for three, so every amount is divided by two, and I check one of them by multiplying back.');
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByTestId('today-exams')).toBeVisible({ timeout: 30_000 });
  await page.goBack();
  await expect(text).toHaveValue(/^My example is a soup recipe for six people\. I halve it for three.*multiplying back\.$/, { timeout: 30_000 });
  // No model was sent the draft: nothing that was sent holds its words.
  const sentSoFar = JSON.stringify((await tables(page)).ai_call_log ?? []);
  expect(sentSoFar).not.toContain('soup recipe');

  // ---- Handed in by keyboard: it is read and passed, and the draft is gone ----
  await text.focus();
  await tabTo(page, 'capstone-submit');
  const [handed] = await Promise.all([page.waitForResponse((r) => r.url().includes('/capstone/submit')), page.keyboard.press('Enter')]);
  expect(handed.status()).toBe(200);
  const result = project(page).getByTestId('capstone-result');
  await expect(result).toContainText('Passed', { timeout: 60_000 });
  await expect(page.getByTestId('level-achieved')).toBeVisible();
  expect((await checks(page, skillId))[0]!.capstone.brief!.handIn.draft).toBeNull();
  expect(((await tables(page)).exams ?? []).map((r) => r.draft_json)).toEqual([null, null]);
  expect(errors).toEqual([]);
});

test('a course about SQL gets a project in SQL: run in the sandbox against the brief’s tables, kept as a draft, and handed in with the run', async ({ page }) => {
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const skillId = await examOnOffer(page, 'Loose Ends SQL', 'SQL queries for a bookshop');
  await examPassed(page, skillId);

  await page.goto(`/skills/${skillId}#exams`);
  await page.reload();
  await press(page, project(page), 'capstone-prepare');
  const card = project(page);
  const form = card.getByTestId('project-code-form');
  const editor = form.locator('.cm-content[data-testid="code-editor"]');
  await expect(editor).toBeVisible({ timeout: 60_000 });

  // ---- The brief says how it is handed in, and shows the tables: the ones a lesson of this level used ----
  await expect(card.getByTestId('project-how')).toContainText('As SQL, written in the app’s editor (up to 6,000 characters), about the tables shown below.');
  await form.getByTestId('project-tables').locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(form.getByTestId('project-tables')).toContainText('CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, year INTEGER);');
  await expect(form.getByTestId('project-tables')).toContainText('A run shows the rows of your last query.');
  await seen(page, 'sql-brief', card, 'the SQL project before anything is written');

  // ---- Written, kept, and still there after a reload ----
  const QUERIES = ['-- every book, oldest first', 'SELECT title, year FROM books ORDER BY year;', '-- how many books there are', 'SELECT COUNT(*) FROM books;'].join('\n');
  await editor.fill(QUERIES);
  const state = form.getByTestId('project-draft-state');
  await expect(state).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
  await page.reload();
  await expect(editor).toBeVisible({ timeout: 60_000 });
  await expect(editor).toContainText('SELECT COUNT(*) FROM books;');
  await expect(state).toHaveAttribute('data-state', 'saved');
  expect((await checks(page, skillId))[0]!.capstone.brief!.handIn.draft).toEqual({ code: QUERIES });

  // ---- Run in the real sandbox, by keyboard: Esc and Tab leave the editor, Enter presses Run ----
  await editor.focus();
  await page.keyboard.press('Escape');
  await tabTo(page, 'project-run-code');
  await page.keyboard.press('Enter');
  const run = form.getByTestId('project-run');
  await expect(run).toHaveAttribute('data-outcome', 'finished', { timeout: 120_000 });
  await expect(form.getByTestId('project-run-line')).toHaveText('Your SQL ran to the end.');
  // The rows of the last query, from the brief's own tables: three books.
  await expect(form.getByTestId('project-run-stdout')).toHaveText('Your last query gave 1 row:\n3');
  await expect(form.getByTestId('project-run-note')).toContainText('What this run gave is handed in with your SQL, as your own run.');
  await expect(page.locator('iframe[data-testid="code-sandbox"]')).toHaveCount(1);
  await seen(page, 'sql-run', card, 'the SQL project after a run');

  // A query that cannot run says so in the runner's own words, and is not a finished run.
  await editor.fill('SELECT title FROM nowhere;');
  await editor.focus();
  await page.keyboard.press('Escape');
  await tabTo(page, 'project-run-code');
  await page.keyboard.press('Enter');
  await expect(run).toHaveAttribute('data-outcome', 'error', { timeout: 60_000 });
  await expect(form.getByTestId('project-run-line')).toContainText('Your SQL stopped with an error: no such table: nowhere');
  // Put back and run again: every run starts from the brief's tables afresh.
  await editor.fill(QUERIES);
  await editor.focus();
  await page.keyboard.press('Escape');
  await tabTo(page, 'project-run-code');
  await page.keyboard.press('Enter');
  await expect(run).toHaveAttribute('data-outcome', 'finished', { timeout: 60_000 });

  // ---- Handed in by keyboard, with the run ----
  await editor.focus();
  await page.keyboard.press('Escape');
  await tabTo(page, 'project-code-submit');
  const [handed] = await Promise.all([page.waitForResponse((r) => r.url().includes('/capstone/submit')), page.keyboard.press('Enter')]);
  expect(handed.status()).toBe(200);
  expect(handed.request().postDataJSON()).toMatchObject({ handIn: { type: 'capstone_code', language: 'sql', code: QUERIES, run: { outcome: 'finished', stdout: 'Your last query gave 1 row:\n3', error: null } } });

  // ---- The result: in words, with the SQL and its run, and no score; the draft is gone ----
  const result = card.getByTestId('capstone-result');
  await expect(result).toContainText('Passed', { timeout: 60_000 });
  await expect(result).toContainText('The SQL you handed in');
  await expect(result.getByTestId('project-run-stdout')).toHaveText('Your last query gave 1 row:\n3');
  await expect(result).toContainText('The graders were shown this as your own run. The app did not run your SQL.');
  await expect(result).not.toContainText(/\d+ (?:of|out of) \d+|points|%/i);
  await expect(page.getByTestId('level-achieved')).toBeVisible();
  await seen(page, 'sql-passed', card, 'the SQL project once passed');
  const all = await tables(page);
  expect((all.exams ?? []).map((r) => r.draft_json)).toEqual([null, null]);
  // The stored brief carries the tables it ran against, copied from the lesson they come from.
  const stored = (all.content_versions ?? []).find((r) => r.kind === 'capstone' && r.status === 'published')!;
  expect(JSON.parse(String(stored.body_json)).capstone.deliverable).toMatchObject({ kind: 'code', language: 'sql', setup_sql: expect.stringContaining('CREATE TABLE books') });
  expect(errors).toEqual([]);
});
