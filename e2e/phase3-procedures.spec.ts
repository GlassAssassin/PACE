// "Procedures, extended" end to end, in a real browser, in Demo mode (spec/00-overview Phase 3):
//   - an erroneous example: the learner finds the wrong step of a worked solution and puts it right;
//   - step-level checks: on the cold solve and in a review the learner enters their own steps, one
//     of them wrong, and is told which, by code;
//   - confusable procedures: "which method fits?", told apart before solving.
// Everything the learner does here is done with the keyboard alone: the Tab key to move, the arrow
// keys inside a group of choices, Space and Enter to choose, and typing.
// Runs after phase3-exams (alphabetical), which leaves the app's clock months ahead; this file makes
// its own profile and course. Set PACE_PROCEDURE_SHOTS=1 to save the screenshots in docs/screenshots/procedures.
import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectNamedControls, staticProblems } from './a11y';

const SHOTS = process.env.PACE_PROCEDURE_SHOTS ? 'docs/screenshots/procedures' : null;
const VIEWS = [[1360, 900, 'light'], [390, 844, 'dark']] as const;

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

interface StepLike {
  type: string;
  nodeTitle?: string;
  phase?: string;
  rung?: string;
  attempts?: unknown[];
  text?: string | null;
  canContinue?: boolean;
  problem?: { no: number; stem: string; steps?: { name: string; label: string }[] } | null;
  erroneous?: { phase: string };
  mixed?: { methods: { key: string; title: string }[]; problem: { stem: string; picked: unknown } | null };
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
interface ReviewLike {
  id: string;
  view: { completed: boolean; current: { phase: string; input: string; prompt_md: string; steps?: { name: string; label: string }[] } | null };
  error?: string;
}

const FULL = 'It holds because the same rule applies to every case of this kind.';
/** The answer to either sample method's question, worked out from its wording. */
const solve = (stem: string): number => {
  const share = /What percentage of (\d+(?:\.\d+)?) is (\d+(?:\.\d+)?)/.exec(stem);
  if (share) return Number(((Number(share[2]) / Number(share[1])) * 100).toFixed(6));
  const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(stem);
  return m ? (Number(m[1]) * Number(m[2])) / 100 : 0;
};
const isShare = (stem: string): boolean => /^What percentage of/.test(stem);
const methodFor = (methods: { key: string; title: string }[], stem: string, fits = true) => methods.find((m) => /what percentage one number is of another/.test(m.title) === (isShare(stem) === fits))!;

/**
 * Takes the steps that are not this test's subject over the API, until `stop` says the step on
 * screen is one to take by hand (or the lesson ends). An erroneous example met on the way is told.
 */
async function advance(page: Page, lessonId: string, stop: (step: StepLike) => boolean): Promise<PlayLike> {
  let dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/start`, {});
  for (let i = 0; i < 400 && dto.view && !dto.view.completed; i++) {
    const step = dto.view.steps.at(-1)!;
    if (stop(step)) break;
    let action: Record<string, unknown>;
    if (step.type === 'read' || step.type === 'explain') action = { type: 'continue' };
    else if (step.type === 'predict') action = step.attempts?.length ? { type: 'continue' } : { type: 'commit', text: 'a first guess' };
    else if (step.type === 'self_explain' || step.type === 'analogy') action = step.text === null ? { type: 'commit', text: FULL } : { type: 'continue' };
    else if (step.type === 'exercise') action = step.canContinue ? { type: 'continue' } : { type: 'tell' };
    else if (step.type === 'ladder') {
      if (step.canContinue) action = { type: 'continue' };
      else if (step.erroneous && step.erroneous.phase !== 'done') action = { type: 'tell' };
      else if (step.mixed?.problem) action = step.mixed.problem.picked ? { type: 'method_answer', text: String(solve(step.mixed.problem.stem)) } : { type: 'method_pick', key: methodFor(step.mixed.methods, step.mixed.problem.stem).key };
      else action = step.problem ? { type: 'ladder_answer', text: String(solve(step.problem.stem)) } : { type: 'ladder_step', text: 'a guess' };
    } else if (step.phase === 'graded') action = { type: 'continue' };
    else if (step.phase === 'confidence') action = { type: 'confidence', value: 70 };
    else if (step.phase === 'grading') action = { type: 'regrade' };
    else if (step.exercise?.type === 'worked_problem') action = { type: 'answer', response: { type: 'worked_problem', text: 'worked through step by step', final: String(solve(step.exercise.prompt_md)) } };
    else action = { type: 'answer', response: { type: step.exercise?.type ?? 'free_recall', text: FULL } };
    dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/act`, { action });
    if (dto.error) throw new Error(dto.error);
  }
  return dto;
}

/** Works through the course's lessons in order until one stops at a step `stop` accepts. Returns that lesson. */
async function reach(page: Page, skillId: string, stop: (step: StepLike) => boolean): Promise<string> {
  for (let i = 0; i < 12; i++) {
    const lesson = (await api<SkillLike>(page, 'GET', `/api/skills/${skillId}`)).lessons.find((l) => l.status !== 'done');
    if (!lesson) break;
    // The next lesson is written while the one before it is taken.
    await expect.poll(async () => (await api<SkillLike>(page, 'GET', `/api/skills/${skillId}`)).lessons.find((l) => l.id === lesson.id)?.status, { timeout: 90_000 }).toMatch(/^(ready|started)$/);
    const dto = await advance(page, lesson.id, stop);
    if (dto.view && !dto.view.completed) return lesson.id;
  }
  throw new Error('No lesson reached that step.');
}

const current = (page: Page): Locator => page.locator('[aria-current="step"]');
const focused = (target: Locator): Promise<boolean> => target.evaluate((el) => el === document.activeElement || (el.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement)).catch(() => false);

/** Moves focus onto a control (or into a group of choices) with the Tab key alone. */
async function tabTo(page: Page, target: Locator, what: string) {
  await expect(target, what).toBeVisible();
  for (let i = 0; i < 120 && !(await focused(target)); i++) await page.keyboard.press('Tab');
  expect(await focused(target), `${what}: reached with the Tab key`).toBe(true);
}
/** Inside a group of radio buttons: the arrow keys move to a choice and choose it; Space chooses the one focus is on. */
async function choose(page: Page, group: Locator, choice: Locator, what: string) {
  await tabTo(page, group, what);
  for (let i = 0; i < 12 && !(await choice.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(choice, what).toBeChecked();
}
/** Types into a field reached by Tab, then (optionally) presses Enter in it. */
async function typeInto(page: Page, field: Locator, text: string, what: string, enter = false) {
  await tabTo(page, field, what);
  await page.keyboard.type(text);
  await expect(field).toHaveValue(text);
  if (enter) await page.keyboard.press('Enter');
}
async function pressOn(page: Page, control: Locator, key: string, what: string) {
  await tabTo(page, control, what);
  await page.keyboard.press(key);
}

/** Screenshots of one part of the page: a wide light window and a phone-width dark one. */
async function shot(page: Page, part: Locator, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, scheme] of VIEWS) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(300);
    // A window taller than the whole page, so the picture is one frame with nothing pinned over it.
    const tall = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width, height: Math.max(height, tall + 200) });
    await part.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await part.screenshot({ path: `${SHOTS}/${name}-${width}-${scheme}.png` });
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

/** What a machine can check about a part of the page, at both sizes and in both themes. */
async function accessible(page: Page, part: Locator, what: string) {
  for (const [width, height, scheme] of VIEWS) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    // The shared checks: contrast, target size, structure, nothing spilling sideways. Two of its rules are for
    // widgets only (a widget's state line and its text alternative) and do not apply here.
    const problems = (await staticProblems(part)).filter((p) => p !== 'no text description of the state' && p !== 'no text alternative');
    expect(problems, `${what} at ${width} ${scheme}`).toEqual([]);
    await expectNamedControls(part, `${what} at ${width} ${scheme}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${what} at ${width}: sideways scroll`).toBe(true);
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

const newestCall = async (page: Page): Promise<string | null> => (await api<{ id: string }[]>(page, 'GET', '/api/calls?limit=1'))[0]?.id ?? null;

test('a learner finds the wrong step in an example, enters their own steps with one wrong, and tells two methods apart, with the keyboard alone', async ({ page }) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  // Everything the server sends about lessons and reviews, to check what reaches the browser and when.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/lessons/') || r.url().includes('/api/reviews/')) sent.push(await r.text().catch(() => ''));
  });
  const everSent = (text: string) => sent.some((body) => body.includes(JSON.stringify(text).slice(1, -1)));
  /** The step in front of the learner, as the server last described it. */
  const now = async (id: string): Promise<StepLike> => (await api<PlayLike>(page, 'GET', `/api/lessons/${id}`)).view!.steps.at(-1)!;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await openAs(page, 'Stepper');
  // The suite has used much of the day's allowance of AI calls by now (counted in Demo mode too).
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Percentage methods');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  const skillId = new URL(page.url()).pathname.split('/').pop()!;
  // A skill about methods gets two methods that are easily confused.
  await expect(page.getByTestId('level-L1')).toContainText('find a percentage of a number');
  await expect(page.getByTestId('level-L1')).toContainText('find what percentage one number is of another');

  // ---- 1. The erroneous example: find the wrong step, then put it right ----
  let lessonId = await reach(page, skillId, (s) => s.type === 'ladder' && !!s.erroneous && s.erroneous.phase !== 'done');
  await page.goto(`/lessons/${lessonId}`);
  const spot = current(page).getByTestId('erroneous');
  await expect(spot).toBeVisible();
  await expect(spot).toContainText('What is 30% of 120?');
  await expect(spot).toContainText('Exactly one step is wrong.');
  await expect(spot.getByRole('radio')).toHaveCount(4);
  // The worked example above it is shown whole; the problems wait until the example is done.
  await expect(current(page)).toContainText('Double it for twenty percent.');
  await expect(current(page).getByTestId('ladder-answer')).toHaveCount(0);
  // Nothing sent so far says which step is wrong, what it should have been, or why.
  for (const secret of ['120 ÷ 100', 'One percent is one hundredth']) expect(everSent(secret), secret).toBe(false);
  // The steps are sent without the mark that says which one is wrong.
  expect(sent.some((body) => body.includes('"wrong"'))).toBe(false);

  // A wrong pick first: the third step. It is marked as fine, and nothing is given away.
  const steps = spot.getByRole('group', { name: 'Which step is wrong? Choose one.' });
  await choose(page, steps, spot.getByRole('radio').nth(2), 'the third step of the example');
  await pressOn(page, spot.getByTestId('erroneous-pick'), 'Enter', 'the button that says a step is wrong');
  await expect(spot).toContainText('Not that one');
  await expect(spot).toContainText('Step 3 is fine as it stands.');
  await expect(spot.getByRole('radio').nth(2)).toBeDisabled();
  expect(everSent('120 ÷ 100')).toBe(false);
  await shot(page, spot, 'erroneous-find');
  await accessible(page, current(page), 'the erroneous example while the step is still to be found');

  // A hint, which does not say which step it is.
  await pressOn(page, spot.getByTestId('erroneous-hint'), 'Enter', 'the hint button');
  await expect(spot.getByTestId('erroneous-hints')).toContainText('does it follow from the line before it?');

  // The right pick: the second step.
  await choose(page, steps, spot.getByRole('radio').nth(1), 'the second step of the example');
  await pressOn(page, spot.getByTestId('erroneous-pick'), 'Enter', 'the button that says a step is wrong');
  await expect(spot.getByTestId('erroneous-found')).toContainText('Step 2 is where it goes wrong.');
  await expect(spot.getByTestId('erroneous-steps')).toContainText('The wrong step');
  // Which step it is has been earned; what it should have been is still the learner's to give.
  expect(everSent('120 ÷ 100')).toBe(false);

  // Putting it right: a wrong number first, then the right one. Code checks both.
  const fix = spot.getByLabel('What number should step 2 have given?');
  await typeInto(page, fix, '4', 'the box for the right value', true);
  await expect(spot.getByTestId('erroneous-fix-result')).toContainText('Not quite');
  expect(everSent('120 ÷ 100')).toBe(false);
  await typeInto(page, fix, '1.2', 'the box for the right value', true);
  await expect(spot.getByTestId('erroneous-fix-result').last()).toContainText('Right');
  await expect(spot.getByTestId('erroneous-answer')).toContainText('Find one percent of 120: 120 ÷ 100 = 1.2.');
  await expect(spot.getByTestId('erroneous-answer')).toContainText('One percent is one hundredth');
  expect(everSent('120 ÷ 100')).toBe(true);
  // The first problem follows at once.
  await expect(current(page).getByTestId('ladder-answer')).toBeVisible();
  await shot(page, spot, 'erroneous-done');
  await accessible(page, current(page), 'the erroneous example once it is put right');

  // ---- 2. Steps on the cold solve: one of them wrong, the final answer right ----
  lessonId = await reach(page, skillId, (s) => s.type === 'ladder' && s.rung === 'L4' && !!s.problem?.steps);
  await page.goto(`/lessons/${lessonId}`);
  await expect(current(page)).toContainText('Solve it cold');
  const fields = current(page).getByTestId('step-fields');
  // The step boxes stay shut until the learner opens them.
  await expect(fields.getByLabel(/Step 1: Ten percent of the number/)).toBeHidden();
  await pressOn(page, fields.locator('summary'), 'Enter', 'the "check my steps too" line');
  await expect(fields.getByLabel(/Step 1: Ten percent of the number/)).toBeVisible();
  const stem = (await now(lessonId)).problem!.stem;
  await expect(current(page)).toContainText(stem);
  const n = Number(/of (\d+)/.exec(stem)![1]);
  await typeInto(page, fields.getByLabel(/Step 1: Ten percent of the number/), String(n / 10), 'the first step');
  await typeInto(page, fields.getByLabel(/Step 2: Five percent of the number/), String(n / 20 + 1), 'the second step');
  await shot(page, current(page), 'steps-entered');
  await accessible(page, current(page), 'the cold solve with the step boxes open');
  // The value of a step is nowhere in what was sent before the answer.
  expect(everSent('should be')).toBe(false);
  await typeInto(page, current(page).getByLabel('Your answer'), String(solve(stem)), 'the final answer', true);

  const note = current(page).getByTestId('step-note');
  await expect(note).toContainText(`The answer is right; step 2 was not. Step 2 (Five percent of the number) should be ${n / 20}.`);
  await expect(note).toContainText(`Step 1 (Ten percent of the number): you had ${n / 10}, right.`);
  await expect(note).toContainText(`Step 2 (Five percent of the number): you had ${n / 20 + 1}, not right.`);
  // The final answer alone decided it: the cold solve counts as right, and the practice can end.
  await expect(current(page).getByRole('status').filter({ hasText: /Problem \d+: right/ }).last()).toContainText('The answer is right; step 2 was not.');
  await expect(current(page).getByTestId('continue')).toBeVisible();
  await shot(page, current(page), 'steps-feedback');
  await accessible(page, current(page), 'the cold solve with step feedback');

  // ---- 3. Which method fits? ----
  lessonId = await reach(page, skillId, (s) => s.type === 'ladder' && !!s.mixed?.problem);
  await page.goto(`/lessons/${lessonId}`);
  const mixed = current(page).getByTestId('mixed');
  await expect(mixed).toContainText('Which method fits?');
  const titles = { percent: /find a percentage of a number/, share: /find what percentage one number is of another/ };
  for (let no = 1; no <= 4; no++) {
    const problem = mixed.getByTestId('mixed-problem');
    await expect(problem).toContainText(`Problem ${no} of 4`);
    const question = (await now(lessonId)).mixed!.problem!.stem;
    await expect(problem).toContainText(question);
    // The first one is told apart wrongly on purpose; the rest rightly.
    const fits = isShare(question) ? titles.share : titles.percent;
    const picked = no === 1 ? (isShare(question) ? titles.percent : titles.share) : fits;
    const methods = problem.getByRole('group', { name: /Which method fits this one/ });
    // Which method a problem calls for is not sent until the learner has picked.
    await choose(page, methods, problem.getByRole('radio', { name: picked }), `the method for problem ${no}`);
    if (no === 1) {
      await shot(page, mixed, 'mixed-pick');
      await accessible(page, current(page), 'the mixed set before a method is picked');
    }
    await pressOn(page, problem.getByTestId('method-pick'), 'Enter', 'the button that settles the method');
    await expect(problem.getByRole('status')).toContainText(no === 1 ? 'Not that one' : 'Yes, that fits');
    await expect(problem.getByRole('status')).toContainText(fits);
    if (no === 1) await shot(page, mixed, 'mixed-solve');
    await typeInto(page, problem.getByLabel('Now solve it. Your answer'), String(solve(question)), `the answer to problem ${no}`, true);
    await expect(mixed.getByTestId('mixed-result')).toHaveCount(no);
    await expect(mixed.getByTestId('mixed-result').nth(no - 1)).toContainText(no === 1 ? 'another method fits, right answer' : 'right method, right answer');
  }
  await expect(mixed.getByTestId('mixed-problem')).toHaveCount(0);
  await expect(current(page).getByTestId('continue')).toBeVisible();
  await shot(page, mixed, 'mixed-done');
  await accessible(page, current(page), 'the mixed set when it is finished');

  // ---- 4. Steps in a review of a templated procedure, with no AI call ----
  await api(page, 'POST', '/api/test/clock', { advanceDays: 4 });
  let review = await api<ReviewLike>(page, 'POST', '/api/reviews/start', { mode: 'standard', minutes: 60 });
  for (let i = 0; i < 40 && review.view.current && !(review.view.current.phase === 'answer' && review.view.current.steps); i++) {
    const item = review.view.current;
    const action = item.phase === 'answer' ? { type: 'answer', text: item.input === 'number' ? String(solve(item.prompt_md)) : FULL } : item.phase === 'confidence' ? { type: 'confidence', value: 70 } : item.phase === 'grading' ? { type: 'regrade' } : { type: 'continue' };
    review = await api<ReviewLike>(page, 'POST', `/api/reviews/${review.id}/act`, { action });
    if (review.error) throw new Error(review.error);
  }
  expect(review.view.current?.steps).toEqual([{ name: 'tenth', label: 'Ten percent of the number' }, { name: 'twentieth', label: 'Five percent of the number' }]);
  await page.goto(`/review/${review.id}`);
  const card = page.getByTestId('review-item');
  await expect(card).toContainText('find a percentage of a number');
  const asked = review.view.current!.prompt_md;
  const whole = Number(/of (\d+)/.exec(asked)![1]);
  const callBefore = await newestCall(page);
  const boxes = card.getByTestId('step-fields');
  await pressOn(page, boxes.locator('summary'), 'Enter', 'the "check my steps too" line');
  await typeInto(page, boxes.getByLabel(/Step 1: Ten percent of the number/), String(whole / 10 + 5), 'the first step');
  await typeInto(page, boxes.getByLabel(/Step 2: Five percent of the number/), String(whole / 20), 'the second step');
  await accessible(page, boxes, 'the step boxes in a review');
  await typeInto(page, card.getByLabel('Your answer'), String(solve(asked)), 'the final answer', true);
  // Recall first: how sure, before anything about right or wrong, steps included.
  await expect(card.getByTestId('review-confidence')).toBeVisible();
  await expect(card).not.toContainText('should be');
  await pressOn(page, card.getByRole('button', { name: 'Pretty sure' }), 'Enter', 'the "pretty sure" button');
  const result = card.getByTestId('review-result');
  await expect(result).toContainText('Got it');
  await expect(result).toContainText('Your steps');
  await expect(result.getByTestId('step-note')).toContainText(`The answer is right; step 1 was not. Step 1 (Ten percent of the number) should be ${whole / 10}.`);
  // Code did all of it: no call to the AI engine was made for this card.
  expect(await newestCall(page)).toBe(callBefore);
  await shot(page, card, 'review-steps');
  // Checked on the result itself: the card's header holds the skill's letter badge, which is not part of this work.
  await accessible(page, result, 'the review with step feedback');

  expect(errors).toEqual([]);
});
