import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// A check beside the first lesson of a course that starts above its lowest level (spec/09 §9.4,
// stage B, for the unit a course starts in), in Demo mode. A skill whose name says the learner is
// "jumping into" something gets the sample course that starts at its second level, and that level
// takes an idea for granted from the first. The first lesson is written and on offer as always; the
// check stands beside it. Here it is taken by keyboard and missed while that lesson is written and
// not started: the lesson is held back, the lesson for the gap is offered first, and one button
// takes it out of the course again.
// It makes its own profile and does not move the app's clock.
// Set PACE_START_CHECK_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_START_CHECK_SHOTS;
const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;
const ASSUMED = 'Saying what a percentage is: a part out of a hundred.';
const GAP_LESSON = 'Sample idea 9: what it is';
const FIRST_IDEA = 'Sample idea 1: what it is';
const PROFILE = 'Starter Finch';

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
  canDrop: boolean;
  unitUnderWay: boolean;
  lessons: { id: string; status: string }[];
}
interface Skill {
  unitChecks: { id: string; status: string; atStart: boolean; gaps: Gap[] }[];
  lessons: { id: string; key: string; levelKey: string; status: string; nodeTitles: string[]; goesOver?: string; heldBy?: string }[];
  map: { startLevelKey: string; levels: { key: string; mapState: string; units: { nodes: { title: string }[] }[] }[] };
  nodeCount: number;
}

/** Makes the jumping-in course and waits until its first lesson is written and the check beside it is ready. */
async function courseWithStartCheck(page: Page, name: string): Promise<string> {
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(name);
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 40_000 });
  const skillId = new URL(page.url()).pathname.split('/').at(-1)!;
  await expect.poll(async () => (await api<Skill>(page, 'GET', `/api/skills/${skillId}`)).unitChecks.map((c) => [c.status, c.atStart]), { timeout: 40_000 }).toEqual([['ready', true]]);
  return skillId;
}

test('a check beside the first lesson: a miss holds the written lesson back, its lesson comes first, and one button takes it out again', async ({ page }) => {
  test.setTimeout(360_000);
  // Everything the server sends about the check, to see that no answer key reaches the browser.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/unit-checks/')) sent.push(await r.text().catch(() => ''));
  });

  await openAs(page, PROFILE);
  const skillId = await courseWithStartCheck(page, 'Jumping into percentages');
  const before = await api<Skill>(page, 'GET', `/api/skills/${skillId}`);
  expect(before.map.startLevelKey).toBe('L2');
  expect(before.map.levels.find((l) => l.key === 'L1')!.mapState).toBe('outline');
  const firstLesson = before.lessons.find((l) => l.key === 'les1')!;
  expect(firstLesson.status).toBe('ready');

  // The course page: the first lesson is written and can be started, and the check stands beside it.
  await page.goto(`/skills/${skillId}`);
  const lessons = page.getByTestId('lessons');
  const line = lessons.getByTestId('unit-check-line-U1');
  await expect(line).toContainText('A quick check on what your starting level builds on.');
  await expect(line).toContainText('1 short question about earlier levels. Your lesson does not wait for it.');
  await expect(lessons.getByTestId('open-les1')).toContainText('Start this lesson');
  await expect(lessons.getByTestId('lesson-les1')).toContainText('Ready');
  await checkScreen(page, lessons.getByTestId('unit-checks-waiting'), 'the line on the course page', 'course-line');

  // Today offers both: the lesson and the check. Not the check in a Quick session.
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByTestId('today-lesson')).toHaveCount(1);
  const todayLine = page.getByTestId('unit-check-line-U1');
  await expect(todayLine).toContainText('A quick check on what your starting level builds on, in');
  await page.getByRole('radio', { name: /^Quick/ }).click();
  await expect(page.getByText('Quick is reviews only.')).toBeVisible();
  await expect(todayLine).toHaveCount(0);
  await page.getByRole('radio', { name: /^Standard/ }).click();
  await expect(todayLine).toBeVisible();
  await checkScreen(page, page.getByTestId('unit-checks-waiting'), 'the line on Today', 'today-line');

  // From here on, by keyboard alone.
  await tabTo(page, todayLine, 'the line on Today');
  await page.keyboard.press('Enter');
  const check = page.getByTestId('unit-check');
  await expect(check.getByRole('heading', { name: 'A quick check on what your starting level builds on' })).toBeVisible();
  const intro = check.getByTestId('unit-check-intro');
  await expect(intro).toContainText('Your course starts above its first level.');
  await expect(intro).toContainText('One short question. There is no timer.');
  await expect(intro.getByTestId('unit-check-asks-below')).toHaveText('If something is not in place yet, it is gone over first, before you go further. If it all is, nothing changes.');
  await expect(intro.getByTestId('unit-check-no-wait')).toHaveText('Your lesson does not wait for this. You can start it now and come back, or skip the check.');
  await checkScreen(page, check, 'the start of the check', 'intro');

  await tabTo(page, intro.getByTestId('unit-check-start'), 'Start the check');
  await page.keyboard.press('Enter');
  const question = check.getByTestId('unit-check-question');
  await expect(question).toContainText('Question 1 of 1');
  await expect(question).toContainText(ASSUMED);
  await checkScreen(page, check, 'the question about an earlier level', 'question');

  // It is missed: a typed answer that is not the right one.
  await tabTo(page, question.getByLabel('Your answer'), 'the answer box');
  await page.keyboard.type('not sure');
  await page.keyboard.press('Tab');
  expect(await focusedTestId(page)).toBe('unit-check-submit');
  await page.keyboard.press('Enter');

  // The result, in words: one thing is gone over first, and why. Nothing about the unit's own concepts.
  const result = check.getByTestId('unit-check-result');
  await expect(result.getByRole('heading', { name: 'What happens next' })).toBeFocused();
  const below = result.getByTestId('unit-check-below');
  await expect(below.getByTestId('unit-check-gap')).toContainText(ASSUMED);
  await expect(below.getByTestId('unit-check-gap')).toContainText('The quick check showed this is not in place yet, and this level takes it for granted. So it is gone over first, before “Deeper ideas” starts.');
  await expect(result.getByTestId('unit-check-full')).toHaveCount(0);
  await expect(result.getByTestId('unit-check-brief')).toHaveCount(0);
  await expect(result.getByTestId('unit-check-start-note')).toHaveText('The lessons of “Deeper ideas” are taught as planned: this check asked nothing about them.');
  // The earlier level is mapped meanwhile; its lesson is named, written, and is what comes next.
  await expect(below.getByTestId('unit-check-gap-lessons')).toContainText(GAP_LESSON, { timeout: 40_000 });
  await expect(result.getByTestId('unit-check-lesson')).toBeVisible({ timeout: 60_000 });
  // One button still takes it out of the course.
  await expect(below.getByRole('button', { name: 'Go on without it' })).toBeVisible();
  await expect(result).not.toContainText(/\d+\s*(out of|\/)\s*\d+|\b\d+ of \d+\b|score|correct|points?\b/i);
  await checkScreen(page, check, 'the result with a gap', 'result');
  expect(sent.length).toBeGreaterThanOrEqual(2);
  for (const body of sent) expect(body).not.toMatch(/canonical|A complete answer states|criterion|"answer"\s*:|"outcome"/);

  // The button below the result leads to the lesson for the gap, not to the lesson that was written first.
  const held = await api<Skill>(page, 'GET', `/api/skills/${skillId}`);
  const gapLesson = held.lessons.find((l) => l.levelKey === 'L1')!;
  expect(held.lessons.map((l) => [l.key, l.levelKey, l.status, l.heldBy ?? null]).slice(0, 2)).toEqual([[gapLesson.key, 'L1', 'ready', null], ['les1', 'L2', 'ready', 'gap_to_take']]);
  await expect(result.getByTestId('unit-check-lesson')).toHaveAttribute('href', `/lessons/${gapLesson.id}`);

  // Back on the course page, still by keyboard.
  await tabTo(page, result.getByRole('link', { name: 'Back to the course' }), 'Back to the course');
  await page.keyboard.press('Enter');
  const gapLine = lessons.getByTestId('level-gaps');
  await expect(gapLine).toContainText('Before “Deeper ideas”, one thing from an earlier level is gone over first.');
  await expect(gapLine).toContainText(ASSUMED);
  await expect(gapLine).toContainText('1 lesson from “Foundations”, then the unit carries on.');
  await expect(gapLine.getByRole('button', { name: 'Go on without it' })).toBeVisible();
  await checkScreen(page, gapLine, 'what comes first, on the course page', 'course-gap');

  // The lesson for the gap stands first. The lesson that was written before is held back: it says why, and has no Start button.
  const rows = lessons.locator('li[data-testid^="lesson-les"]');
  await expect(rows.first()).toHaveAttribute('data-testid', `lesson-${gapLesson.key}`);
  await expect(rows.first()).toContainText(GAP_LESSON);
  const first = lessons.getByTestId('lesson-les1');
  await expect(first).toContainText(FIRST_IDEA);
  await expect(first).toContainText('After what comes first');
  await expect(first).not.toContainText('Ready');
  await expect(lessons.getByTestId('waits-les1')).toHaveText('Written and ready. It can be started once you have started what comes first from an earlier level, or once you choose to go on without it.');
  await expect(lessons.getByTestId('open-les1')).toHaveCount(0);
  await checkScreen(page, lessons.locator('ol').nth(1), 'the lesson that is held back, on the course page', 'course-held');

  // Opened by its address all the same, it cannot be started: the page says what comes first, before any button is
  // pressed, and offers the course page in place of a Start button.
  await page.goto(`/lessons/${firstLesson.id}`);
  await expect(page.getByTestId('lesson-waits')).toContainText('Something from an earlier level is gone over before this lesson. Start that first.');
  await expect(page.getByTestId('start-lesson')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open the course page' })).toBeVisible();
  expect((await api<Skill>(page, 'GET', `/api/skills/${skillId}`)).lessons.find((l) => l.key === 'les1')!.status).toBe('ready');

  // Today offers one lesson of this course: the one for the gap.
  await page.goto('/');
  await expect(page.getByTestId('today-lesson')).toHaveCount(1);
  await expect(page.getByTestId('today-lesson')).toHaveAttribute('href', `/lessons/${gapLesson.id}`);
  const todayGap = page.getByTestId('level-gaps');
  await expect(todayGap).toContainText('Before “Deeper ideas” in');
  await checkScreen(page, todayGap, 'what comes first, on Today', 'today-gap');

  // Going on without it, by keyboard: one button, and the lesson for the gap leaves the course.
  await tabTo(page, todayGap.getByRole('button', { name: 'Go on without it' }), 'Go on without it');
  await page.keyboard.press('Enter');
  await expect(todayGap).toHaveCount(0);
  await expect(page.getByTestId('today-lesson')).toHaveAttribute('href', `/lessons/${firstLesson.id}`);
  const after = await api<Skill>(page, 'GET', `/api/skills/${skillId}`);
  expect(after.lessons.map((l) => [l.key, l.levelKey, l.heldBy ?? null])[0]).toEqual(['les1', 'L2', null]);
  expect(after.lessons.every((l) => l.levelKey !== 'L1')).toBe(true);
  expect(after.unitChecks[0]!.gaps).toMatchObject([{ stage: 'dropped', canDrop: false }]);
  expect(after.nodeCount).toBe(before.nodeCount);

  // The course page is as it was before the check, and the first lesson can be started.
  await page.goto(`/skills/${skillId}`);
  await expect(lessons.getByTestId('level-gaps')).toHaveCount(0);
  await expect(lessons.getByRole('heading', { name: /gone over first/ })).toHaveCount(0);
  await expect(lessons.getByTestId('open-les1')).toContainText('Start this lesson');
  await checkScreen(page, lessons.locator('ol').first(), 'the course page after going on without it', 'course-after');
  // The check's own page says what was chosen, in words.
  await page.goto(`/unit-check/${after.unitChecks[0]!.id}`);
  await expect(page.getByTestId('unit-check-gap')).toContainText('You chose to go on without going over it, so the unit carries on as planned.');
  await page.goto(`/lessons/${firstLesson.id}`);
  await page.getByTestId('start-lesson').click();
  await expect(page.getByTestId('start-lesson')).toHaveCount(0);
});

test('a right answer beside the first lesson changes nothing, and a miss with the lesson under way comes before the rest of the unit', async ({ page }) => {
  test.setTimeout(300_000);
  await openAs(page, PROFILE);
  const skillId = await courseWithStartCheck(page, 'Jumping into ratios');
  await page.goto(`/skills/${skillId}`);
  await page.getByTestId('unit-check-line-U1').click();
  const check = page.getByTestId('unit-check');
  await tabTo(page, check.getByTestId('unit-check-start'), 'Start the check');
  await page.keyboard.press('Enter');
  const question = check.getByTestId('unit-check-question');
  await expect(question).toContainText(ASSUMED);
  await question.getByLabel('Your answer').fill('ready');
  await check.getByTestId('unit-check-submit').click();
  const result = check.getByTestId('unit-check-result');
  await expect(result.getByTestId('unit-check-in-place')).toContainText(`You showed that this is in place, so nothing changes: “${ASSUMED}”`);
  await expect(result.getByTestId('unit-check-gap')).toHaveCount(0);
  await expect(result.getByTestId('unit-check-lesson')).toContainText('Start the next lesson');
  await checkScreen(page, check, 'the result with nothing missing', 'in-place');
  await result.getByRole('link', { name: 'Back to the course' }).click();
  const lessons = page.getByTestId('lessons');
  await expect(lessons.getByTestId('level-gaps')).toHaveCount(0);
  await expect(lessons.getByTestId('unit-checks-waiting')).toHaveCount(0);
  await expect(lessons.getByTestId('open-les1')).toContainText('Start this lesson');
  const skill = await api<Skill>(page, 'GET', `/api/skills/${skillId}`);
  expect(skill.map.levels.find((l) => l.key === 'L1')!.mapState).toBe('outline');
  expect(skill.lessons.every((l) => l.levelKey !== 'L1' && !l.heldBy)).toBe(true);

  // A second course: the first lesson is started before the check is looked at.
  const other = await courseWithStartCheck(page, 'Jumping into fractions');
  await page.getByTestId('open-les1').click();
  await page.getByTestId('start-lesson').click();
  await expect(page.getByTestId('start-lesson')).toHaveCount(0);
  const checkId = (await api<Skill>(page, 'GET', `/api/skills/${other}`)).unitChecks.find((c) => c.atStart)!.id;
  await page.goto(`/unit-check/${checkId}`);
  await check.getByTestId('unit-check-start').click();
  await check.getByTestId('unit-check-idk').click();
  const gap = check.getByTestId('unit-check-gap');
  // Said as it is: the unit is under way, so it comes before the rest of it. The lesson in hand carries on.
  await expect(gap).toContainText('So it is gone over first, before the rest of “Deeper ideas”.');
  await expect(check.getByTestId('unit-check-lesson')).toContainText('Carry on with your lesson');
  await expect(gap.getByTestId('unit-check-gap-lessons')).toContainText(GAP_LESSON, { timeout: 40_000 });
  await checkScreen(page, check, 'the result with the lesson under way', 'under-way');
  const now = await api<Skill>(page, 'GET', `/api/skills/${other}`);
  expect(now.lessons.find((l) => l.key === 'les1')!.status).toBe('started');
  expect(now.unitChecks.find((c) => c.atStart)!.gaps).toMatchObject([{ unitUnderWay: true }]);
});
