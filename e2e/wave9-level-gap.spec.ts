import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// A gap below the level (spec/09 §9.3, item 3), in Demo mode. A skill whose name says the learner is
// "picking up" something gets the sample course that starts at its second level, and that level
// takes one thing for granted from the first: finding a percentage of a number. So the quick check
// before its second unit asks three things, the first about that. Here it is taken by keyboard and
// that first question is missed: the page says in words what is gone over first and why, the first
// level is mapped, and its lesson for the gap stands before the unit.
// It makes its own profile and does not move the app's clock.
// Set PACE_LEVEL_GAP_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_LEVEL_GAP_SHOTS;
const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;
const ASSUMED = 'Finding a percentage of a number without help, for example 15% of 80.';
const METHOD = 'Sample method 3: find a percentage of a number';
const IDEA = 'Sample idea 4: why the method works';
const GAP_LESSON = 'Sample method 11: find a percentage of a number';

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

interface Gap {
  stage: string;
  lessons: { id: string; status: string }[];
}
interface Skill {
  unitChecks: { status: string; gaps: Gap[] }[];
  lessons: { key: string; levelKey: string; status: string; nodeTitles: string[]; goesOver?: string }[];
  map: { startLevelKey: string; levels: { key: string; mapState: string; units: { nodes: { title: string }[] }[] }[] };
  nodeCount: number;
}

/** Makes the picking-up course, starts its first lesson, and waits for the check before its second unit. */
async function courseWithCheck(page: Page, name: string): Promise<string> {
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(name);
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 30_000 });
  const skillId = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.getByTestId('open-les1').click();
  await page.getByTestId('start-lesson').click();
  await expect(page.getByTestId('start-lesson')).toHaveCount(0);
  await expect.poll(async () => (await api<Skill>(page, 'GET', `/api/skills/${skillId}`)).unitChecks.map((c) => c.status), { timeout: 30_000 }).toEqual(['ready']);
  return skillId;
}

test('a gap below the level: the check asks about an earlier level, a miss is gone over first, and its lesson stands before the unit', async ({ page }) => {
  test.setTimeout(300_000);
  // Everything the server sends about the check, to see that no answer key reaches the browser.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/unit-checks/')) sent.push(await r.text().catch(() => ''));
  });

  await openAs(page, 'Gapper Wren');
  const skillId = await courseWithCheck(page, 'Picking up percentages');
  // The course starts at its second level; the one beneath it has no concepts written.
  const before = await api<Skill>(page, 'GET', `/api/skills/${skillId}`);
  expect(before.map.startLevelKey).toBe('L2');
  expect(before.map.levels.find((l) => l.key === 'L1')!.mapState).toBe('outline');

  // The course page says a check is waiting: three questions now, one more than the unit's own two.
  await page.goto(`/skills/${skillId}`);
  const lessons = page.getByTestId('lessons');
  await expect(lessons.getByTestId('unit-check-line-U2')).toContainText('A quick check before “More methods”');
  await expect(lessons.getByTestId('unit-check-line-U2')).toContainText('3 short questions');
  await expect(lessons.getByTestId('level-gaps')).toHaveCount(0);

  // From here on, by keyboard alone.
  await tabTo(page, lessons.getByTestId('unit-check-line-U2'), 'the line on the course page');
  await page.keyboard.press('Enter');
  const check = page.getByTestId('unit-check');
  const intro = check.getByTestId('unit-check-intro');
  await expect(intro).toContainText('3 short questions. There is no timer.');
  // It says before it starts that part of it is about an earlier level, and what a gap there leads to.
  await expect(intro.getByTestId('unit-check-asks-below')).toHaveText('Part of it is about an earlier level that this unit builds on. If something there is not in place yet, it is gone over first.');
  await checkScreen(page, check, 'the start of the check', 'intro');

  await tabTo(page, intro.getByTestId('unit-check-start'), 'Start the check');
  await page.keyboard.press('Enter');
  const question = check.getByTestId('unit-check-question');
  // The question about the earlier level comes first.
  await expect(question).toContainText('Question 1 of 3');
  await expect(question).toContainText(ASSUMED);
  await checkScreen(page, check, 'the question about an earlier level', 'question');

  // It is missed: a typed answer that is not the right one.
  await tabTo(page, question.getByLabel('Your answer'), 'the answer box');
  await page.keyboard.type('not sure how');
  await page.keyboard.press('Tab');
  expect(await focusedTestId(page)).toBe('unit-check-submit');
  await page.keyboard.press('Enter');
  // Nothing says how that went: the next question simply follows, on the unit's own idea.
  await expect(question).toContainText('Question 2 of 3');
  await expect(question).toContainText(IDEA);
  await expect(check).not.toContainText(/correct|wrong|right answer/i);
  // "I don't know" to the idea (Submit is off while the box is empty, so one Tab past the box is "I don't know").
  await page.keyboard.press('Tab');
  await expect(question.getByLabel('Your answer')).toBeFocused();
  await page.keyboard.press('Tab');
  expect(await focusedTestId(page)).toBe('unit-check-idk');
  await page.keyboard.press('Enter');
  // The unit's method is known.
  await expect(question).toContainText('Question 3 of 3');
  await expect(question).toContainText(METHOD);
  await page.keyboard.press('Tab');
  await expect(question.getByLabel('Your answer')).toBeFocused();
  await page.keyboard.type('ready');
  await page.keyboard.press('Tab');
  expect(await focusedTestId(page)).toBe('unit-check-submit');
  await page.keyboard.press('Enter');

  // The result, in words: one thing from an earlier level is gone over first, and why.
  const result = check.getByTestId('unit-check-result');
  await expect(result.getByRole('heading', { name: 'What happens next' })).toBeFocused();
  const below = result.getByTestId('unit-check-below');
  await expect(below).toContainText('From an earlier level');
  await expect(below.getByTestId('unit-check-gap')).toContainText(ASSUMED);
  await expect(below.getByTestId('unit-check-gap')).toContainText('The quick check showed this is not in place yet, and this level takes it for granted. So it is gone over first, before “More methods” starts.');
  // The earlier level is mapped meanwhile, and the lesson that goes over it is named and written.
  await expect(below.getByTestId('unit-check-gap-lessons')).toContainText(GAP_LESSON, { timeout: 30_000 });
  await expect(below.getByTestId('unit-check-gap-lesson')).toBeVisible({ timeout: 40_000 });
  // The unit's own concepts are told as before.
  await expect(result.getByTestId('unit-check-brief')).toContainText(METHOD);
  await expect(result.getByTestId('unit-check-full')).toContainText(IDEA);
  // No mark and no count of right answers anywhere.
  await expect(result).not.toContainText(/\d+\s*(out of|\/)\s*\d+|\b\d+ of \d+\b|score|correct|points?\b/i);
  await checkScreen(page, check, 'the result with a gap', 'result');
  // No key, rubric or model answer was ever sent.
  expect(sent.length).toBeGreaterThanOrEqual(4);
  for (const body of sent) expect(body).not.toMatch(/canonical|A complete answer states|criterion|"answer"\s*:|"outcome"/);

  // Back on the course page, still by keyboard.
  await tabTo(page, result.getByRole('link', { name: 'Back to the course' }), 'Back to the course');
  await page.keyboard.press('Enter');
  // One line says what comes first and why, with a way straight into it.
  const line = lessons.getByTestId('level-gaps');
  await expect(line).toContainText('Before “More methods”, one thing from an earlier level is gone over first.');
  await expect(line).toContainText('The quick check showed this is not in place yet, and this level takes it for granted.');
  await expect(line).toContainText(ASSUMED);
  await expect(line).toContainText('1 lesson from “Foundations”, then the unit carries on.');
  await checkScreen(page, line, 'the line on the course page', 'course-line');

  // The lesson for the gap stands before every lesson of the level the learner is in, under the earlier level's name.
  const rows = lessons.locator('li[data-testid^="lesson-les"]');
  await expect(rows.first()).toHaveAttribute('data-testid', 'lesson-les7');
  await expect(rows.first()).toContainText(GAP_LESSON);
  await expect(lessons.getByTestId('goes-over-les7')).toContainText(`gone over first because a quick check showed it is not in place yet: ${ASSUMED}`);
  await expect(lessons.getByRole('heading', { name: 'Foundations · gone over first' })).toBeVisible();
  // The unit's own lesson waits behind it: it is not written, and cannot be asked for ahead of it.
  await expect(lessons.getByTestId('lesson-les2')).toContainText(IDEA);
  await expect(lessons.getByTestId('lesson-les2')).not.toContainText(METHOD);
  await expect(lessons.getByTestId('lesson-les2')).toContainText('After what comes first');
  await expect(lessons.getByTestId('lesson-les2')).toContainText('Written once you have started what comes first from an earlier level.');
  await expect(lessons.getByTestId('write-les2')).toHaveCount(0);
  await checkScreen(page, lessons.locator('ol').first(), 'the lesson for the gap, on the course page', 'course-lesson');

  // The course map shows the earlier level with only what is gone over; the rest of it is not part of this course.
  const level = page.getByTestId('level-L1');
  await expect(level).toContainText(GAP_LESSON);
  await expect(level).not.toContainText('Sample idea 9');
  await expect(level.getByTestId('level-below-L1')).toContainText('Your course starts above this level. Only what a quick check found missing is gone over');
  const after = await api<Skill>(page, 'GET', `/api/skills/${skillId}`);
  expect(after.map.levels.find((l) => l.key === 'L1')!.mapState).toBe('mapped');
  expect(after.lessons[0]).toMatchObject({ key: 'les7', levelKey: 'L1', status: 'ready', goesOver: ASSUMED });
  expect(after.unitChecks[0]!.gaps).toMatchObject([{ stage: 'to_take' }]);

  // Today says so too, and not in a Quick session.
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  const today = page.getByTestId('level-gaps');
  await expect(today).toContainText('Before “More methods” in');
  await expect(today).toContainText(ASSUMED);
  await page.getByRole('radio', { name: /^Quick/ }).click();
  await expect(page.getByText('Quick is reviews only.')).toBeVisible();
  await expect(today).toHaveCount(0);
  await page.getByRole('radio', { name: /^Standard/ }).click();
  await expect(today).toBeVisible();
  await checkScreen(page, today, 'the line on Today', 'today-line');

  // Into the lesson from that line, by keyboard. Starting it has the unit's own lesson written meanwhile.
  await tabTo(page, today.getByTestId('gap-lesson-U2'), 'Start it');
  await page.keyboard.press('Enter');
  await page.getByTestId('start-lesson').click();
  await expect(page.getByTestId('start-lesson')).toHaveCount(0);
  await expect
    .poll(async () => (await api<Skill>(page, 'GET', `/api/skills/${skillId}`)).lessons.filter((l) => l.key === 'les7' || l.key === 'les2').map((l) => l.status), { timeout: 40_000 })
    .toEqual(['started', 'ready']);
});

test('a right answer about the earlier level changes nothing', async ({ page }) => {
  test.setTimeout(180_000);
  await openAs(page, 'Gapper Wren');
  const skillId = await courseWithCheck(page, 'Picking up ratios');
  await page.goto(`/skills/${skillId}`);
  await page.getByTestId('unit-check-line-U2').click();
  const check = page.getByTestId('unit-check');
  await tabTo(page, check.getByTestId('unit-check-start'), 'Start the check');
  await page.keyboard.press('Enter');
  const question = check.getByTestId('unit-check-question');
  await expect(question).toContainText(ASSUMED);
  await question.getByLabel('Your answer').fill('ready');
  await check.getByTestId('unit-check-submit').click();
  await expect(question).toContainText('Question 2 of 3');
  // The rest is left: what was answered stands, and the unit is taught as planned.
  await check.getByTestId('unit-check-stop').click();
  const result = check.getByTestId('unit-check-result');
  await expect(result.getByTestId('unit-check-in-place')).toContainText(`You showed that this is in place, so nothing changes: “${ASSUMED}”`);
  await expect(result.getByTestId('unit-check-gap')).toHaveCount(0);
  await checkScreen(page, check, 'the result with nothing missing', 'in-place');
  await result.getByRole('link', { name: 'Back to the course' }).click();
  const lessons = page.getByTestId('lessons');
  await expect(lessons.getByTestId('level-gaps')).toHaveCount(0);
  await expect(lessons.getByRole('heading', { name: /gone over first/ })).toHaveCount(0);
  await expect(lessons.getByTestId('lesson-les2')).toContainText(METHOD);
  // Nothing was mapped for it.
  const skill = await api<Skill>(page, 'GET', `/api/skills/${skillId}`);
  expect(skill.map.levels.find((l) => l.key === 'L1')!.mapState).toBe('outline');
  expect(skill.lessons.every((l) => l.levelKey !== 'L1')).toBe(true);
});
