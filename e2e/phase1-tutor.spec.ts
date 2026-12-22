import { expect, test, type Page } from '@playwright/test';

// Runs against the shared server in Demo mode. It makes its own profile and course.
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

test('the tutor: answers beside a lesson, holds back before an attempt, and tells on request in practice', async ({ page }) => {
  await openAs(page, 'Tutee');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Area and perimeter');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  // The tutor is part of a lesson under way, not of its cover page.
  await expect(page.getByTestId('tutor-open')).toHaveCount(0);
  await page.getByTestId('start-lesson').click();

  // A typed question gets a streamed reply, and the conversation is kept.
  await page.getByTestId('tutor-open').click();
  const panel = page.getByTestId('tutor-panel');
  await expect(panel).toContainText('Ask about anything on this step');
  await panel.getByLabel('Message the tutor').fill('What is this lesson about?');
  await panel.getByTestId('tutor-send').click();
  await expect(panel.getByTestId('tutor-messages')).toContainText('Demo tutor: tell me what you have tried so far');
  await expect(panel.getByTestId('tutor-messages')).toContainText('What is this lesson about?');

  // On the prediction, before any guess: the tutor is told nothing to give away, and says so.
  await page.getByTestId('continue').click();
  await expect(page.getByTestId('predict')).toBeVisible();
  await expect(panel.getByTestId('tutor-protected')).toBeVisible();
  await panel.getByTestId('tutor-just_tell_me').click();
  await expect(panel.getByTestId('tutor-messages')).toContainText('this one is yours to try first');
  await expect(page.getByTestId('explain')).toHaveCount(0);

  // After a guess the same step is open for help, and a sum is checked by the app, not guessed.
  await page.getByLabel('Your guess').fill('a first guess');
  await page.getByTestId('commit-guess').click();
  await expect(panel.getByTestId('tutor-protected')).toHaveCount(0);
  await panel.getByLabel('Message the tutor').fill('what is 12 x 7?');
  // Send waits for the reply before it to be finished; what was typed is kept meanwhile.
  await expect(panel.getByTestId('tutor-send')).toBeEnabled();
  await panel.getByLabel('Message the tutor').press('Enter');
  await expect(panel.getByTestId('tutor-messages')).toContainText('Checked: 12*7 = 84');
  await expect(panel.getByTestId('tutor-messages')).not.toContainText('<tool');

  // The conversation survives closing the panel and reloading the page.
  await panel.getByTestId('tutor-close').click();
  await page.reload();
  await page.getByTestId('tutor-open').click();
  await expect(page.getByTestId('tutor-messages')).toContainText('What is this lesson about?');
  await page.getByTestId('tutor-clear').click();
  await expect(page.getByTestId('tutor-messages')).not.toContainText('What is this lesson about?');

  // On a practice question, "Just tell me" is honored: the tutor says it, and the lesson marks it as told.
  await page.getByTestId('tutor-close').click();
  await page.getByRole('button', { name: 'Show me how it works' }).click();
  for (let i = 0; i < 8 && (await page.getByTestId('exercise').count()) === 0; i++) {
    const own = page.getByLabel('Your explanation');
    if (await own.isVisible().catch(() => false)) {
      await own.fill('because it follows from the idea before');
      await page.getByRole('button', { name: 'That’s my explanation' }).click();
    }
    await page.getByTestId('continue').click();
  }
  await expect(page.getByTestId('exercise').last()).toBeVisible();
  await expect(page.getByTestId('exercise').last()).not.toContainText('The answer');
  await page.getByTestId('tutor-open').click();
  await page.getByTestId('tutor-just_tell_me').click();
  await expect(page.getByTestId('tutor-messages')).toContainText('Demo tutor: here it is.');
  await expect(page.getByTestId('tutor-messages')).toContainText('Marked as told');
  await expect(page.getByTestId('exercise').last()).toContainText('The answer');
});

test('the prompt editor: an edit is kept locally, shown as in use, and can be reset', async ({ page }) => {
  await openAs(page, 'Tutee');
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Prompts' }).click();
  const list = page.getByTestId('prompt-list');
  await expect(list).toContainText('answer.grade');
  await list.getByRole('button', { name: /Answer Grader/ }).click();
  const editor = page.getByTestId('prompt-editor');
  await expect(editor).toContainText('12_answer_grader.md');
  await expect(editor).toContainText('Shipped version');
  const box = editor.getByLabel('Prompt text');
  const original = await box.inputValue();

  // Dropping the marker the app fills in is refused, with the reason.
  await box.fill(original.replace('{{input_json}}', ''));
  await editor.getByTestId('save-prompt').click();
  await expect(page.getByText('Keep {{input_json}} in the prompt')).toBeVisible();

  await box.fill(`${original}\nBe a little stricter about units.\n`);
  await editor.getByTestId('save-prompt').click();
  await expect(editor).toContainText('Your edit is in use');
  await expect(list.getByRole('button', { name: /Answer Grader/ })).toContainText('Edited');

  await editor.getByTestId('reset-prompt').click();
  await expect(editor).toContainText('Shipped version');
  await expect(box).toHaveValue(original);
});
