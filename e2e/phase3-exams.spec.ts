import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// Runs after the Phase 1 and 2 files (alphabetical), on the same server in Demo mode. Like the
// reviews test, it moves the app's clock forward, here by several months. It makes its own
// profile and course. Set PACE_SHOTS to a folder to save screenshots of each screen as it goes.
const SHOTS = process.env.PACE_SHOTS;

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
  map: { levels: { units: { nodes: { key: string; state: string }[] }[] }[] };
}
interface ReviewLike {
  id: string;
  view: { completed: boolean; current: { phase: string; input: string; prompt_md: string } | null };
  error?: string;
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
const advance = (page: Page, days: number) => api(page, 'POST', '/api/test/clock', { advanceDays: days });

/** Waits for question `n` to be the one on screen, then answers it in full, whatever kind it is. */
async function answerInFull(page: Page, n: number) {
  const q = page.getByTestId('exam-question');
  // The question before it stays on screen, disabled, until its answer is saved.
  await expect(q).toContainText(`Question ${n} of 4`);
  const text = (await q.textContent()) ?? '';
  if (await q.getByLabel('Final answer').count()) {
    await q.getByLabel('Your working').fill('Ten percent first, then build up to it.');
    await q.getByLabel('Final answer').fill(percent(text));
  } else if (text.includes('Type the missing word')) await q.getByLabel('Your answer').fill('Personalized');
  else await q.getByLabel('Your answer').fill(FULL);
  await page.getByTestId('exam-answer').click();
}

test('a level exam is failed, retaken with new questions and passed; the project completes the level; the dashboard counts honestly as time passes', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  // Everything the server sends about exams, to check that no key reaches the browser before the result.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/exams/') || r.url().includes('/exam/start')) sent.push(await r.text().catch(() => ''));
  });
  const everSent = (text: string) => sent.some((body) => body.includes(text));

  await openAs(page, 'Examiner');
  // By now the suite has used most of the day's allowance of AI calls (150 by default, counted
  // in Demo mode too), and this test alone makes about seventy. The owner's own setting is raised
  // so grading is not paused half-way; the pause itself is covered by a route test.
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Discounts and percentages');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 30_000 });
  const skillId = new URL(page.url()).pathname.split('/').pop()!;
  const skill = () => api<SkillLike>(page, 'GET', `/api/skills/${skillId}`);

  // Every lesson of the first level, taken over the API. Each one after the first is written on request.
  let s = await skill();
  for (const lesson of s.lessons.filter((l) => l.levelKey === 'L1')) {
    if (lesson.status !== 'ready') {
      await api(page, 'POST', `/api/skills/${skillId}/lessons/${lesson.id}/generate`, {});
      await expect.poll(async () => (await skill()).lessons.find((l) => l.id === lesson.id)!.status, { timeout: 30_000 }).toBe('ready');
    }
    await finishLesson(page, lesson.id);
  }

  // Taught but not yet mastered: the exam is not open, and the page says what it is waiting for.
  await page.reload();
  const level = page.getByTestId('level-check-L1');
  await expect(page.getByTestId('exam-state-L1')).toHaveText('Not open yet');
  await expect(level).toContainText('4 taught, 0 mastered');
  await expect(level.getByTestId('exam-prepare')).toHaveCount(0);

  // Three days on, the first reviews are recalled and the ideas are mastered.
  await advance(page, 3.01);
  expect(await reviewAll(page)).toBe(4);
  s = await skill();
  expect(s.map.levels[0]!.units.flatMap((u) => u.nodes).filter((n) => n.state === 'mastered')).toHaveLength(4);
  await page.reload();
  await expect(page.getByTestId('exam-state-L1')).toHaveText('Ready to be written');

  // The exam is written, checked twice, and then waits.
  await level.getByTestId('exam-prepare').click();
  await expect(level.getByTestId('exam-start')).toBeVisible({ timeout: 30_000 });
  await expect(level).toContainText('4 questions');
  await expect(level).toContainText('80 out of 100 overall');
  await level.getByTestId('exam-start').click();

  // ---- A sitting that fails ----
  await expect(page.getByTestId('exam-question')).toContainText('Question 1 of 4');
  await expect(page.getByTestId('exam-position')).toHaveText('0 of 4 answered');
  await shot(page, 'exam-question');
  // "I don't know" three times, and one right answer: nothing on screen says how any of it went.
  await page.getByTestId('exam-idk').click();
  await answerInFull(page, 2);
  await expect(page.getByTestId('exam-question')).toContainText('Question 3 of 4');
  for (const word of ['Got it', 'Not yet', 'Partly there', 'Passed']) await expect(page.getByText(word, { exact: true })).toHaveCount(0);
  await page.getByTestId('exam-idk').click();
  await page.getByTestId('exam-idk').click();
  await expect(page.getByTestId('exam-hand-in')).toBeVisible();
  await expect(page.getByTestId('exam-position')).toHaveText('4 of 4 answered');
  // Up to the hand-in, no key, rubric, explanation or grade was sent.
  for (const secret of ['Personalized', 'model_answer_md', 'A complete answer states', 'States the central idea', 'a full explanation appears here', '"grade"']) expect(everSent(secret), secret).toBe(false);

  await page.getByTestId('exam-submit').click();
  await expect(page.getByTestId('exam-failed')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('exam-failed')).toContainText('1 of 4 answers were fully right, for 25 out of 100');
  await expect(page.getByTestId('exam-failed')).toContainText('A pass is 80 out of 100 overall');
  await expect(page.getByTestId('exam-revisit').getByRole('listitem')).toHaveCount(3);
  await expect(page.getByTestId('exam-components')).toContainText('Not reached');
  // Now the keys and explanations are there to learn from.
  await expect(page.getByTestId('exam-item-2')).toContainText('Got it');
  await expect(page.getByTestId('exam-item-1')).toContainText('I don’t know.');
  await shot(page, 'exam-fail');

  // ---- A retake: a new exam, taken with the keyboard alone for its first question ----
  await page.getByTestId('exam-revisit').locator('..').getByTestId('exam-retake').click();
  await expect(page.getByTestId('level-check-L1').getByTestId('exam-start')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('level-check-L1').getByTestId('exam-start').click();
  await expect(page.getByTestId('exam-question')).toContainText('Demo exam 2');
  await page.getByTestId('exam-question').getByLabel('Your answer').focus();
  await page.keyboard.type(FULL);
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('exam-answer')).toBeFocused();
  await page.keyboard.press('Enter');
  await answerInFull(page, 2);
  await answerInFull(page, 3);
  await answerInFull(page, 4);
  await page.getByTestId('exam-submit').click();
  await expect(page.getByTestId('exam-passed')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('exam-passed')).toContainText('4 of 4 answers were fully right, for 100 out of 100');
  await expect(page.getByTestId('exam-passed')).toContainText('One step is left for this level');
  await expect(page.getByTestId('exam-components')).toContainText('Reached');
  await shot(page, 'exam-pass');

  // ---- The project, then the level ----
  await page.getByRole('link', { name: 'Discounts and percentages' }).first().click();
  await expect(page.getByTestId('exam-state-L1')).toHaveText('Passed');
  await expect(page.getByTestId('level-achieved')).toHaveCount(0);
  await page.getByTestId('capstone-prepare').click();
  await expect(page.getByTestId('capstone-text')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('capstone-text').fill('Too short.');
  await page.getByTestId('capstone-submit').click();
  await expect(page.getByTestId('capstone-result')).toContainText('Not yet: 4 of 8 points', { timeout: 30_000 });
  await page.getByTestId('capstone-text').fill('I checked a real discount in a shop, worked it through step by step, and explained why the method fits the price.');
  await page.getByTestId('capstone-submit').click();
  await expect(page.getByTestId('level-achieved')).toContainText('Level achieved: Foundations', { timeout: 30_000 });
  await expect(page.getByTestId('capstone-result')).toContainText('Passed: 8 of 8 points');
  await shot(page, 'level-checks');

  // ---- The dashboard, as time passes ----
  await page.getByRole('link', { name: 'Progress', exact: true }).click();
  await expect(page.getByTestId('came-back')).toContainText('4 of 4');
  await expect(page.getByTestId('retention-7-headline')).toHaveText('Too soon to tell');
  // Day 12: the second reviews fall inside the 7-day window.
  await advance(page, 9);
  expect(await reviewAll(page)).toBe(4);
  await page.reload();
  await expect(page.getByTestId('retention-7-headline')).toHaveText('4 of 4 recalled');
  await expect(page.getByTestId('retention-30-headline')).toHaveText('Too soon to tell');
  // Day 60: the 30-day point has come and gone with no review near it. That is said, not guessed.
  await advance(page, 48);
  await page.reload();
  await expect(page.getByTestId('retention-30-headline')).toHaveText('Unmeasured');
  await expect(page.getByTestId('retention-30')).toContainText('Unmeasured: 4');
  await expect(page.getByTestId('retention-7-headline')).toHaveText('4 of 4 recalled');
  await expect(page.getByTestId('retention-90-headline')).toHaveText('Unmeasured');
  await expect(page.getByTestId('dashboard-overall')).not.toContainText('%');
  await expect(page.getByText(/streak|overdue/i)).toHaveCount(0);
  await shot(page, 'dashboard');
  // The same figures sit on the skill's own page.
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByRole('link', { name: /Discounts and percentages/ }).first().click();
  await expect(page.getByTestId('skill-retention')).toContainText('4 of 4 recalled');

  // ---- A question in a new setting, once the memories have settled ----
  for (let round = 0; round < 4; round++) {
    await reviewAll(page);
    await advance(page, 40);
  }
  await reviewAll(page);
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  // The first look sends the question for its independent check; it is offered once that is back.
  await expect
    .poll(async () => (await api<{ offer: unknown }>(page, 'GET', '/api/transfer/offer')).offer !== null, { timeout: 30_000 })
    .toBe(true);
  await page.reload();
  await page.getByTestId('transfer-open').click();
  await expect(page.getByTestId('transfer')).toContainText('where outside this course');
  await page.getByTestId('transfer-text').fill('Somewhere new.');
  await page.getByTestId('transfer-submit').click();
  await expect(page.getByTestId('transfer-confidence')).toBeVisible();
  await expect(page.getByTestId('transfer-result')).toHaveCount(0);
  await page.getByRole('button', { name: 'Half unsure' }).click();
  await expect(page.getByTestId('transfer-result')).toContainText('You remember it; it just doesn’t fire in a new setting yet.');
  await shot(page, 'transfer');
  await page.getByRole('link', { name: 'Progress', exact: true }).click();
  await expect(page.getByTestId('transfer-tally')).toContainText('0 of 1 try, 1 partly');

  // ---- "Not now" puts the next question away, and it stays away ----
  // With the first idea asked, the offer moves on to another one, once that has had its own check.
  await expect
    .poll(async () => (await api<{ offer: unknown }>(page, 'GET', '/api/transfer/offer')).offer !== null, { timeout: 30_000 })
    .toBe(true);
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByTestId('transfer-offer')).toBeVisible();
  await shot(page, 'transfer-not-now');
  await page.getByTestId('transfer-skip').click();
  await expect(page.getByTestId('transfer-offer')).toHaveCount(0);
  // The next day it is still not offered: a skip rests the idea for a month, as an answer does.
  await advance(page, 1);
  await page.reload();
  await expect(page.getByTestId('today-reviews')).toBeVisible();
  await expect(page.getByTestId('transfer-offer')).toHaveCount(0);
  expect((await api<{ offer: unknown }>(page, 'GET', '/api/transfer/offer')).offer).toBeNull();
  // Nothing was recorded as a try.
  await page.getByRole('link', { name: 'Progress', exact: true }).click();
  await expect(page.getByTestId('transfer-tally')).toContainText('0 of 1 try, 1 partly');
});
