import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// The later look-back at the memory activities, in Demo mode: it opens twenty hours after "Symbols
// and words", is offered on Today and on "How you learn", asks for the words and the symbols once
// more with nothing shown again, and adds an early hint to "When to review". It makes its own
// profile. The two memory activities are done over the app's own API (their screens have a spec of
// their own); the look-back is done in the page, by keyboard. It moves the app's clock forward.
// Set PACE_LOOKBACK_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_LOOKBACK_SHOTS;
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

interface Span {
  length: number;
  index: 0 | 1;
  response: number[];
  ms: number;
  timedOut: boolean;
}
/** Two tries at each length up to five, all right, then two misses: enough for the activity to be scored. */
const spans = (sequences: Record<string, number[][]>, backward: boolean): Span[] =>
  Object.entries(sequences)
    .map(([length, pair]) => [Number(length), pair] as const)
    .sort((a, b) => a[0] - b[0])
    .slice(0, 5)
    .flatMap(([length, pair], at) => pair.map((sequence, index) => ({ length, index: index as 0 | 1, response: at < 4 ? (backward ? [...sequence].reverse() : sequence) : [], ms: 1500, timedOut: false })));

const flags = { pauses: 0, tabSwitches: 0, timeouts: 0, accommodations: [] };

/** The page as it stands at every size and theme: names, contrast, target size, keyboard reach, nothing spilling sideways. */
async function checkScreen(page: Page, testId: string, what: string, name: string) {
  const root = page.getByTestId(testId);
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    const where = `${what} at ${width} ${scheme}`;
    // These are not widgets: the two checks that ask for a widget's state in words do not apply.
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

test('the later look-back: it waits a day, is offered once on Today, and asks without showing anything again', async ({ page }) => {
  test.setTimeout(240_000);
  // Everything the server sends about the activities once the look-back has begun: no word may be in it.
  const sent: string[] = [];
  let watching = false;
  page.on('response', async (r) => {
    if (watching && r.url().includes('/api/learning-profile')) sent.push(await r.text().catch(() => ''));
  });

  await openAs(page, 'Lookback');

  // ---- The questionnaire and the two memory activities, over the API ----
  const form = await api<{ form: { formatItems: { id: string }[] } }>(page, 'GET', '/api/learning-profile');
  const intake = {
    goals: 'Read menus and chat a little on a trip next spring.',
    drivers: ['curiosity'],
    goal_orientation: 'mastery',
    daily_minutes: 20,
    focus_minutes: 15,
    tone: 'neutral',
    format_items: Object.fromEntries(form.form.formatItems.map((i) => [i.id, 3])),
    structure: 'guided',
    big_picture_first: true,
    momentum_lines: false,
    accommodations: [],
  };
  await api(page, 'POST', '/api/learning-profile/intake', { intake });
  const memory = await api<{ id: string; plan: { words: string[]; digitsForward: Record<string, number[][]>; digitsBackward: Record<string, number[][]>; spatial: Record<string, number[][]> } }>(page, 'POST', '/api/learning-profile/activities/memory/start', {});
  await api(page, 'POST', `/api/learning-profile/activities/${memory.id}/marks/words_done`, {});
  const words = memory.plan.words;
  await api(page, 'POST', `/api/learning-profile/activities/${memory.id}/finish`, {
    responses: { wordTrials: [0, 1, 2].map(() => ({ recalled: words.slice(0, 8), ms: 20_000 })), forward: spans(memory.plan.digitsForward, false), backward: spans(memory.plan.digitsBackward, true), spatial: 'not_measured', flags },
  });
  const pairs = await api<{ id: string; plan: { pairs: { word: string }[]; testOrders: number[][]; delayedPairOrder: number[] } }>(page, 'POST', '/api/learning-profile/activities/pairs/start', {});
  const symbolWords = pairs.plan.pairs.map((p) => p.word);
  const cycle = (n: number) => ({ answers: pairs.plan.testOrders[n]!.map((pair) => ({ pair, typed: symbolWords[pair]!, confidence: 70, ms: 4000 })) });
  for (const mark of ['pairs_done', 'words_recall', 'pairs_recall']) await api(page, 'POST', `/api/learning-profile/activities/${pairs.id}/marks/${mark}`, {});
  const saved = await api<{ lookBack: { state: string } | null; error?: string }>(page, 'POST', `/api/learning-profile/activities/${pairs.id}/finish`, {
    responses: { pairCycles: [cycle(0), cycle(1)], delayed: { words: words.slice(0, 8), pairs: pairs.plan.delayedPairOrder.map((pair) => ({ pair, typed: pair < 6 ? symbolWords[pair]! : '' })) }, reflection: null, flags },
  });
  expect(saved.error).toBeUndefined();
  expect(saved.lookBack?.state).toBe('waiting');

  // ---- Before it opens: not on Today, and "Not yet" on the profile page ----
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Hello, Lookback' })).toBeVisible();
  await expect(page.getByTestId('today-lookback')).toHaveCount(0);
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  const card = page.getByTestId('profile-lookback');
  await expect(card).toHaveAttribute('data-state', 'waiting');
  await expect(card).toContainText('It opens');
  await expect(card).toContainText('Not yet');
  await expect(page.getByTestId('lookback-start')).toHaveCount(0);
  await expect(page.getByTestId('trait-retention')).toContainText('Waiting for your first reviews');
  await checkScreen(page, 'profile-lookback', 'the look back, not open yet', 'profile-waiting');
  // Asking for it early by its address says why, and starts nothing.
  await page.goto('/learn/activity/delayed');
  await expect(page.getByText(/not time yet/)).toBeVisible();
  await expect(page.getByTestId('activity-begin')).toHaveCount(0);

  // ---- Twenty hours on: one line on Today ----
  await api(page, 'POST', '/api/test/clock', { advanceDays: 20.1 / 24 });
  await page.goto('/');
  const line = page.getByTestId('today-lookback');
  await expect(line).toBeVisible();
  await expect(line).toContainText('A look back');
  await expect(line).toContainText('Never a score');
  await checkScreen(page, 'today-lookback', 'the look back on Today', 'today');

  // "Not now", by keyboard: gone from Today for good, still on the profile page.
  await line.getByTestId('today-lookback-later').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('today-lookback')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Hello, Lookback' })).toBeVisible();
  await expect(page.getByTestId('today-lookback')).toHaveCount(0);
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect(card).toHaveAttribute('data-state', 'ready');
  await checkScreen(page, 'profile-lookback', 'the look back, open', 'profile-ready');

  // ---- The look-back itself, by keyboard alone ----
  watching = true;
  await card.getByTestId('lookback-start').focus();
  await page.keyboard.press('Enter');
  const begin = page.getByTestId('activity-begin');
  await expect(page.getByRole('heading', { name: 'A look back' })).toBeVisible();
  await expect(page.getByText('Nothing here is a score')).toBeVisible();
  await begin.focus();
  await page.keyboard.press('Enter');

  // The word list: four of the eight that were there a few minutes after learning.
  await expect(page.getByRole('heading', { name: 'The word list' })).toBeVisible();
  const box = page.getByLabel('The words you remember from the list');
  await box.fill(words.slice(0, 4).join(' '));
  await checkScreen(page, 'activity-panel', 'the word list in the look back', 'words');
  await box.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');

  // The symbols, one at a time, each with nothing beside it but a place to type.
  for (let i = 0; i < 8; i++) {
    await expect(page.getByText(`${i + 1} of 8`)).toBeVisible();
    const answer = page.getByTestId('lookback-answer');
    await expect(answer).toBeFocused();
    if (i === 0) await checkScreen(page, 'activity-panel', 'a symbol in the look back', 'symbol');
    await answer.focus();
    // None of the symbols' words comes back: a guess is typed for each.
    await page.keyboard.type(`guess${i}`);
    await page.keyboard.press('Enter');
  }

  // ---- Saved: back on the profile page, with an early hint in words ----
  await expect(page).toHaveURL(/\/learn$/, { timeout: 30_000 });
  await expect(page.getByTestId('profile-lookback')).toHaveCount(0);
  const retention = page.getByTestId('trait-retention');
  await expect(retention).toContainText('Still learning about you');
  await expect(retention).toContainText('A day or more after the memory activities');
  await expect(retention).toContainText('Reviews stay timed the standard way');
  // Four of fourteen came back: "a little of". Said in words, never as a count.
  await expect(retention).toContainText('you still had a little of the words and symbols');
  await checkScreen(page, 'trait-retention', 'the early hint on the profile page', 'hint');

  // No word of either kind was sent to the page while the look-back was under way or after it.
  for (const word of [...words, ...symbolWords]) expect(sent.some((body) => new RegExp(`"${word}"`).test(body)), `"${word}" was sent`).toBe(false);

  // Done once: nothing more on Today, and its address says so.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Hello, Lookback' })).toBeVisible();
  await expect(page.getByTestId('today-lookback')).toHaveCount(0);
  await page.goto('/learn/activity/delayed');
  await expect(page.getByText('already done this look back')).toBeVisible();
});
