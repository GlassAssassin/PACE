import { expect, test, type Page } from '@playwright/test';

// Runs after phase0.spec.ts and before phase1-skills.spec.ts (alphabetical), against the same
// server in Demo mode. It makes its own profile and course, so it depends on nothing else.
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

/** Takes a new skill to a mapped course whose first lesson is ready, and opens that lesson. */
async function openFirstLesson(page: Page, what: string) {
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(what);
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await expect(page.getByTestId('start-lesson')).toBeVisible();
}

const current = (page: Page) => page.locator('[aria-current="step"]');

test('a lesson: attempt first, protected checks, confidence before feedback', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  // Everything the server sends about this lesson, to check what reaches the browser and when.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/lessons/')) sent.push(await r.text().catch(() => ''));
  });
  const everSent = (text: string) => sent.some((body) => body.includes(text));

  await openAs(page, 'Learner');
  await openFirstLesson(page, 'Fractions and decimals');
  await page.getByTestId('start-lesson').click();

  // The opening question, then the prediction. The explanation is not in the page, or in anything sent.
  await expect(current(page)).toContainText('Here is a question worth answering');
  await page.getByTestId('continue').click();
  await expect(page.getByTestId('predict')).toBeVisible();
  await expect(page.getByTestId('continue')).toHaveCount(0);
  await expect(page.getByTestId('explain')).toHaveCount(0);
  expect(await page.content()).not.toContain('this is where the idea is explained');
  expect(everSent('this is where the idea is explained')).toBe(false);

  // A guess unlocks a hint and another try, or the explanation.
  await page.getByLabel('Your guess').fill('Something to do with hundreds?');
  await page.getByTestId('commit-guess').click();
  await expect(current(page)).toContainText('Your first thought');
  await page.getByRole('button', { name: 'Give me a hint and let me try again' }).click();
  await expect(page.getByTestId('hints')).toContainText('Read the question again');
  await page.getByTestId('no-idea').click();
  await expect(current(page)).toContainText('No idea yet');
  await page.getByRole('button', { name: 'Show me how it works' }).click();

  // The explanation, and the same idea in another format.
  await expect(page.getByTestId('explain')).toContainText('this is where the idea is explained');
  await page.getByTestId('explain-differently').click();
  await expect(page.getByTestId('explain')).toContainText('Follow the diagram from left to right');
  await page.getByTestId('continue').click();

  // Self-explanation: the model's version appears only after the learner's own.
  await expect(current(page)).not.toContainText('One way to put it');
  await page.getByLabel('Your explanation').fill('Because each idea builds on the last.');
  await page.getByRole('button', { name: 'That’s my explanation' }).click();
  await expect(current(page)).toContainText('One way to put it');
  await page.getByTestId('continue').click();
  await page.getByTestId('continue').click();

  // Practice: a wrong pick gets that option's feedback and no key; a hint; then the right pick shows the answer.
  await expect(page.getByTestId('exercise')).toBeVisible();
  expect(everSent('That mixes up cause and effect')).toBe(false);
  await page.getByTestId('exercise').getByLabel('The second statement').check();
  await page.getByTestId('check-answer').click();
  await expect(page.getByTestId('attempt-result')).toContainText('That mixes up cause and effect');
  await expect(page.getByTestId('exercise')).not.toContainText('The answer');
  await page.getByTestId('hint').click();
  await expect(current(page).getByTestId('hints')).toContainText('Hint 1');
  await page.getByTestId('exercise').getByLabel('The first statement').check();
  await page.getByTestId('check-answer').click();
  await expect(page.getByTestId('exercise')).toContainText('The answer');
  await page.getByTestId('continue').click();

  // The check from memory: no hints, no "just tell me", and the key has not been sent.
  const verify = page.getByTestId('verify');
  await expect(verify).toContainText('From memory');
  await expect(verify.getByTestId('hint')).toHaveCount(0);
  await expect(verify.getByTestId('tell')).toHaveCount(0);
  expect(everSent('A complete answer states the idea')).toBe(false);
  // The earlier steps are out of sight while the learner answers from memory.
  await expect(page.getByTestId('recall-note')).toBeVisible();
  await expect(page.getByTestId('explain')).toHaveCount(0);
  await expect(page.getByTestId('exercise')).toHaveCount(0);
  await verify.getByLabel('Your answer').fill('It means so many out of every hundred, because cent means hundred.');
  await page.getByTestId('submit-verify').click();

  // Confidence comes before any feedback: nothing on the page says right or wrong yet.
  await expect(page.getByTestId('confidence-row')).toBeVisible();
  await expect(page.getByTestId('recall-note')).toHaveCount(0);
  await expect(page.getByTestId('explain')).toHaveCount(1);
  await expect(page.getByTestId('verify-result')).toHaveCount(0);
  for (const signal of ['Got it', 'Partly there', 'Not yet', 'A full answer']) await expect(verify).not.toContainText(signal);
  expect(everSent('A complete answer states the idea')).toBe(false);
  await page.getByRole('button', { name: 'Pretty sure' }).click();

  // Now the grade, what was present, and the full answer.
  await expect(page.getByTestId('verify-result')).toContainText('Got it', { timeout: 15_000 });
  await expect(page.getByTestId('verify-result')).toContainText('Present: States the central idea correctly');
  await expect(page.getByTestId('verify-result')).toContainText('A complete answer states the idea');
  await page.getByTestId('continue').click();

  // A reload keeps the place and what was already shown.
  await page.reload();
  await expect(page.getByTestId('verify-result')).toContainText('Got it');
  await expect(current(page)).toBeVisible();
  expect(dialogs).toEqual([]);
});

test('a lesson can be finished, with "I don’t know" graded honestly', async ({ page }) => {
  await openAs(page, 'Learner');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('skills-list').getByRole('link', { name: /Fractions and decimals/ }).click();
  await expect(page.getByTestId('lesson-les1')).toContainText('In progress');
  // Starting the first lesson had the second written in the background.
  await expect(page.getByTestId('lesson-les2')).toContainText('Ready', { timeout: 30_000 });
  await page.getByTestId('open-les1').click();

  // Finish the rest of the lesson: the fact node, with a typed answer and an "I don't know".
  const next = async () => page.getByTestId('continue').click();
  await next(); // close of the first idea
  await next(); // opening question of the fact
  await page.getByTestId('no-idea').click();
  await page.getByRole('button', { name: 'Show me how it works' }).click();
  await expect(page.getByTestId('explain').last()).toContainText('A way to remember it');
  await next();
  await page.getByTestId('exercise').last().getByLabel('Your answer').fill('personalzed');
  await page.getByTestId('check-answer').click();
  await expect(page.getByTestId('attempt-result').last()).toContainText('Right, but check the spelling');
  await next();
  await page.getByTestId('dont-know').click();
  await page.getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByTestId('verify-result').last()).toContainText('Not yet');
  await next();
  await next();
  await expect(page.getByTestId('lesson-done')).toContainText('Lesson finished');

  await page.getByRole('link', { name: 'Back to the course' }).click();
  await expect(page.getByTestId('lesson-les1')).toContainText('Done');
  await expect(page.getByTestId('open-les1')).toHaveText('Look back at it');
});

test('the lesson player works at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await openAs(page, 'Learner');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('skills-list').getByRole('link', { name: /Fractions and decimals/ }).click();
  await page.getByTestId('open-les1').click();
  await expect(page.getByTestId('lesson-done')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
