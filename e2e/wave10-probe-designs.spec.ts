import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// The other designs of the written "Need more information" check (Part 2m), in Demo mode: for each of two ideas
// that slipped at their last review: first a practice problem each, answered once; then a short recap and a
// question from memory for each; then how the problems work out. The recap is
// put one way on one idea and the other way on the other: the example first or the rule first, or words or a
// picture. Each test makes its own profile and course and moves the app's clock.
// Set PACE_PROBE_DESIGN_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_PROBE_DESIGN_SHOTS;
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
  quickCheck: { probeId: string; started: boolean; recap?: boolean } | null;
}

const FULL = 'It holds because the same rate applies to every hundred in the number.';
/** Three words: the Demo grader calls that a partial answer, so the idea counts as one that slipped. */
const PARTIAL = 'Not quite sure';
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
/** A whole ordinary review sitting over the API, every card answered in three words: each idea slips. */
async function reviewAll(page: Page) {
  let sitting = await api<SittingLike>(page, 'POST', '/api/reviews/start', { mode: 'standard', minutes: 30 });
  for (let i = 0; i < 60 && sitting.view.current; i++) {
    const phase = sitting.view.current.phase;
    const action = phase === 'answer' ? { type: 'answer', text: PARTIAL } : phase === 'confidence' ? { type: 'confidence', value: 70 } : phase === 'grading' ? { type: 'regrade' } : { type: 'continue' };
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

/** A learner a check with a recap can be written for: a profile, a course, three lessons, and every idea slipped at its one review. */
async function learner(page: Page, name: string, courseName: string) {
  await openAs(page, name);
  const form = await api<{ form: { formatItems: { id: string }[] } }>(page, 'GET', '/api/learning-profile');
  const intake = { goals: 'A trip.', drivers: ['trip'], goal_orientation: 'mixed', daily_minutes: 30, focus_minutes: 25, tone: 'encouraging', format_items: Object.fromEntries(form.form.formatItems.map((i) => [i.id, 3])), structure: 'balanced', big_picture_first: true, momentum_lines: true, accommodations: [] };
  await api(page, 'POST', '/api/learning-profile/intake', { intake });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(courseName);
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
}

/** Opens the offer from Today and starts the check, all by keyboard, with the screen checks on the way. */
async function openCheck(page: Page, courseName: string, shots: string) {
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await page.reload();
  const offer = page.getByTestId('today-quick-check');
  await expect(offer).toBeVisible({ timeout: 15_000 });
  await expect(offer).toContainText('Need more information');
  // What the check is made of, in words. Nothing about what it looks at, and no number about the learner.
  await expect(offer).toContainText(`two practice problems on ideas you already know from ${courseName}, then a short recap and a question from memory for each`);
  await expect(offer).toContainText('it counts as practice');
  await expect(offer).not.toContainText(/\d+%|points|score|example first|rule first|picture/i);
  await expect(offer.getByTestId('quick-check-skip')).toBeVisible();
  await checkScreen(page, offer, 'the offer on Today', `${shots}-today-offer`);
  await press(offer.getByTestId('quick-check-open'));
  const intro = page.getByTestId('check-intro');
  await expect(intro).toContainText('Need more information:');
  await expect(intro).toContainText('a short recap');
  await expect(intro).toContainText('First come the two practice problems, answered once each. How they work out is shown at the end.');
  await expect(intro).toContainText('You can stop at any point');
  await press(page.getByTestId('start-check'));
}

/**
 * The two practice problems, which come first: each answered once by keyboard, wrongly on purpose, and nothing on the
 * page says how it went. No recap has been shown yet, so whether the check will count is settled before either is.
 */
async function missBothProblems(page: Page, shots: string) {
  for (const round of [1, 2]) {
    const problem = current(page).getByTestId('cold-problem');
    await expect(problem).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('explain')).toHaveCount(0);
    await expect(problem.getByTestId('cold-choice')).toHaveCount(3);
    if (round === 1) await checkScreen(page, current(page), 'a practice problem answered once', `${shots}-problem`);
    await press(problem.getByRole('button', { name: 'The second statement' }));
    await expect(problem.getByTestId('cold-answer')).toContainText('The second statement');
    // One answer, and it cannot be changed; no hint, no way to be told, and no word on whether it was right.
    await expect(problem.getByTestId('cold-choice')).toHaveCount(0);
    await expect(current(page).getByTestId('hint')).toHaveCount(0);
    await expect(current(page).getByTestId('tell')).toHaveCount(0);
    await expect(problem).toContainText('How it works out is shown at the end of the check');
    expect(await page.locator('main').innerText()).not.toMatch(/Not quite|Got it|Worked through|mixes up cause and effect|The answer/);
    if (round === 2) await checkScreen(page, current(page), 'a practice problem after its one answer', `${shots}-problem-answered`);
    await press(current(page).getByTestId('continue'));
  }
}

/** A recap is held for a few seconds: the page says so and Continue cannot be pressed. Then it can. */
async function readRecap(page: Page): Promise<Locator> {
  const recap = current(page).getByTestId('explain');
  await expect(recap).toBeVisible();
  // One way of putting it, and no other on offer.
  await expect(current(page).getByTestId('explain-differently')).toHaveCount(0);
  const carryOn = current(page).getByTestId('continue');
  await expect(current(page).getByTestId('recap-hold')).toBeVisible();
  await expect(carryOn).toBeDisabled();
  await expect(carryOn).toBeEnabled({ timeout: 12_000 });
  await expect(current(page).getByTestId('recap-hold')).toHaveCount(0);
  return recap;
}

/** The question from memory: the recap and the problems are out of sight while it is answered. */
async function answerFromMemory(page: Page, shots: string | null) {
  const verify = current(page).getByTestId('verify');
  await expect(verify).toBeVisible();
  await expect(page.getByTestId('recall-note')).toBeVisible();
  await expect(page.getByTestId('explain')).toHaveCount(0);
  await expect(page.getByTestId('cold-problem')).toHaveCount(0);
  await expect(verify.getByTestId('hint')).toHaveCount(0);
  await expect(verify.getByTestId('tell')).toHaveCount(0);
  if (shots) await checkScreen(page, page.getByTestId('check-steps'), 'a question from memory after a recap', `${shots}-memory`);
  await verify.getByLabel('Your answer').fill(FULL);
  await press(page.getByTestId('submit-verify'));
  await expect(page.getByTestId('confidence-row')).toBeVisible();
  await press(page.getByRole('button', { name: 'Pretty sure' }));
  await expect(page.getByTestId('verify-result')).toContainText('Got it', { timeout: 15_000 });
  await press(current(page).getByTestId('continue'));
}

/**
 * The end of a check: how each practice problem works out, then thanks in words, no score, nothing about what was
 * compared; and nothing more on Today.
 */
async function finishCheck(page: Page, name: string, shots: string, gradedBefore: number) {
  for (const round of [1, 2]) {
    const note = current(page);
    await expect(note).toContainText('How that practice problem works out');
    await expect(note).toContainText('which statement about');
    await expect(note).toContainText('The first statement');
    await expect(note).toContainText('Worked through');
    if (round === 1) await checkScreen(page, note, 'how a practice problem works out', `${shots}-works-out`);
    await press(note.getByTestId('continue'));
  }
  const done = page.getByTestId('check-done');
  await expect(done).toBeVisible();
  await expect(done).toContainText('It counted as practice');
  await expect(done).toContainText('Your reviews come due exactly as they did before');
  // What can be read on the page (a drawing's own style sheet is not): no number about the learner, and nothing compared.
  expect(await page.locator('main').innerText()).not.toMatch(/\d+%|\bpoints\b|\bscore\b|experiment|example first|rule first/i);
  await checkScreen(page, done, 'the end of the check', `${shots}-done`);
  // The two practice problems cost no AI call; the two answers from memory were graded.
  const graded = (await api<{ taskId: string }[]>(page, 'GET', '/api/calls')).filter((c) => c.taskId === 'answer.grade').length - gradedBefore;
  expect(graded).toBeGreaterThanOrEqual(2);
  expect(graded).toBeLessThanOrEqual(4);
  await press(done.getByRole('link', { name: 'Back to Today' }));
  await expect(page.getByRole('heading', { name: new RegExp(`Hello, ${name}`) })).toBeVisible();
  await expect(page.getByTestId('today-quick-check')).toHaveCount(0);
  expect((await api<TodayLike>(page, 'GET', '/api/today?mode=standard&minutes=30')).quickCheck).toBeNull();
}

test('a check on the order of a recap is offered, taken by keyboard, and counted in words', async ({ page }) => {
  test.setTimeout(360_000);
  await learner(page, 'Recap Order', 'Percentages and ratios');

  // Every reviewed idea slipped, and "an example or the rule first" is the question lessons are on: Today has a
  // check written for it in the background, and offers it only once it is written and reviewed.
  const today = () => api<TodayLike>(page, 'GET', '/api/today?mode=standard&minutes=30');
  await expect.poll(async () => (await today()).quickCheck?.recap === true, { timeout: 30_000 }).toBe(true);
  const calls = await api<{ taskId: string }[]>(page, 'GET', '/api/calls');
  expect(calls.filter((c) => c.taskId === 'profile.probe')).toHaveLength(1);
  const gradedBefore = calls.filter((c) => c.taskId === 'answer.grade').length;
  await openCheck(page, 'Percentages and ratios', 'order');
  await missBothProblems(page, 'order');

  const orders: string[] = [];
  for (const round of [1, 2]) {
    // The recap: the same two parts on both ideas, the example first on one and the rule first on the other.
    const recap = await readRecap(page);
    const text = await recap.innerText();
    const [rule, example] = [text.indexOf('Demo mode, the rule'), text.indexOf('Demo mode, an example')];
    expect(rule).toBeGreaterThanOrEqual(0);
    expect(example).toBeGreaterThanOrEqual(0);
    orders.push(example < rule ? 'example_first' : 'rule_first');
    if (round === 1) await checkScreen(page, current(page), 'a recap in two parts', 'order-recap');
    await press(current(page).getByTestId('continue'));
    await answerFromMemory(page, round === 1 ? 'order' : null);
  }
  expect([...orders].sort()).toEqual(['example_first', 'rule_first']);

  await finishCheck(page, 'Recap Order', 'order', gradedBefore);
  // "How you learn" says what the check added, under the question it was for, in words.
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect(page.locator('main')).toContainText(/one quick check has added 2 results/i, { timeout: 15_000 });
});

test('a check on words against a picture is offered once the earlier questions are settled, and taken by keyboard', async ({ page }) => {
  test.setTimeout(360_000);
  await learner(page, 'Recap Form', 'Reading charts');
  // The two earlier questions get their verdicts (a tests-only route; lessons take about sixty ideas to do it).
  for (const experiment of ['sequencing', 'feedback']) await api(page, 'POST', '/api/test/verdict', { experiment });

  const today = () => api<TodayLike>(page, 'GET', '/api/today?mode=standard&minutes=30');
  await expect.poll(async () => (await today()).quickCheck?.recap === true, { timeout: 30_000 }).toBe(true);
  const calls = await api<{ taskId: string }[]>(page, 'GET', '/api/calls');
  expect(calls.filter((c) => c.taskId === 'profile.probe')).toHaveLength(1);
  const gradedBefore = calls.filter((c) => c.taskId === 'answer.grade').length;
  await openCheck(page, 'Reading charts', 'form');
  await missBothProblems(page, 'form');

  const forms: string[] = [];
  while (forms.length < 2) {
    // The recap: words on one idea, a picture with a short caption on the other.
    const recap = await readRecap(page);
    const pictured = (await recap.innerText()).includes('as a picture');
    forms.push(pictured ? 'visual' : 'text');
    if (pictured) {
      // The picture is drawn, with its caption, and what it shows is also there in words for someone who cannot see it.
      await expect(recap.locator('figure svg')).toBeVisible({ timeout: 15_000 });
      await expect(recap.locator('figcaption')).toContainText('Three boxes in a row');
      await expect(recap.getByRole('img', { name: /Three boxes in a row/ })).toBeVisible();
      await expect(recap).toContainText('Follow the arrows');
    } else {
      await expect(recap).toContainText('in words');
      await expect(recap.locator('figure')).toHaveCount(0);
    }
    await checkScreen(page, current(page), pictured ? 'a recap as a picture' : 'a recap in words', pictured ? 'form-picture' : 'form-words');
    await press(current(page).getByTestId('continue'));
    await answerFromMemory(page, null);
  }
  expect([...forms].sort()).toEqual(['text', 'visual']);

  await finishCheck(page, 'Recap Form', 'form', gradedBefore);
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect(page.locator('main')).toContainText('One quick check has added 2 results', { timeout: 15_000 });
});
