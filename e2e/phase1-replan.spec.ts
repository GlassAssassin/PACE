import { expect, test, type Page } from '@playwright/test';

// The plan check on a skill page, in Demo mode. It makes its own profile and course.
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

const FULL = 'It holds because the same rate applies to every hundred in the number.';

test('the plan check: a skip needs its questions answered, and a change of pace needs a yes', async ({ page }) => {
  // Everything the server sends about plan checks, to see that no answer key reaches the browser.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/replan')) sent.push(await r.text().catch(() => ''));
  });

  await openAs(page, 'Planner');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Fractions and decimals');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 30_000 });

  // Asking to skip gets an offer, not a skip.
  const card = page.getByTestId('replan-card');
  await card.getByTestId('replan-request').fill('I already know the first part');
  await card.getByTestId('replan-ask').click();
  const action = card.getByTestId('replan-action');
  await expect(action).toContainText('if you can answer 2 questions', { timeout: 20_000 });
  await expect(card.getByTestId('replan-message')).toBeVisible();
  await action.getByTestId('replan-accept').click();

  // Two questions, one at a time; the topic stays until both are right.
  const question = card.getByTestId('proof-question');
  await expect(question).toContainText('Question 1 of 2');
  await question.getByLabel('Your answer').fill(FULL);
  await question.getByTestId('proof-submit').click();
  await expect(question).toContainText('Question 2 of 2');
  await question.getByLabel('Your answer').fill(FULL);
  await question.getByTestId('proof-submit').click();
  await expect(action).toContainText('Done');
  await expect(card.getByTestId('proof-question')).toHaveCount(0);
  expect(sent.some((body) => body.includes('A complete answer states'))).toBe(false);

  // A lighter week is a suggestion until it is accepted.
  await card.getByTestId('replan-request').fill('Can we go a bit slower?');
  await card.getByTestId('replan-ask').click();
  await expect(card.getByTestId('replan-action')).toContainText('Plan for 4 lessons a week', { timeout: 20_000 });
  // Today points at the waiting suggestion and leads back to it.
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await page.getByTestId('today-plan-checks').getByRole('link').click();
  await expect(card.getByTestId('replan-action')).toContainText('Plan for 4 lessons a week');
  await card.getByTestId('replan-decline').click();
  await expect(card.getByTestId('replan-action')).toContainText('Not now');

  // With nothing to change, it says so.
  await card.getByTestId('replan-ask').click();
  await expect(card.getByTestId('replan-nothing')).toContainText('No change needed', { timeout: 20_000 });
});
