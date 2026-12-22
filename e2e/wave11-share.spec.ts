import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// A course as a file, and automatic backups (Phase 6, part 6d), in Demo mode.
//
// One learner has a course written and saves it as a file from its page. A second profile takes the
// file in on the Skills page: a new course with its lesson ready, nothing started, and no AI call. The
// course says on its page that it came from a file. A damaged copy of the file, and a file that is no
// course at all, are refused in words. Then backups: the app's own data folder is refused as a place
// to keep them, a real folder is accepted, a backup of every profile is written into it, and one of
// those files restores its profile through the import that was already on the page.
// It makes its own two profiles and does not move the app's clock. Backups are switched off again at the end.
// Set PACE_SHARE_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_SHARE_SHOTS;
const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;
const AUTHOR = 'Share Heron';
const TAKER = 'Share Wren';
const BACKUP_NAME = /^pace-backup-(?:[a-z0-9]{1,24}-)?[0-9A-HJKMNP-TV-Z]{26}-\d{8}-\d{6}\.json$/;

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

/** What a machine can decide about one part of a screen, at both widths and in both color schemes. Screenshots when asked for. */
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

/** Presses a control with the keyboard, as a learner without a mouse would. */
async function press(target: Locator, key = 'Enter'): Promise<void> {
  await target.focus();
  await expect(target).toBeFocused();
  await target.page().keyboard.press(key);
}

async function dataTab(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Data and privacy' }).click();
  await expect(page.getByTestId('backups')).toBeVisible();
}

interface Skill {
  id: string;
  title: string;
  step: string;
  masteredCount: number;
  learningCount: number;
  lessons: { key: string; status: string }[];
}

test('a course goes into a file and is taken by a second profile with no AI call; backups are written and one restores its profile', async ({ page }, testInfo) => {
  test.setTimeout(420_000);

  // ---- The first learner has a course written, and saves it as a file. ----
  await openAs(page, AUTHOR);
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Percentages and ratios');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 30_000 });
  await page.getByTestId('approve-outline').click({ timeout: 30_000 });
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 60_000 });
  const authorSkillId = new URL(page.url()).pathname.split('/').at(-1)!;
  // A course written on this copy says nothing about a file.
  await expect(page.getByTestId('course-origin')).toHaveCount(0);

  const card = page.getByTestId('course-file');
  await card.scrollIntoViewIfNeeded();
  await expect(card).toContainText('It holds nothing you did');
  await checkScreen(page, card, 'saving a course as a file', 'share-export');
  const download = page.waitForEvent('download', (d) => d.suggestedFilename().endsWith('.pace-course.json'));
  await press(page.getByTestId('export-course'));
  const saved = await download;
  const filePath = await saved.path();
  if (!filePath) throw new Error('The course file was not saved.');
  await expect(page.getByTestId('export-course-result')).toContainText('The course file is in your downloads');
  await expect(page.getByTestId('export-course-result')).toContainText('1 written lesson');
  await checkScreen(page, card, 'a course saved as a file', 'share-exported');

  // The file holds the course and nothing of the person: not their name, and no id of any row.
  const text = readFileSync(filePath, 'utf8');
  const file = JSON.parse(text) as { format: string; lessons: { content: { segments: unknown[] } }[] };
  expect(file.format).toBe('pace-course');
  expect(file.lessons).toHaveLength(1);
  expect(text).not.toContain(AUTHOR);
  expect(text).not.toContain(authorSkillId);
  expect(text).not.toMatch(/[0-9A-HJKMNP-TV-Z]{26}/);

  // ---- A second profile takes the file. ----
  await page.getByTestId('switch-profile').click();
  await page.getByRole('button', { name: 'Add a profile' }).click();
  await page.getByPlaceholder('What should the app call you?').fill(TAKER);
  await page.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('heading', { name: `Hello, ${TAKER}` })).toBeVisible();
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  const taking = page.getByTestId('import-course');
  await expect(taking).toBeVisible();
  await checkScreen(page, taking, 'taking a course from a file', 'share-import');

  // A file that is no course, and a damaged copy of the real one, are refused in words, and nothing is added.
  const input = page.getByTestId('import-course-file');
  await input.setInputFiles({ name: 'not-a-course.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'pace-profile-export', tables: {} })) });
  await press(page.getByTestId('import-course-go'));
  await expect(page.getByTestId('import-course-error')).toContainText('This is not a PACE course file.');
  const damaged = structuredClone(file);
  damaged.lessons[0]!.content.segments = [];
  const damagedPath = testInfo.outputPath('damaged.pace-course.json');
  writeFileSync(damagedPath, JSON.stringify(damaged));
  await input.setInputFiles(damagedPath);
  await press(page.getByTestId('import-course-go'));
  await expect(page.getByTestId('import-course-error')).toContainText('The file is damaged or was changed, so nothing was imported');
  await checkScreen(page, taking, 'a damaged course file refused', 'share-refused');
  expect(await api<Skill[]>(page, 'GET', '/api/skills')).toEqual([]);

  // The real file: a new course, with no AI call made for it.
  const callsBefore = (await api<unknown[]>(page, 'GET', '/api/calls?limit=200')).length;
  const jobsBefore = (await api<unknown[]>(page, 'GET', '/api/jobs')).length;
  await input.setInputFiles(filePath);
  await press(page.getByTestId('import-course-go'));
  const result = page.getByTestId('import-course-result');
  await expect(result).toContainText('is now one of your skills');
  await expect(result).toContainText('Nothing is started, and nothing is due.');
  await checkScreen(page, taking, 'a course taken from a file', 'share-imported');
  expect((await api<unknown[]>(page, 'GET', '/api/calls?limit=200')).length).toBe(callsBefore);
  expect((await api<unknown[]>(page, 'GET', '/api/jobs')).length).toBe(jobsBefore);
  const mine = await api<Skill[]>(page, 'GET', '/api/skills');
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({ title: 'Percentages and ratios', step: 'ready', masteredCount: 0, learningCount: 0 });
  expect(mine[0]!.id).not.toBe(authorSkillId);

  // Its page says where it came from, in plain words, and its lesson is there to start.
  await press(page.getByTestId('open-imported-course'));
  const origin = page.getByTestId('course-origin');
  await expect(origin).toContainText('This course came from a file');
  await expect(origin).toContainText('Its lessons were checked where they were written, not here.');
  await checkScreen(page, origin, 'the line a course from a file carries', 'share-origin');
  await expect(page.getByTestId('lesson-les1')).toContainText('Ready');
  // The lesson's own line says the same: nothing on the page says it was checked here.
  await expect(page.getByTestId('lesson-les1')).toContainText('from the course file: checked where it was written, not here');
  await expect(page.getByTestId('lesson-les1')).not.toContainText('checked independently');
  const taken = await api<Skill>(page, 'GET', `/api/skills/${mine[0]!.id}`);
  // The one lesson the file held is ready. Every other lesson of the course is planned and waits to be written.
  expect(taken.lessons[0]!.status).toBe('ready');
  expect(taken.lessons.length).toBeGreaterThan(1);
  expect(taken.lessons.slice(1).every((l) => l.status === 'queued')).toBe(true);
  await page.getByTestId('open-les1').click();
  await expect(page.getByTestId('start-lesson')).toBeVisible({ timeout: 20_000 });
  expect((await api<unknown[]>(page, 'GET', '/api/calls?limit=200')).length).toBe(callsBefore);

  // ---- Automatic backups. ----
  await dataTab(page);
  const backups = page.getByTestId('backups');
  await backups.scrollIntoViewIfNeeded();
  await expect(page.getByTestId('backups-last')).toContainText('Backups are off');
  await expect(backups).toContainText('A backup can be read by anyone who can open it');
  await expect(backups).toContainText('Only backups this copy of PACE wrote are ever removed from the folder');
  await checkScreen(page, backups, 'backups, off', 'share-backups-off');

  // The app's own data folder is refused as a place to keep backups.
  const home = process.env.PACE_E2E_HOME!;
  await press(page.getByTestId('backups-enabled'), 'Space');
  await expect(page.getByTestId('backups-enabled')).toBeChecked();
  await page.getByTestId('backups-folder').fill(join(home, 'media'));
  await press(page.getByTestId('backups-save'));
  await expect(page.getByTestId('backups-save-error')).toContainText('inside the app’s own data folder');
  await checkScreen(page, backups, 'a backup folder refused', 'share-backups-refused');

  // A folder of the owner's, with something of theirs already in it.
  const folder = mkdtempSync(join(tmpdir(), 'pace-e2e-backups-'));
  writeFileSync(join(folder, 'my-notes.txt'), 'mine');
  await page.getByTestId('backups-folder').fill(folder);
  await page.getByTestId('backups-keep').fill('2');
  await press(page.getByTestId('backups-save'));
  await expect(backups.getByRole('status').filter({ hasText: 'The folder was checked' })).toBeVisible();
  await expect(page.getByTestId('backups-last')).toContainText('No backup has been written yet.');
  await press(page.getByTestId('backups-run'));
  await expect(page.getByTestId('backups-last')).toContainText('Last backup:', { timeout: 30_000 });
  await expect(page.getByTestId('backups-last')).toContainText('one for each profile');
  await expect(page.getByTestId('backups-failure')).toHaveCount(0);
  await checkScreen(page, backups, 'backups, on, with one written', 'share-backups-on');

  // One file for each profile, each under the feature's own name; the owner's file is as it was.
  const profiles = await api<{ id: string; displayName: string }[]>(page, 'GET', '/api/profiles');
  const written = readdirSync(folder).filter((f) => BACKUP_NAME.test(f));
  expect(written).toHaveLength(profiles.length);
  expect(readdirSync(folder).sort()).toEqual([...written, 'my-notes.txt'].sort());
  expect(readFileSync(join(folder, 'my-notes.txt'), 'utf8')).toBe('mine');
  const takerId = profiles.find((p) => p.displayName === TAKER)!.id;
  const takerBackup = join(folder, written.find((f) => f.includes(takerId))!);
  expect(JSON.parse(readFileSync(takerBackup, 'utf8'))).toMatchObject({ format: 'pace-profile-export', profileId: takerId });

  // Restoring is the import that was already here: the profile is deleted, and its backup file brings it back with its course.
  await page.getByTestId('delete-profile').click();
  await page.getByTestId('confirm-delete-profile').click();
  const picker = page.getByTestId('profile-picker');
  await expect(picker).not.toContainText(TAKER);
  await picker.getByRole('button', { name: AUTHOR, exact: true }).click();
  await dataTab(page);
  await page.getByTestId('import-profile-file').setInputFiles(takerBackup);
  await press(page.getByTestId('import-profile'));
  await expect(page.getByRole('status').filter({ hasText: 'Imported' })).toContainText(TAKER);
  await page.getByTestId('switch-profile').click();
  await picker.getByRole('button', { name: TAKER, exact: true }).click();
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await expect(page.getByTestId('skills-list')).toContainText('Percentages and ratios');
  await page.getByTestId('skills-list').getByRole('link').first().click();
  await expect(page.getByTestId('course-origin')).toContainText('This course came from a file');
  // Deleting the profile removed none of its backups.
  expect(readdirSync(folder).filter((f) => BACKUP_NAME.test(f))).toHaveLength(profiles.length);

  // Backups are switched off again: nothing more is written, and what is in the folder stays.
  await dataTab(page);
  await press(page.getByTestId('backups-enabled'), 'Space');
  await expect(page.getByTestId('backups-enabled')).not.toBeChecked();
  await press(page.getByTestId('backups-save'));
  await expect(backups.getByRole('status').filter({ hasText: 'Backups are off' })).toBeVisible();
  expect((await api<{ settings: { enabled: boolean } }>(page, 'GET', '/api/backups')).settings.enabled).toBe(false);
  expect(readdirSync(folder).filter((f) => BACKUP_NAME.test(f))).toHaveLength(profiles.length);
});
