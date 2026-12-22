import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// Timed level exams and the exam lines on Today. Runs after the other files (alphabetical), on
// the same server in Demo mode, with its own profile and course. The exam's clock is the
// server's, so the test moves the server's clock rather than waiting. Set PACE_TIMED_SHOTS to a
// folder to save a screenshot of each new or changed screen (1360 light and 390 dark).
const SHOTS = process.env.PACE_TIMED_SHOTS;
const SKILL = 'Fractions and percentages';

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

/** Both sizes and themes of one screen: a wide light window and a phone-width dark one. */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, scheme] of [[1360, 900, 'light'], [390, 844, 'dark']] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.jpg`), type: 'jpeg', quality: 82, fullPage: true });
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
  for (const [width, height, scheme] of [[1360, 900, 'light'], [390, 844, 'dark'], [390, 844, 'light'], [1360, 900, 'dark']] as const) {
    await page.setViewportSize({ width, height });
    // Colors ease from one theme to the other; they are measured once they have settled.
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    await expect(part).toBeVisible();
    const problems = (await staticProblems(part)).filter((p) => p !== 'no text description of the state' && p !== 'no text alternative');
    expect(problems, `${what} at ${width} ${scheme}`).toEqual([]);
    await expectNamedControls(part, `${what} at ${width} ${scheme}`);
    // The page itself never scrolls sideways.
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
  clock: { allowedMinutes: number; remainingMs: number } | null;
  draft: { itemId: string; response: { text: string } } | null;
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
const MIN = 60_000;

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

test('a level exam is offered on Today, sat against the server’s clock, handed in when the time ends, and followed from Today to its result', async ({ page, context }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await openAs(page, 'Timekeeper');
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
  const today = page.getByRole('link', { name: 'Today', exact: true });

  // Every lesson of the first level, taken over the API.
  for (const lesson of (await skill()).lessons.filter((l) => l.levelKey === 'L1')) {
    if (lesson.status !== 'ready') {
      await api(page, 'POST', `/api/skills/${skillId}/lessons/${lesson.id}/generate`, {});
      await expect.poll(async () => (await skill()).lessons.find((l) => l.id === lesson.id)!.status, { timeout: 30_000 }).toBe('ready');
    }
    await finishLesson(page, lesson.id);
  }
  // Taught, not yet mastered: Today says nothing about an exam.
  await today.click();
  await expect(page.getByTestId('today-reviews')).toBeVisible();
  await expect(page.getByTestId('today-exams')).toHaveCount(0);
  await advanceMs(page, 3.01 * 1440 * MIN);
  expect(await reviewAll(page)).toBe(4);

  // ---- Today offers the exam; it is written only when asked for ----
  await page.reload();
  const lines = page.getByTestId('today-exams');
  await expect(page.getByTestId('today-exam-offer')).toContainText(`You’re ready for the Foundations exam for ${SKILL}.`);
  await expect(lines.getByRole('listitem')).toHaveCount(1);
  await accessible(page, lines, 'the exam line on Today');
  await shot(page, 'today-exam-offer');
  // Quick mode is reviews only.
  await page.getByRole('radio', { name: 'Quick' }).click();
  await expect(lines).toHaveCount(0);
  await page.getByRole('radio', { name: 'Standard' }).click();
  // The line is reached and followed with the keyboard alone, and lands on the level's card.
  await page.getByTestId('today-exam-offer').focus();
  await page.keyboard.press('Enter');
  const level = page.getByTestId('level-check-L1');
  await expect(level).toBeInViewport();
  await expect(page.getByTestId('exam-state-L1')).toHaveText('Ready to be written');
  await level.getByTestId('exam-prepare').click();

  // While it is being written Today says so, and then that it is waiting: how many questions, and how long.
  await today.click();
  await expect(page.getByTestId('today-exam-writing').or(page.getByTestId('today-exam-ready'))).toBeVisible();
  await expect(page.getByTestId('today-exam-ready')).toContainText('is written and waiting. 4 questions, timed at 15 minutes. Start it whenever suits you.', { timeout: 30_000 });
  await shot(page, 'today-exam-ready');
  await page.getByTestId('today-exam-ready').click();

  // ---- Before the start: it is timed, and for how long ----
  await expect(level.getByTestId('exam-time-allowed')).toContainText('This exam is timed. You have 15 minutes from the moment you start.');
  await expect(level.getByTestId('exam-time-allowed')).toContainText('The clock keeps running if you close the page');
  await accessible(page, level, 'the exam card before the start');
  await shot(page, 'exam-before-start');
  await level.getByTestId('exam-start').click();

  // ---- The sitting, with its clock ----
  const clock = page.getByTestId('exam-clock');
  const left = page.getByTestId('exam-time-left');
  await expect(page.getByTestId('exam-question')).toContainText('Question 1 of 4');
  await expect(left).toHaveText(/^About 1[45] minutes left$/);
  await expect(page.getByTestId('exam-timed-note')).toContainText('This sitting is timed: 15 minutes in all');
  const attemptId = new URL(page.url()).pathname.split('/').pop()!;
  const exam = page.locator('main');
  await accessible(page, exam, 'the timed exam');
  // The clock and the question are worked with the keyboard alone, in order, with a visible focus.
  // Two controls: the pause, and hiding the time.
  expect(await expectKeyboardReach(page, clock, 'the clock')).toBe(2);
  expect(await expectKeyboardReach(page, page.getByTestId('exam-question'), 'the question')).toBeGreaterThanOrEqual(2);
  // The time is words, with no color of its own to carry a warning, and it is not a live region that chatters.
  expect(await left.evaluate((el) => el.closest('[aria-live]') === null)).toBe(true);
  await expect(page.getByTestId('exam-clock-said')).toHaveAttribute('aria-live', 'polite');
  await expect(page.getByTestId('exam-clock-said')).toHaveText('');
  await shot(page, 'exam-timed');

  // Hiding the clock: by keyboard, said in words, remembered across a reload, and undone the same way.
  await page.getByTestId('exam-clock-toggle').focus();
  await page.keyboard.press('Enter');
  await expect(left).toHaveText('The time is hidden');
  await expect(page.getByTestId('exam-clock-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('exam-clock-toggle')).toHaveText('Show the time');
  await shot(page, 'exam-clock-hidden');
  await page.reload();
  await expect(left).toHaveText('The time is hidden');
  await page.getByTestId('exam-clock-toggle').click();
  await expect(left).toHaveText(/^About 1[45] minutes left$/);

  // ---- The clock is the server's ----
  await answerInFull(page, 1);
  await expect(page.getByTestId('exam-question')).toContainText('Question 2 of 4');
  // A wrong clock on this computer changes nothing: the countdown never reads it.
  await page.evaluate(() => {
    const real = Date.now.bind(Date);
    Date.now = () => real() + 6 * 3_600_000;
  });
  await page.waitForTimeout(2500);
  await expect(left).toHaveText(/^About 1[45] minutes left$/);
  // The server's clock moved on by nine and a half minutes: a reload and a second tab both say what the server says.
  await advanceMs(page, 9.5 * MIN);
  await page.reload();
  await expect(left).toHaveText(/^About [45] minutes left$/);
  const other = await context.newPage();
  await other.setViewportSize({ width: 1360, height: 900 });
  await other.goto(`/exam/${attemptId}`);
  await expect(other.getByTestId('exam-time-left')).toHaveText((await left.textContent())!);
  await other.close();

  // ---- What is being typed is saved, and comes back ----
  const box = page.getByTestId('exam-question').getByLabel('Your answer');
  await box.fill('personalised');
  await expect.poll(async () => (await sitting(attemptId)).draft?.response.text ?? '', { timeout: 15_000 }).toBe('personalised');
  await page.reload();
  await expect(page.getByTestId('exam-question').getByLabel('Your answer')).toHaveValue('personalised');

  // ---- One minute left is said once, politely, even with the clock hidden ----
  await page.getByTestId('exam-clock-toggle').click();
  await expect(left).toHaveText('The time is hidden');
  let remaining = (await sitting(attemptId)).clock!.remainingMs;
  await advanceMs(page, remaining - 64_000);
  await page.reload();
  await expect(page.getByTestId('exam-clock-said')).toContainText('One minute left. When the time ends, what you have typed is handed in as it stands.', { timeout: 20_000 });
  await expect(left).toContainText('Less than a minute left');
  await expect(left).toContainText('what you have typed is handed in as it stands');
  await shot(page, 'exam-last-minute');

  // ---- Time up: the half-typed answer is handed in, and nothing after the deadline is taken ----
  remaining = (await sitting(attemptId)).clock!.remainingMs;
  await advanceMs(page, remaining + 2_000);
  // The page still believes it has most of a minute; asking the server again tells it otherwise.
  await page.reload();
  await expect(page.getByTestId('exam-time-up').or(page.getByTestId('exam-timed-out'))).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('exam-timed-out')).toContainText('The time ran out, so the exam was handed in as it stood', { timeout: 30_000 });
  await expect(page.getByTestId('exam-timed-out')).toContainText('2 questions had no answer by then');
  await expect(page.getByTestId('exam-failed')).toContainText('2 of 4 answers were fully right, for 50 out of 100');
  // What was typed for the second question was graded as its answer; the two after it were never reached.
  await expect(page.getByTestId('exam-item-2')).toContainText('personalised');
  await expect(page.getByTestId('exam-item-2')).toContainText('Got it');
  await expect(page.getByTestId('exam-item-3')).toContainText('Not reached before the time ran out.');
  await expect(page.getByTestId('exam-item-4')).toContainText('Not reached before the time ran out.');
  await expect(page.getByTestId('exam-time-rule')).toContainText('Time allowed: 15 minutes. The clock handed this sitting in.');
  // An unanswered question is not something to go back over.
  await expect(page.getByTestId('exam-revisit')).toHaveCount(0);
  // Each answer's full solution sits behind a disclosure; they are opened so that their text is measured too.
  await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
  await accessible(page, exam, 'the result of a sitting the clock handed in');
  await shot(page, 'exam-time-up-result');
  // A late answer over the API is refused.
  const late = await api<{ error?: string }>(page, 'POST', `/api/exams/${attemptId}/answer`, { itemId: 'x3', idk: true });
  expect(late.error).toContain('The time for this exam is up');

  // The result has been read, so Today says nothing more about it. What it says next, once, is that a new exam can be written (see wave5-exams.spec.ts).
  await today.click();
  await expect(page.getByTestId('today-reviews')).toBeVisible();
  await expect(page.getByTestId('today-exam-retake')).toBeVisible();
  await expect(lines).not.toContainText(/passed|failed|out of 100/i);
  await expect(page.getByText(/overdue|streak/i)).toHaveCount(0);

  // ---- A new exam, this time with extra time, followed from Today into the sitting and on to its result ----
  // "Extra time on anything timed" is ticked in the questionnaire, exactly as the learner would.
  const saved = await api<{ error?: string }>(page, 'POST', '/api/learning-profile/intake', {
    intake: {
      goals: 'Work out discounts in my head.',
      drivers: ['curiosity'],
      goal_orientation: 'mastery',
      daily_minutes: 30,
      focus_minutes: 25,
      tone: 'neutral',
      format_items: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`f${i + 1}`, 3])),
      structure: 'balanced',
      big_picture_first: true,
      momentum_lines: true,
      accommodations: ['extended_time'],
    },
  });
  expect(saved.error).toBeUndefined();
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByRole('link', { name: new RegExp(SKILL) }).first().click();
  await level.getByTestId('exam-retake').click();
  await expect(level.getByTestId('exam-start')).toBeVisible({ timeout: 30_000 });
  // Half as long again, rounded up, and said as such before the start.
  await expect(level.getByTestId('exam-time-allowed')).toContainText('You have 23 minutes from the moment you start, which includes your extra time.');
  await level.getByTestId('exam-start').click();
  await expect(page.getByTestId('exam-question')).toContainText('Demo exam 2');
  // The choice to hide the clock, made in the first sitting, is remembered for the next one.
  await expect(left).toHaveText('The time is hidden');
  await page.getByTestId('exam-clock-toggle').click();
  await expect(left).toHaveText(/^About 2[23] minutes left, with your extra time$/);
  await expect(page.getByTestId('exam-timed-note')).toContainText('23 minutes in all, including your extra time');
  await shot(page, 'exam-extra-time');
  const second = new URL(page.url()).pathname.split('/').pop()!;
  await answerInFull(page, 1);
  await expect(page.getByTestId('exam-question')).toContainText('Question 2 of 4');
  // Words typed a moment before leaving the page are saved on the way out.
  await page.getByTestId('exam-question').getByLabel('Your answer').fill('half a thought');
  // Leaving the page does not stop the clock, and Today says the sitting is under way and how long is left.
  await today.click();
  await expect.poll(async () => (await sitting(second)).draft?.response.text ?? '', { timeout: 10_000 }).toBe('half a thought');
  await expect(page.getByTestId('today-exam-open')).toContainText(`Your Foundations exam for ${SKILL} is under way.`);
  await expect(page.getByTestId('today-exam-open')).toContainText(/About 2[23] minutes are left on its clock\./);
  await accessible(page, lines, 'the line for a sitting under way');
  await shot(page, 'today-exam-open');
  // Quick mode still shows it: its clock is running.
  await page.getByRole('radio', { name: 'Quick' }).click();
  await expect(page.getByTestId('today-exam-open')).toBeVisible();
  await page.getByRole('radio', { name: 'Standard' }).click();
  // Five minutes pass on the server while the exam page is closed. Coming back shows the server's figure, not the one the page last had.
  await advanceMs(page, 5 * MIN);
  await page.getByTestId('today-exam-open').click();
  await expect(page).toHaveURL(new RegExp(`/exam/${second}$`));
  await expect(page.getByTestId('exam-question')).toContainText('Question 2 of 4');
  await expect(left).toHaveText(/^About 1[67] minutes left, with your extra time$/);
  await expect(page.getByTestId('exam-question').getByLabel('Your answer')).toHaveValue('half a thought');
  await answerInFull(page, 2);
  await answerInFull(page, 3);
  await answerInFull(page, 4);
  await expect(page.getByTestId('exam-hand-in')).toBeVisible();
  // Handed in from elsewhere (another window, say): Today says it is being graded, then that a result is ready, never how it went.
  await api(page, 'POST', `/api/exams/${second}/submit`, {});
  await page.goto('/');
  await expect(page.getByTestId('today-exam-result')).toContainText(`The result of your Foundations exam for ${SKILL} is ready.`, { timeout: 30_000 });
  await expect(lines).not.toContainText(/passed|failed|out of 100/i);
  await shot(page, 'today-exam-result');
  await page.getByTestId('today-exam-result').click();
  await expect(page.getByTestId('exam-passed')).toContainText('4 of 4 answers were fully right, for 100 out of 100');
  await expect(page.getByTestId('exam-time-rule')).toContainText('Time allowed: 23 minutes, including your extra time. You handed it in before the time ended.');
  await expect(page.getByTestId('exam-timed-out')).toHaveCount(0);
  // The exam is passed and its result read: the one line for this level is now about its project.
  await today.click();
  await expect(page.getByTestId('today-reviews')).toBeVisible();
  await expect(page.getByTestId('today-project-offer')).toBeVisible();
  await expect(lines.getByRole('listitem')).toHaveCount(1);
});
