import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// The quick check at the start of a unit (spec/09 §9.4, stage B), in Demo mode. A skill whose name
// says "refresher" gets the sample course with a second unit that starts afresh, so that unit has a
// check: one question on "why the method works" (an idea) and one on "find a percentage" (a method).
// The check is taken by keyboard: "I don't know" to the first, the right word to the second. So the
// method is known and the idea is not, and the lessons that follow differ for the two.
// It makes its own profile and does not move the app's clock.
// Set PACE_UNIT_CHECK_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_UNIT_CHECK_SHOTS;
const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;
const METHOD = 'Sample method 3: find a percentage of a number';
const IDEA = 'Sample idea 4: why the method works';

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

/** What a machine can decide about one screen, at both widths and in both color schemes. Screenshots when asked for. */
async function checkScreen(page: Page, root: Locator, what: string, name: string) {
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    const where = `${what} at ${width} ${scheme}`;
    // This is not a widget: the two checks that ask for a widget's state in words do not apply.
    expect((await staticProblems(root)).filter((p) => !/state description|text description of the state|text alternative/.test(p)), where).toEqual([]);
    await expectNamedControls(root, where);
    await expectKeyboardReach(page, root, where);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(1);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await root.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.jpg`), type: 'jpeg', quality: 82 });
    }
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

const focusedTestId = (page: Page): Promise<string | null> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? null);

/** Presses Tab until `target` has the keyboard, as a learner without a mouse would. Fails if it is never reached. */
async function tabTo(page: Page, target: Locator, what: string): Promise<void> {
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`Tab never reached ${what}`);
}

test('a quick check before a unit: taken by keyboard, answered in words, and the lessons that follow differ', async ({ page }) => {
  test.setTimeout(240_000);
  // Everything the server sends about the check, to see that no answer key reaches the browser.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/unit-checks/')) sent.push(await r.text().catch(() => ''));
  });

  await openAs(page, 'Checker Una');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('A fractions refresher');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 30_000 });
  const skillId = new URL(page.url()).pathname.split('/').at(-1)!;

  // The unit the course starts in has no check. Nothing is waiting yet.
  await expect(page.getByTestId('unit-checks-waiting')).toHaveCount(0);
  // Starting the lesson before the second unit has the check's questions written meanwhile.
  await page.getByTestId('open-les1').click();
  await page.getByTestId('start-lesson').click();
  await expect(page.getByTestId('start-lesson')).toHaveCount(0);
  await expect.poll(async () => (await api<{ unitChecks: { status: string }[] }>(page, 'GET', `/api/skills/${skillId}`)).unitChecks.map((c) => c.status), { timeout: 30_000 }).toEqual(['ready']);

  // The course page says a check is waiting, and the unit's lessons wait for it.
  await page.goto(`/skills/${skillId}`);
  const lessons = page.getByTestId('lessons');
  await expect(lessons.getByTestId('unit-check-line-U2')).toContainText('A quick check before “First methods”');
  await expect(lessons.getByTestId('lesson-les2')).toContainText('After the quick check');
  await expect(lessons.getByTestId('lesson-les2')).toContainText(METHOD);
  await expect(lessons.getByTestId('lesson-les3')).toContainText(IDEA);
  await expect(lessons.getByTestId('write-les2')).toHaveCount(0);
  await checkScreen(page, lessons.getByTestId('unit-checks-waiting'), 'the line on the course page', 'course-line');

  // Today says so too, in a Standard session and not in a Quick one.
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  const line = page.getByTestId('unit-checks-waiting');
  await expect(line).toContainText('A quick check before “First methods” in');
  await expect(line).toContainText('2 short questions');
  await page.getByRole('radio', { name: /^Quick/ }).click();
  await expect(page.getByText('Quick is reviews only.')).toBeVisible();
  await expect(line).toHaveCount(0);
  await page.getByRole('radio', { name: /^Standard/ }).click();
  await expect(line).toBeVisible();
  await checkScreen(page, line, 'the line on Today', 'today-line');

  // From here on, by keyboard alone.
  await tabTo(page, line.getByRole('link'), 'the line on Today');
  await page.keyboard.press('Enter');
  const check = page.getByTestId('unit-check');
  const intro = check.getByTestId('unit-check-intro');
  await expect(check.getByRole('heading', { level: 1 })).toHaveText('A quick check before “First methods”');
  await expect(intro).toContainText('A quick check before this unit, so you are not taught what you already know.');
  await expect(intro).toContainText('2 short questions. There is no timer.');
  await expect(intro).toContainText('You can stop at any point.');
  // Nothing counts down, and the tutor is not offered here, as in placement.
  await expect(page.getByTestId('tutor-open')).toHaveCount(0);
  await expect(check.locator('[role="timer"]')).toHaveCount(0);
  await checkScreen(page, check, 'the start of the check', 'intro');

  await tabTo(page, intro.getByTestId('unit-check-start'), 'Start the check');
  await page.keyboard.press('Enter');
  const question = check.getByTestId('unit-check-question');
  await expect(question).toContainText('Question 1 of 2');
  await expect(question).toContainText(IDEA);
  await checkScreen(page, check, 'a question', 'question');

  // The first question, on the idea: Tab to the answer box, then on to "I don't know" (Submit is off while the box is empty).
  // (The screen checks above moved the keyboard about, so the box is found by tabbing; on the second question it is one Tab away.)
  await tabTo(page, question.getByLabel('Your answer'), 'the answer box');
  await page.keyboard.press('Tab');
  expect(await focusedTestId(page)).toBe('unit-check-idk');
  await page.keyboard.press('Enter');
  // Nothing says how that went: the next question simply follows.
  await expect(question).toContainText('Question 2 of 2');
  await expect(question).toContainText(METHOD);
  await expect(check).not.toContainText(/correct|wrong|right answer/i);

  // The second, on the method: the keyboard is at the top of the new question, so Tab reaches the answer box.
  await page.keyboard.press('Tab');
  await expect(question.getByLabel('Your answer')).toBeFocused();
  await page.keyboard.type('ready');
  await page.keyboard.press('Tab');
  expect(await focusedTestId(page)).toBe('unit-check-submit');
  await page.keyboard.press('Enter');

  // The result, in words: what is gone over briefly and what is taught in full. No mark and no count.
  const result = check.getByTestId('unit-check-result');
  await expect(result.getByRole('heading', { name: 'What happens next' })).toBeFocused();
  await expect(result.getByTestId('unit-check-brief')).toContainText('Gone over briefly');
  await expect(result.getByTestId('unit-check-brief')).toContainText(METHOD);
  await expect(result.getByTestId('unit-check-brief')).toContainText(`The lesson “${IDEA}” opens with a short reminder of it.`);
  await expect(result.getByTestId('unit-check-brief')).toContainText('If it does not, it is taught after all.');
  await expect(result.getByTestId('unit-check-full')).toContainText('Taught in full');
  await expect(result.getByTestId('unit-check-full')).toContainText(IDEA);
  await expect(result.getByTestId('unit-check-full')).not.toContainText(METHOD);
  await expect(result).not.toContainText(/\d+\s*(of|out of|\/)\s*\d+|score|correct|%|points?\b/i);
  await checkScreen(page, check, 'the result', 'result');
  // No key, rubric or model answer was ever sent.
  expect(sent.length).toBeGreaterThanOrEqual(3);
  for (const body of sent) expect(body).not.toMatch(/canonical|A complete answer states|criterion|"answer"\s*:/);

  // The lessons that follow: one on the idea that was not known, none on the method that was.
  await tabTo(page, result.getByRole('link', { name: 'Back to the course' }), 'Back to the course');
  await page.keyboard.press('Enter');
  await expect(lessons.getByTestId('lesson-les2')).toContainText(IDEA);
  await expect(lessons.getByTestId('lesson-les2')).not.toContainText(METHOD);
  await expect(lessons.getByTestId('lesson-les3')).toHaveCount(0);
  await expect(lessons.getByTestId('unit-checks-waiting')).toHaveCount(0);
  await expect(lessons.getByTestId('unit-checks-taken')).toContainText(`In “First methods” you showed you already know “${METHOD}”`);
  await checkScreen(page, lessons.getByTestId('unit-checks-taken'), 'what the check found, on the course page', 'course-taken');
  // That lesson is written straight away, and opens with a line of reminder of what the learner already knows.
  await lessons.getByTestId('open-les2').click({ timeout: 40_000 });
  await page.getByTestId('start-lesson').click();
  await expect(page.getByText(`A short reminder of "${METHOD}", which you already know`)).toBeVisible();

  // The method has a review waiting, and no lesson; the check's answers were not mastery.
  const skill = await api<{ lessons: { nodeTitles: string[] }[]; masteredCount: number }>(page, 'GET', `/api/skills/${skillId}`);
  expect(skill.lessons.flatMap((l) => l.nodeTitles)).not.toContain(METHOD);
  expect(skill.masteredCount).toBe(0);
  // Today no longer mentions the check.
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hello, Checker Una' })).toBeVisible();
  await expect(page.getByTestId('unit-checks-waiting')).toHaveCount(0);
});

test('a quick check can be skipped as a whole, and the unit is then taught as it was planned', async ({ page }) => {
  test.setTimeout(120_000);
  await openAs(page, 'Checker Una');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Brushing up on ratios');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 30_000 });
  const skillId = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.getByTestId('open-les1').click();
  await page.getByTestId('start-lesson').click();
  await expect(page.getByTestId('start-lesson')).toHaveCount(0);
  await expect.poll(async () => (await api<{ unitChecks: { status: string }[] }>(page, 'GET', `/api/skills/${skillId}`)).unitChecks.map((c) => c.status), { timeout: 30_000 }).toEqual(['ready']);

  await page.goto(`/skills/${skillId}`);
  await page.getByTestId('unit-check-line-U2').click();
  await tabTo(page, page.getByTestId('unit-check-skip'), 'Skip the check');
  await page.keyboard.press('Enter');
  const closed = page.getByTestId('unit-check-closed');
  await expect(closed).toContainText('You skipped this check. The unit is taught in full.');
  await checkScreen(page, page.getByTestId('unit-check'), 'a skipped check', 'skipped');
  await closed.getByRole('link', { name: 'Back to the course' }).click();
  const lessons = page.getByTestId('lessons');
  await expect(lessons.getByTestId('lesson-les2')).toContainText(METHOD);
  await expect(lessons.getByTestId('lesson-les3')).toContainText(IDEA);
  await expect(lessons.getByTestId('lesson-les2')).not.toContainText('After the quick check');
  await expect(lessons.getByTestId('unit-checks-waiting')).toHaveCount(0);
  await expect(lessons.getByTestId('unit-checks-taken')).toHaveCount(0);
});
