import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// "Check the grader by hand" (PROGRESS, Phase 1, Part 8), in Demo mode: the owner marks a sample of
// the grader's test answers without seeing the grade each was expected to get.
//
// The page is opened from Settings and used by keyboard alone. Three answers are marked: one that
// differs from its gold grade and is flagged, one "I can't judge this one", and one that is changed
// afterwards. The gold grade must not be on the page, or in anything the server sends, before each
// mark. After a reload the marks are still there.
//
// The test server keeps its marks in its own throwaway folder (PACE_OWNER_MARKS_DIR, set in
// playwright.config.ts), so nothing is left in the repo's `evals` folder: the test checks that too.
// It makes its own profile and does not move the app's clock.
// Set PACE_GRADER_CHECK_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_GRADER_CHECK_SHOTS;
const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;
const REPO_EVALS = resolve('evals');

interface Item {
  sid: string;
  mark: null | { first: string; current: string; changes: number; flagged: boolean; flagNote: string; note: string };
  reveal: null | { gold: string; rationale: string };
}
interface State {
  available: boolean;
  marksFile: string;
  sample: null | { id: number; marked: number; finished: boolean; items: Item[] };
  summary: { marked: number; cantJudge: number; counted: number; agree: number; differ: number; flagged: number };
}
interface Gold {
  sid: string;
  gold_grade: 'lapsed' | 'partial' | 'recalled';
  rationale: string;
}
const LABEL = { recalled: 'Got it', partial: 'Partly there', lapsed: 'Not yet' } as const;

/** The repo's gold answers, read by the test itself: what must stay hidden until an answer is marked. */
function goldRows(): Map<string, Gold> {
  const rows = new Map<string, Gold>();
  for (const file of readdirSync(join(REPO_EVALS, 'gold')).filter((f) => f.endsWith('.jsonl'))) {
    for (const line of readFileSync(join(REPO_EVALS, 'gold', file), 'utf8').trim().split(/\r?\n/)) {
      const row = JSON.parse(line) as Gold;
      rows.set(row.sid, row);
    }
  }
  return rows;
}
/** Every file under the repo's `evals` folder with its size and time of last change. */
function evalsTree(): string[] {
  return readdirSync(REPO_EVALS, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const file = join(e.parentPath, e.name);
      const s = statSync(file);
      return `${file} ${s.size} ${s.mtimeMs}`;
    })
    .sort();
}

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

/** Calls the app's own API from inside the page. */
async function api<T>(page: Page, method: string, path: string): Promise<T> {
  return page.evaluate(
    async ([m, p]) => {
      const session = await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json();
      const res = await fetch(p as string, { method: m as string, headers: { 'x-pace-token': session.token } });
      return res.json();
    },
    [method, path] as const,
  ) as Promise<T>;
}

/** What a machine can decide about one screen, at both widths and in both color schemes. Screenshots when asked for. */
async function checkScreen(page: Page, root: Locator, what: string, name: string, options: { tabWalk: boolean }) {
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    // The pointer is parked in a corner: where it was left can end up over a button once the page is laid out again, and a hovered button is drawn in another color.
    await page.mouse.move(0, 0);
    await page.waitForTimeout(350);
    const where = `${what} at ${width} ${scheme}`;
    // This is not a widget: the two checks that ask for a widget's state in words do not apply.
    expect((await staticProblems(root)).filter((p) => !/state description|text description of the state|text alternative/.test(p)), where).toEqual([]);
    await expectNamedControls(root, where);
    // The Tab walk counts each radio button as a stop, and a group of them is one: that screen is driven by keyboard in the test itself.
    if (options.tabWalk) await expectKeyboardReach(page, root, where);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(1);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      // The line that says where the marks are kept is covered in the pictures: in a test run it is a path inside this computer's own temporary folder.
      await page.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.jpg`), type: 'jpeg', quality: 70, fullPage: true, mask: [page.getByTestId('gc-file')], maskColor: '#7f8bb3' });
    }
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Presses Tab until `target` has the keyboard, as someone without a mouse would. Fails if it is never reached. */
async function tabTo(page: Page, target: Locator, what: string): Promise<void> {
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`Tab never reached ${what}`);
}
const radio = (page: Page, grade: string): Locator => page.getByTestId(`gc-choice-${grade}`).locator('input');

test('the owner marks three gold answers by keyboard, blind, and finds the marks again after a reload', async ({ page }) => {
  test.setTimeout(300_000);
  const gold = goldRows();
  const repoBefore = evalsTree();
  const repoMarks = join(REPO_EVALS, 'marks', 'owner-marks.jsonl');
  const repoMarksBefore = existsSync(repoMarks) ? readFileSync(repoMarks, 'utf8') : null;

  // Everything the server sends about the marks, to see that no gold grade arrives before its answer is marked.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/owner-marks')) sent.push(await r.text().catch(() => ''));
  });

  await openAs(page, 'Marker Wren');

  // Before anything is marked: this server keeps its marks in the test's own folder, not in the repo.
  const start = await api<State>(page, 'GET', '/api/owner-marks');
  expect(start.available).toBe(true);
  expect(process.env.PACE_E2E_HOME, 'the test run has a data folder of its own').toBeTruthy();
  expect(resolve(start.marksFile)).toBe(join(resolve(process.env.PACE_E2E_HOME!), 'owner-marks', 'owner-marks.jsonl'));
  expect(resolve(start.marksFile).startsWith(REPO_EVALS)).toBe(false);
  expect(start.sample, 'this spec is the only one that marks').toBeNull();

  // Nothing of it is on a learner's own pages.
  await expect(page.getByText(/gold grade|check the grader/i)).toHaveCount(0);

  // From Settings, by keyboard.
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByTestId('grader-check-line')).toBeVisible();
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: join(SHOTS, 'settings-1360-light.jpg'), type: 'jpeg', quality: 82, fullPage: true });
  }
  await tabTo(page, page.getByTestId('open-grader-check'), 'the line in Settings');
  await page.keyboard.press('Enter');
  const root = page.getByTestId('grader-check');
  await expect(page.getByRole('heading', { name: 'Check the grader by hand' })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/grader-check$/);
  await expect(page.getByTestId('gc-intro')).toContainText('No AI is used here and nothing is sent anywhere.');
  await checkScreen(page, root, 'the first screen', 'intro', { tabWalk: true });

  await tabTo(page, page.getByTestId('gc-start'), 'Start marking');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('gc-position')).toHaveText('Answer 1 of 24');
  const sample = (await api<State>(page, 'GET', '/api/owner-marks')).sample!;
  const sids = sample.items.map((i) => i.sid);
  expect(sids).toHaveLength(24);
  // The hardest come first: the answer the grader moved in all three runs of the one real audit.
  expect(sids[0]).toBe('g_067');

  /** The answer on screen is blind: no gold grade, no reason, nowhere on the page. */
  const expectBlindPage = async (sid: string) => {
    await expect(page.getByTestId('gc-form')).toBeVisible();
    await expect(page.getByTestId('gc-reveal')).toHaveCount(0);
    await expect(page.getByTestId('gc-gold-grade')).toHaveCount(0);
    const text = await root.innerText();
    expect(text).not.toContain(gold.get(sid)!.rationale.slice(0, 50));
    expect(text).not.toMatch(/Gold grade|The reason the gold set gives|Kind of case/);
    expect(await page.getByTestId('gc-answer').innerText()).toBeTruthy();
  };

  // ---- Answer 1: marked "Not yet" where the gold grade is "Partly there", then flagged ----
  await expectBlindPage(sids[0]!);
  await expect(page.getByTestId('gc-save')).toBeDisabled();
  await checkScreen(page, root, 'an answer to mark', 'answer', { tabWalk: false });
  await tabTo(page, radio(page, 'recalled'), 'the first grade');
  await page.keyboard.press('Space');
  await expect(radio(page, 'recalled')).toBeChecked();
  await page.keyboard.press('ArrowDown');
  await expect(radio(page, 'partial')).toBeChecked();
  await page.keyboard.press('ArrowDown');
  await expect(radio(page, 'lapsed')).toBeChecked();
  await expect(radio(page, 'lapsed')).toBeFocused();
  await tabTo(page, page.getByTestId('gc-note'), 'the note');
  await page.keyboard.type('The completed-square form never appears.');
  await tabTo(page, page.getByTestId('gc-save'), 'Save my grade');
  await page.keyboard.press('Enter');

  const reveal = page.getByTestId('gc-reveal');
  await expect(reveal).toBeVisible();
  // The keyboard is on the result, and it says the two differ.
  await expect(reveal.getByRole('heading', { name: 'You and the gold grade differ' })).toBeFocused();
  await expect(page.getByTestId('gc-your-grade')).toContainText('Not yet');
  await expect(page.getByTestId('gc-your-grade')).toContainText('Your note: The completed-square form never appears.');
  await expect(page.getByTestId('gc-gold-grade')).toContainText('Partly there');
  await expect(page.getByTestId('gc-grader')).toHaveText('In the last real audit the grader gave: Not yet, Not yet, Not yet.');
  await expect(page.getByTestId('gc-rationale')).toHaveText(gold.get('g_067')!.rationale);
  await expect(page.getByTestId('gc-position')).toHaveText('Answer 1 of 24');
  await expect(page.getByTestId('gc-progress')).toContainText('1 of 24 marked');
  await checkScreen(page, root, 'a marked answer', 'reveal', { tabWalk: true });

  await tabTo(page, page.getByTestId('gc-flag-note'), 'the flag note');
  await page.keyboard.type('The most important point is missing.');
  await tabTo(page, page.getByTestId('gc-flag'), 'the flag button');
  await page.keyboard.press('Enter');
  await expect(reveal.getByText('Flagged: the gold grade looks wrong')).toBeVisible();
  await expect(reveal).toContainText('You wrote: The most important point is missing.');
  await expect(reveal).toContainText('Nothing in the gold set has been changed');
  await expect(page.getByTestId('gc-flag-box')).toHaveCount(0);
  await checkScreen(page, root, 'a flagged answer', 'flagged', { tabWalk: true });

  await tabTo(page, page.getByTestId('gc-next'), 'Next answer');
  await page.keyboard.press('Enter');

  // ---- Answer 2: "I can't judge this one" ----
  await expect(page.getByTestId('gc-position')).toHaveText('Answer 2 of 24');
  await expect(page.getByTestId('gc-position')).toBeFocused();
  await expectBlindPage(sids[1]!);
  await tabTo(page, radio(page, 'recalled'), 'the first grade');
  // Up from the first of the four goes round to the last.
  await page.keyboard.press('ArrowUp');
  await expect(radio(page, 'cant_judge')).toBeChecked();
  await tabTo(page, page.getByTestId('gc-save'), 'Save my grade');
  await page.keyboard.press('Enter');
  await expect(reveal.getByRole('heading', { name: 'Left out of the comparison' })).toBeFocused();
  await expect(page.getByTestId('gc-your-grade')).toContainText('I can’t judge this one');
  await expect(page.getByTestId('gc-gold-grade')).toContainText(LABEL[gold.get(sids[1]!)!.gold_grade]);
  await expect(page.getByTestId('gc-rationale')).toHaveText(gold.get(sids[1]!)!.rationale);
  // An answer that could not be judged has nothing to flag.
  await expect(page.getByTestId('gc-flag-box')).toHaveCount(0);
  await tabTo(page, page.getByTestId('gc-next'), 'Next answer');
  await page.keyboard.press('Enter');

  // ---- Answer 3: marked, then changed after the gold grade is shown ----
  await expect(page.getByTestId('gc-position')).toHaveText('Answer 3 of 24');
  await expectBlindPage(sids[2]!);
  const third = gold.get(sids[2]!)!;
  await tabTo(page, radio(page, 'recalled'), 'the first grade');
  await page.keyboard.press('Space');
  await tabTo(page, page.getByTestId('gc-save'), 'Save my grade');
  await page.keyboard.press('Enter');
  await expect(reveal).toBeVisible();
  await expect(page.getByTestId('gc-your-grade')).toContainText('Got it');
  await expect(page.getByTestId('gc-gold-grade')).toContainText(LABEL[third.gold_grade]);
  await expect(page.getByTestId('gc-changed')).toHaveCount(0);

  await tabTo(page, page.getByTestId('gc-change'), 'Change my grade');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('gc-form')).toContainText('Your first grade stays the one that counts');
  // The grade it has is already picked, and saving it again is not offered.
  await expect(radio(page, 'recalled')).toBeChecked();
  await expect(page.getByTestId('gc-save')).toBeDisabled();
  await tabTo(page, radio(page, 'recalled'), 'the grade it has');
  await page.keyboard.press('ArrowDown');
  await expect(radio(page, 'partial')).toBeChecked();
  await tabTo(page, page.getByTestId('gc-note'), 'the note');
  await page.keyboard.type('On a second look.');
  await checkScreen(page, root, 'changing a mark', 'changing', { tabWalk: false });
  await tabTo(page, page.getByTestId('gc-save'), 'Save the change');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('gc-changed')).toHaveText('Changed afterwards to Partly there. Your first grade is still the one that counts.');
  await expect(page.getByTestId('gc-your-grade')).toContainText('Got it');
  await expect(page.getByTestId('gc-progress')).toContainText('3 of 24 marked');
  await checkScreen(page, root, 'a changed mark', 'changed', { tabWalk: true });

  // ---- Stop, and come back: the same sample, with the marks ----
  await page.reload();
  await expect(page.getByTestId('gc-progress')).toContainText('3 of 24 marked');
  // It opens on the first answer without a mark, and that one is blind.
  await expect(page.getByTestId('gc-position')).toHaveText('Answer 4 of 24');
  await expectBlindPage(sids[3]!);
  await tabTo(page, page.getByTestId('gc-prev'), 'Back');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('gc-position')).toHaveText('Answer 3 of 24');
  await expect(page.getByTestId('gc-changed')).toHaveText('Changed afterwards to Partly there. Your first grade is still the one that counts.');
  await page.getByTestId('gc-prev').click();
  await expect(page.getByTestId('gc-position')).toHaveText('Answer 2 of 24');
  await expect(page.getByTestId('gc-your-grade')).toContainText('I can’t judge this one');
  await page.getByTestId('gc-prev').click();
  await expect(page.getByTestId('gc-position')).toHaveText('Answer 1 of 24');
  await expect(page.getByTestId('gc-reveal').getByText('Flagged: the gold grade looks wrong')).toBeVisible();
  await expect(page.getByTestId('gc-your-grade')).toContainText('Your note: The completed-square form never appears.');
  await expect(page.getByTestId('gc-summary')).toContainText('3 marked');

  // What was saved: the first marks, the change beside the first, the flag, and the same sample.
  const end = await api<State>(page, 'GET', '/api/owner-marks');
  expect(end.sample!.items.map((i) => i.sid)).toEqual(sids);
  expect(end.sample).toMatchObject({ id: 1, marked: 3, finished: false });
  expect(end.sample!.items.slice(0, 3).map((i) => i.mark)).toMatchObject([
    { first: 'lapsed', current: 'lapsed', changes: 0, flagged: true, flagNote: 'The most important point is missing.', note: 'The completed-square form never appears.' },
    { first: 'cant_judge', current: 'cant_judge', changes: 0, flagged: false },
    { first: 'recalled', current: 'partial', changes: 1, flagged: false },
  ]);
  expect(end.summary).toMatchObject({ marked: 3, cantJudge: 1, counted: 2, flagged: 1, agree: third.gold_grade === 'recalled' ? 1 : 0 });
  const saved = readFileSync(end.marksFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, any>);
  expect(saved[0]).toEqual({ type: 'header', format: 'pace-owner-marks', version: 2 });
  expect(saved[1]).toMatchObject({ type: 'sample', id: 1, seed: 1, sids });
  expect(saved.slice(2).map((m) => [m.sid, m.first.grade, m.changed?.grade ?? null, m.changes, m.flag !== null])).toEqual([
    [sids[0], 'lapsed', null, 0, true],
    [sids[1], 'cant_judge', null, 0, false],
    [sids[2], 'recalled', 'partial', 1, false],
  ]);
  expect(saved[4]!.changed.note).toBe('On a second look.');

  // Blind over the wire, for the whole run: no answer was ever sent with its gold grade before it had a mark.
  expect(sent.length).toBeGreaterThan(6);
  let looked = 0;
  for (const text of sent) {
    const body = JSON.parse(text) as State;
    for (const item of body.sample?.items ?? []) {
      if (item.mark !== null) continue;
      looked++;
      expect(item.reveal, `${item.sid} was sent blind`).toBeNull();
    }
    const unmarked = (body.sample?.items ?? []).filter((i) => i.mark === null);
    const blindPart = JSON.stringify(unmarked);
    for (const item of unmarked) {
      const reason = gold.get(item.sid)!.rationale;
      if (reason.length > 60) expect(blindPart.includes(reason), `${item.sid}: its gold reason was not sent`).toBe(false);
    }
    expect(blindPart).not.toMatch(/"gold"|"rationale"|"caseType"|"grader"|gold_grade|case_type/);
  }
  expect(looked).toBeGreaterThan(100);

  // The run left nothing behind in the repo's own evals folder.
  expect(existsSync(repoMarks) ? readFileSync(repoMarks, 'utf8') : null).toBe(repoMarksBefore);
  expect(evalsTree()).toEqual(repoBefore);
});
