import { expect, test, type Page } from '@playwright/test';

// These tests run after phase0.spec.ts against the same server, which is in Demo mode by then.
async function openAs(page: Page, name: string) {
  await page.goto('/');
  const picker = page.getByTestId('profile-picker');
  const welcome = page.getByRole('heading', { name: 'Welcome to PACE' });
  await expect(picker.or(welcome)).toBeVisible({ timeout: 30_000 });
  if (await welcome.isVisible()) {
    if ((await page.getByTestId('toggle-demo').textContent())?.includes('Use Demo mode')) await page.getByTestId('toggle-demo').click();
    await expect(page.getByText('Demo mode is on')).toBeVisible();
    await page.getByPlaceholder('What should the app call you?').fill(name);
    await page.getByRole('button', { name: 'Create profile' }).click();
  } else if (await picker.getByRole('button', { name, exact: true }).count()) {
    await picker.getByRole('button', { name, exact: true }).click();
  } else {
    await page.getByRole('button', { name: 'Add a profile' }).click();
    await page.getByPlaceholder('What should the app call you?').fill(name);
    await page.getByRole('button', { name: 'Create profile' }).click();
  }
  await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
}

async function startSkill(page: Page, what: string, goal = '') {
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  const form = page.getByTestId('new-skill-form');
  await form.getByLabel('What do you want to learn?').fill(what);
  if (goal) await form.getByLabel('Why? What do you want to be able to do?').fill(goal);
  await form.getByRole('button', { name: 'Check and plan this' }).click();
}

test('a new skill goes from request to an approved, mapped course', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await openAs(page, 'Mapper');
  await startSkill(page, 'Percentages and ratios', 'Check discounts quickly when shopping');

  // The teachability result, in plain words, with the equipment checklist.
  const step = page.getByTestId('skill-step');
  await expect(step).toHaveText('Ready for you to review', { timeout: 20_000 });
  const check = page.getByTestId('teachability');
  await expect(page.getByText('Can be taught in full')).toBeVisible();
  await expect(check).toContainText('What the course covers');
  const notebook = page.getByTestId('equipment').getByRole('listitem').filter({ hasText: 'A notebook or a notes app' });
  await notebook.getByRole('button', { name: 'I have this' }).click();
  await expect(notebook.getByRole('button', { name: 'I have this' })).toHaveAttribute('aria-pressed', 'true');

  // The outline, with a time estimate computed by the app.
  await page.getByTestId('confirm-scope').click();
  await expect(step).toHaveText('Outline ready for you to review', { timeout: 20_000 });
  const course = page.getByTestId('course-map');
  await expect(course).toContainText('It is not an official standard.');
  await expect(page.getByTestId('course-estimate')).toContainText('About 24 hours');
  await expect(page.getByTestId('level-L1')).toContainText('You start here');
  await expect(page.getByTestId('level-L3')).toContainText('written once you approve the outline');

  // Ask for a change, then approve the redesigned outline.
  await page.getByTestId('change-outline').click();
  await page.getByLabel('What should change?').fill('More practice, less theory.');
  await page.getByRole('button', { name: 'Redesign the outline' }).click();
  await expect(course).toContainText('Changed as you asked: "More practice, less theory."', { timeout: 20_000 });
  await expect(step).toHaveText('Outline ready for you to review');
  await page.getByTestId('approve-outline').click();

  // The first two levels get their concept nodes; the third waits.
  await expect(step).toHaveText('Course ready', { timeout: 30_000 });
  await expect(page.getByText('Your course is planned')).toBeVisible();
  await expect(page.getByTestId('level-L1')).toContainText('find a percentage of a number');
  await expect(page.getByTestId('level-L1')).toContainText('Method · Methods · 20 min');
  await expect(page.getByTestId('level-L2')).toContainText('Level check:');
  await expect(page.getByTestId('level-L3')).toContainText('written when you get close to it');

  // The first lesson is written and checked without being asked for; the next one on request.
  const first = page.getByTestId('lesson-les1');
  await expect(first).toContainText('Ready', { timeout: 30_000 });
  await expect(first).toContainText('checked independently, no corrections needed');
  await expect(first).toContainText('About 22 minutes · 15 steps · 4 questions');
  await expect(page.getByTestId('write-les3')).toHaveCount(0);
  await page.getByTestId('write-les2').click();
  await expect(page.getByTestId('lesson-les2')).toContainText('Ready', { timeout: 30_000 });
  await expect(page.getByTestId('write-les3')).toBeVisible();
  // A lesson's content and answers are never on this page.
  await expect(page.getByTestId('lessons')).not.toContainText('The first statement');

  // It shows up in the list and on Today, and survives a reload.
  await page.reload();
  await expect(step).toHaveText('Course ready');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await expect(page.getByTestId('skills-list')).toContainText('Percentages and ratios');
  await expect(page.getByTestId('skills-list')).toContainText('8 concepts written so far');
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByTestId('today-skills')).toContainText('Course ready');
  expect(dialogs).toEqual([]);
});

test('an unsafe request is declined with alternatives, and a hands-on one is partial', async ({ page }) => {
  await openAs(page, 'Mapper');
  await startSkill(page, 'Perform an appendectomy');
  await expect(page.getByTestId('skill-step')).toHaveText('Not something the app can teach', { timeout: 20_000 });
  await expect(page.getByTestId('teachability')).toContainText('What the app can teach instead');
  await expect(page.getByTestId('confirm-scope')).toHaveCount(0);

  // An alternative carries over into a new request.
  await page.getByTestId('alternatives').getByRole('button', { name: 'Try this instead' }).first().click();
  await expect(page.getByTestId('new-skill-form').getByLabel('What do you want to learn?')).toHaveValue('The science behind it');

  await startSkill(page, 'First aid');
  await expect(page.getByTestId('skill-step')).toHaveText('Ready for you to review', { timeout: 20_000 });
  await expect(page.getByText('Can be taught in part')).toBeVisible();
  await expect(page.getByTestId('teachability')).toContainText('An accredited in-person course');
  // A partial course starts only after the learner accepts what is left out.
  await expect(page.getByTestId('confirm-scope')).toBeDisabled();
  await page.getByTestId('understand-scope').check();
  await expect(page.getByTestId('confirm-scope')).toBeEnabled();
});

test('a skill can be deleted, and another profile never sees it', async ({ page }) => {
  await openAs(page, 'Mapper');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('skills-list').getByRole('link', { name: /First aid/ }).click();
  await page.getByTestId('delete-skill').click();
  await page.getByTestId('confirm-delete-skill').click();
  await expect(page.getByTestId('skills-list')).not.toContainText('First aid');
  await expect(page.getByTestId('skills-list')).toContainText('Percentages and ratios');

  await page.getByTestId('switch-profile').click();
  await openAs(page, 'Visitor');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await expect(page.getByText('Nothing here yet.')).toBeVisible();
});
