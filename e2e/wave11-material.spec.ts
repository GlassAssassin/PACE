import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { DEMO_NOTES_MD } from '../packages/ai/src/demoMaterial';
import type { CallDetailDto, CallDto, LessonAction, LessonOutput, LessonPlayDto, MaterialListDto, SkillDetailDto } from '../packages/core/src/index';
import { botAction } from '../packages/core/src/testing';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// A course taught from the learner's own material (spec/09 §9.13; Phase 6, part 6c), in Demo mode.
// A skill is made with a file of notes attached (and one file the app cannot read, which is refused
// in words). The course is planned from the notes: its units say which rest on them and which were
// added. The first lesson points to the passage each explanation comes from, and shows a note where
// the notes and the engine disagree. What was sent shows the passage. Then the material is looked
// through, removed and added again as pasted text, all by keyboard, and a second profile is shown
// none of it.
// It makes its own profiles and does not move the app's clock.
// Set PACE_MATERIAL_SHOTS to a folder to save screenshots as it goes.
const SHOTS = process.env.PACE_MATERIAL_SHOTS;
const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;
const PROFILE = 'Material Wren';
const OTHER = 'Material Lark';
const NOTES = { name: 'Notes on percentages.md', mimeType: 'text/markdown', buffer: Buffer.from(DEMO_NOTES_MD, 'utf8') };
// A word-processor file is a zip: not something the app reads.
const ESSAY = { name: 'essay.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00]) };
const FIRST_PASSAGE = 'What a percentage is';

let skillId = '';
let materialId = '';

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

/** Calls the app's own API from inside the page, as the profile the window is using. Returns the status with the answer. */
async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T & { httpStatus: number }> {
  return page.evaluate(
    async ([m, p, b]) => {
      const session = await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json();
      const headers: Record<string, string> = { 'x-pace-token': session.token, 'x-pace-profile': localStorage.getItem('pace.profile') ?? '' };
      if (b !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(p as string, { method: m as string, headers, body: b === undefined ? undefined : JSON.stringify(b) });
      const json = await res.json().catch(() => ({}));
      return Array.isArray(json) ? Object.assign(json, { httpStatus: res.status }) : { ...json, httpStatus: res.status };
    },
    [method, path, body] as const,
  ) as Promise<T & { httpStatus: number }>;
}

/** What a machine can decide about one screen, at both widths and in both color schemes. Screenshots when asked for. */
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

/** Presses Tab until `target` has the keyboard, as a learner without a mouse would. Fails if it is never reached. */
async function tabTo(page: Page, target: Locator, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`Tab never reached ${what}`);
}

const skill = (page: Page): Promise<SkillDetailDto> => api<SkillDetailDto>(page, 'GET', `/api/skills/${skillId}`);
const materials = (page: Page): Promise<MaterialListDto & { httpStatus: number }> => api<MaterialListDto>(page, 'GET', `/api/skills/${skillId}/materials`);
/** Waits for the skill's background work to reach a state, asking the server as the page does. */
async function until(page: Page, what: string, done: (s: SkillDetailDto) => boolean): Promise<SkillDetailDto> {
  for (let i = 0; i < 120; i++) {
    const s = await skill(page);
    if (done(s)) return s;
    await page.waitForTimeout(500);
  }
  throw new Error(`The skill never reached: ${what}`);
}
async function exportTables(page: Page): Promise<Record<string, Record<string, unknown>[]>> {
  const profile = await page.evaluate(() => localStorage.getItem('pace.profile'));
  return (await api<{ json: { tables: Record<string, Record<string, unknown>[]> } }>(page, 'GET', `/api/profiles/${profile}/export`)).json.tables;
}

test.describe.serial('a course taught from your own material', () => {
  test('a skill is made with notes attached, the course follows them, and a lesson says where its points come from', async ({ page }) => {
    test.setTimeout(240_000);
    await openAs(page, PROFILE);
    await page.goto('/skills/new');
    const form = page.getByTestId('new-skill-form');
    await form.getByLabel('What do you want to learn?').fill('Percentages from my notes');

    // Before anything is added, the form says plainly that it is sent to the AI engine.
    await expect(form.getByTestId('material-sent-notice')).toContainText('What you add is sent to the AI engine');
    await expect(form.getByTestId('material-sent-notice')).toContainText('You can remove it whenever you like.');
    // A file of notes, by keyboard: the file box is reached with Tab like any control.
    await tabTo(page, form.getByTestId('material-file'), 'the file box');
    await form.getByTestId('material-file').setInputFiles(NOTES);
    await form.getByTestId('material-file').setInputFiles(ESSAY);
    await expect(form.getByTestId('material-pending')).toContainText('Notes on percentages.md');
    await expect(form.getByTestId('material-pending')).toContainText('essay.docx');
    // (The part of the form that is new here. The date box above it takes more than one Tab stop of its own, in every browser.)
    await checkScreen(page, form.getByTestId('material-picker'), 'the material part of the new-skill form, with material waiting', 'form');

    await form.getByTestId('create-skill').click();
    await expect(page.getByTestId('material-card')).toBeVisible({ timeout: 30_000 });
    skillId = /\/skills\/([^/?#]+)/.exec(page.url())![1]!;

    // The notes were taken, and the page says what was understood of them. The other file was refused, in words.
    const card = page.getByTestId('material-card');
    await expect(card.getByTestId('material-m1')).toContainText('Notes on percentages');
    await expect(card.getByTestId('material-m1')).toContainText('in 3 passages');
    await expect(card.getByTestId('material-m1')).toContainText(FIRST_PASSAGE);
    await expect(card.getByTestId('material-used-m1')).toHaveText('None of it has been used yet.');
    await expect(card.getByTestId('material-problems')).toContainText('essay.docx: PACE reads plain text (.txt), Markdown (.md) and PDF files. Save it as one of those, or copy its text and paste it.');
    await expect(card.getByTestId('material-sent-notice')).toBeVisible();
    const before = await materials(page);
    expect(before.materials.map((m) => [m.key, m.title, m.kind, m.passages, m.passagesUsed])).toEqual([['m1', 'Notes on percentages', 'markdown', 3, 0]]);
    materialId = before.materials[0]!.id;

    // The course is planned from them.
    await until(page, 'the scope to confirm', (s) => s.step === 'confirm_scope');
    await api(page, 'POST', `/api/skills/${skillId}/confirm`, {});
    await until(page, 'the outline to review', (s) => s.step === 'review_outline');
    await api(page, 'POST', `/api/skills/${skillId}/outline/approve`, {});
    const planned = await until(page, 'the first lesson', (s) => s.lessons[0]?.status === 'ready');
    await page.reload();

    // The outline says which units rest on the notes and which were added, and that the notes and the engine disagree on a point.
    const level = page.getByTestId('level-L1');
    await expect(level.getByText('From your material').first()).toBeVisible();
    await expect(page.getByTestId('level-L3').getByText('Added: not in your material')).toBeVisible();
    await expect(page.getByText('says a percentage is a part out of a thousand').first()).toBeVisible();
    // The lesson's row says it was written from them.
    const first = planned.lessons[0]!;
    await expect(page.getByTestId(`lesson-material-${first.key}`)).toContainText('Written from your material: it points to');
    await expect(page.getByTestId(`lesson-material-${first.key}`)).toContainText('1 note where your material and the AI engine disagree');
    // And the material card says how much of it has been used.
    await expect(page.getByTestId('material-used-m1')).toContainText('3 of its 3 passages have been given to the course plan or a lesson so far.');
    await expect(page.getByTestId('material-planned-note')).toContainText('This course is already planned.');

    // What was read can be looked through, opened by keyboard.
    await tabTo(page, page.getByTestId('material-read-m1'), 'the button that shows what was read');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('material-text-m1')).toContainText('To find a percentage of a number, turn the percentage into a decimal and multiply.');
    await checkScreen(page, page.getByTestId('material-card'), 'the material card with its text open', 'card');
    await checkScreen(page, level, 'a level whose units say what they rest on', 'outline');

    // The lesson, up to its first explanation.
    const body = JSON.parse(String((await exportTables(page)).content_versions!.find((r) => r.owner_id === first.id && r.status === 'published')!.body_json)) as LessonOutput;
    let dto = await api<LessonPlayDto>(page, 'POST', `/api/lessons/${first.id}/start`, {});
    for (let i = 0; i < 60 && dto.view!.steps.at(-1)!.type !== 'explain'; i++) {
      const next = await api<LessonPlayDto & { error?: string }>(page, 'POST', `/api/lessons/${first.id}/act`, { action: botAction(dto.view!.steps.at(-1)!, body) as LessonAction });
      if (next.error) throw new Error(next.error);
      dto = next;
    }
    await page.goto(`/lessons/${first.id}`);
    const explain = page.getByTestId('explain').last();
    await expect(explain.getByTestId('explain-source')).toContainText(`From your material: Notes on percentages, ${FIRST_PASSAGE}.`);
    await expect(explain.getByTestId('source-note')).toContainText('Your material says a percentage is a part out of a thousand.');
    await expect(explain.getByText('Your material and the AI engine disagree here')).toBeVisible();
    // A pointer is words, never a link.
    expect(await explain.getByTestId('explain-source').locator('a').count()).toBe(0);
    await checkScreen(page, explain, 'an explanation that says where it comes from', 'lesson');

    // What was sent shows the passage, like any other input.
    const calls = await api<CallDto[]>(page, 'GET', '/api/calls?limit=200');
    const build = [...calls].find((c) => c.taskId === 'lesson.build')!;
    const sent = await api<CallDetailDto>(page, 'GET', `/api/calls/${build.id}`);
    expect(JSON.stringify(sent.request)).toContain('To find a percentage of a number, turn the percentage into a decimal and multiply.');
    // An export carries the material's text.
    const tables = await exportTables(page);
    expect(tables.skill_materials!.map((r) => r.title)).toEqual(['Notes on percentages']);
    expect(tables.material_passages!.map((r) => r.key).sort()).toEqual(['m1p1', 'm1p2', 'm1p3']);
  });

  test('material is removed and added again as pasted text, by keyboard, and a refusal is said in words', async ({ page }) => {
    test.setTimeout(120_000);
    await openAs(page, PROFILE);
    await page.goto(`/skills/${skillId}`);
    const card = page.getByTestId('material-card');
    await expect(card.getByTestId('material-m1')).toBeVisible();

    // Removed, with one question first.
    await tabTo(page, card.getByTestId('material-remove-m1'), 'Remove');
    await page.keyboard.press('Enter');
    await expect(card.getByText('Remove it? Lessons already written keep what they took from it.')).toBeVisible();
    await tabTo(page, card.getByTestId('material-confirm-remove-m1'), 'Yes, remove it');
    await page.keyboard.press('Enter');
    await expect(card.getByTestId('material-m1')).toHaveCount(0);
    await expect(card).toContainText('Without any, the course is written from what the AI engine knows.');
    expect((await materials(page)).materials).toEqual([]);
    expect((await api(page, 'GET', `/api/skills/${skillId}/materials/${materialId}`)).httpStatus).toBe(404);
    // The lesson written from it keeps its pointer.
    const first = (await skill(page)).lessons[0]!;
    await page.goto(`/lessons/${first.id}`);
    await expect(page.getByTestId('explain').last().getByTestId('explain-source')).toContainText(`From your material: Notes on percentages, ${FIRST_PASSAGE}.`);

    // Too little to teach from is refused in words, and nothing is added.
    await page.goto(`/skills/${skillId}`);
    await card.getByTestId('material-text').fill('Too short.');
    await tabTo(page, card.getByTestId('material-add-text'), 'Add this text');
    await page.keyboard.press('Enter');
    await expect(card.getByText('That is too short to teach from.')).toBeVisible();
    await expect(card.getByTestId('material-refusal')).toContainText('Add at least a few sentences');
    expect((await materials(page)).materials).toEqual([]);

    // Pasted text is taken, under the name given.
    await card.getByTestId('material-title').fill('Ratios, from my course');
    await card.getByTestId('material-text').fill('A ratio compares two amounts by division. The ratio of 6 to 3 is the same as 2 to 1, because both sides can be divided by 3.');
    await tabTo(page, card.getByTestId('material-add-text'), 'Add this text');
    await page.keyboard.press('Enter');
    await expect(card.getByTestId('material-m3')).toContainText('Ratios, from my course');
    await expect(card.getByTestId('material-m3')).toContainText('Pasted text');
    await expect(card.getByText('That is too short to teach from.')).toHaveCount(0);
    await checkScreen(page, card, 'the material card after adding pasted text', 'card-pasted');
  });

  test('another profile is shown none of it', async ({ page }) => {
    await openAs(page, OTHER);
    expect((await materials(page)).httpStatus).toBe(404);
    expect((await api(page, 'POST', `/api/skills/${skillId}/materials`, { title: 'Mine now', text: 'Something long enough to be taken as material, if it were allowed.' })).httpStatus).toBe(404);
    expect((await api(page, 'GET', `/api/skills/${skillId}`)).httpStatus).toBe(404);
    const tables = await exportTables(page);
    expect(tables.skill_materials).toEqual([]);
    expect(tables.material_passages).toEqual([]);
  });
});
