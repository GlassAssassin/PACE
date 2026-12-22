// Code exercises end to end, in a real browser, in Demo mode (spec/00-overview Phase 4: "coding
// Skills end to end"). A Demo skill about programming gets lessons with real code exercises:
//   - before the lesson is published, this window runs the lesson's own solutions against the
//     lesson's own tests in its sandbox (the verification queue), with nobody asking it to;
//   - the learner then writes code, runs it, fails, fixes it and passes, and the answer that
//     counts gets a receipt.
// Runs after the Phase 3 files (alphabetical), which leave the app's clock months ahead.
// Set PACE_CODE_SHOTS=1 to save the screenshots in docs/screenshots/code.
import { mkdirSync } from 'node:fs';
import { expect, test, type Frame, type Locator, type Page } from '@playwright/test';
import { expectNamedControls, staticProblems } from './a11y';
import { APP, SANDBOX } from './code';

const SHOTS = process.env.PACE_CODE_SHOTS ? 'docs/screenshots/code' : null;
const EVIL = 'http://evil.test';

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

interface StepLike {
  type: string;
  phase?: string;
  attempts?: unknown[];
  text?: string | null;
  canContinue?: boolean;
  problem?: { stem: string } | null;
  exercise?: { id: string; type: string; prompt_md: string; code?: { language: string } };
}
interface PlayLike {
  view: { completed: boolean; steps: StepLike[] } | null;
  error?: string;
}
interface SkillLike {
  id: string;
  lessons: { id: string; status: string }[];
  map: { levels: { units: { nodes: { key: string; state: string; kind: string }[] }[] }[] };
}

const FULL = 'It holds because the same rule applies to every item in the list.';
const percent = (stem: string): string => {
  const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(stem);
  return m ? String((Number(m[1]) * Number(m[2])) / 100) : '0';
};
const isCode = (step: StepLike, language?: string): boolean => !!step.exercise?.code && (!language || step.exercise.code.language === language);

/**
 * Takes the steps that are not this test's subject over the API, until `stop` says the step on
 * screen is one to take by hand (or the lesson ends). A code item met on the way is left unsolved:
 * told in practice, "I don't know" in a check.
 */
async function advance(page: Page, lessonId: string, stop: (step: StepLike) => boolean): Promise<PlayLike> {
  let dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/start`, {});
  for (let i = 0; i < 300 && dto.view && !dto.view.completed; i++) {
    const step = dto.view.steps.at(-1)!;
    if (stop(step)) break;
    let action: Record<string, unknown>;
    if (step.type === 'read' || step.type === 'explain') action = { type: 'continue' };
    else if (step.type === 'predict') action = step.attempts?.length ? { type: 'continue' } : { type: 'commit', text: 'a first guess' };
    else if (step.type === 'self_explain' || step.type === 'analogy') action = step.text === null ? { type: 'commit', text: FULL } : { type: 'continue' };
    else if (step.type === 'exercise') action = step.canContinue ? { type: 'continue' } : { type: 'tell' };
    else if (step.type === 'ladder') action = step.canContinue ? { type: 'continue' } : step.problem ? { type: 'ladder_answer', text: percent(step.problem.stem) } : { type: 'ladder_step', text: 'a guess' };
    else if (step.phase === 'graded') action = { type: 'continue' };
    else if (step.phase === 'confidence') action = { type: 'confidence', value: 70 };
    else if (step.phase === 'grading') action = { type: 'regrade' };
    else if (step.exercise?.code) action = { type: 'answer', response: { type: step.exercise.type, code: '', run: null } };
    else if (step.exercise?.type === 'worked_problem') action = { type: 'answer', response: { type: 'worked_problem', text: 'ten percent first, then build up', final: percent(step.exercise.prompt_md) } };
    else action = { type: 'answer', response: { type: step.exercise?.type ?? 'free_recall', text: FULL } };
    dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/act`, { action });
    if (dto.error) throw new Error(dto.error);
  }
  return dto;
}

const current = (page: Page): Locator => page.locator('[aria-current="step"]');
const editor = (page: Page): Locator => current(page).locator('.cm-content[data-testid="code-editor"]');
const report = (page: Page): Locator => current(page).getByTestId('run-report');

/** Replaces what is in the editor, the way a learner would: select everything, then type over it. */
async function write(page: Page, code: string) {
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  await editor(page).fill(code);
  // The editor draws an empty line its own way, so blank lines are left out of the comparison.
  const lines = (text: string): string =>
    text
      .split(/\r?\n/)
      .map((l) => l.replace(/[\s\p{Cf}]+$/u, ''))
      .filter((l) => l.length > 0)
      .join(String.fromCharCode(10));
  await expect.poll(async () => lines(await editor(page).innerText())).toBe(lines(code));
}

/** Screenshots of the step on screen: a wide light window and a phone-width dark one. */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, height, scheme] of [[1360, 900, 'light'], [390, 844, 'dark']] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(300);
    // A window tall enough to hold the whole step, so the picture is one frame with nothing pinned over it.
    const box = await current(page).boundingBox();
    await page.setViewportSize({ width, height: Math.max(height, Math.ceil(box?.height ?? 0) + 240) });
    await current(page).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await current(page).screenshot({ path: `${SHOTS}/${name}-${width}-${scheme}.png` });
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

/** What a machine can check about the step on screen, at both sizes and in both themes. */
async function accessible(page: Page, what: string) {
  for (const [width, height, scheme] of [[1360, 900, 'light'], [390, 844, 'dark']] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    // The shared checks: contrast, target size, structure, pictures, nothing spilling sideways. Two of its rules are
    // for widgets only (a widget's state line and its text alternative) and do not apply to a lesson step.
    const problems = (await staticProblems(current(page))).filter((p) => p !== 'no text description of the state' && p !== 'no text alternative');
    expect(problems, `${what} at ${width} ${scheme}`).toEqual([]);
    await expectNamedControls(current(page), `${what} at ${width} ${scheme}`);
    // Nothing runs off the side of a narrow window.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${what} at ${width}: sideways scroll`).toBe(true);
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

/** A course about programming, in Demo mode, with its first lesson published. Returns the skill. */
async function codingCourse(page: Page, name: string): Promise<SkillLike> {
  await openAs(page, name);
  // The suite has used much of the day's allowance of AI calls by now (counted in Demo mode too).
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Python programming');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  const skillId = new URL(page.url()).pathname.split('/').pop()!;
  // The first lesson holds code. It is published only once this window has run that code in its sandbox:
  // nothing in this test asks for that. The window does it because it is open.
  await expect.poll(async () => (await api<SkillLike>(page, 'GET', `/api/skills/${skillId}`)).lessons[0]?.status, { timeout: 120_000 }).toBe('ready');
  return api<SkillLike>(page, 'GET', `/api/skills/${skillId}`);
}

/** The frame the app itself opened to the sandbox. */
async function appSandbox(page: Page): Promise<Frame> {
  const handle = await page.waitForSelector('iframe[data-testid="code-sandbox"]', { state: 'attached', timeout: 30_000 });
  return (await handle.contentFrame())!;
}

test('a learner writes code, runs it, fails, fixes it and passes; the answer that counts gets a receipt', async ({ page }) => {
  test.setTimeout(240_000);
  // Everything the server sends about lessons, to check what reaches the browser and when.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/lessons/')) sent.push(await r.text().catch(() => ''));
  });
  const everSent = (text: string) => sent.some((body) => body.includes(JSON.stringify(text).slice(1, -1)));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const skill = await codingCourse(page, 'Coder');
  const lessonId = skill.lessons[0]!.id;

  // ---- Practice, in Python: try it out, fail, fix, pass ----
  await advance(page, lessonId, (s) => s.type === 'exercise' && isCode(s, 'python'));
  await page.goto(`/lessons/${lessonId}`);
  await expect(current(page).getByTestId('code-answer')).toBeVisible();
  await expect(current(page)).toContainText('Write a function total(prices)');
  // The tests the learner may see are listed in words; the hidden one is only counted.
  await expect(current(page).getByTestId('code-tests')).toContainText('adds up three prices');
  await expect(current(page).getByTestId('code-tests')).toContainText('total([2, 3, 5]) should give 10');
  await expect(current(page).getByTestId('code-tests')).toContainText('Plus 1 hidden test');
  await expect(current(page).getByTestId('code-tests')).not.toContainText('1.5');
  // The editor starts with the starter code, and has a name a screen reader can say.
  await expect(editor(page)).toContainText('def total(prices):');
  await expect(current(page).getByRole('textbox', { name: 'Your Python code' })).toBeVisible();

  await write(page, 'def total(prices):\n    return 0\n');
  await shot(page, 'python-editing');
  await accessible(page, 'the code exercise while editing');

  // The keyboard alone: Escape lets go of Tab, Tab moves on to Run, Enter runs.
  await editor(page).focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(current(page).getByTestId('run-code')).toBeFocused();
  await page.keyboard.press('Enter');
  // A try-out: the visible tests only, and nothing recorded.
  await expect(report(page).getByTestId('run-summary')).toHaveText('1 of 2 tests passed.', { timeout: 60_000 });
  await expect(report(page)).toContainText('Your try-out (not recorded)');
  const lines = report(page).getByTestId('test-result');
  await expect(lines).toHaveCount(2);
  await expect(lines.nth(0)).toContainText('Failed: adds up three prices');
  await expect(lines.nth(0)).toContainText('Expected 10. Your code gave 0.');
  await expect(lines.nth(1)).toContainText('Passed: gives 0 for an empty list');
  // Announced to a screen reader as it arrives, and said in words, not by color alone.
  await expect(current(page).locator('[aria-live="polite"]').getByTestId('run-report')).toBeVisible();
  await expect(current(page).getByTestId('attempt-result')).toHaveCount(0);
  await shot(page, 'python-failed-run');
  await accessible(page, 'the code exercise after a failed run');

  // Having it checked runs every test, the hidden one too, and is recorded as a try.
  await current(page).getByTestId('check-answer').click();
  await expect(current(page).getByTestId('attempt-result')).toHaveCount(1, { timeout: 60_000 });
  await expect(current(page).getByTestId('attempt-result')).toContainText('Not quite');
  await expect(report(page).first().getByTestId('run-summary')).toHaveText('1 of 3 tests passed.');
  await expect(report(page).first()).toContainText('Failed: Hidden test 1');
  // A hidden test says how it went and no more: what it asked for stays hidden.
  await expect(report(page).first()).not.toContainText('1.5');
  // The solution has not been shown, or sent.
  await expect(current(page)).not.toContainText('The answer');
  expect(everSent('result += price')).toBe(false);
  // The learner's code is still in the editor, to fix.
  await expect(editor(page)).toContainText('return 0');

  await write(page, 'def total(prices):\n    result = 0\n    for p in prices:\n        result = result + p\n    return result\n');
  await current(page).getByTestId('run-code').click();
  await expect(report(page).last().getByTestId('run-summary')).toHaveText('All 2 tests passed.', { timeout: 60_000 });
  await shot(page, 'python-passed-run');
  await current(page).getByTestId('check-answer').click();
  await expect(current(page).getByTestId('attempt-result')).toHaveCount(2, { timeout: 60_000 });
  await expect(current(page).getByTestId('attempt-result').last()).toContainText('Right');
  await expect(current(page).getByTestId('attempt-result').last()).toContainText('All 3 tests passed.');
  await expect(current(page).getByTestId('attempt-result').last()).toContainText('Passed: Hidden test 1');
  // Now, and only now, the reference solution and its explanation.
  await expect(current(page)).toContainText('The answer');
  await expect(current(page)).toContainText('result += price');
  await shot(page, 'python-checked');
  await accessible(page, 'the code exercise after it is right');
  await current(page).getByTestId('continue').click();

  // ---- Practice, in TypeScript: a value and a printed line ----
  await expect(current(page)).toContainText('Finish greet');
  await expect(current(page).getByRole('textbox', { name: 'Your TypeScript code' })).toBeVisible();
  await expect(current(page).getByTestId('code-tests')).toContainText('It should print "Hello, Ada!\\n"');
  await write(page, "function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n\nconsole.log(greet('Ada'));\n");
  await current(page).getByTestId('run-code').click();
  await expect(report(page).getByTestId('run-summary')).toHaveText('All 2 tests passed.', { timeout: 60_000 });
  await expect(report(page).getByTestId('run-stdout')).toContainText('Hello, Ada!');
  await current(page).getByTestId('check-answer').click();
  await expect(current(page).getByTestId('attempt-result')).toContainText('Right', { timeout: 60_000 });
  await current(page).getByTestId('continue').click();

  // ---- The check from memory, in JavaScript: this is the answer that counts ----
  await expect(current(page).getByTestId('verify')).toBeVisible();
  await expect(current(page)).toContainText('From memory');
  await expect(current(page)).toContainText('countAbove(numbers, limit)');
  await expect(current(page).getByTestId('hint')).toHaveCount(0);
  await expect(current(page).getByTestId('tell')).toHaveCount(0);
  // Run, fail, fix, run again: as often as the learner likes, and none of it recorded.
  await write(page, 'function countAbove(numbers, limit) {\n  return numbers.length;\n}\n');
  await current(page).getByTestId('run-code').click();
  await expect(report(page).getByTestId('run-summary')).toHaveText('1 of 2 tests passed.', { timeout: 60_000 });
  await expect(report(page)).toContainText('Expected 2. Your code gave 3.');
  await shot(page, 'javascript-check-failed-run');
  // The learner's own way of doing it, not the lesson's.
  await write(page, 'function countAbove(numbers, limit) {\n  return numbers.filter((n) => n > limit).length;\n}\n');
  await current(page).getByTestId('run-code').click();
  await expect(report(page).getByTestId('run-summary')).toHaveText('All 2 tests passed.', { timeout: 60_000 });
  const before = await api<SkillLike>(page, 'GET', `/api/skills/${skill.id}`);
  const method = (s: SkillLike) => s.map.levels.flatMap((l) => l.units.flatMap((u) => u.nodes)).find((n) => n.kind === 'procedure')!;
  expect(method(before).state).toBe('untouched');

  // Submitting runs every test once. Nothing about how it went is shown before the "how sure" pick.
  await current(page).getByTestId('submit-verify').click();
  await expect(current(page).getByTestId('confidence-row')).toBeVisible({ timeout: 60_000 });
  await expect(current(page).getByTestId('run-report')).toHaveCount(0);
  await expect(current(page).getByTestId('code-given')).toContainText('numbers.filter((n) => n > limit).length');
  await expect(current(page)).not.toContainText('tests passed');
  // The lesson's own solution has not been shown, or sent.
  expect(everSent('if (n > limit) count += 1;')).toBe(false);
  await current(page).getByRole('button', { name: 'Pretty sure' }).click();
  await expect(current(page).getByTestId('verify-result')).toContainText('Got it', { timeout: 30_000 });
  await expect(current(page).getByTestId('verify-result')).toContainText('All 3 tests passed.');
  await expect(current(page).getByTestId('verify-result')).toContainText('Passed: Hidden test 1');
  await expect(current(page).getByTestId('verify-result')).toContainText('A full answer');
  await expect(current(page).getByTestId('code-solution')).toContainText('if (n > limit) count += 1;');
  expect(everSent('if (n > limit) count += 1;')).toBe(true);
  await shot(page, 'javascript-check-graded');
  await accessible(page, 'the check from memory after grading');
  // The receipt did what a receipt does: the method is under way.
  await expect.poll(async () => method(await api<SkillLike>(page, 'GET', `/api/skills/${skill.id}`)).state).not.toBe('untouched');
  await current(page).getByTestId('continue').click();

  // ---- Practice, in SQL: the tables are shown, and rows decide ----
  await advance(page, lessonId, (s) => s.type === 'exercise' && isCode(s, 'sql'));
  await page.reload();
  await expect(current(page).getByTestId('code-tables')).toContainText('CREATE TABLE books');
  await expect(current(page).getByRole('textbox', { name: 'Your SQL code' })).toBeVisible();
  await current(page).getByTestId('run-code').click();
  // The starter query returns every book: wrong, and the rows say how.
  await expect(report(page).getByTestId('run-summary')).toHaveText('The test did not pass.', { timeout: 60_000 });
  await expect(report(page)).toContainText("Expected ('Atonement'), ('Wolf Hall'). Your code gave ('Dune'), ('Atonement'), ('Wolf Hall').");
  await write(page, 'SELECT title FROM books WHERE year > 2000 ORDER BY year;');
  await current(page).getByTestId('check-answer').click();
  await expect(current(page).getByTestId('attempt-result')).toContainText('Right', { timeout: 60_000 });
  await expect(current(page).getByTestId('attempt-result')).toContainText('All 2 tests passed.');
  await shot(page, 'sql-checked');

  // ---- What crossed to the sandbox: code and tests, and nothing of the app's ----
  const sandbox = await appSandbox(page);
  expect(sandbox.url()).toBe(`${SANDBOX}/runner.html`);
  const frame = page.locator('iframe[data-testid="code-sandbox"]');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin');
  await expect(frame).toHaveAttribute('aria-hidden', 'true');
  await expect(frame).toHaveAttribute('tabindex', '-1');
  expect(errors).toEqual([]);
});

test('the app takes results only from its own sandbox frame, and sends it nothing of its own', async ({ page, context }) => {
  test.setTimeout(240_000);
  const skill = await codingCourse(page, 'Careful');
  const lessonId = skill.lessons[0]!.id;
  await advance(page, lessonId, (s) => s.type === 'exercise' && isCode(s, 'python'));
  await page.goto(`/lessons/${lessonId}`);
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  const sandbox = await appSandbox(page);
  // Listen in, from inside the sandbox, to everything the app sends it.
  await sandbox.evaluate(() => {
    const w = window as unknown as { heard: string[] };
    w.heard = [];
    window.addEventListener('message', (e) => w.heard.push(JSON.stringify(e.data)));
  });
  const heard = (): Promise<{ type: string; id?: string }[]> => sandbox.evaluate(() => (window as unknown as { heard: string[] }).heard.map((m) => JSON.parse(m)));

  // Code that is wrong, and slow enough for a forged answer to arrive before the real one.
  await write(page, 'def total(prices):\n    for i in range(6_000_000):\n        pass\n    return -1\n');
  await current(page).getByTestId('run-code').click();
  await expect.poll(async () => (await heard()).find((m) => m.type === 'run')?.id, { timeout: 30_000 }).toBeTruthy();
  const runId = (await heard()).find((m) => m.type === 'run')!.id!;
  const forged = {
    type: 'result',
    id: runId,
    status: 'ok',
    stdout: 'forged',
    stderr: '',
    truncated: false,
    timedOut: false,
    durationMs: 1,
    tests: ['t1', 't2'].map((id) => ({ id, passed: true, reason: 'pass', expected: null, actual: null, message: null, rows: null })),
  };

  // 1. From another site, which has a handle on the app's window because the app opened it.
  await context.route(`${EVIL}/**`, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>evil</title>' }));
  const popupPromise = page.waitForEvent('popup');
  await page.evaluate((url) => void window.open(url), `${EVIL}/`);
  const evil = await popupPromise;
  await evil.waitForLoadState();
  expect(await evil.evaluate((message) => { window.opener.postMessage(message, '*'); return !!window.opener; }, forged)).toBe(true);
  // 2. From the right origin but the wrong window: a second frame on the sandbox's origin.
  await page.evaluate(
    (origin) =>
      new Promise<void>((resolve) => {
        const second = document.createElement('iframe');
        second.id = 'second';
        second.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        second.style.cssText = 'position:fixed;left:-10000px;width:10px;height:10px';
        second.onload = () => resolve();
        second.src = `${origin}/runner.html`;
        document.body.appendChild(second);
      }),
    SANDBOX,
  );
  const second = page.frames().find((f) => f.url().startsWith(SANDBOX) && f !== sandbox)!;
  await second.evaluate(({ message, app }) => window.parent.postMessage(message, app), { message: forged, app: APP });
  // 3. From the app's own page, to itself.
  await page.evaluate((message) => window.postMessage(message, '*'), forged);

  // None of them is believed. What is shown is what the real sandbox found.
  await expect(report(page).getByTestId('run-summary')).toHaveText('0 of 2 tests passed.', { timeout: 60_000 });
  await expect(current(page)).not.toContainText('All 2 tests passed');
  await expect(current(page)).not.toContainText('forged');
  await evil.close();

  // What the app sent the sandbox, start to finish: greetings, a warm-up and runs. Each run is code, tests and limits.
  const session = await page.evaluate(async () => ({ token: ((await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json()) as { token: string }).token, profile: localStorage.getItem('pace.profile') ?? '' }));
  const all = await sandbox.evaluate(() => (window as unknown as { heard: string[] }).heard);
  expect(all.length).toBeGreaterThan(0);
  for (const raw of all) {
    expect(raw).not.toContain(session.token);
    expect(raw).not.toContain(session.profile);
    expect(raw).not.toContain(lessonId);
    expect(raw).not.toContain(skill.id);
    const message = JSON.parse(raw) as Record<string, unknown>;
    expect(['hello', 'warm', 'run']).toContain(message.type);
    if (message.type === 'run') expect(Object.keys(message).sort()).toEqual(['files', 'id', 'language', 'limits', 'sql', 'tests', 'type']);
  }
});

test('an HTML exercise shows a live preview drawn in the sandbox, and is checked on the rendered page', async ({ page }) => {
  test.setTimeout(300_000);
  const skill = await codingCourse(page, 'Designer');
  // The HTML sample sits on an idea, which comes in a later lesson. Each lesson on the way is
  // published only after this window has checked its code, like the first.
  let lessonId = '';
  for (let i = 0; i < 4 && !lessonId; i++) {
    const id = (await api<SkillLike>(page, 'GET', `/api/skills/${skill.id}`)).lessons[i]?.id;
    if (!id) break;
    await expect.poll(async () => (await api<SkillLike>(page, 'GET', `/api/skills/${skill.id}`)).lessons[i]?.status, { timeout: 120_000 }).toMatch(/ready|started/);
    const dto = await advance(page, id, (s) => s.type === 'exercise' && isCode(s, 'html'));
    if (!dto.view?.completed) lessonId = id;
  }
  expect(lessonId).not.toBe('');
  await page.goto(`/lessons/${lessonId}`);
  await expect(current(page).getByRole('textbox', { name: 'Your HTML and CSS code' })).toBeVisible({ timeout: 30_000 });

  // The preview is a frame on the sandbox's origin, and the page inside it is in a frame that runs no script.
  const preview = current(page).getByTestId('code-preview');
  await expect(preview).toHaveAttribute('src', `${SANDBOX}/runner.html`);
  await expect(preview).toHaveAttribute('title', 'Preview of your page');
  const inner = preview.contentFrame().locator('#stage iframe');
  await expect(inner).toHaveAttribute('sandbox', 'allow-same-origin');
  await expect(inner.contentFrame().locator('p.note')).toHaveText('Water the beans.');

  // It follows the editor, and a script typed into the page does nothing.
  await write(page, '<h1>My garden</h1>\n<p class="note">Water the beans.</p>\n<script>document.querySelector("h1").textContent = "Hacked";</script>\n\n<style>\n  h1 { color: green; }\n</style>\n');
  await expect(inner.contentFrame().locator('h1')).toHaveText('My garden');
  await current(page).getByTestId('run-code').click();
  await expect(report(page).getByTestId('run-summary')).toHaveText('2 of 3 tests passed.', { timeout: 60_000 });
  await expect(report(page)).toContainText('Failed: the note is green');
  await expect(report(page)).toContainText('Expected color: rgb(0, 128, 0).');
  await shot(page, 'html-failed-run');

  await write(page, '<h1>My garden</h1>\n<p class="note">Water the beans.</p>\n\n<style>\n  .note { color: green; }\n</style>\n');
  await expect(inner.contentFrame().locator('p.note')).toHaveCSS('color', 'rgb(0, 128, 0)');
  await current(page).getByTestId('check-answer').click();
  await expect(current(page).getByTestId('attempt-result')).toContainText('Right', { timeout: 60_000 });
  await expect(current(page).getByTestId('attempt-result')).toContainText('All 3 tests passed.');
  await shot(page, 'html-checked');
  await accessible(page, 'the HTML exercise with its preview');
});
