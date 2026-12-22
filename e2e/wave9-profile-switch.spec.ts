import { expect, test, type Page } from '@playwright/test';

// Switching profile in one window. After a switch, nothing the window held for the profile before is
// shown or can be reached: not with the Back or Forward button, not from what a page had already
// fetched, not from an answer that was still on its way, and not for a moment before the server
// answers. The first profile's own pages work again after switching back.
//
// A watcher inside the page looks at the whole document every time anything in it changes, for as
// long as the second profile is open. It records any text that is the first profile's, and any page
// of the app drawn at one of the first profile's own addresses. Every request is slowed while it
// watches, so that a page drawn from something kept would stay up long enough to be seen.
// It makes its own two profiles. The second test uses what the first one made.
test.describe.configure({ mode: 'serial' });

const ALBA = 'Switch Alba';
const BRUNO = 'Switch Bruno';
const SKILL = 'Albaknots for sailing';
const NOTE = 'albanote: I take in more than this at once.';
/** Text that is only ever on a page of the first profile. Her name alone is not: the list of profiles shows it. */
const HERS = ['Albaknots', 'albanote', `Hello, ${ALBA}`];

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

/** Sets what the watcher looks for from now on: any of `texts` anywhere in the document, or a page of the app drawn at one of `paths`. Empty lists stop it. */
const watch = (page: Page, texts: string[], paths: string[]) =>
  page.evaluate(
    ([t, p]) => {
      sessionStorage.setItem('watch.texts', JSON.stringify(t));
      sessionStorage.setItem('watch.paths', JSON.stringify(p));
      sessionStorage.setItem('watch.seen', '[]');
    },
    [texts, paths] as const,
  );
const seen = (page: Page): Promise<string[]> => page.evaluate(() => JSON.parse(sessionStorage.getItem('watch.seen') ?? '[]') as string[]);
const path = (page: Page): string => new URL(page.url()).pathname;
const hello = (page: Page, name: string) => page.getByRole('heading', { name: `Hello, ${name}` });

test('after a switch nothing of the profile before is shown or reachable, by Back, by a kept page or by a direct link; switching back gives it all back', async ({ page }) => {
  test.setTimeout(300_000);
  // The watcher is put into every document this test loads, before the app starts. What it looks for is kept for the tab.
  await page.addInitScript(() => {
    const read = (key: string): string[] => JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[];
    const look = () => {
      const texts = read('watch.texts');
      const paths = read('watch.paths');
      if (texts.length === 0 && paths.length === 0) return;
      const found = read('watch.seen');
      const before = found.length;
      const all = document.documentElement?.textContent ?? '';
      for (const text of texts) if (all.includes(text)) found.push(`“${text}” at ${location.pathname}`);
      // The app's own frame (its main menu) drawn at an address that is the other profile's alone.
      if (paths.includes(location.pathname) && document.querySelector('nav[aria-label="Main"]')) found.push(`a page drawn at ${location.pathname}`);
      if (found.length > before) sessionStorage.setItem('watch.seen', JSON.stringify([...new Set(found)]));
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });

  // ---- The first profile: a course, a lesson, a note on "How you learn", and Today ----
  await openAs(page, ALBA);
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(SKILL);
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 30_000 });
  await page.getByTestId('approve-outline').click({ timeout: 30_000 });
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 60_000 });
  const coursePath = path(page);
  expect(coursePath).toMatch(/^\/skills\/[0-9A-Z]{26}$/);
  await expect(page.locator('main')).toContainText(SKILL);
  await page.getByTestId('open-les1').click();
  await expect(page.getByRole('button', { name: 'Start the lesson' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('main')).toContainText(SKILL);
  const lessonPath = path(page);
  expect(lessonPath).toMatch(/^\/lessons\//);

  const form = await api<{ form: { formatItems: { id: string }[] } }>(page, 'GET', '/api/learning-profile');
  const intake = { goals: 'albagoal', drivers: ['curiosity'], goal_orientation: 'mastery', daily_minutes: 30, focus_minutes: 25, tone: 'neutral', format_items: Object.fromEntries(form.form.formatItems.map((i) => [i.id, 3])), structure: 'guided', big_picture_first: true, momentum_lines: false, accommodations: [] };
  await api(page, 'POST', '/api/learning-profile/intake', { intake });
  await api(page, 'POST', '/api/learning-profile/traits/working_memory/note', { note: NOTE });
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect(page.getByTestId('trait-working_memory').getByTestId('trait-note')).toContainText(NOTE, { timeout: 30_000 });
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(hello(page, ALBA)).toBeVisible();
  await expect(page.locator('main')).toContainText(SKILL, { timeout: 30_000 });
  // One more visit to each, so that the window holds them fetched and the Back list is long.
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('skills-list').getByRole('link', { name: new RegExp(SKILL) }).click();
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect(page.getByTestId('trait-working_memory').getByTestId('trait-note')).toContainText(NOTE);
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.locator('main')).toContainText(SKILL);
  expect(await page.evaluate(() => history.length)).toBeGreaterThanOrEqual(9);

  // ---- The switch. From the moment her pages are off the screen, every request is slow and the watcher looks ----
  await page.route('**/api/**', async (route) => {
    await new Promise((r) => setTimeout(r, 300));
    await route.continue();
  });
  await page.getByTestId('switch-profile').click();
  await expect(page.getByTestId('profile-picker')).toBeVisible();
  // The address that was open was hers. Nobody is open now, and the window is at the app's front door.
  expect(path(page)).toBe('/');
  await watch(page, HERS, [coursePath, lessonPath]);
  await page.getByRole('button', { name: 'Add a profile' }).click();
  await page.getByPlaceholder('What should the app call you?').fill(BRUNO);
  await page.getByRole('button', { name: 'Create profile' }).click();
  await expect(hello(page, BRUNO)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('main')).not.toContainText(SKILL);

  // His own pages, at the same addresses hers had: empty of her, also before the slow server has answered.
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await expect(page.getByText('Nothing here yet.')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect(page.getByTestId('intake-welcome')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(hello(page, BRUNO)).toBeVisible();
  expect(await seen(page), 'his own pages').toEqual([]);

  // ---- Back, as far as her pages went, and Forward again ----
  // The first three steps are his own pages. Every step after them lands on an entry that was hers: it is never drawn, and becomes his Today.
  for (let step = 1; step <= 9; step++) {
    await page.goBack();
    if (step <= 3) continue;
    await expect(hello(page, BRUNO), `Back, step ${step}`).toBeVisible({ timeout: 30_000 });
    expect(path(page), `Back, step ${step}`).toBe('/');
  }
  expect(await seen(page), 'going Back').toEqual([]);
  for (let step = 1; step <= 4; step++) {
    await page.goForward();
    await expect(hello(page, BRUNO), `Forward, step ${step}`).toBeVisible({ timeout: 30_000 });
    expect(path(page), `Forward, step ${step}`).toBe('/');
  }
  expect(await seen(page), 'going Forward').toEqual([]);

  // ---- Direct links to her pages: the app's frame is drawn, as for any address, and the server says the page is not his ----
  await watch(page, HERS, []);
  await page.goto(coursePath);
  await expect(page.locator('main')).toContainText('No such skill.', { timeout: 30_000 });
  await page.goto(lessonPath);
  await expect(page.locator('main')).toContainText('No such lesson.', { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Start the lesson' })).toHaveCount(0);
  await page.goto('/learn');
  await expect(page.getByTestId('intake-welcome')).toBeVisible({ timeout: 30_000 });
  await page.goto('/');
  await expect(hello(page, BRUNO)).toBeVisible({ timeout: 30_000 });
  // Back from pages that were loaded afresh never reaches one of hers either.
  for (let step = 1; step <= 5; step++) {
    await page.goBack();
    await expect(page.locator('nav[aria-label="Main"]'), `Back after a direct link, step ${step}`).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(700);
  }
  expect(await seen(page), 'direct links').toEqual([]);
  // What the browser keeps for the site holds nothing of hers.
  const kept = await page.evaluate(() => [...Object.entries(localStorage), ...Object.entries(sessionStorage).filter(([k]) => !k.startsWith('watch.'))].map(([k, v]) => `${k}=${v}`).join('\n'));
  for (const text of ['Albaknots', 'albanote', 'albagoal']) expect(kept).not.toContain(text);

  // ---- Switching back: her pages are hers again, and work ----
  await watch(page, [], []);
  await page.unroute('**/api/**');
  await page.goto('/');
  await expect(hello(page, BRUNO)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('switch-profile').click();
  await page.getByTestId('profile-picker').getByRole('button', { name: ALBA, exact: true }).click();
  await expect(hello(page, ALBA)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('main')).toContainText(SKILL, { timeout: 30_000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('skills-list').getByRole('link', { name: new RegExp(SKILL) }).click();
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 30_000 });
  expect(path(page)).toBe(coursePath);
  await page.getByTestId('open-les1').click();
  await expect(page.getByRole('button', { name: 'Start the lesson' })).toBeVisible({ timeout: 30_000 });
  expect(path(page)).toBe(lessonPath);
  // Back works inside her own pages, as it always did.
  await page.goBack();
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 30_000 });
  expect(path(page)).toBe(coursePath);
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect(page.getByTestId('trait-working_memory').getByTestId('trait-note')).toContainText(NOTE, { timeout: 30_000 });
  // A direct link to her own course page, and a reload of it, are hers too.
  await page.goto(coursePath);
  await expect(page.locator('main')).toContainText(SKILL, { timeout: 30_000 });
  await page.reload();
  await expect(page.locator('main')).toContainText(SKILL, { timeout: 30_000 });
  // The profile is changed in another window, which shares what the browser keeps for the site, and this one is then
  // loaded again: it opens as him, and her course page, still the entry it is on, is not drawn for him.
  const ids = await api<{ id: string; displayName: string }[]>(page, 'GET', '/api/profiles');
  const [hers, his] = [ALBA, BRUNO].map((name) => ids.find((p) => p.displayName === name)!.id);
  await watch(page, HERS, [coursePath]);
  await page.evaluate((id) => localStorage.setItem('pace.profile', id), his!);
  await page.reload();
  await expect(hello(page, BRUNO)).toBeVisible({ timeout: 30_000 });
  expect(path(page)).toBe('/');
  expect(await seen(page), 'loaded again after another window changed the profile').toEqual([]);
  await watch(page, [], []);
  await page.evaluate((id) => localStorage.setItem('pace.profile', id), hers!);
  await page.goto(coursePath);
  await expect(page.locator('main')).toContainText(SKILL, { timeout: 30_000 });
  // So is the same address with a "#part" added, which the browser opens without loading anything, and Back from it.
  await page.goto(`${coursePath}#exams`);
  await page.waitForTimeout(500);
  expect(path(page)).toBe(coursePath);
  await expect(page.locator('main')).toContainText(SKILL);
  await page.goBack();
  await page.waitForTimeout(500);
  expect(path(page)).toBe(coursePath);
  await expect(page.locator('main')).toContainText(SKILL);
});

test('an answer still on its way when the profile is switched never reaches the next profile’s page', async ({ page }) => {
  test.setTimeout(180_000);
  await openAs(page, ALBA);
  await expect(page.locator('main')).toContainText(SKILL, { timeout: 30_000 });
  // Her "How you learn" takes two seconds to answer. She opens it, and switches before it has.
  let asked = 0;
  await page.route('**/api/learning-profile', async (route) => {
    asked++;
    await new Promise((r) => setTimeout(r, 2000));
    await route.continue();
  });
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect.poll(() => asked).toBe(1);
  await page.getByTestId('switch-profile').click();
  await expect(page.getByTestId('profile-picker')).toBeVisible();
  // Her pages are off the screen. From here, anything of hers anywhere in the document is recorded.
  await page.evaluate((texts) => {
    const found: string[] = [];
    (window as unknown as { leaks: string[] }).leaks = found;
    new MutationObserver(() => {
      const all = document.documentElement.textContent ?? '';
      for (const text of texts) if (all.includes(text) && !found.includes(text)) found.push(text);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, HERS);
  await page.getByTestId('profile-picker').getByRole('button', { name: BRUNO, exact: true }).click();
  await expect(hello(page, BRUNO)).toBeVisible({ timeout: 30_000 });
  // He opens the same page at once. Her answer arrives first, while his own is still on its way.
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect.poll(() => asked).toBe(2);
  await expect(page.getByTestId('intake-welcome')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('profile-traits')).toHaveCount(0);
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('intake-welcome')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { leaks: string[] }).leaks)).toEqual([]);
});
