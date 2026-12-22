import { expect, test, type Page } from '@playwright/test';

// "Need more information": a short check offered on Today to a learner who keeps passing up the
// "how sure" pick. Demo mode; the test makes its own profile and course and moves the app's clock.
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
interface SittingLike {
  id: string;
  ended: boolean;
  view: { current: { phase: string } | null };
  error?: string;
}
interface SkillLike {
  id: string;
  lessons: { id: string; status: string }[];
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
    else if (step.phase === 'confidence') action = { type: 'confidence', value: null };
    else if (step.phase === 'grading') action = { type: 'regrade' };
    else if (step.exercise?.type === 'worked_problem') action = { type: 'answer', response: { type: 'worked_problem', text: 'ten percent first, then build up', final: percent(step.exercise.prompt_md) } };
    else action = { type: 'answer', response: { type: step.exercise?.type ?? 'free_recall', text: FULL } };
    dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/act`, { action });
    if (dto.error) throw new Error(dto.error);
  }
  expect(dto.view?.completed).toBe(true);
}

/** A whole ordinary review sitting over the API, never saying how sure. */
async function reviewWithoutPicks(page: Page) {
  let sitting = await api<SittingLike>(page, 'POST', '/api/reviews/start', { mode: 'standard', minutes: 30 });
  for (let i = 0; i < 60 && sitting.view.current; i++) {
    const phase = sitting.view.current.phase;
    const action = phase === 'answer' ? { type: 'answer', text: FULL } : phase === 'confidence' ? { type: 'confidence', value: null } : phase === 'grading' ? { type: 'regrade' } : { type: 'continue' };
    sitting = await api<SittingLike>(page, 'POST', `/api/reviews/${sitting.id}/act`, { action });
    if (sitting.error) throw new Error(sitting.error);
  }
}

test('"Need more information": offered on Today, skippable, and made of due reviews where the pick cannot be skipped', async ({ page }) => {
  test.setTimeout(120_000);
  await openAs(page, 'Checker');

  // The questionnaire, so the app has something it is trying to settle.
  const form = await api<{ form: { formatItems: { id: string }[] } }>(page, 'GET', '/api/learning-profile');
  const intake = { goals: 'A trip.', drivers: ['trip'], goal_orientation: 'mixed', daily_minutes: 30, focus_minutes: 25, tone: 'encouraging', format_items: Object.fromEntries(form.form.formatItems.map((i) => [i.id, 3])), structure: 'balanced', big_picture_first: true, momentum_lines: true, accommodations: [] };
  await api(page, 'POST', '/api/learning-profile/intake', { intake });

  // A course, and enough lessons taken that four ideas have a review card.
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Fractions and mixed numbers');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await expect(page.getByTestId('start-lesson')).toBeVisible();
  const skillId = (await api<{ id: string }[]>(page, 'GET', '/api/skills'))[0]!.id;
  const skill = () => api<SkillLike>(page, 'GET', `/api/skills/${skillId}`);
  // Each lesson is written while the one before it is taken; three of them cover four ideas.
  for (const index of [0, 1, 2]) {
    await expect.poll(async () => (await skill()).lessons[index]!.status, { timeout: 30_000 }).toBe('ready');
    await finishLesson(page, (await skill()).lessons[index]!.id);
  }

  // Two rounds of reviews without ever saying how sure. Nothing is offered until then.
  await api(page, 'POST', '/api/test/clock', { advanceDays: 4 });
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await expect(page.getByTestId('today-reviews')).toContainText('reviews are ready');
  await expect(page.getByTestId('today-check')).toHaveCount(0);
  await reviewWithoutPicks(page);
  await api(page, 'POST', '/api/test/clock', { advanceDays: 40 });
  await reviewWithoutPicks(page);

  // When the reviews next come due, the check is on Today, said plainly, with a way out.
  await api(page, 'POST', '/api/test/clock', { advanceDays: 200 });
  await page.reload();
  const offer = page.getByTestId('today-check');
  await expect(offer).toContainText('Need more information');
  await expect(offer).toContainText('A quick 2-minute check so I can teach you better: 4 of today’s reviews from Fractions and mixed numbers');
  await expect(page.getByTestId('check-skip')).toBeVisible();

  // Started: a short sitting that says what it is.
  await page.getByTestId('check-start').click();
  await expect(page.getByRole('heading', { name: 'A quick check' })).toBeVisible();
  await expect(page.getByTestId('check-intro')).toContainText('Need more information: these are 4 of today’s reviews');
  await expect(page.getByTestId('review-position')).toHaveText('1 of 4');

  // Recall first, then how sure: four choices and no Skip, still before any sign of right or wrong.
  await page.getByLabel('Your answer').fill(FULL);
  await page.getByTestId('submit-review').click();
  const picks = page.getByTestId('review-confidence');
  await expect(picks).toBeVisible();
  await expect(picks.getByRole('button')).toHaveCount(4);
  await expect(picks.getByRole('button', { name: 'Skip' })).toHaveCount(0);
  await expect(page.getByTestId('review-result')).toHaveCount(0);
  await picks.getByRole('button').first().click();
  await expect(page.getByTestId('review-result')).toBeVisible({ timeout: 20_000 });

  // Leaving is always allowed; Today then shows the sitting to pick up, and no second offer.
  await page.getByTestId('pause-review').click();
  await expect(page.getByTestId('resume-reviews')).toBeVisible();
  await expect(page.getByTestId('today-check')).toHaveCount(0);
});
