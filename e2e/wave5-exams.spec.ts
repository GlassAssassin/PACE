import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// Pausing a timed exam, a sitting that runs out with nobody looking, the project and the retake
// on Today, and "Not now" on a transfer question's own page. Runs after the other files, on the
// same server in Demo mode, with its own profile and course. The exam's clock is the server's, so
// the test moves the server's clock rather than waiting. Set PACE_PAUSE_SHOTS to a folder to save
// a screenshot of each new or changed screen, at 1360 and 390 wide, light and dark.
const SHOTS = process.env.PACE_PAUSE_SHOTS;
const SKILL = 'Percentages and tips';
const MIN = 60_000;

async function openAs(page: Page, name: string) {
  await page.goto('/');
  const picker = page.getByTestId('profile-picker');
  const welcome = page.getByRole('heading', { name: 'Welcome to PACE' });
  await expect(picker.or(welcome)).toBeVisible({ timeout: 30_000 });
  if (await welcome.isVisible()) {
    if ((await page.getByTestId('toggle-demo').textContent())?.includes('Use Demo mode')) await page.getByTestId('toggle-demo').click();
    await expect(page.getByText('Demo mode is on')).toBeVisible();
  } else {
    await page.getByRole('button', { name: 'Add a profile' }).click();
  }
  await page.getByPlaceholder('What should the app call you?').fill(name);
  await page.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
}

/** Calls the app's own API from inside the page, as the profile the window is using. */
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

const VIEWS = [[1360, 900, 'light'], [390, 844, 'dark'], [390, 844, 'light'], [1360, 900, 'dark']] as const;

/** One screen in both widths and both themes. */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, scheme] of VIEWS) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.jpg`), type: 'jpeg', quality: 80, fullPage: true });
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

/**
 * The accessibility checks of `e2e/a11y.ts` on one part of a screen, at both widths and in both
 * themes: contrast, names, target sizes, structure, nothing spilling sideways. The two checks that
 * belong to interactive widgets only (a state description and a text alternative) are left out.
 */
async function accessible(page: Page, part: Locator, what: string) {
  for (const [width, height, scheme] of VIEWS) {
    await page.setViewportSize({ width, height });
    // Colors ease from one theme to the other; they are measured once they have settled.
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    await expect(part).toBeVisible();
    const problems = (await staticProblems(part)).filter((p) => p !== 'no text description of the state' && p !== 'no text alternative');
    expect(problems, `${what} at ${width} ${scheme}`).toEqual([]);
    await expectNamedControls(part, `${what} at ${width} ${scheme}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}: sideways scroll`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

interface StepLike {
  type: string;
  phase?: string;
  attempts?: unknown[];
  text?: string | null;
  canContinue?: boolean;
  problem?: { stem: string } | null;
  exercise?: { type: string; prompt_md: string };
}
interface PlayLike {
  view: { completed: boolean; steps: StepLike[] } | null;
  error?: string;
}
interface SkillLike {
  lessons: { id: string; status: string; levelKey: string }[];
}
interface ReviewLike {
  id: string;
  view: { completed: boolean; current: { phase: string; input: string; prompt_md: string } | null };
  error?: string;
}
interface SittingLike {
  id: string;
  status: string;
  answered: number;
  question: { number: number } | null;
  clock: { remainingMs: number; pause: { paused: boolean; canPause: boolean; used: number; leftMs: number; pausedMs: number } } | null;
  draft: { response: { text: string } } | null;
}
interface JobLike {
  kind: string;
  status: string;
}

const FULL = 'It holds because the same rate applies to every hundred in the number.';
const percent = (stem: string): string => {
  const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(stem);
  return m ? String((Number(m[1]) * Number(m[2])) / 100) : '0';
};

/** Takes a lesson to its end over the API, the way a learner who knows the material would. */
async function finishLesson(page: Page, lessonId: string) {
  let dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/start`, {});
  for (let i = 0; i < 300 && dto.view && !dto.view.completed; i++) {
    const step = dto.view.steps.at(-1)!;
    let action: Record<string, unknown>;
    if (step.type === 'read' || step.type === 'explain') action = { type: 'continue' };
    else if (step.type === 'predict') action = step.attempts?.length ? { type: 'continue' } : { type: 'commit', text: 'a first guess' };
    else if (step.type === 'self_explain' || step.type === 'analogy') action = step.text === null ? { type: 'commit', text: FULL } : { type: 'continue' };
    else if (step.type === 'exercise') action = step.canContinue ? { type: 'continue' } : { type: 'tell' };
    else if (step.type === 'ladder') action = step.canContinue ? { type: 'continue' } : step.problem ? { type: 'ladder_answer', text: percent(step.problem.stem) } : { type: 'ladder_step', text: 'a guess' };
    else if (step.phase === 'graded') action = { type: 'continue' };
    else if (step.phase === 'confidence') action = { type: 'confidence', value: 70 };
    else if (step.phase === 'grading') action = { type: 'regrade' };
    else if (step.exercise?.type === 'worked_problem') action = { type: 'answer', response: { type: 'worked_problem', text: 'ten percent first, then build up', final: percent(step.exercise.prompt_md) } };
    else action = { type: 'answer', response: { type: step.exercise?.type ?? 'free_recall', text: FULL } };
    dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/act`, { action });
    if (dto.error) throw new Error(dto.error);
  }
  expect(dto.view?.completed).toBe(true);
}

/** Answers every review that is due, in full, over the API. Returns how many there were. */
async function reviewAll(page: Page): Promise<number> {
  let dto = await api<ReviewLike>(page, 'POST', '/api/reviews/start', { mode: 'standard', minutes: 60 });
  if (dto.error || !dto.view) return 0;
  let answered = 0;
  for (let i = 0; i < 80 && !dto.view.completed; i++) {
    const item = dto.view.current!;
    let action: Record<string, unknown>;
    if (item.phase === 'answer') {
      action = { type: 'answer', text: item.input === 'number' ? percent(item.prompt_md) : FULL };
      answered++;
    } else if (item.phase === 'confidence') action = { type: 'confidence', value: 70 };
    else action = { type: 'continue' };
    dto = await api<ReviewLike>(page, 'POST', `/api/reviews/${dto.id}/act`, { action });
    if (dto.error) throw new Error(dto.error);
  }
  return answered;
}

/** Moves the server's clock on. The browser's own clock is left alone. */
const advanceMs = (page: Page, ms: number) => api(page, 'POST', '/api/test/clock', { advanceDays: ms / 86_400_000 });

/** Waits for question `n` to be the one on screen, then answers it in full, whatever kind it is. */
async function answerInFull(page: Page, n: number) {
  const q = page.getByTestId('exam-question');
  await expect(q).toContainText(`Question ${n} of 4`);
  const text = (await q.textContent()) ?? '';
  if (await q.getByLabel('Final answer').count()) {
    await q.getByLabel('Your working').fill('Ten percent first, then build up to it.');
    await q.getByLabel('Final answer').fill(percent(text));
  } else if (text.includes('Type the missing word')) await q.getByLabel('Your answer').fill('Personalized');
  else await q.getByLabel('Your answer').fill(FULL);
  await page.getByTestId('exam-answer').click();
}

/** The whole minutes a line such as "About 14 minutes left" names. */
const minutesIn = (text: string | null): number => Number(/About (\d+) minutes?/.exec(text ?? '')?.[1] ?? Number.NaN);

test('a timed exam is paused and resumed, runs out with its page closed, and Today follows the retake and the project', async ({ page }) => {
  test.setTimeout(600_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await openAs(page, 'Pauser');
  // The suite uses more than a day's default allowance of AI calls (Demo calls count); see the exams test.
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
  const skill = () => api<SkillLike>(page, 'GET', `/api/skills/${skillId}`);
  const sitting = (id: string) => api<SittingLike>(page, 'GET', `/api/exams/${id}`);
  const today = page.getByRole('link', { name: 'Today', exact: true }).first();
  const course = async () => {
    await page.getByRole('link', { name: 'Skills', exact: true }).click();
    await page.getByRole('link', { name: new RegExp(SKILL) }).first().click();
  };

  // Every lesson of the first level, taken over the API, then reviewed three days on: the level is mastered.
  for (const lesson of (await skill()).lessons.filter((l) => l.levelKey === 'L1')) {
    if (lesson.status !== 'ready') {
      await api(page, 'POST', `/api/skills/${skillId}/lessons/${lesson.id}/generate`, {});
      await expect.poll(async () => (await skill()).lessons.find((l) => l.id === lesson.id)!.status, { timeout: 30_000 }).toBe('ready');
    }
    await finishLesson(page, lesson.id);
  }
  await advanceMs(page, 3.01 * 1440 * MIN);
  expect(await reviewAll(page)).toBe(4);

  // ---- Before the start: how it can be paused is said with the time allowed ----
  await page.reload();
  const level = page.getByTestId('level-check-L1');
  await level.getByTestId('exam-prepare').click();
  await expect(level.getByTestId('exam-start')).toBeVisible({ timeout: 30_000 });
  await expect(level.getByTestId('exam-time-allowed')).toContainText('This exam is timed. You have 15 minutes from the moment you start.');
  await expect(level.getByTestId('exam-time-allowed')).toContainText('You can pause it twice, for up to 10 minutes in all, and you can hide the clock while you work.');
  await accessible(page, level, 'the exam card before the start');
  await shot(page, 'exam-before-start');
  await level.getByTestId('exam-start').click();

  // ---- The sitting: a pause is one of the clock's two controls ----
  const clock = page.getByTestId('exam-clock');
  const left = page.getByTestId('exam-time-left');
  const question = page.getByTestId('exam-question');
  const exam = page.locator('main');
  await expect(question).toContainText('Question 1 of 4');
  const attemptId = new URL(page.url()).pathname.split('/').pop()!;
  expect(await expectKeyboardReach(page, clock, 'the clock')).toBe(2);
  await expect(exam).toContainText('The clock keeps running if you close this page. You can pause twice: about 10 minutes of pause left.');
  await answerInFull(page, 1);
  await expect(question).toContainText('Question 2 of 4');
  await expect(question).toContainText('Type the missing word');
  const before = minutesIn(await left.textContent());
  expect(before).toBeGreaterThanOrEqual(14);

  // ---- Pausing, by keyboard: what was just typed is saved first, then the question is gone ----
  // Typed and paused at once, well inside the second the page waits before saving by itself.
  await question.getByLabel('Your answer').fill('personalised');
  // The pause is held up on its way for a moment: until it is answered, nothing more can be typed, so no word can fall between the two.
  await page.route('**/api/exams/*/pause', async (route) => {
    await new Promise((done) => setTimeout(done, 1200));
    await route.continue();
  });
  await page.getByTestId('exam-pause').focus();
  await page.keyboard.press('Enter');
  await expect(question.getByLabel('Your answer')).toBeDisabled();
  await expect(page.getByTestId('exam-answer')).toBeDisabled();
  const paused = page.getByTestId('exam-paused');
  await expect(paused).toBeVisible();
  await page.unroute('**/api/exams/*/pause');
  await expect(question).toHaveCount(0);
  await expect(exam).not.toContainText('Type the missing word');
  // The keyboard is on the way back, and the pause is said once, politely.
  await expect(page.getByTestId('exam-resume')).toBeFocused();
  await expect(page.getByTestId('exam-clock-said')).toHaveText('Paused. The clock is stopped and the questions are hidden.');
  await expect(left).toHaveText(new RegExp(`^Paused\\. About (${before}|${before - 1}) minutes left$`));
  await expect(page.getByTestId('exam-pause-left')).toContainText(/About (9|10) minutes of pause left\. When it runs out, the clock starts again by itself/);
  await expect(page.getByTestId('exam-pause-left')).toContainText('After this one you can pause once more.');
  // The server does not send the question while the sitting is paused, and nothing more can be paused.
  expect(await sitting(attemptId)).toMatchObject({ status: 'open', answered: 1, question: null, clock: { pause: { paused: true, canPause: false, used: 1 } } });
  await expect(page.getByTestId('exam-pause')).toHaveCount(0);
  expect(await expectKeyboardReach(page, paused, 'the paused exam')).toBe(1);
  await accessible(page, exam, 'the paused exam');
  await shot(page, 'exam-paused');

  // Three minutes pass on the server. A reload shows the same time on the exam's clock, and less pause.
  await advanceMs(page, 3 * MIN);
  await page.reload();
  await expect(paused).toBeVisible();
  await expect(left).toHaveText(new RegExp(`^Paused\\. About (${before}|${before - 1}) minutes left$`));
  await expect(page.getByTestId('exam-pause-left')).toContainText(/About [67] minutes of pause left/);

  // ---- Today says it is paused, and how much is on its clock ----
  await today.click();
  const lines = page.getByTestId('today-exams');
  await expect(page.getByTestId('today-exam-open')).toContainText(`Your Foundations exam for ${SKILL} is paused.`);
  await expect(page.getByTestId('today-exam-open')).toContainText(new RegExp(`About (${before}|${before - 1}) minutes are left on its clock\\. The clock starts again when you carry on, or by itself when the pause time runs out\\.`));
  await accessible(page, lines, 'the line for a paused sitting');
  await shot(page, 'today-exam-paused');
  await page.getByTestId('today-exam-open').click();
  await expect(paused).toBeVisible();

  // ---- Carrying on, by keyboard: the question and the words are back, with the time that was left ----
  await expect(page.getByTestId('exam-resume')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(question).toContainText('Question 2 of 4');
  await expect(question.getByLabel('Your answer')).toHaveValue('personalised');
  await expect(question).toBeFocused();
  await expect(page.getByTestId('exam-clock-said')).toHaveText('The clock is running again.');
  await expect(left).toHaveText(new RegExp(`^About (${before}|${before - 1}) minutes left$`));
  await expect(exam).toContainText(/You can pause once more: about [67] minutes of pause left\./);
  expect((await sitting(attemptId)).clock!.pause).toMatchObject({ paused: false, canPause: true, used: 1 });
  await shot(page, 'exam-resumed');

  // ---- A pause that runs out: the clock starts again by itself, and the page shows the question again unasked ----
  await page.getByTestId('exam-pause').click();
  await expect(paused).toBeVisible();
  await expect(page.getByTestId('exam-pause-left')).toContainText('This is the last pause of this sitting.');
  // The server's clock moves to five seconds before the pause time ends; the page is told, and counts those seconds down.
  const pauseLeft = (await sitting(attemptId)).clock!.pause.leftMs;
  await advanceMs(page, pauseLeft - 5_000);
  await page.reload();
  await expect(page.getByTestId('exam-pause-left')).toContainText('Less than a minute of pause left');
  await expect(question).toContainText('Question 2 of 4', { timeout: 30_000 });
  await expect(paused).toHaveCount(0);
  await expect(question.getByLabel('Your answer')).toHaveValue('personalised');
  // Both pauses and all ten minutes are used: there is no pause control any more, and the page says so.
  await expect(page.getByTestId('exam-pause')).toHaveCount(0);
  await expect(exam).toContainText('Its pauses are used up.');
  expect((await sitting(attemptId)).clock!.pause).toMatchObject({ paused: false, canPause: false, used: 2, leftMs: 0, pausedMs: 10 * MIN });
  expect(await expectKeyboardReach(page, clock, 'the clock with no pause left')).toBe(1);
  await accessible(page, exam, 'the exam after its pauses');

  // ---- The time runs out with the exam page closed: the server hands the sitting in by itself ----
  await answerInFull(page, 2);
  await expect(question).toContainText('Question 3 of 4');
  // A page that reads nothing about exams. From here until the result, nothing asks the server about this sitting.
  await page.goto('/progress');
  await expect(page.getByRole('heading', { name: 'Progress', exact: true })).toBeVisible();
  const gradeJobs = async () => (await api<JobLike[]>(page, 'GET', '/api/jobs')).filter((j) => j.kind === 'exam.grade');
  expect(await gradeJobs()).toEqual([]);
  const remaining = (await sitting(attemptId)).clock!.remainingMs;
  expect(remaining).toBeGreaterThan(0);
  await advanceMs(page, remaining + 16_000);
  // The server's own timer finds it, hands it in and has it graded.
  await expect.poll(async () => (await gradeJobs()).map((j) => j.status), { timeout: 40_000 }).toEqual(['succeeded']);
  // Today's first word about it is that a result is ready.
  await today.click();
  await expect(page.getByTestId('today-exam-result')).toContainText(`The result of your Foundations exam for ${SKILL} is ready.`);
  await page.getByTestId('today-exam-result').click();
  await expect(page.getByTestId('exam-timed-out')).toContainText('The time ran out, so the exam was handed in as it stood');
  await expect(page.getByTestId('exam-timed-out')).toContainText('2 questions had no answer by then');
  await expect(page.getByTestId('exam-failed')).toContainText('2 of 4 answers were fully right, for 50 out of 100');
  await expect(page.getByTestId('exam-item-2')).toContainText('Personalized');
  await expect(page.getByTestId('exam-item-3')).toContainText('Not reached before the time ran out.');
  // How often and how long it was paused is on the record.
  await expect(page.getByTestId('exam-time-rule')).toContainText('Time allowed: 15 minutes. The clock handed this sitting in.');
  await expect(page.getByTestId('exam-pause-record')).toHaveText('You paused twice, for about 10 minutes in all. The clock stood still meanwhile.');
  await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
  await accessible(page, exam, 'the result of a sitting that was paused');
  await shot(page, 'exam-result-after-pauses');

  // ---- Today offers a new exam once, with no word about how the last one went ----
  await today.click();
  const retake = page.getByTestId('today-exam-retake');
  await expect(retake).toContainText(`A new Foundations exam for ${SKILL} can be written whenever you’re ready.`);
  await expect(retake).toContainText('It will have new questions. There is no hurry.');
  await expect(lines.getByRole('listitem')).toHaveCount(1);
  await expect(lines).not.toContainText(/passed|failed|out of 100|score|overdue|streak/i);
  await accessible(page, lines, 'the offer of a new exam');
  await shot(page, 'today-exam-retake');
  // Quick mode is reviews only.
  await page.getByRole('radio', { name: 'Quick' }).click();
  await expect(lines).toHaveCount(0);
  await page.getByRole('radio', { name: 'Standard' }).click();
  // By keyboard: the way to the exam first, then "Not now".
  await page.getByTestId('today-retake-open').focus();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('today-retake-later')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(lines).toHaveCount(0);
  // It is not offered again, now or later.
  await advanceMs(page, 2 * 1440 * MIN);
  await page.reload();
  await expect(page.getByTestId('today-reviews')).toBeVisible();
  await expect(lines).toHaveCount(0);
  // The course page still has it: Today was only not pressing.
  await course();
  await expect(page.getByTestId('exam-state-L1')).toHaveText('Not passed yet');
  await level.getByTestId('exam-retake').click();
  await expect(level.getByTestId('exam-start')).toBeVisible({ timeout: 30_000 });

  // ---- The new exam, passed: from here Today follows the level's project ----
  await level.getByTestId('exam-start').click();
  await expect(question).toContainText('Demo exam 2');
  // A new sitting has its pauses again.
  await expect(page.getByTestId('exam-pause')).toBeVisible();
  const second = new URL(page.url()).pathname.split('/').pop()!;
  await answerInFull(page, 1);
  await expect(question).toContainText('Question 2 of 4');
  // Paused and carried on with from another window: this page does not know of it yet. What is typed here next
  // is first refused as a save from before the pause; the page then asks the server, catches up, and saves it.
  await api(page, 'POST', `/api/exams/${second}/pause`, {});
  await api(page, 'POST', `/api/exams/${second}/resume`, {});
  await question.getByLabel('Your answer').fill('typed in a window that was behind');
  await expect.poll(async () => (await sitting(second)).draft?.response.text ?? '', { timeout: 20_000 }).toBe('typed in a window that was behind');
  await expect(exam).toContainText('You can pause once more');
  // A pause that reaches the server while its answer is lost on the way back: the page asks, and shows the pause.
  await page.route('**/api/exams/*/pause', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await page.getByTestId('exam-pause').click();
  await expect(paused).toBeVisible();
  await page.unroute('**/api/exams/*/pause');
  expect((await sitting(second)).clock!.pause).toMatchObject({ paused: true, used: 2 });
  await page.getByTestId('exam-resume').click();
  await expect(question.getByLabel('Your answer')).toHaveValue('typed in a window that was behind');
  for (const n of [2, 3, 4]) await answerInFull(page, n);
  await page.getByTestId('exam-submit').click();
  await expect(page.getByTestId('exam-passed')).toContainText('One step is left for this level: a small project.', { timeout: 30_000 });
  await expect(page.getByTestId('exam-pause-record')).toHaveText('You paused twice, for less than a minute in all. The clock stood still meanwhile.');
  await today.click();
  await expect(page.getByTestId('today-project-offer')).toContainText(`Next for Foundations in ${SKILL}: a small project. Have its brief written whenever you like.`);
  await expect(lines.getByRole('listitem')).toHaveCount(1);
  await accessible(page, lines, 'the project line on Today');
  await shot(page, 'today-project-offer');
  // Followed with the keyboard alone, it lands on the level's card, where the brief is asked for.
  await page.getByTestId('today-project-offer').focus();
  await page.keyboard.press('Enter');
  await expect(level).toBeInViewport();
  await level.getByTestId('capstone-prepare').click();
  await today.click();
  await expect(page.getByTestId('today-project-writing').or(page.getByTestId('today-project-ready'))).toBeVisible();
  await expect(page.getByTestId('today-project-ready')).toContainText(`Your Foundations project for ${SKILL} is ready to start. Its brief is written. Work on it whenever suits you.`, { timeout: 30_000 });
  await shot(page, 'today-project-ready');

  // Handed in from elsewhere, thin: Today says it is being read, then that a result is ready, never how it went.
  await api(page, 'POST', `/api/skills/${skillId}/levels/L1/capstone/submit`, { text: 'A short note.' });
  await page.reload();
  await expect(page.getByTestId('today-project-result')).toContainText(`The result of your Foundations project for ${SKILL} is ready.`, { timeout: 30_000 });
  await expect(lines).not.toContainText(/passed|not yet|points|score/i);
  await shot(page, 'today-project-result');
  await page.getByTestId('today-project-result').click();
  await expect(page.getByTestId('capstone-result')).toContainText('Not yet: 4 of 8 points');
  // Seen. The project is still open, so Today says it is in progress.
  await today.click();
  await expect(page.getByTestId('today-project-open')).toContainText(`Your Foundations project for ${SKILL} is in progress. Add to it and hand it in again whenever you like.`);
  await accessible(page, lines, 'the line for a project in progress');
  await shot(page, 'today-project-in-progress');
  // Handed in again in full, on the course page: the level is done, and Today has nothing more to say about it.
  await page.getByTestId('today-project-open').click();
  await page.getByTestId('capstone-text').fill('I checked a real discount in a shop, worked it through step by step, and explained why the method fits.');
  await page.getByTestId('capstone-submit').click();
  await expect(page.getByTestId('level-achieved')).toBeVisible({ timeout: 30_000 });
  await today.click();
  await expect(page.getByTestId('today-reviews')).toBeVisible();
  await expect(lines).toHaveCount(0);

  // ---- "Not now" on a transfer question's own page ----
  // A question in a new setting is offered once a memory has held for weeks, through three or more reviews.
  await advanceMs(page, 7 * 1440 * MIN);
  expect(await reviewAll(page)).toBe(4);
  await advanceMs(page, 48 * 1440 * MIN);
  for (let round = 0; round < 4; round++) {
    await reviewAll(page);
    await advanceMs(page, 40 * 1440 * MIN);
  }
  await reviewAll(page);
  // The first look sends the question for its independent check; it is offered once that is back.
  const offered = async () => (await api<{ offer: { nodeKey: string } | null }>(page, 'GET', '/api/transfer/offer')).offer;
  await expect.poll(async () => (await offered()) !== null, { timeout: 30_000 }).toBe(true);
  const nodeKey = (await offered())!.nodeKey;
  await page.reload();
  await page.getByTestId('transfer-open').click();
  const transfer = page.getByTestId('transfer');
  await expect(transfer).toContainText('where outside this course');
  await expect(transfer).toContainText('“Not now” puts this question away for about a month. It is not an answer, and nothing is recorded.');
  // Something half-typed is not sent anywhere by "Not now".
  await page.getByTestId('transfer-text').fill('Half an answer.');
  expect(await expectKeyboardReach(page, transfer, 'the transfer question')).toBe(4);
  await accessible(page, exam, 'the transfer question with "Not now"');
  await shot(page, 'transfer-not-now-on-page');
  await page.getByTestId('transfer-not-now').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('transfer-put-away')).toContainText('Put away for now');
  await expect(page.getByTestId('transfer-put-away')).toContainText('This idea won’t be asked about in a new setting again for about a month');
  await expect(transfer).toHaveCount(0);
  await accessible(page, exam, 'the transfer question put away');
  await shot(page, 'transfer-put-away');
  // The same effect as on Today's card: this idea is no longer on offer, and no answer was stored.
  expect(await api<{ phase: string }>(page, 'GET', `/api/transfer/${skillId}/${nodeKey}`)).toMatchObject({ phase: 'closed' });
  expect((await offered())?.nodeKey).not.toBe(nodeKey);
  await page.getByTestId('transfer-put-away').getByRole('link', { name: 'Back to Today' }).click();
  await expect(page.getByTestId('today-reviews')).toBeVisible();
  // A day later it is still put away.
  await advanceMs(page, 1440 * MIN);
  expect((await offered())?.nodeKey).not.toBe(nodeKey);
});
