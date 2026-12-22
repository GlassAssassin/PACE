import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// The tutor's extras, in Demo mode: its tools beside a lesson, what it keeps, and the tutor beside
// a review question. It makes its own profile and course. It sorts after every other spec because
// it moves the app's clock forward to make reviews come due.
// Set PACE_TUTOR_SHOTS to a folder to save screenshots of each new screen as it goes.
const SHOTS = process.env.PACE_TUTOR_SHOTS;
const SIZES = [
  [1360, 900, 'light'],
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

interface StepLike {
  type: string;
  phase?: string;
  attempts?: unknown[];
  text?: string | null;
  canContinue?: boolean;
  problem?: { stem: string } | null;
  exercise?: { type: string; prompt_md: string };
}
interface PlayLike {
  view: { completed: boolean; steps: StepLike[] } | null;
  error?: string;
}

const FULL = 'It holds because the same rate applies to every hundred in the number.';
const percent = (stem: string): string => {
  const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(stem);
  return m ? String((Number(m[1]) * Number(m[2])) / 100) : '0';
};

/** Takes a lesson forward over the API, the way a learner who knows the material would, until `stop` or its end. */
async function playLesson(page: Page, lessonId: string, stop: (step: StepLike) => boolean = () => false): Promise<void> {
  let dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/start`, {});
  for (let i = 0; i < 300 && dto.view && !dto.view.completed && !stop(dto.view.steps.at(-1)!); i++) {
    const step = dto.view.steps.at(-1)!;
    let action: Record<string, unknown>;
    if (step.type === 'read' || step.type === 'explain') action = { type: 'continue' };
    else if (step.type === 'predict') action = step.attempts?.length ? { type: 'continue' } : { type: 'commit', text: 'a first guess' };
    else if (step.type === 'self_explain' || step.type === 'analogy') action = step.text === null ? { type: 'commit', text: FULL } : { type: 'continue' };
    else if (step.type === 'exercise') action = step.canContinue ? { type: 'continue' } : { type: 'tell' };
    else if (step.type === 'ladder') action = step.canContinue ? { type: 'continue' } : step.problem ? { type: 'ladder_answer', text: percent(step.problem.stem) } : { type: 'ladder_step', text: 'a guess' };
    else if (step.phase === 'graded') action = { type: 'continue' };
    else if (step.phase === 'confidence') action = { type: 'confidence', value: 70 };
    else if (step.phase === 'grading') action = { type: 'regrade' };
    else if (step.exercise?.type === 'worked_problem') action = { type: 'answer', response: { type: 'worked_problem', text: 'ten percent first, then build up', final: percent(step.exercise.prompt_md) } };
    else action = { type: 'answer', response: { type: step.exercise?.type ?? 'free_recall', text: FULL } };
    dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/act`, { action });
    if (dto.error) throw new Error(dto.error);
  }
}

/**
 * The tutor panel as it stands, at both sizes and in both themes: what a machine can decide about
 * names, contrast, target size, keyboard reach and a visible focus mark, and that nothing spills
 * sideways. With `name` and PACE_TUTOR_SHOTS set, each is saved as a screenshot too.
 */
async function checkPanel(page: Page, what: string, name?: string) {
  const panel = page.getByTestId('tutor-panel');
  // A reply still being written changes which buttons can be pressed; the panel is checked once it has settled.
  await expect(panel.getByTestId('tutor-stop')).toHaveCount(0, { timeout: 30_000 });
  for (const [width, height, scheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    const where = `${what} at ${width} ${scheme}`;
    // The panel is not a widget: the two checks that ask for a widget's state in words apply only where one is drawn.
    const hasWidget = (await panel.getByTestId('widget').count()) > 0;
    const problems = (await staticProblems(panel)).filter((p) => hasWidget || !/state description|text description of the state|text alternative/.test(p));
    expect(problems, where).toEqual([]);
    await expectNamedControls(panel, where);
    expect(await expectKeyboardReach(page, panel, where), where).toBeGreaterThan(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(1);
    if (SHOTS && name) {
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

test('the tutor’s tools beside a lesson, what it keeps, and the tutor beside a review question', async ({ page }) => {
  test.setTimeout(300_000);
  // Everything the server sends about review sittings, the tutor's routes included: nothing kept back may be in it early.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/reviews/')) sent.push(await r.text().catch(() => ''));
  });
  const everSent = (text: string) => sent.some((body) => body.includes(text));

  await openAs(page, 'Coach');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Fractions of amounts');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await expect(page.getByTestId('start-lesson')).toBeVisible();
  const lessonId = new URL(page.url()).pathname.split('/').pop()!;
  // To the first practice question, which the app has not judged yet.
  await playLesson(page, lessonId, (step) => step.type === 'exercise' && !step.canContinue);
  await page.reload();
  await expect(page.getByTestId('exercise').last()).toBeVisible();
  await page.getByTestId('tutor-open').click();
  const panel = page.getByTestId('tutor-panel');
  const messages = panel.getByTestId('tutor-messages');

  // ---- confidence_pick: the app's picker, before any sign of right or wrong ----
  await say(page, 'My answer is 30.');
  const picker = panel.getByTestId('tutor-confidence');
  await expect(picker).toBeVisible();
  await expect(messages).toContainText('Before I say anything about that, one question.');
  for (const verdict of ['right', 'correct', 'wrong', 'Not quite', 'close']) await expect(messages).not.toContainText(verdict);
  // While the tutor waits, there is nothing else to send.
  await expect(panel.getByLabel('Message the tutor')).toHaveCount(0);
  await expect(panel.getByTestId('tutor-just_tell_me')).toHaveCount(0);
  await checkPanel(page, 'the confidence picker', 'confidence-pick');
  // The question survives a reload: the server knows what the tutor is waiting on.
  await page.reload();
  await page.getByTestId('tutor-open').click();
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: 'Pretty sure' }).click();
  await expect(messages).toContainText('thanks, that is noted');
  await expect(messages).toContainText('Pretty sure');
  await expect(picker).toHaveCount(0);
  await expect(panel.getByLabel('Message the tutor')).toBeVisible();

  // ---- show_widget: the question first, then the widget, drawn by the app's own component ----
  await say(page, 'show me a widget for this');
  const card = panel.getByTestId('tutor-widget');
  // The demo engine writes a few characters at a time, and a widget is a long tag: it is drawn when the tag is complete.
  await expect(card).toContainText('Your guess first', { timeout: 30_000 });
  await expect(card).toContainText('Who will know more of it next week?');
  await expect(card.getByTestId('widget')).toHaveCount(0);
  await expect(card).not.toContainText('Smooth and familiar');
  await card.getByLabel('Your guess').fill('The one who recalls it.');
  await card.getByTestId('tutor-widget-commit').click();
  await expect(card.getByTestId('widget')).toBeVisible();
  await expect(card).toContainText('Your guess: The one who recalls it.');
  await expect(card.getByTestId('contrast-rows')).toContainText('Smooth and familiar');
  await expect(card.getByTestId('tutor-widget-after')).toContainText('with it out of sight');
  await expect(card.getByTestId('widget-text-alternative')).toHaveCount(1);
  await checkPanel(page, 'a widget in the panel', 'widget');

  // ---- play_notation: the staff, its words, and a Play button ----
  await say(page, 'play me a chord');
  const notation = panel.getByTestId('tutor-notation');
  await expect(notation.getByTestId('staff')).toBeVisible({ timeout: 30_000 });
  await expect(notation).toContainText('C, E and G one at a time');
  await expect(notation.getByTestId('play-sound')).toBeVisible();
  await notation.getByText('In words').click();
  await expect(notation.getByTestId('notation-words')).not.toBeEmpty();

  // ---- run_check: music by the app's theory code, code in this window's sandbox ----
  await say(page, 'what is the interval from C4 to G4?');
  await expect(messages).toContainText('Checked: interval_between("C4", "G4") gives perfect fifth', { timeout: 30_000 });
  await say(page, 'what does this print?\n```python\nprint(6 * 7)\n```');
  await expect(messages).toContainText('Ran the python snippet: it printed 42', { timeout: 120_000 });
  await expect(messages).toContainText('The check came back as');

  // ---- add_review_item: shown as being checked, and in the reviews only once it has passed ----
  await say(page, 'help me remember this');
  const added = messages.getByTestId('tutor-review-item').last();
  await expect(added).toContainText('From memory: what is the idea behind', { timeout: 30_000 });
  await expect(added).toHaveAttribute('data-status', 'scheduled', { timeout: 30_000 });
  await expect(added).toContainText('Checked, and in your reviews.');

  // ---- save_note, and what the tutor keeps: readable, and deletable ----
  await say(page, 'Note that I like an example before the rule.');
  await expect(messages).toContainText('Noted for next time', { timeout: 30_000 });
  await panel.getByTestId('tutor-kept-toggle').click();
  const kept = panel.getByTestId('tutor-kept');
  await expect(kept.getByTestId('tutor-note')).toHaveCount(1);
  await expect(kept.getByTestId('tutor-note')).toContainText('I like an example before the rule');
  await expect(kept.getByTestId('tutor-review-item')).toHaveCount(1);
  await checkPanel(page, 'what the tutor keeps', 'kept');
  await kept.getByTestId('tutor-note-delete').click();
  await expect(kept.getByTestId('tutor-notes-empty')).toBeVisible();
  await panel.getByTestId('tutor-kept-toggle').click();
  await expect(messages).toBeVisible();
  await checkPanel(page, 'the conversation with its cards');

  // ---- The tutor beside a review question ----
  await playLesson(page, lessonId);
  await api(page, 'POST', '/api/test/clock', { advanceDays: 3.01 });
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await page.getByTestId('start-reviews').click();
  const item = page.getByTestId('review-item');
  await expect(item).toBeVisible();
  // A phone-width window from here on.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('tutor-open').click();
  await expect(panel.getByTestId('tutor-protected')).toContainText('check from memory');
  await panel.getByTestId('tutor-just_tell_me').click();
  await expect(messages).toContainText('this one is yours to try first');
  await checkPanel(page, 'beside an unanswered review question', 'review-protected');
  await page.setViewportSize({ width: 390, height: 844 });

  // "I don't know" is an answer; while it waits for "how sure" and for its grade the tutor is still closed.
  await panel.getByTestId('tutor-close').click();
  await page.getByTestId('review-dont-know').click();
  await expect(page.getByTestId('review-confidence')).toBeVisible();
  await page.getByTestId('tutor-open').click();
  await expect(panel.getByTestId('tutor-protected')).toBeVisible();
  await panel.getByTestId('tutor-explain_differently').click();
  await expect(messages.getByText('this one is yours to try first')).toHaveCount(2);
  // Nothing the question keeps back has been sent by any route, the tutor's included.
  expect(everSent('this is where the idea is explained')).toBe(false);
  await panel.getByTestId('tutor-close').click();
  await page.getByRole('button', { name: 'Just guessing' }).click();
  await expect(page.getByTestId('review-result')).toBeVisible();

  // Graded: the tutor may explain now.
  await page.getByTestId('tutor-open').click();
  await expect(panel.getByTestId('tutor-protected')).toHaveCount(0);
  await panel.getByTestId('tutor-explain_differently').click();
  await expect(messages).toContainText('here is the same idea another way');
  await checkPanel(page, 'beside a graded review question', 'review-explained');
  await page.setViewportSize({ width: 390, height: 844 });

  // The next question starts clean: what was said about the last one is not beside it.
  await panel.getByTestId('tutor-close').click();
  await page.getByTestId('review-continue').click();
  await expect(page.getByTestId('review-position')).toContainText('2 of');
  await page.getByTestId('tutor-open').click();
  await expect(panel.getByTestId('tutor-protected')).toBeVisible();
  await expect(messages).not.toContainText('here is the same idea another way');
  await expect(messages).toContainText('Before your answer is graded the tutor can only say what is being asked');
});
