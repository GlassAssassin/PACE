import { expect, test, type Page } from '@playwright/test';

async function createProfile(page: Page, name: string) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome to PACE' })).toBeVisible();
  await expect(page.getByTestId('toggle-demo')).toBeVisible({ timeout: 30_000 });
  if ((await page.getByTestId('toggle-demo').textContent())?.includes('Use Demo mode')) await page.getByTestId('toggle-demo').click();
  await expect(page.getByText('Demo mode is on')).toBeVisible();
  await page.getByPlaceholder('What should the app call you?').fill(name);
  await page.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
}

test('first run asks which AI engine to use, and picks none beforehand', async ({ page }) => {
  await page.goto('/');
  const setup = page.getByTestId('engine-setup');
  await expect(setup).toBeVisible({ timeout: 30_000 });
  await expect(setup.getByRole('radio')).toHaveCount(3);
  await expect(setup.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(page.getByTestId('use-engine')).toHaveCount(0);
  // An API engine can't be chosen without what it needs.
  await setup.getByRole('radio', { name: /Anthropic API/ }).check();
  await expect(page.getByTestId('use-engine')).toBeDisabled();
  await setup.getByRole('radio', { name: /OpenAI-compatible/ }).check();
  await expect(page.getByTestId('use-engine')).toBeDisabled();
  // Nothing answers on this port of this computer, so the choice is kept and the page says it isn't ready.
  await page.getByLabel(/^Service address/).fill('http://127.0.0.1:9/v1');
  for (const name of [/^Course and lesson writing/, /^Grading and tutoring/, /^Quick checks/]) await page.getByLabel(name).fill('some-model');
  await page.getByTestId('use-engine').click();
  await expect(page.getByText('OpenAI-compatible service isn’t ready')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Change engine' }).click();
  await expect(setup.getByRole('radio', { name: /OpenAI-compatible/ })).toBeChecked();
  await page.getByRole('button', { name: 'Keep this engine' }).click();
  // Demo mode, and back to the engine that was chosen.
  await page.getByTestId('toggle-demo').click();
  await expect(page.getByText('Demo mode is on')).toBeVisible();
  await page.getByTestId('toggle-demo').click();
  await expect(page.getByText('OpenAI-compatible service isn’t ready')).toBeVisible({ timeout: 30_000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('first run: demo mode, profile, engine test, and "What was sent"', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await createProfile(page, 'Ada');

  await page.getByTestId('run-selftest').click();
  await expect(page.getByTestId('selftest-ok')).toContainText('Demo mode is working');

  await page.getByRole('link', { name: 'See exactly what was sent' }).click();
  const calls = page.getByTestId('calls-list');
  await expect(calls).toContainText('engine.selftest');
  await expect(calls).toContainText('Demo mode');
  await calls.getByRole('button').first().click();
  const detail = page.getByTestId('call-detail');
  await expect(detail).toContainText('"task_id": "engine.selftest"');
  await expect(detail).toContainText('"ready": true');

  // Background work: stages and progress arrive over the event stream, and the job finishes.
  await page.getByRole('link', { name: 'Background work' }).click();
  await page.getByTestId('start-engine-check').click();
  await expect(page.getByTestId('jobs-list')).toContainText('succeeded', { timeout: 20_000 });
  await expect(page.getByTestId('jobs-list')).toContainText('3 of 3 AI calls');

  await page.getByRole('link', { name: 'Usage' }).click();
  await expect(page.getByText('of 150 AI calls')).toContainText('4 of 150');
  expect(dialogs).toEqual([]);
});

test('profiles: switch, add a second one, and delete everything for one', async ({ page }) => {
  await page.goto('/');
  // The profile from the first test is still there; nothing is selected in this fresh browser.
  await expect(page.getByTestId('profile-picker')).toContainText('Ada');
  await expect(page.getByText('they aren’t private from other people using this computer')).toBeVisible();
  await page.getByRole('button', { name: 'Add a profile' }).click();
  await page.getByPlaceholder('What should the app call you?').fill('Grace');
  await page.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('heading', { name: 'Hello, Grace' })).toBeVisible();

  await page.getByTestId('switch-profile').click();
  await page.getByTestId('profile-picker').getByRole('button', { name: 'Ada' }).click();
  await expect(page.getByRole('heading', { name: 'Hello, Ada' })).toBeVisible();

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Data and privacy' }).click();
  await page.getByTestId('delete-profile').click();
  await page.getByTestId('confirm-delete-profile').click();
  await expect(page.getByTestId('profile-picker')).toContainText('Grace');
  await expect(page.getByTestId('profile-picker')).not.toContainText('Ada');
});

test('hostile Markdown, SVG and Mermaid render inert', async ({ page }) => {
  const dialogs: string[] = [];
  const requests: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  page.on('request', (r) => requests.push(r.url()));
  await page.goto('/dev/render');
  await expect(page.getByTestId('fx-markdown').getByRole('heading', { name: 'Hostile markdown' })).toBeVisible();
  // Wait for the diagram to finish (drawn or refused); either way nothing may execute.
  await expect(page.getByTestId('fx-mermaid')).not.toContainText('Drawing the diagram', { timeout: 30_000 });

  const report = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="render-fixtures"]')!;
    const all = [...root.querySelectorAll('*')];
    return {
      xss: (window as unknown as { __xss?: string[] }).__xss ?? null,
      scripts: root.querySelectorAll('script, iframe, object, embed, foreignObject').length,
      handlers: all.filter((el) => [...el.attributes].some((a) => a.name.toLowerCase().startsWith('on'))).length,
      hrefs: [...root.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? a.getAttribute('xlink:href') ?? ''),
      imgs: [...root.querySelectorAll('img')].map((i) => (i.getAttribute('src') ?? '').slice(0, 30)),
      svgImageSafe: [...root.querySelectorAll('[data-testid="fx-svg"] img')].every((i) => {
        const src = decodeURIComponent(i.getAttribute('src') ?? '');
        return !/<script|onload=|javascript:|evil\.example/i.test(src);
      }),
      blockedLinks: root.querySelectorAll('[data-blocked-link]').length,
      katex: root.querySelectorAll('.katex').length,
      // Every SVG picture really drew, including the one written without a namespace.
      svgWidths: [...root.querySelectorAll<HTMLImageElement>('[data-testid="fx-svg"] img')].map((i) => i.naturalWidth),
    };
  });
  expect(report.svgWidths).toHaveLength(2);
  expect(report.svgWidths.every((w) => w > 0)).toBe(true);
  expect(report.xss).toBeNull();
  expect(report.scripts).toBe(0);
  expect(report.handlers).toBe(0);
  // The only working link is the allowlisted one. An anchor with no href is inert.
  expect(report.hrefs.filter((h) => h !== '')).toEqual(['https://en.wikipedia.org/wiki/Memory']);
  expect(report.imgs.every((src) => src.startsWith('data:image/svg+xml'))).toBe(true);
  expect(report.svgImageSafe).toBe(true);
  expect(report.blockedLinks).toBeGreaterThanOrEqual(3);
  expect(report.katex).toBeGreaterThan(0);
  expect(requests.filter((u) => u.includes('evil.example'))).toEqual([]);
  expect(dialogs).toEqual([]);
});

test('the layout works at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto('/');
  await page.getByTestId('profile-picker').getByRole('button', { name: 'Grace' }).click();
  await expect(page.getByRole('heading', { name: 'Hello, Grace' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('with Claude Code missing, the app shows a setup notice instead of failing', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('profile-picker').getByRole('button', { name: 'Grace' }).click();
  // Point the engine at a path that doesn't exist, as if Claude Code were not installed.
  const before = await page.evaluate(async () => {
    const { token } = await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json();
    const headers = { 'x-pace-token': token, 'content-type': 'application/json' };
    const engine = await (await fetch('/api/engine', { headers })).json();
    await fetch('/api/engine/config', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ...engine.config, adapter: 'claude_code', claudePath: 'C:/pace-no-such-folder/claude.exe' }),
    });
    return engine.config;
  });
  await page.reload();
  await expect(page.getByText('Claude Code isn’t installed')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('run-selftest').click();
  await expect(page.getByText('The engine test didn’t pass')).toBeVisible();
  await expect(page.getByText('Claude Code was not found on this computer.')).toBeVisible();
  // Put the settings back for the tests that follow.
  await page.evaluate(async (config) => {
    const { token } = await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json();
    await fetch('/api/engine/config', { method: 'PUT', headers: { 'x-pace-token': token, 'content-type': 'application/json' }, body: JSON.stringify(config) });
  }, before);
});

test('the API refuses requests without the session token or from another site', async ({ request }) => {
  expect((await request.get('/api/profiles')).status()).toBe(401);
  expect((await request.get('/api/session', { headers: { origin: 'https://evil.example' } })).status()).toBe(403);
});
