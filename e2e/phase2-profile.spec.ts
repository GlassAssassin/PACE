import { expect, test, type Page } from '@playwright/test';
import { nextSpanTrial, type SpanAttempt } from '../packages/core/src/profile/spans';

// Part 1 of the one-time assessment and the "How you learn" page, in Demo mode.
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

test('how you learn: the questionnaire makes a profile at once, with statuses in words and no scores', async ({ page }) => {
  await openAs(page, 'Profiler');
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect(page.getByTestId('intake-welcome')).toContainText('There are no wrong answers about you');
  await page.getByTestId('intake-start').click();

  // Five short screens.
  await page.getByTestId('intake-goals').fill('Read menus and chat a little on a trip next spring.');
  await page.getByTestId('intake-driver-trip').check();
  await page.getByTestId('intake-next').click();
  await page.getByTestId('intake-daily-20').click();
  await page.getByTestId('intake-focus-15').click();
  await page.getByTestId('intake-next').click();
  await page.getByTestId('intake-tone-neutral').click();
  await page.getByTestId('intake-structure-guided').click();
  await page.getByTestId('intake-next').click();
  // The statements must all be answered before moving on.
  await expect(page.getByTestId('intake-next')).toBeDisabled();
  for (let i = 1; i <= 10; i++) await page.getByTestId(`intake-f${i}-${i % 2 ? 5 : 2}`).click();
  await page.getByTestId('intake-next').click();
  await page.getByTestId('intake-accommodation-extended_time').check();
  // Nothing is saved without the learner saying they know what it is for.
  await expect(page.getByTestId('intake-save')).toBeDisabled();
  await page.getByTestId('intake-consent').check();
  await page.getByTestId('intake-save').click();

  // The profile is there at once; the summary follows.
  const traits = page.getByTestId('profile-traits');
  await expect(traits.getByRole('listitem')).toHaveCount(11);
  await expect(page.getByTestId('trait-motivation')).toContainText('Settled');
  await expect(page.getByTestId('trait-retention')).toContainText('Waiting for your first reviews');
  await expect(page.getByTestId('trait-working_memory')).toContainText('Still learning about you');
  await expect(traits).not.toContainText('%');
  await expect(page.getByTestId('profile-summary')).toContainText('how the app will teach you', { timeout: 20_000 });
  await expect(page.getByTestId('profile-playbook')).toContainText('Offer extended time on any timed item.');

  // The answers can be changed, and are remembered.
  await page.getByTestId('intake-edit').click();
  await expect(page.getByTestId('intake-goals')).toHaveValue('Read menus and chat a little on a trip next spring.');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('profile-summary')).toBeVisible();
});

test('the two memory activities run from a plan, are scored by the app, and never show a score', async ({ page }) => {
  // The activities are timed for people; the test runs them fast.
  await page.addInitScript(() => {
    (window as unknown as { __paceSpeed: number }).__paceSpeed = 60;
  });
  await openAs(page, 'Profiler');
  await page.getByRole('link', { name: 'How you learn', exact: true }).click();
  await expect(page.getByTestId('profile-activities')).toContainText('Words and patterns');

  // ---- Words and patterns ----
  const started = page.waitForResponse((r) => r.url().includes('/activities/memory/start'));
  await page.getByTestId('activity-memory').click();
  const memory = (await (await started).json()).plan as { words: string[]; digitsForward: Record<number, number[][]>; digitsBackward: Record<number, number[][]>; spatial: Record<number, number[][]> };
  await page.getByTestId('activity-begin').click();
  // The list three times: a few words, then more, then all of them.
  for (const count of [5, 9, 12]) {
    await page.getByTestId('activity-recall').fill(memory.words.slice(0, count).join(' '));
    await page.getByTestId('activity-recall-done').click();
  }
  // Digits: right at the first length, wrong at the next, so each round ends after four tries.
  for (const [sequences, mode] of [[memory.digitsForward, 'forward'], [memory.digitsBackward, 'backward']] as const) {
    const attempts: SpanAttempt[] = [];
    const first = nextSpanTrial(sequences, [], mode)!.length;
    for (let trial = nextSpanTrial(sequences, attempts, mode); trial; trial = nextSpanTrial(sequences, attempts, mode)) {
      const right = mode === 'backward' ? [...trial.sequence].reverse() : trial.sequence;
      const response = trial.length === first ? right : [0];
      await page.getByTestId('span-show').click();
      await page.getByTestId('span-answer').fill(response.join(''));
      await page.getByTestId('span-submit').click();
      attempts.push({ length: trial.length, index: trial.index, response, ms: 0, timedOut: false });
    }
    expect(attempts).toHaveLength(4);
  }
  // The squares: the first pattern tapped right, then given up on.
  const squares: SpanAttempt[] = [];
  const firstSquares = nextSpanTrial(memory.spatial, [], 'forward')!.length;
  for (let trial = nextSpanTrial(memory.spatial, squares, 'forward'); trial; trial = nextSpanTrial(memory.spatial, squares, 'forward')) {
    await page.getByTestId('tap-show').click();
    // Case matters here: the panel's introduction says "tap them in the same order" too, and is on the page throughout.
    await expect(page.getByText(/Tap them in the same order/)).toBeVisible();
    if (trial.length === firstSquares) for (const cell of trial.sequence) await page.getByTestId(`tap-${cell}`).click();
    else await page.getByTestId('tap-lost').click();
    squares.push({ length: trial.length, index: trial.index, response: trial.length === firstSquares ? trial.sequence : [], ms: 0, timedOut: false });
  }
  // Back on the page: the trait has moved on from the default, in words, with no score anywhere.
  await expect(page.getByTestId('trait-working_memory')).toContainText('new ideas at a time');
  await expect(page.getByTestId('trait-working_memory')).not.toContainText('until the short memory activities');
  await expect(page.getByTestId('profile-traits')).not.toContainText('%');
  await expect(page.getByTestId('profile-activities')).toContainText('Done');

  // ---- Symbols and words ----
  const startedPairs = page.waitForResponse((r) => r.url().includes('/activities/pairs/start'));
  await page.getByTestId('activity-pairs').click();
  const pairs = (await (await startedPairs).json()).plan as { pairs: { word: string }[]; testOrders: number[][]; delayedPairOrder: number[] };
  await page.getByTestId('activity-begin').click();
  for (const order of pairs.testOrders) {
    for (const pair of order) {
      // Half are answered right and half left empty, all "Certain".
      await page.getByTestId('pair-answer').fill(pair % 2 === 0 ? pairs.pairs[pair]!.word : '');
      await page.getByTestId('pair-confidence-90').click();
    }
  }
  await page.getByTestId('activity-recall').fill(memory.words.slice(0, 4).join(' '));
  await page.getByTestId('activity-recall-done').click();
  await page.getByTestId('reflect-easy').fill('the words');
  await page.getByTestId('reflect-done').click();
  for (const pair of pairs.delayedPairOrder) {
    await page.getByTestId('pair-again').fill(pair % 2 === 0 ? pairs.pairs[pair]!.word : '');
    await page.getByTestId('pair-again-next').click();
  }
  // Sixteen answers with a "how sure" pick settle it, and both activities are done.
  await expect(page.getByTestId('trait-calibration')).toContainText('Settled');
  await expect(page.getByTestId('trait-calibration')).toContainText('surer than your results');
  await expect(page.getByTestId('profile-activities')).toHaveCount(0);
  await expect(page.getByTestId('activity-again-memory')).toBeVisible();
});
