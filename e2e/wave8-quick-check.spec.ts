import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// "Need more information", the written kind (`profile.probe`), in Demo mode: two short practice problems on ideas
// the learner already knows, written and reviewed in the background, offered on Today, and taken like a short
// lesson. The test makes its own profile and course and moves the app's clock.
// Set PACE_QUICK_CHECK_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_QUICK_CHECK_SHOTS;
const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;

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
  id: string;
  lessons: { id: string; status: string }[];
}
interface TodayLike {
  quickCheck: { probeId: string; started: boolean } | null;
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
    else if (step.phase === 'confidence') action = { type: 'confidence', value: null };
    else if (step.phase === 'grading') action = { type: 'regrade' };
    else if (step.exercise?.type === 'worked_problem') action = { type: 'answer', response: { type: 'worked_problem', text: 'ten percent first, then build up', final: percent(step.exercise.prompt_md) } };
    else action = { type: 'answer', response: { type: step.exercise?.type ?? 'free_recall', text: FULL } };
    dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/act`, { action });
    if (dto.error) throw new Error(dto.error);
  }
  expect(dto.view?.completed).toBe(true);
}

interface SittingLike {
  id: string;
  view: { current: { phase: string } | null };
  error?: string;
}
/** A whole ordinary review sitting over the API, every card answered in full with a "how sure" pick. */
async function reviewAll(page: Page) {
  let sitting = await api<SittingLike>(page, 'POST', '/api/reviews/start', { mode: 'standard', minutes: 30 });
  for (let i = 0; i < 60 && sitting.view.current; i++) {
    const phase = sitting.view.current.phase;
    const action = phase === 'answer' ? { type: 'answer', text: FULL } : phase === 'confidence' ? { type: 'confidence', value: 70 } : phase === 'grading' ? { type: 'regrade' } : { type: 'continue' };
    sitting = await api<SittingLike>(page, 'POST', `/api/reviews/${sitting.id}/act`, { action });
    if (sitting.error) throw new Error(sitting.error);
  }
  await api(page, 'POST', `/api/reviews/${sitting.id}/end`, {});
}

/** The screen checks every page gets: contrast and sizes, names on controls, the keyboard, no sideways scroll; at four sizes. */
async function checkScreen(page: Page, area: Locator, what: string, name: string, reach = true) {
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    const where = `${what} at ${width} ${scheme}`;
    // Nothing here is a widget: the checks that ask for a widget's state in words do not apply.
    expect((await staticProblems(area)).filter((p) => !/state description|text description of the state|text alternative/.test(p)), where).toEqual([]);
    await expectNamedControls(area, where);
    // A group of options is one stop for Tab (the arrow keys move inside it), which the stop-by-stop check can't count.
    // Those steps are taken by keyboard in the test itself instead.
    if (reach) await expectKeyboardReach(page, area, where);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(1);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await area.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.jpg`), type: 'jpeg', quality: 82 });
    }
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

const current = (page: Page): Locator => page.locator('[aria-current="step"]');
/** Presses a control with the keyboard alone. */
async function press(target: Locator, key = 'Enter') {
  await target.focus();
  await expect(target).toBeFocused();
  await target.press(key);
}

test('a written quick check is offered on Today, taken by keyboard with both kinds of help, and leaves reviews as they were', async ({ page }) => {
  test.setTimeout(300_000);
  await openAs(page, 'Prober');

  // The questionnaire, so the app has teaching questions it is trying to settle.
  const form = await api<{ form: { formatItems: { id: string }[] } }>(page, 'GET', '/api/learning-profile');
  const intake = { goals: 'A trip.', drivers: ['trip'], goal_orientation: 'mixed', daily_minutes: 30, focus_minutes: 25, tone: 'encouraging', format_items: Object.fromEntries(form.form.formatItems.map((i) => [i.id, 3])), structure: 'balanced', big_picture_first: true, momentum_lines: true, accommodations: [] };
  await api(page, 'POST', '/api/learning-profile/intake', { intake });

  // A course, and three lessons taken, so several ideas have been learned.
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Percentages and ratios');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await expect(page.getByTestId('start-lesson')).toBeVisible();
  const skillId = (await api<{ id: string }[]>(page, 'GET', '/api/skills'))[0]!.id;
  const skill = () => api<SkillLike>(page, 'GET', `/api/skills/${skillId}`);
  for (const index of [0, 1, 2]) {
    await expect.poll(async () => (await skill()).lessons[index]!.status, { timeout: 30_000 }).toBe('ready');
    await finishLesson(page, (await skill()).lessons[index]!.id);
  }

  // Nothing is offered in a learner's first two weeks, or while their lessons are settling things at a fair pace.
  const today = () => api<TodayLike>(page, 'GET', '/api/today?mode=standard&minutes=30');
  expect((await today()).quickCheck).toBeNull();
  await api(page, 'POST', '/api/test/clock', { advanceDays: 4 });
  await reviewAll(page);
  expect((await today()).quickCheck).toBeNull();

  // Sixteen quiet days on, Today has a check written in the background, on two ideas that have been reviewed.
  // It is offered only once it is written and reviewed.
  await api(page, 'POST', '/api/test/clock', { advanceDays: 16 });
  await expect.poll(async () => (await today()).quickCheck !== null, { timeout: 30_000 }).toBe(true);
  const calls = await api<{ taskId: string }[]>(page, 'GET', '/api/calls');
  expect(calls.filter((c) => c.taskId === 'profile.probe')).toHaveLength(1);
  const gradedBefore = calls.filter((c) => c.taskId === 'answer.grade').length;

  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await page.reload();
  const offer = page.getByTestId('today-quick-check');
  await expect(offer).toBeVisible({ timeout: 15_000 });
  await expect(offer).toContainText('Need more information');
  await expect(offer).toContainText('two short practice problems from Percentages and ratios');
  await expect(offer).toContainText('it counts as practice');
  // No score, no count of anything, and both ways out are there.
  await expect(offer).not.toContainText(/\d+%|points|score/i);
  await expect(offer.getByTestId('quick-check-skip')).toBeVisible();
  await checkScreen(page, offer, 'the offer on Today', 'today-offer');

  // Opened by keyboard: the page says what it is before anything starts, and "Not now" leaves it for later.
  await press(offer.getByTestId('quick-check-open'));
  const intro = page.getByTestId('check-intro');
  await expect(intro).toContainText('Need more information:');
  await expect(intro).toContainText('You can stop at any point');
  await expect(intro.getByRole('link', { name: 'Not now' })).toBeVisible();
  await checkScreen(page, intro, 'the check before it starts', 'check-intro');
  await press(page.getByTestId('start-check'));

  // Two ideas, each: a practice problem, met cold, and a question from memory. Nothing is taught first.
  const helps: string[] = [];
  for (const round of [1, 2]) {
    await expect(page.getByTestId('explain')).toHaveCount(0);
    // A wrong answer first, to meet the help. One problem gives its hints one at a time, the other its worked solution.
    const exercise = current(page).getByTestId('exercise');
    await expect(exercise).toBeVisible({ timeout: 15_000 });
    await exercise.getByLabel('The second statement').focus();
    await page.keyboard.press('Space');
    await press(current(page).getByTestId('check-answer'));
    await expect(current(page).getByTestId('attempt-result')).toContainText('That mixes up cause and effect');
    const worked = await exercise.getByText('Worked through').count();
    if (worked) {
      helps.push('worked_solution');
      await expect(exercise).toContainText('That leaves the first');
      await expect(current(page).getByTestId('hint')).toHaveCount(0);
    } else {
      helps.push('hint_ladder');
      await expect(exercise).not.toContainText('Worked through');
      await press(current(page).getByTestId('hint'));
      await expect(current(page).getByTestId('hints')).toContainText('Read each statement slowly');
      await checkScreen(page, current(page), 'a practice problem with a hint', 'check-hint', false);
      await exercise.getByLabel('The first statement').focus();
      await page.keyboard.press('Space');
      await press(current(page).getByTestId('check-answer'));
      await expect(exercise).toContainText('The answer');
    }
    if (worked) await checkScreen(page, current(page), 'a practice problem with its worked solution', 'check-worked', false);
    await press(current(page).getByTestId('continue'));

    // From memory: the earlier steps are out of sight, there is no hint and no way to be told.
    const verify = current(page).getByTestId('verify');
    await expect(verify).toBeVisible();
    await expect(page.getByTestId('recall-note')).toBeVisible();
    await expect(verify.getByTestId('hint')).toHaveCount(0);
    await expect(verify.getByTestId('tell')).toHaveCount(0);
    if (round === 1) await checkScreen(page, page.getByTestId('check-steps'), 'a question from memory', 'check-memory');
    await verify.getByLabel('Your answer').fill(FULL);
    await press(page.getByTestId('submit-verify'));
    await expect(page.getByTestId('confidence-row')).toBeVisible();
    await press(page.getByRole('button', { name: 'Pretty sure' }));
    await expect(page.getByTestId('verify-result')).toContainText('Got it', { timeout: 15_000 });
    await press(current(page).getByTestId('continue'));
  }
  expect([...helps].sort()).toEqual(['hint_ladder', 'worked_solution']);

  // The end: thanks, in words. No score, and nothing about which help was which.
  const done = page.getByTestId('check-done');
  await expect(done).toBeVisible();
  await expect(done).toContainText('It counted as practice');
  await expect(done).toContainText('Your reviews come due exactly as they did before');
  await expect(page.locator('main')).not.toContainText(/\d+%|\bpoints\b|\bscore\b|experiment|hint ladder/i);
  await checkScreen(page, done, 'the end of the check', 'check-done');

  // The two practice problems cost no AI call; the two answers from memory were graded.
  const after = await api<{ taskId: string }[]>(page, 'GET', '/api/calls');
  const graded = after.filter((c) => c.taskId === 'answer.grade').length - gradedBefore;
  expect(graded).toBeGreaterThanOrEqual(2);
  expect(graded).toBeLessThanOrEqual(4);

  // Back on Today nothing more is offered today, and "How you learn" says what the check added.
  await press(done.getByRole('link', { name: 'Back to Today' }));
  await expect(page.getByRole('heading', { name: /Hello, Prober/ })).toBeVisible();
  await expect(page.getByTestId('today-quick-check')).toHaveCount(0);
  expect((await today()).quickCheck).toBeNull();
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect(page.locator('main')).toContainText('One quick check has added 2 results', { timeout: 15_000 });
});

test('a written quick check can be skipped from Today, and is then not offered again', async ({ page }) => {
  test.setTimeout(240_000);
  await openAs(page, 'Prober Two');
  const form = await api<{ form: { formatItems: { id: string }[] } }>(page, 'GET', '/api/learning-profile');
  const intake = { goals: 'A trip.', drivers: ['trip'], goal_orientation: 'mixed', daily_minutes: 30, focus_minutes: 25, tone: 'encouraging', format_items: Object.fromEntries(form.form.formatItems.map((i) => [i.id, 3])), structure: 'balanced', big_picture_first: true, momentum_lines: true, accommodations: [] };
  await api(page, 'POST', '/api/learning-profile/intake', { intake });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Percentages and ratios');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await expect(page.getByTestId('start-lesson')).toBeVisible();
  const skillId = (await api<{ id: string }[]>(page, 'GET', '/api/skills'))[0]!.id;
  const skill = () => api<SkillLike>(page, 'GET', `/api/skills/${skillId}`);
  for (const index of [0, 1, 2]) {
    await expect.poll(async () => (await skill()).lessons[index]!.status, { timeout: 30_000 }).toBe('ready');
    await finishLesson(page, (await skill()).lessons[index]!.id);
  }
  await api(page, 'POST', '/api/test/clock', { advanceDays: 4 });
  await reviewAll(page);
  await api(page, 'POST', '/api/test/clock', { advanceDays: 16 });
  const today = (mode = 'standard') => api<TodayLike>(page, 'GET', `/api/today?mode=${mode}&minutes=30`);
  await expect.poll(async () => (await today()).quickCheck !== null, { timeout: 30_000 }).toBe(true);
  // A Quick session is reviews only: the check is not offered there.
  expect((await today('quick')).quickCheck).toBeNull();

  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await page.reload();
  const offer = page.getByTestId('today-quick-check');
  await expect(offer).toBeVisible({ timeout: 15_000 });
  await press(offer.getByTestId('quick-check-skip'));
  await expect(page.getByTestId('today-quick-check')).toHaveCount(0);
  // Three days on it is still not offered: a skip holds for a week.
  await api(page, 'POST', '/api/test/clock', { advanceDays: 3 });
  await page.reload();
  await expect(page.getByRole('heading', { name: /Hello, Prober Two/ })).toBeVisible();
  await expect(page.getByTestId('today-quick-check')).toHaveCount(0);
  expect((await today()).quickCheck).toBeNull();
});
