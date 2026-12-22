import { expect, test, type Page } from '@playwright/test';

async function createProfile(page: Page, name: string): Promise<void> {
  await page.goto('/');
  const welcome = page.getByRole('heading', { name: 'Welcome to PACE' });
  const picker = page.getByTestId('profile-picker');
  await expect(welcome.or(picker)).toBeVisible({ timeout: 30_000 });
  if (await welcome.isVisible()) {
    if ((await page.getByTestId('toggle-demo').textContent())?.includes('Use Demo mode')) await page.getByTestId('toggle-demo').click();
    await expect(page.getByText('Demo mode is on')).toBeVisible();
  } else {
    await page.getByRole('button', { name: 'Add a profile' }).click();
  }
  await page.getByPlaceholder('What should the app call you?').fill(name);
  await page.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
}

async function dataTab(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Data and privacy' }).click();
}

test('export, delete and import a profile with its skill at phone width', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createProfile(page, 'Passport Keeper');
  // This test also works on its own; explicitly select Demo mode on a reused server.
  await page.evaluate(async () => {
    const { token } = await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json();
    const headers = { 'x-pace-token': token, 'content-type': 'application/json' };
    const { config } = await (await fetch('/api/engine', { headers })).json();
    await fetch('/api/engine/config', { method: 'PUT', headers, body: JSON.stringify({ ...config, adapter: 'mock' }) });
  });
  await page.getByTestId('switch-profile').click();
  await page.getByRole('button', { name: 'Add a profile' }).click();
  await page.getByPlaceholder('What should the app call you?').fill('Passport Learner');
  await page.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('heading', { name: 'Hello, Passport Learner' })).toBeVisible();
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByLabel('What do you want to learn?').fill('Percentages and ratios');
  await page.getByRole('button', { name: 'Check and plan this' }).click();
  await expect(page.getByTestId('skill-step')).toHaveText('Ready for you to review', { timeout: 30_000 });
  await page.getByTestId('confirm-scope').click();
  await expect(page.getByTestId('skill-step')).toHaveText('Outline ready for you to review', { timeout: 30_000 });
  await page.getByTestId('approve-outline').click();
  await expect(page.getByTestId('lesson-les1')).toContainText('Ready', { timeout: 30_000 });
  await dataTab(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

  await page.screenshot({ path: testInfo.outputPath('portability-390.png'), fullPage: true });
  const jsonDownload = page.waitForEvent('download', (download) => download.suggestedFilename().endsWith('.json'));
  const passportDownload = page.waitForEvent('download', (download) => download.suggestedFilename().endsWith('.md'));
  await page.getByTestId('export-profile').focus();
  await page.keyboard.press('Enter');
  const json = await jsonDownload;
  const passport = await passportDownload;
  expect(passport.suggestedFilename()).toMatch(/-passport\.md$/);
  const filePath = await json.path();
  if (!filePath) throw new Error('The JSON download was not saved.');

  await page.getByTestId('delete-profile').click();
  await page.getByTestId('confirm-delete-profile').click();
  const picker = page.getByTestId('profile-picker');
  await expect(picker).not.toContainText('Passport Learner');
  await picker.getByRole('button', { name: 'Passport Keeper', exact: true }).click();
  await dataTab(page);
  // Invalid JSON gives a readable error and the input can be used again.
  await page.getByTestId('import-profile-file').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await page.getByTestId('import-profile').click();
  await expect(page.getByRole('alert')).toContainText('could not be read as JSON');
  await page.getByTestId('import-profile-file').setInputFiles(filePath);
  await page.getByTestId('import-profile').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Imported' })).toContainText('Passport Learner');
  await page.getByTestId('switch-profile').click();
  await picker.getByRole('button', { name: 'Passport Learner', exact: true }).click();
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await expect(page.getByTestId('skills-list')).toContainText('Percentages and ratios');
  await dataTab(page);
  await page.getByTestId('import-profile-file').setInputFiles(filePath);
  await page.getByTestId('import-profile').click();
  await expect(page.getByRole('alert')).toContainText('This profile is already on this computer. Delete it first');
});
