import { expect, test, type Page } from '@playwright/test';

// Runs against the shared server in Demo mode. It makes its own profile and course.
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

async function outlineFor(page: Page, what: string) {
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(what);
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await expect(page.getByTestId('approve-with-placement')).toBeVisible({ timeout: 20_000 });
}

test('placement: a checklist, a few unmarked questions, then a starting level the learner can accept', async ({ page }) => {
  // Everything the server sends about placement, to check that no key or mark travels early.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/placement')) sent.push(await r.text().catch(() => ''));
  });

  await openAs(page, 'Placer');
  await outlineFor(page, 'Statistics basics');
  await page.getByTestId('approve-with-placement').click();

  // The checklist: "yes" to everything in the first level starts the questions one level up.
  const card = page.getByTestId('placement');
  await expect(card.getByTestId('placement-checklist')).toBeVisible();
  await expect(page.getByTestId('skill-step')).toHaveText('Finding where to start');
  const first = card.locator('fieldset').first();
  for (const yes of await first.getByRole('radio', { name: 'Yes' }).all()) await yes.click();
  await card.getByTestId('placement-ratings').click();

  // The questions are written and checked in the background, then asked one at a time.
  const question = card.getByTestId('placement-question');
  await expect(question).toBeVisible({ timeout: 30_000 });
  const asked: string[] = [];
  for (let i = 0; i < 12 && (await question.isVisible()); i++) {
    const text = await question.innerText();
    asked.push(/Question \d+\s+(.+)/.exec(text)?.[1] ?? text);
    // Nothing on screen says how the last answer went.
    await expect(card.getByText(/Got it|Not yet|Right|Partly there/)).toHaveCount(0);
    const number = `Question ${i + 1}`;
    await expect(question).toContainText(number);
    if (text.includes('Foundations')) {
      const typed = text.includes('type the word');
      await question.getByLabel('Your answer').fill(typed ? 'ready' : 'I already know this because of the reason behind it.');
      await card.getByTestId('placement-submit').click();
    } else {
      await card.getByTestId('placement-idk').click();
    }
    // The next question, or the result, replaces this one.
    await expect(question.getByText(number, { exact: true })).toHaveCount(0, { timeout: 15_000 });
  }
  // Each strand: not yet at the second level, then known at the first.
  expect(asked).toEqual(['Key ideas · Building up', 'Methods · Building up', 'Terms · Building up', 'Key ideas · Foundations', 'Methods · Foundations', 'Terms · Foundations']);

  // No key, rubric or mark was in anything sent while the questions were being asked.
  for (const secret of ['canonical', 'model_answer_md', '"rubric"', '"outcome"', 'A complete answer states the idea']) {
    expect(sent.some((body) => body.includes(secret)), secret).toBe(false);
  }

  // The result is code's; the write-up follows and can't change it.
  const result = card.getByTestId('placement-result');
  await expect(result).toContainText('Building up');
  await expect(result).toContainText('Your starting point');
  await expect(result).toContainText('Demo mode: you start at', { timeout: 20_000 });
  await expect(result.getByTestId('placement-lower')).toContainText('Foundations');
  await result.getByTestId('placement-start').click();

  // The course is mapped from that level, and its first lesson is written.
  await expect(page.getByTestId('skill-step')).toHaveText('Course ready', { timeout: 30_000 });
  await expect(page.getByTestId('placement')).toHaveCount(0);
  await expect(page.getByTestId('level-L2')).toContainText('You start here');
  // The level beneath the start is not mapped: its concepts are written only if a quick check finds a gap there.
  await expect(page.getByTestId('level-L1')).toContainText('Its concepts are written only if a quick check finds something missing here.');
  await expect(page.getByTestId('lessons')).toContainText('Building up');
  await expect(page.getByTestId('lesson-les1')).toContainText('Ready', { timeout: 30_000 });
});

test('placement can be skipped, and the course then starts at the beginning', async ({ page }) => {
  await openAs(page, 'Placer');
  await outlineFor(page, 'Geography of rivers');
  await page.getByTestId('approve-with-placement').click();
  await expect(page.getByTestId('placement-checklist')).toBeVisible();
  await page.getByTestId('placement-skip').click();
  await expect(page.getByTestId('skill-step')).toHaveText('Course ready', { timeout: 30_000 });
  await expect(page.getByTestId('level-L1')).toContainText('You start here');
});
