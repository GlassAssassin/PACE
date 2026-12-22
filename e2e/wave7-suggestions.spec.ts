import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// A suggested change, worded by the engine (`profile.explain`), in Demo mode. The suggestion is made
// by a tests-only route, the way the app's session-length rule makes one: reaching one for real
// takes ten study sessions. The page shows the app's own wording at once and the engine's once it
// is written and has passed the app's checks. It makes its own profile.
// Set PACE_SUGGESTION_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_SUGGESTION_SHOTS;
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

async function checkCard(page: Page, what: string, name: string) {
  const card = page.getByTestId('profile-proposals');
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    const where = `${what} at ${width} ${scheme}`;
    // This is not a widget: the two checks that ask for a widget's state in words do not apply.
    expect((await staticProblems(card)).filter((p) => !/state description|text description of the state|text alternative/.test(p)), where).toEqual([]);
    await expectNamedControls(card, where);
    await expectKeyboardReach(page, card, where);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(1);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.jpg`), type: 'jpeg', quality: 82 });
    }
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

const LINE = 'In 12 study sessions, answers in the last third of a session went less well than in the first third.';

test('a suggested change is shown with both ways to answer it, gets the engine’s words, and applies and undoes as before', async ({ page }) => {
  test.setTimeout(180_000);
  await openAs(page, 'Suggester');
  const form = await api<{ form: { formatItems: { id: string }[] } }>(page, 'GET', '/api/learning-profile');
  const intake = {
    goals: 'Read menus on a trip.',
    drivers: ['curiosity'],
    goal_orientation: 'mastery',
    daily_minutes: 30,
    focus_minutes: 25,
    tone: 'neutral',
    format_items: Object.fromEntries(form.form.formatItems.map((i) => [i.id, 3])),
    structure: 'guided',
    big_picture_first: true,
    momentum_lines: false,
    accommodations: [],
  };
  await api(page, 'POST', '/api/learning-profile/intake', { intake });
  expect(await api<{ made: boolean }>(page, 'POST', '/api/test/suggestion', {})).toEqual({ made: true });
  // How many calls the engine has had so far today, to see that wording a suggestion costs one.
  const callsBefore = (await api<{ taskId: string }[]>(page, 'GET', '/api/calls')).filter((c) => c.taskId === 'profile.explain').length;
  expect(callsBefore).toBe(0);

  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  const proposal = page.getByTestId('profile-proposal');
  await expect(proposal).toHaveCount(1);
  // The suggestion is there at once, whichever wording it has, with both ways to answer it.
  await expect(proposal.getByTestId('adaptation-apply')).toBeVisible();
  await expect(proposal.getByTestId('adaptation-decline')).toBeVisible();

  // Within a few seconds the engine's words arrive, checked by the app: a headline, what changes, why, and that it can be undone.
  await expect(proposal).toHaveAttribute('data-worded', 'engine', { timeout: 30_000 });
  await expect(proposal).toContainText('How long a session is planned for');
  const wording = proposal.getByTestId('proposal-wording');
  await expect(wording).toContainText('Plan sessions of about 15 minutes');
  await expect(wording).toContainText(LINE);
  await expect(wording).toContainText('you can undo it at any time');
  // No score, no push.
  for (const word of ['score', 'should', 'must', 'rank']) await expect(proposal).not.toContainText(word);

  // "Why am I seeing this?", by keyboard: the engine's sentence, and what the app itself recorded.
  const why = proposal.locator('summary');
  await why.focus();
  await page.keyboard.press('Enter');
  await expect(proposal.locator('details')).toContainText('Your own results pointed to this');
  await expect(proposal.locator('details')).toContainText('What the app recorded: Plan sessions of about 15 minutes.');
  await expect(proposal.locator('details')).toContainText('Until now: plan sessions at the length you said.');
  await checkCard(page, 'a suggestion in the engine’s words', 'worded');

  // It cost one call, and looking again costs none.
  await page.reload();
  await expect(page.getByTestId('profile-proposal')).toHaveAttribute('data-worded', 'engine');
  expect((await api<{ taskId: string }[]>(page, 'GET', '/api/calls')).filter((c) => c.taskId === 'profile.explain')).toHaveLength(1);

  // Applied by keyboard: it moves to the playbook, with its undo, and the suggestion is gone.
  await page.getByTestId('adaptation-apply').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('profile-proposals')).toHaveCount(0);
  const changes = page.getByTestId('profile-changes');
  await expect(changes).toContainText('Plan sessions of about 15 minutes');
  await changes.getByTestId('adaptation-undo').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('profile-changes')).toHaveCount(0);
});
