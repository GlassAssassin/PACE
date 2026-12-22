import { expect, test, type Page } from '@playwright/test';

// Runs last (alphabetical), against the same server in Demo mode, because it moves the app's
// clock forward to make reviews come due. It makes its own profile and course.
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

/** Takes a lesson to its end over the API, the way a learner who knows the material would. */
async function finishLesson(page: Page, lessonId: string) {
  let dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/start`, {});
  for (let i = 0; i < 300 && dto.view && !dto.view.completed; i++) {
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
  expect(dto.view?.completed).toBe(true);
}

test('reviews come due with time: recall first, confidence before feedback, and another go after a miss', async ({ page }) => {
  // Everything the server sends about review sessions, to check what reaches the browser and when.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/reviews/')) sent.push(await r.text().catch(() => ''));
  });
  const everSent = (text: string) => sent.some((body) => body.includes(text));

  await openAs(page, 'Reviewer');
  // Before any lesson there is nothing to review, and Today says why.
  await expect(page.getByTestId('today-reviews')).toContainText('Reviews start after your first lesson');

  // A course whose first lesson is ready, then that lesson taken to its end.
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Decimals and rounding');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await expect(page.getByTestId('start-lesson')).toBeVisible();
  await finishLesson(page, new URL(page.url()).pathname.split('/').pop()!);

  // The ideas are booked for review, but nothing is due yet.
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByTestId('today-reviews')).toContainText('Nothing to review right now');
  await expect(page.getByTestId('today-reviews')).toContainText('in 3 days');
  await expect(page.getByTestId('start-reviews')).toHaveCount(0);

  // Three days later they are.
  await api(page, 'POST', '/api/test/clock', { advanceDays: 3.01 });
  await page.reload();
  await expect(page.getByTestId('today-reviews')).toContainText('2 reviews are ready');
  await page.getByTestId('start-reviews').click();

  // The first item: recall from memory, with no explanation in the page or in anything sent.
  const item = page.getByTestId('review-item');
  await expect(item).toContainText('From memory');
  await expect(page.getByTestId('review-position')).toHaveText('1 of 2');
  expect(everSent('this is where the idea is explained')).toBe(false);

  // "I don't know" is an answer. How sure comes next, and still nothing says right or wrong.
  await page.getByTestId('review-dont-know').click();
  await expect(page.getByTestId('review-confidence')).toBeVisible();
  await expect(page.getByTestId('review-result')).toHaveCount(0);
  await expect(page.getByText('Not yet')).toHaveCount(0);
  expect(everSent('this is where the idea is explained')).toBe(false);
  await page.getByRole('button', { name: 'Just guessing' }).click();

  // The miss: the grade, the idea again, and a promise of another go.
  await expect(page.getByTestId('review-result')).toContainText('Not yet');
  await expect(page.getByTestId('reteach')).toContainText('this is where the idea is explained');
  await expect(page.getByTestId('ask-again-note')).toBeVisible();
  await expect(page.getByTestId('review-position')).toHaveText('1 of 3');
  await page.getByTestId('review-continue').click();

  // Another item comes in between, and this one is recalled.
  await expect(page.getByTestId('review-position')).toHaveText('2 of 3');
  await page.getByLabel('Your answer').fill(FULL);
  await page.getByTestId('submit-review').click();
  await expect(page.getByTestId('review-result')).toHaveCount(0);
  await page.getByRole('button', { name: 'Pretty sure' }).click();
  await expect(page.getByTestId('review-result')).toContainText('Got it');
  await expect(page.getByTestId('next-due')).toContainText('in 9 days');
  await page.getByTestId('review-continue').click();

  // The missed idea again: no "how sure" this time, and it is graded straight away.
  await expect(item).toContainText('Once more');
  await page.getByLabel('Your answer').fill(FULL);
  await page.getByTestId('submit-review').click();
  await expect(page.getByTestId('review-result')).toContainText('Got it');
  await expect(page.getByTestId('review-confidence')).toHaveCount(0);
  await expect(page.getByTestId('next-due')).toHaveCount(0);
  await page.getByTestId('review-continue').click();

  // The summary counts each idea once, by its first answer.
  const summary = page.getByTestId('review-summary');
  await expect(summary).toContainText('2 ideas looked at');
  await expect(summary).toContainText('1Got it');
  await expect(summary).toContainText('1To revisit');
  await page.getByTestId('review-done').click();

  // Today is caught up again, and the course shows what the receipts add up to.
  await expect(page.getByTestId('today-reviews')).toContainText('Nothing to review right now');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await expect(page.getByTestId('skills-list').getByRole('link', { name: /Decimals and rounding/ })).toContainText('1 mastered · 1 in progress');
});

test('a session can be left and picked up again the same day, or ended', async ({ page }) => {
  await openAs(page, 'Reviewer');
  // The idea missed in the last test is due again a day later.
  await api(page, 'POST', '/api/test/clock', { advanceDays: 1.01 });
  await page.reload();
  await expect(page.getByTestId('today-reviews')).toContainText('One review is ready');
  await page.getByTestId('start-reviews').click();
  await expect(page.getByTestId('review-item')).toBeVisible();

  // "Finish later" keeps the sitting: Today offers to carry on.
  await page.getByTestId('pause-review').click();
  await expect(page.getByTestId('today-reviews')).toContainText('You’re partway through');
  await page.getByTestId('resume-reviews').click();
  await expect(page.getByTestId('review-item')).toBeVisible();

  // Ending it grades nothing, and what was due is still due.
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await page.getByTestId('end-review').click();
  await expect(page.getByTestId('today-reviews')).toContainText('One review is ready');
  await expect(page.getByTestId('resume-reviews')).toHaveCount(0);

  // Quick mode is reviews only.
  await page.getByRole('radio', { name: 'Quick' }).click();
  await expect(page.getByText('Quick is reviews only')).toBeVisible();
});

test('a problem can be reported on a lesson and on a review card; the lesson is rewritten and the card comes back', async ({ page }) => {
  await openAs(page, 'Reviewer');

  // The finished lesson: the report is about the lesson as a whole.
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('skills-list').getByRole('link', { name: /Decimals and rounding/ }).click();
  await page.getByTestId('open-les1').click();
  await expect(page.getByTestId('lesson-done')).toBeVisible();
  await page.getByTestId('report-open').click();
  const form = page.getByTestId('report-form');
  await expect(form).toContainText('this lesson');
  // Nothing can be sent until a reason is picked.
  await expect(page.getByTestId('report-send')).toBeDisabled();
  await page.getByTestId('report-reason-off_level').check();
  await page.getByTestId('report-note').fill('The second half repeats the first.');
  await page.getByTestId('report-send').click();
  await expect(page.getByTestId('report-sent')).toContainText('reported');

  // The review card that is due: reporting it sets it aside and the sitting moves on.
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByTestId('today-reviews')).toContainText('One review is ready');
  await page.getByTestId('start-reviews').click();
  await expect(page.getByTestId('review-item')).toBeVisible();
  await page.getByTestId('report-open').click();
  await expect(page.getByTestId('report-form')).toContainText('this card');
  await page.getByTestId('report-reason-broken').check();
  await page.getByTestId('report-send').click();
  await expect(page.getByTestId('report-set-aside')).toContainText('set aside');
  await expect(page.getByTestId('review-item')).toHaveCount(0);
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByTestId('today-reviews')).toContainText('Nothing to review right now');

  // Both are listed under Settings, with what the learner said and no answer attached.
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Reports', exact: true }).click();
  const rows = page.getByTestId('report-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Whole lesson' })).toContainText('The second half repeats the first.');
  await expect(page.getByTestId('report-list')).not.toContainText('Your answer included');

  // The lesson was written again for the first report, and that report is answered.
  await expect(rows.filter({ hasText: 'Whole lesson' })).toContainText('Rewritten', { timeout: 20_000 });
  // A lesson is rewritten by itself once a day at most; the card's report came later, so it waits to be asked.
  const cardRow = rows.filter({ hasText: 'Review card' });
  await expect(cardRow).not.toContainText('Rewritten');
  await cardRow.getByTestId('report-rewrite').click();
  await expect(cardRow).toContainText('Rewritten', { timeout: 20_000 });
  await expect(cardRow.getByTestId('report-rewrite')).toHaveCount(0);

  // The card is back, with the rewritten lesson's question, and due as it was.
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByTestId('today-reviews')).toContainText('One review is ready');
  // An answered report can still be deleted; the card stays.
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Reports', exact: true }).click();
  await page.getByTestId('report-row').filter({ hasText: 'Review card' }).getByTestId('report-delete').click();
  await expect(page.getByTestId('report-row')).toHaveCount(1);
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByTestId('today-reviews')).toContainText('One review is ready');
});
