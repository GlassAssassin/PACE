import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { DesktopPollDto, DesktopSettingsDto } from '../packages/core/src/index';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// Settings → Reminders (Phase 6, Part 6a), in Demo mode.
//
//   - In a browser, which is what every other test here uses, the page says that reminders need the
//     installed app, offers no switch, and the server refuses to save one.
//   - As the installed app sees it. The app's shell cannot be driven from here without a window, so the
//     test plays the shell's part itself: it starts a second copy of the server the way the shell does
//     (with a key, and a channel to stop it by), opens that copy's pages in the browser, and asks the
//     shell's question with the key. The settings are changed by keyboard alone, survive a reload, and a
//     sample reminder reaches "the shell". At the end the server is asked to stop over the channel and
//     must exit cleanly with its database closed.
//
// What this cannot show: the shell's own window, the tray icon and a notification on screen.
// Set PACE_DESKTOP_SHOTS=1 to save the screenshots in docs/screenshots/desktop.
const SHOTS = process.env.PACE_DESKTOP_SHOTS ? 'docs/screenshots/desktop' : null;
const SIZES: Array<[number, number, 'light' | 'dark']> = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
];

const BASE = Number(process.env.PACE_E2E_PORT ?? 5399);
/** The second copy of the server: its own ports, a few above this suite's, and its own data folder. */
const PORT = BASE + 4;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const KEY = 'e2e-shell-key-'.padEnd(64, '0');

/** The second copy's launch secret, which it wrote to its own data folder when it started (as for the shell). */
let secondLaunchKey = '';

async function openAs(page: Page, name: string, origin = '') {
  // The second copy lets a window in only through its own `/launch`, as the installed app's window is.
  await page.goto(origin ? `${origin}/launch?k=${secondLaunchKey}` : '/');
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

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  return page.evaluate(
    async ([m, p, b]) => {
      const session = await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json();
      const headers: Record<string, string> = { 'x-pace-token': session.token, 'x-pace-profile': localStorage.getItem('pace.profile') ?? '' };
      if (b !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(p as string, { method: m as string, headers, body: b === undefined ? undefined : JSON.stringify(b) });
      return { status: res.status, json: await res.json() };
    },
    [method, path, body] as const,
  ) as Promise<{ status: number; json: T }>;
}

/** What a machine can decide about the screen, at both widths and in both color schemes. */
async function checkScreen(page: Page, root: Locator, what: string, name: string) {
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    const where = `${what} at ${width} ${scheme}`;
    // This is not a widget: the checks that ask for a widget's state in words do not apply.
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

test('in a browser, the reminder setting says it needs the installed app and offers no switch', async ({ page }) => {
  await openAs(page, 'Reminder Browser');
  await page.goto('/settings/reminders');
  const tab = page.getByTestId('reminders-tab');
  await expect(tab.getByTestId('reminders-not-installed')).toContainText('cannot show you a reminder');
  await expect(tab.getByRole('heading', { name: 'A daily reminder' })).toBeVisible();
  await expect(tab.getByRole('checkbox')).toHaveCount(0);
  await expect(tab.getByRole('button')).toHaveCount(0);
  // The tab is reached from the list of sections like any other.
  await expect(page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Reminders' })).toBeVisible();
  await checkScreen(page, tab, 'Reminders in a browser', 'browser');

  // The server does not pretend either: nothing is saved, and there is no sample to ask for.
  const settings = await api<DesktopSettingsDto>(page, 'GET', '/api/desktop/settings');
  expect(settings.json).toEqual({ installed: false, reminder: { enabled: false, time: '18:00' }, keepRunning: false });
  const refused = await api<{ error: string }>(page, 'PUT', '/api/desktop/settings', { reminder: { enabled: true, time: '07:30' }, keepRunning: true });
  expect(refused.status).toBe(409);
  expect(refused.json.error).toContain('installed PACE app');
  expect((await api(page, 'POST', '/api/desktop/reminder/sample', {})).status).toBe(409);
  expect((await api(page, 'POST', '/api/desktop/poll', { windowFront: false })).status).toBe(404);
});

test.describe('as the installed app sees it', () => {
  let server: ChildProcess;
  let home: string;
  let exited: Promise<number | null>;

  /** The shell's question, asked from outside the page with the shell's key. */
  async function shellPoll(windowFront: boolean): Promise<DesktopPollDto> {
    const token = ((await (await fetch(`${ORIGIN}/api/session`, { headers: { 'x-pace-launch': secondLaunchKey } })).json()) as { token: string }).token;
    const res = await fetch(`${ORIGIN}/api/desktop/poll`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-pace-token': token, 'x-pace-desktop': KEY }, body: JSON.stringify({ windowFront }) });
    expect(res.status).toBe(200);
    return (await res.json()) as DesktopPollDto;
  }

  test.beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'pace-e2e-desktop-'));
    // Started as the shell starts it: a key in the environment, and a fourth channel to be stopped by.
    // Demo mode is forced, so this copy can never call the AI engine.
    server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts'], {
      env: { ...process.env, PACE_PORT: String(PORT), PACE_SANDBOX_PORT: String(PORT + 1), PACE_HOME: home, PACE_DESKTOP_KEY: KEY, PACE_FORCE_ADAPTER: 'mock', PACE_TEST_CLOCK: '', PACE_DEV: '' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    });
    exited = new Promise((resolve) => server.once('exit', (code) => resolve(code)));
    await expect
      .poll(async () => (await fetch(`${ORIGIN}/health`).then((r) => r.ok).catch(() => false)), { timeout: 60_000 })
      .toBe(true);
    secondLaunchKey = readFileSync(join(home, 'launch-key'), 'utf8').trim();
  });

  test.afterAll(async () => {
    if (server.exitCode === null) server.kill();
  });

  test('the setting is changed by keyboard, kept, and a sample reaches the shell', async ({ page }) => {
    await openAs(page, 'Reminder Desk', ORIGIN);
    await page.goto(`${ORIGIN}/settings/reminders`);
    const tab = page.getByTestId('reminders-tab');
    const enabled = tab.getByTestId('reminder-enabled');
    const time = tab.getByTestId('reminder-time');
    const keep = tab.getByTestId('keep-running');

    // Off by default, with the time switched off until the reminder is on.
    await expect(enabled).not.toBeChecked();
    await expect(keep).not.toBeChecked();
    await expect(time).toBeDisabled();
    await expect(time).toHaveValue('18:00');
    await expect(enabled).toHaveAccessibleName(/Remind Reminder Desk when reviews are due/);
    // What it says beside the settings: one a day, the exact words, and the limit without "keep running".
    await expect(tab).toContainText('At most one reminder a day');
    await expect(tab).toContainText('Your reviews are ready when you are.');
    await expect(tab.getByTestId('reminder-limits')).toContainText('a reminder can only come while PACE is open');
    await expect(tab.getByTestId('reminder-limits')).toContainText('does not start with Windows');
    await checkScreen(page, tab, 'Reminders, off', 'installed-off');

    // By keyboard alone: turn it on, choose a time, keep running.
    await enabled.focus();
    await page.keyboard.press('Space');
    await expect(enabled).toBeChecked();
    await expect(time).toBeEnabled();
    await time.selectOption('07:30');
    await keep.focus();
    await page.keyboard.press('Space');
    await expect(keep).toBeChecked();
    await expect(tab.getByTestId('reminder-limits')).toContainText('with its window open or closed');
    await expect.poll(async () => (await api<DesktopSettingsDto>(page, 'GET', '/api/desktop/settings')).json).toEqual({ installed: true, reminder: { enabled: true, time: '07:30' }, keepRunning: true });
    await checkScreen(page, tab, 'Reminders, on', 'installed-on');

    // Kept: the same after a reload, and the shell is told to keep running.
    await page.reload();
    await expect(enabled).toBeChecked();
    await expect(time).toHaveValue('07:30');
    await expect(keep).toBeChecked();
    expect(await shellPoll(true)).toEqual({ keepRunning: true, notify: null });
    // "Keep running" is about the installation, not a profile: it is in the data folder.
    expect(JSON.parse(readFileSync(join(home, 'desktop.json'), 'utf8')).keepRunning).toBe(true);

    // A sample: asked for with the keyboard, handed to the shell once, in plain words.
    const sample = tab.getByTestId('reminder-sample');
    await sample.focus();
    await page.keyboard.press('Enter');
    await expect(tab.getByTestId('reminder-sample-line')).toContainText('within half a minute');
    const handed = await shellPoll(true);
    expect(handed.notify).toMatchObject({ kind: 'sample', title: 'PACE' });
    expect(handed.notify!.body).not.toMatch(/\d|streak|missed/i);
    expect((await shellPoll(true)).notify).toBeNull();

    // A new profile with nothing to review: no reminder, whatever the time. The page cannot ask the shell's question.
    expect((await shellPoll(false)).notify).toBeNull();
    expect((await api(page, 'POST', '/api/desktop/poll', { windowFront: false })).status).toBe(404);

    // Turning it off again is kept too.
    await enabled.focus();
    await page.keyboard.press('Space');
    await expect(enabled).not.toBeChecked();
    await expect.poll(async () => (await api<DesktopSettingsDto>(page, 'GET', '/api/desktop/settings')).json.reminder).toEqual({ enabled: false, time: '07:30' });
  });

  test('the server stops cleanly when the shell asks it to', async () => {
    expect(server.exitCode).toBeNull();
    server.send('shutdown');
    expect(await exited).toBe(0);
    await expect.poll(async () => fetch(`${ORIGIN}/health`).then(() => 'answers').catch(() => 'gone')).toBe('gone');
    // The database was closed, not dropped: its journal files are gone and the file is whole.
    expect(existsSync(join(home, 'pace.db'))).toBe(true);
    expect(existsSync(join(home, 'pace.db-wal'))).toBe(false);
    expect(existsSync(join(home, 'pace.db-shm'))).toBe(false);
  });
});
