import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// A widget inside an alternative explanation, in Demo mode. The Demo lesson for a skill named
// "Interactive explainers" has a second alternative that is a worked example to step through.
// It is help that only some learners open: no gate before it, no questions after it, and the
// lesson carries on whether or not it is finished. It makes its own profile and course.
// Set PACE_ALT_WIDGET_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_ALT_WIDGET_SHOTS;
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

const current = (page: Page) => page.locator('[aria-current="step"]');

test('an alternative explanation can hold a widget: no gate, no questions, kept as it was left, never in the way', async ({ page }) => {
  test.setTimeout(180_000);
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/lessons/')) sent.push(await r.text().catch(() => ''));
  });
  const everSent = (text: string) => sent.some((body) => body.includes(text));

  await openAs(page, 'Alternatives');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Interactive explainers');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await page.getByTestId('start-lesson').click();

  // To the first explanation: the opening question, a prediction, then how it works.
  await page.getByTestId('continue').click();
  await page.getByTestId('no-idea').click();
  await page.getByRole('button', { name: 'Show me how it works' }).click();
  const explain = current(page).getByTestId('explain');
  await expect(explain).toBeVisible();
  const planned = (await explain.textContent())!;
  await expect(explain.getByTestId('widget')).toHaveCount(0);
  // Nothing of the alternative's widget has been sent while the planned explanation is showing.
  expect(everSent('Find 10%')).toBe(false);

  // The first alternative is words or a picture; the second is the worked example to step through.
  await page.getByTestId('explain-differently').click();
  await expect(explain.getByTestId('widget')).toHaveCount(0);
  await page.getByTestId('explain-differently').click();
  await expect(explain).toContainText('Try breaking a percentage into parts');
  const w = explain.locator('[data-testid="widget"][data-widget="worked_example_stepper"]');
  await expect(w).toBeVisible();
  // No gate in front of it, no "what you noticed" box after it, and the lesson can carry on at once.
  await expect(page.getByTestId('widget-step')).toHaveCount(0);
  await expect(page.getByTestId('widget-commit-guess')).toHaveCount(0);
  await expect(page.getByTestId('widget-explain')).toHaveCount(0);
  await expect(page.getByTestId('continue')).toBeEnabled();
  await expect(explain.getByTestId('widget-text-alternative')).toHaveCount(1);
  // A step still waits for a guess of the learner's own: the later steps and the result are not in the page or on the wire.
  await expect(w).not.toContainText('Find 10%');
  expect(everSent('Find 10%')).toBe(false);
  expect(everSent('So 15% of 80 is 12.')).toBe(false);

  // By keyboard alone: a guess, then the step.
  await w.getByRole('textbox', { name: 'Which easy percentage would you find first?' }).focus();
  await page.keyboard.type('Ten percent');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(w.getByTestId('stepper-steps')).toContainText('Find 10%: 80 ÷ 10 = 8.');
  await expect(w.getByTestId('stepper-steps')).toContainText('Your guess was: Ten percent');
  await expect(w.getByTestId('widget-state')).toHaveText('1 of 3 steps shown. Step 2 is waiting for your guess.');
  await expect(w).not.toContainText('So 15% of 80 is 12.');

  // The explanation with its widget, at both sizes and in both themes.
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    const where = `a widget in an alternative explanation at ${width} ${scheme}`;
    expect(await staticProblems(w), where).toEqual([]);
    await expectNamedControls(w, where);
    await expectKeyboardReach(page, w, where);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(1);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await w.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(SHOTS, `alt-widget-${width}-${scheme}.jpg`), type: 'jpeg', quality: 82 });
    }
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });

  // Round to the planned explanation and back: the widget is as it was left.
  await page.getByTestId('explain-differently').click();
  await expect(explain.locator('[data-testid="widget"]:visible')).toHaveCount(0);
  expect(await explain.textContent()).toContain(planned.slice(0, 40));
  await page.getByTestId('explain-differently').click();
  await page.getByTestId('explain-differently').click();
  await expect(w).toBeVisible();
  await expect(w.getByTestId('widget-state')).toHaveText('1 of 3 steps shown. Step 2 is waiting for your guess.');
  await expect(w.getByTestId('stepper-steps')).toContainText('Your guess was: Ten percent');

  // And after the page is loaded again.
  await page.reload();
  await expect(w).toBeVisible();
  await expect(w.getByTestId('widget-state')).toHaveText('1 of 3 steps shown. Step 2 is waiting for your guess.');
  await expect(w.getByTestId('stepper-steps')).toContainText('Your guess was: Ten percent');

  // The lesson carries on with the widget unfinished, and what follows is the lesson's own next step.
  await page.getByTestId('continue').click();
  await expect(current(page)).toContainText('something to try for yourself');
  await expect(current(page)).not.toContainText('Try breaking a percentage into parts');
  // The explanation left behind still shows what was done, and takes no more input.
  const left = page.getByTestId('explain').first().locator('[data-testid="widget"][data-widget="worked_example_stepper"]');
  await expect(left.getByTestId('stepper-steps')).toContainText('Your guess was: Ten percent');
  await expect(left.getByRole('button', { name: 'Show this step' })).toHaveCount(0);
});
