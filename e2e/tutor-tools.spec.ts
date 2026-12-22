import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// The tutor's last two tools, in Demo mode: a phrase to hear (`speak`) and code to try
// (`open_sandbox`). It makes its own profile and course. No speaker is attached here: the list of
// voices is a stand-in (`window.__paceFakeInput`), and what the app asked a voice to say is read
// from `window.__paceSpeech`. The code runs in the real sandbox frame.
// Set PACE_TUTOR_TOOLS_SHOTS to a folder to save screenshots of each new card as it goes.
const SHOTS = process.env.PACE_TUTOR_TOOLS_SHOTS;
const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;

const LOCAL_VOICE = { name: 'Test voice', lang: 'en-US', localService: true };
const ONLINE_VOICE = { name: 'Online voice', lang: 'en-US', localService: false };

/** Stands in for the device's list of voices. It is kept across reloads of the page. */
async function useVoices(page: Page, voices: unknown[]) {
  await page.addInitScript((list) => {
    const saved = sessionStorage.getItem('fake-voices');
    (window as unknown as { __paceFakeInput: unknown }).__paceFakeInput = { voices: saved ? JSON.parse(saved) : list };
  }, voices);
}
const setVoices = (page: Page, voices: unknown[]) =>
  page.evaluate((list) => {
    sessionStorage.setItem('fake-voices', JSON.stringify(list));
    (window as unknown as { __paceFakeInput: { voices: unknown } }).__paceFakeInput.voices = list;
  }, voices);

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
  attempts?: unknown[];
  text?: string | null;
  canContinue?: boolean;
}
interface PlayLike {
  view: { completed: boolean; steps: StepLike[] } | null;
  error?: string;
}

/** Takes a lesson forward over the API to its first practice question, which the app has not judged yet. */
async function playToFirstExercise(page: Page, lessonId: string): Promise<void> {
  let dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/start`, {});
  for (let i = 0; i < 100 && dto.view && !dto.view.completed; i++) {
    const step = dto.view.steps.at(-1)!;
    if (step.type === 'exercise' && !step.canContinue) return;
    let action: Record<string, unknown>;
    if (step.type === 'predict') action = step.attempts?.length ? { type: 'continue' } : { type: 'commit', text: 'a first guess' };
    else if (step.type === 'self_explain' || step.type === 'analogy') action = step.text === null ? { type: 'commit', text: 'Because the same rate applies to every hundred.' } : { type: 'continue' };
    else action = { type: 'continue' };
    dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/act`, { action });
    if (dto.error) throw new Error(dto.error);
  }
  throw new Error('The lesson had no practice question to stop at.');
}

/** The tutor panel as it stands, at both sizes and in both themes: names, contrast, target size, keyboard reach, and nothing spilling sideways. */
async function checkPanel(page: Page, what: string, name: string, tabThrough = true) {
  const panel = page.getByTestId('tutor-panel');
  await expect(panel.getByTestId('tutor-stop')).toHaveCount(0, { timeout: 30_000 });
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    const where = `${what} at ${width} ${scheme}`;
    const problems = (await staticProblems(panel)).filter((p) => !/state description|text description of the state|text alternative/.test(p));
    expect(problems, where).toEqual([]);
    await expectNamedControls(panel, where);
    // A code editor keeps Tab for indenting (Esc, then Tab, leaves it), so a panel holding one is walked by hand in the test.
    if (tabThrough) expect(await expectKeyboardReach(page, panel, where), where).toBeGreaterThan(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(1);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.jpg`), type: 'jpeg', quality: 82 });
    }
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

const say = async (page: Page, text: string) => {
  const panel = page.getByTestId('tutor-panel');
  await expect(panel.getByTestId('tutor-send')).toBeVisible();
  await panel.getByLabel('Message the tutor').fill(text);
  await panel.getByLabel('Message the tutor').press('Enter');
};

const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __paceSpeech?: { spoken: unknown[] } }).__paceSpeech?.spoken ?? null);

test('the tutor says a phrase with a voice on this device, and sets out code to try that nobody grades', async ({ page }) => {
  test.setTimeout(300_000);
  await useVoices(page, [LOCAL_VOICE]);
  // Everything the tutor's routes are sent: what the learner types into the sandbox must never be in it.
  const posted: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/tutor')) posted.push(r.postData() ?? '');
  });

  await openAs(page, 'Listener');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Fractions of amounts');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await expect(page.getByTestId('start-lesson')).toBeVisible();
  const lessonId = new URL(page.url()).pathname.split('/').pop()!;
  await playToFirstExercise(page, lessonId);
  await page.reload();
  await expect(page.getByTestId('exercise').last()).toBeVisible();
  await page.getByTestId('tutor-open').click();
  const panel = page.getByTestId('tutor-panel');
  const messages = panel.getByTestId('tutor-messages');

  // ---- speak: the words are shown, and nothing is said until the learner asks ----
  await say(page, 'Can you say it aloud?');
  const speech = panel.getByTestId('tutor-speech');
  await expect(speech).toBeVisible({ timeout: 30_000 });
  await expect(messages).toContainText('here it is to listen to');
  const words = (await speech.getByTestId('tutor-speech-text').textContent())!.trim();
  expect(words.length).toBeGreaterThan(2);
  await expect(speech.getByTestId('tutor-speech-text')).toHaveAttribute('lang', 'en-US');
  await expect(speech.getByTestId('tutor-speech-voice')).toHaveText('Voice: Test voice, on this computer. Nothing is sent anywhere.');
  expect(await spoken(page)).toBeNull();
  await speech.getByTestId('tutor-speech-play').click();
  await expect(speech.getByTestId('tutor-speech-play')).toContainText('Play again', { timeout: 10_000 });
  expect(await spoken(page)).toEqual([{ text: words, lang: 'en-US', voice: 'Test voice', local: true }]);
  await checkPanel(page, 'a phrase to hear', 'speech');

  // By keyboard alone: the button is reached and pressed with the keys.
  await speech.getByTestId('tutor-speech-play').focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => ((await spoken(page)) ?? []).length).toBe(2);

  // The card comes back with the conversation after a reload, and still says nothing by itself.
  await page.reload();
  await page.getByTestId('tutor-open').click();
  await expect(speech.getByTestId('tutor-speech-text')).toHaveText(words);
  expect(await spoken(page)).toBeNull();

  // An online voice is never used unasked: with only one of those, the words can be read and the button is off.
  await setVoices(page, [ONLINE_VOICE]);
  await page.reload();
  await page.getByTestId('tutor-open').click();
  await expect(speech.getByTestId('tutor-speech-voice')).toContainText('no English voice of its own');
  await expect(speech.getByTestId('tutor-speech-voice')).toContainText('stays off unless you turn it on');
  await expect(speech.getByTestId('tutor-speech-play')).toBeDisabled();
  await expect(speech.getByTestId('tutor-speech-text')).toHaveText(words);
  // And with no voice at all for the language.
  await setVoices(page, [{ name: 'Voz', lang: 'es-ES', localService: true }]);
  await page.reload();
  await page.getByTestId('tutor-open').click();
  await expect(speech.getByTestId('tutor-speech-voice')).toHaveText('This device has no English voice, so this can only be read here.');
  await expect(speech.getByTestId('tutor-speech-play')).toBeDisabled();
  expect(await spoken(page)).toBeNull();
  await setVoices(page, [LOCAL_VOICE]);

  // ---- open_sandbox: code to run and change, in this window's sandbox ----
  await say(page, 'Give me something to try.');
  const sandbox = panel.getByTestId('tutor-sandbox');
  await expect(sandbox).toBeVisible({ timeout: 30_000 });
  await expect(sandbox).toContainText('Run it. Then change');
  await expect(sandbox).toContainText('Nothing here is graded or kept');
  const editor = sandbox.getByRole('textbox', { name: 'Python code to try' });
  await expect(editor).toContainText('print(total)');
  await expect(sandbox.getByTestId('tutor-sandbox-reset')).toBeDisabled();
  await sandbox.getByTestId('tutor-sandbox-run').click();
  await expect(sandbox.getByTestId('tutor-sandbox-stdout')).toHaveText('15', { timeout: 120_000 });
  await expect(sandbox.getByTestId('tutor-sandbox-result')).toContainText('It ran.');

  // Changed by the learner, by keyboard, and run again: the new output, and nothing about right or wrong.
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('print("mine", 6 * 7)');
  // The keyboard alone: Escape lets go of Tab, Tab moves on to Run, Enter runs.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(sandbox.getByTestId('tutor-sandbox-run')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sandbox.getByTestId('tutor-sandbox-stdout')).toHaveText('mine 42', { timeout: 60_000 });
  for (const verdict of ['correct', 'wrong', 'passed', 'score']) await expect(sandbox).not.toContainText(verdict);
  await checkPanel(page, 'code to try', 'sandbox', false);

  // A program that fails says so in its own words, and one that prints nothing says that.
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('print(nothing_here)');
  await sandbox.getByTestId('tutor-sandbox-run').click();
  await expect(sandbox.getByTestId('tutor-sandbox-stderr')).toContainText('NameError', { timeout: 60_000 });
  await expect(sandbox.getByTestId('tutor-sandbox-result')).toContainText('It stopped on an error.');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('x = 1');
  await sandbox.getByTestId('tutor-sandbox-run').click();
  await expect(sandbox.getByTestId('tutor-sandbox-result')).toHaveText('It ran and printed nothing.', { timeout: 60_000 });

  // "Start again" puts the tutor's code back.
  await sandbox.getByTestId('tutor-sandbox-reset').click();
  await expect(editor).toContainText('print(total)');
  await expect(sandbox.getByTestId('tutor-sandbox-result')).toHaveCount(0);

  // Nothing the learner typed or ran went to the tutor, and the conversation shows no "Ran the snippet" note for it.
  expect(posted.some((body) => body.includes('mine') || body.includes('nothing_here'))).toBe(false);
  await expect(messages).not.toContainText('Ran the python snippet');

  // A snippet the tutor runs for itself (`run_check`) that stops on an error is reported as that, not as printing nothing.
  await say(page, ['what does this print?', '```python', 'print(missing_name)', '```'].join(String.fromCharCode(10)));
  await expect(messages).toContainText('Ran the python snippet: it raised', { timeout: 120_000 });
  await expect(messages).toContainText('NameError');
  posted.length = 0;

  // ---- On a question that is the learner's to answer first, the code is put away and nothing new is drawn ----
  let dto = await api<PlayLike>(page, 'GET', `/api/lessons/${lessonId}`);
  for (let i = 0; i < 80 && dto.view && !dto.view.completed; i++) {
    const step = dto.view.steps.at(-1)! as StepLike & { phase?: string };
    if (step.type === 'verify' && step.phase !== 'graded') break;
    const action = step.type === 'exercise' && !step.canContinue ? { type: 'tell' } : step.type === 'predict' && !step.attempts?.length ? { type: 'commit', text: 'a guess' } : (step.type === 'self_explain' || step.type === 'analogy') && step.text === null ? { type: 'commit', text: 'Because it is a rate.' } : { type: 'continue' };
    dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/act`, { action });
    if (dto.error) throw new Error(dto.error);
  }
  expect(dto.view?.steps.at(-1)?.type).toBe('verify');
  await page.reload();
  await page.getByTestId('tutor-open').click();
  await expect(panel.getByTestId('tutor-messages')).toBeVisible();
  await expect(panel.getByTestId('tutor-sandbox')).toHaveCount(0);
  await say(page, 'Give me something to try.');
  await expect(messages).toContainText('this one is yours to try first', { timeout: 30_000 });
  await expect(panel.getByTestId('tutor-sandbox')).toHaveCount(0);
});
