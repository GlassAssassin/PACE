import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// The line on Today when the AI engine cannot do its work (PROGRESS, Phase 6, Part 6e).
//
// The test server runs in Demo mode, where there is nothing to warn about, and the test must never touch the
// real Claude Code. So the page's own request for the engine's status is answered by the test: the server's
// real answer with one or two fields changed. Whether the server reports those fields rightly is the route
// test's business (apps/server/src/app.test.ts); here the page is checked.
// It makes its own profile and does not move the app's clock.
// Set PACE_ENGINE_NOTICE_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_ENGINE_NOTICE_SHOTS;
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

/** Answers the page's status request with the server's own answer, changed as a signed-out engine would report it. */
async function pretend(page: Page, change: (engine: Record<string, unknown>) => void) {
  await page.unroute('**/api/engine*');
  await page.route('**/api/engine*', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const engine = (await response.json()) as Record<string, unknown>;
    // An earlier test in the same run may have left a real refused call in the log (phase0 points the engine at a
    // program that is not there). Each case here says for itself whether the last call was refused.
    engine.lastCallRefused = null;
    change(engine);
    await route.fulfill({ response, json: engine });
  });
}

async function checkScreen(page: Page, root: Locator, what: string, name: string) {
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(350);
    const where = `${what} at ${width} ${scheme}`;
    expect((await staticProblems(root)).filter((p) => !/state description|text description of the state|text alternative/.test(p)), where).toEqual([]);
    await expectNamedControls(root, where);
    await expectKeyboardReach(page, root, where);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(1);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await root.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.jpg`), type: 'jpeg', quality: 70 });
    }
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

test('Today says when the AI engine is signed out, what to do, and nothing at all when it is fine', async ({ page }) => {
  test.setTimeout(180_000);
  await openAs(page, 'Engine Wren');
  const notice = page.getByTestId('engine-notice');

  // Demo mode: there is nothing to say.
  await expect(page.getByRole('heading', { name: 'Hello, Engine Wren' })).toBeVisible();
  await expect(notice).toHaveCount(0);

  // The owner's Claude Code says it is not signed in.
  await pretend(page, (e) => {
    e.config = { ...(e.config as object), adapter: 'claude_code' };
    e.status = { ready: false, state: 'not_signed_in', detail: 'Claude Code is installed but not signed in.' };
  });
  await page.reload();
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute('data-kind', 'not_signed_in');
  await expect(notice).toContainText('Claude Code isn’t signed in');
  await expect(notice).toContainText('run “claude”, and sign in');
  await expect(notice).toContainText('never asks for or stores your sign-in');
  // Said once: the engine card further down the page points up here instead of saying it again.
  await expect(page.getByText('Claude Code isn’t signed in')).toHaveCount(1);
  await expect(page.getByTestId('engine-check-pointer')).toContainText('at the top of this page');
  await checkScreen(page, notice, 'the line about a signed-out engine', 'signed-out');

  // The status check says "ready", but the last piece of work was refused: the line believes the work.
  await pretend(page, (e) => {
    e.config = { ...(e.config as object), adapter: 'claude_code' };
    e.status = { ready: true, state: 'ready', detail: 'Claude Code is installed and signed in.' };
    e.lastCallRefused = Date.now() - 60_000;
  });
  await page.reload();
  await expect(notice).toHaveAttribute('data-kind', 'refused');
  await expect(notice).toContainText('would not take the last piece of work');
  await expect(page.getByTestId('engine-recheck')).toHaveCount(0);
  await checkScreen(page, notice, 'the line about refused work', 'refused');

  // The plan's limit: nothing to do but wait, and it says until when.
  await pretend(page, (e) => {
    e.config = { ...(e.config as object), adapter: 'claude_code' };
    e.status = { ready: true, state: 'ready', detail: 'Claude Code is installed and signed in.' };
    e.pausedUntil = Date.now() + 45 * 60_000;
  });
  await page.reload();
  await expect(notice).toHaveAttribute('data-kind', 'limit');
  await expect(notice).toContainText('carry on by themselves at');
  await checkScreen(page, notice, 'the line about the plan limit', 'limit');

  // "Check again" asks the server once more and the line goes when the engine is fine.
  let signedIn = false;
  await pretend(page, (e) => {
    e.config = { ...(e.config as object), adapter: 'claude_code' };
    e.status = signedIn ? { ready: true, state: 'ready', detail: 'Claude Code is installed and signed in.' } : { ready: false, state: 'not_signed_in', detail: 'Claude Code is installed but not signed in.' };
  });
  await page.reload();
  await expect(notice).toHaveAttribute('data-kind', 'not_signed_in');
  signedIn = true;
  await page.getByTestId('engine-recheck').focus();
  await page.keyboard.press('Enter');
  await expect(notice).toHaveCount(0);

  // The link leads to the engine's settings.
  signedIn = false;
  await page.reload();
  await notice.getByRole('link', { name: 'AI engine settings' }).click();
  await expect(page).toHaveURL(/\/settings\/engine$/);
});
