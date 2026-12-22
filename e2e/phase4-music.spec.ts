import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { LessonAction, LessonPlayDto, StepView } from '../packages/core/src/index';
import { EAR_INTERVALS, evaluateCall, formatValue } from '../packages/core/src/music/theory';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';

// Music in a Demo lesson (spec/10 §10.1): notation that can be played, a theory question, ear
// training, and a skipped listening question. Nothing here depends on hearing anything: the tests
// read what was handed to the audio clock. Everything is Demo mode: no test calls Claude Code.

interface Play {
  tempo: number;
  audible: boolean;
  notes: { time: number; duration: number; midi: number }[];
}
const plays = (page: Page): Promise<Play[]> => page.evaluate(() => (window as unknown as { __paceAudio?: { plays: Play[] } }).__paceAudio?.plays ?? []);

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

/** Opens the app as a named profile, creating it on first use. On a fresh data folder it turns Demo mode on first. */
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

const current = (page: Page): Locator => page.locator('[aria-current="step"]');
/** The shared static checks, less the two that look for a widget's own state line and text alternative: music has its own, checked below. */
const musicProblems = async (root: Locator): Promise<string[]> => (await staticProblems(root)).filter((p) => p !== 'no text description of the state' && p !== 'no text alternative');
const receipts = async (page: Page): Promise<Record<string, unknown>[]> => {
  const profileId = await page.evaluate(() => localStorage.getItem('pace.profile'));
  const doc = await api<{ tables?: Record<string, Record<string, unknown>[]>; json?: { tables: Record<string, Record<string, unknown>[]> } }>(page, 'GET', `/api/profiles/${profileId}/export`);
  return (doc.tables ?? doc.json?.tables ?? {}).receipts ?? [];
};

/** A Demo skill whose name asks for the music course, opened on its first lesson. */
async function startMusicLesson(page: Page, profile: string) {
  await openAs(page, profile);
  // The suite makes more AI calls in a day than the default allowance (Demo mode counts them too).
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Music theory basics');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  const courseUrl = page.url();
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await page.getByTestId('start-lesson').click();
  return courseUrl;
}

/** From the start of the lesson to the explanation with its notation. */
async function toExplanation(page: Page) {
  await expect(current(page)).toContainText('How do musicians say exactly how far?');
  await page.getByTestId('continue').click();
  await page.getByTestId('no-idea').click();
  await page.getByRole('button', { name: 'Show me how it works' }).click();
  await expect(current(page).getByTestId('notation')).toBeVisible();
}

/** From the explanation to the first practice question. */
async function toPractice(page: Page) {
  await page.getByTestId('continue').click();
  await current(page).getByLabel('Your explanation').fill('Both span three letters, but one is a semitone smaller.');
  await current(page).getByRole('button', { name: 'That’s my explanation' }).click();
  await page.getByTestId('continue').click();
  await page.getByTestId('continue').click();
  await expect(current(page)).toContainText('Name the interval between the two notes on the staff.');
}

test('a music lesson: play an example, answer a theory question and a listening question, skip one, and the receipts are written', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  // Nothing may be fetched from outside the app: every request goes to this server.
  const outside: string[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) && !['data:', 'blob:', 'about:'].includes(url.protocol)) outside.push(r.url());
  });
  // Everything the server sends about the lesson, to check no key arrives before its answer.
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/lessons/')) sent.push(await r.text().catch(() => ''));
  });
  const everSent = (text: string) => sent.some((body) => body.includes(text));

  const courseUrl = await startMusicLesson(page, 'Musician');
  await toExplanation(page);

  // ---- Notation, with a text alternative, and nothing playing until asked. ----
  const shown = current(page).getByTestId('notation');
  await expect(shown.getByTestId('staff')).toHaveAttribute('role', 'img');
  await expect(shown.getByTestId('staff')).toHaveAttribute('aria-label', 'Music notation. Treble clef, key of C major. C 4, half note; E 4, half note.');
  await expect(shown.getByTestId('staff').locator('svg')).toBeVisible();
  await expect(shown.getByTestId('staff').locator('svg')).toHaveAttribute('aria-hidden', 'true');
  await shown.getByText('In words').click();
  await expect(shown.getByTestId('notation-words')).toHaveText('Treble clef, key of C major. C 4, half note; E 4, half note.');
  expect(await plays(page), 'nothing is scheduled before the learner asks').toEqual([]);

  // ---- Play the example: C then E, half notes at 80 to the minute, on the audio clock. ----
  await shown.getByTestId('play-sound').click();
  await expect.poll(async () => (await plays(page)).length).toBe(1);
  const [example] = await plays(page);
  expect(example!.tempo).toBe(80);
  expect(example!.notes).toEqual([
    { time: 0, duration: 1.5, midi: 60 },
    { time: 1.5, duration: 1.5, midi: 64 },
  ]);
  await expect(shown.getByTestId('play-state')).toHaveText(/Playing…|Played 1 time\.|Sound could not start on this device\./);
  // It ends by itself, and says so in words.
  await expect(shown.getByTestId('play-sound')).toHaveText(/Play it again/, { timeout: 15_000 });

  await toPractice(page);

  // ---- A question about notation: read the staff, type the name. ----
  const read = current(page);
  await expect(read.getByTestId('staff')).toHaveAttribute('aria-label', 'Music notation. Treble clef, key of C major. D 4, half note; A 4, half note.');
  await expect(read.getByText('Type the interval, such as major third or M3.')).toBeVisible();
  // Text that is not an interval is asked for again, not marked.
  await read.getByTestId('music-text').fill('quite far');
  await page.getByTestId('check-answer').click();
  await expect(page.getByRole('alert')).toContainText('That couldn\'t be read as an answer here. Type the interval, such as major third or M3.');
  await expect(read.getByTestId('attempt-result')).toHaveCount(0);
  expect(everSent('perfect fifth'), 'the key is not sent before a right answer').toBe(false);
  await read.getByTestId('music-text').fill('P5');
  await read.getByTestId('music-text').press('Enter');
  await expect(read.getByTestId('attempt-result')).toContainText('Right');
  await expect(read).toContainText('perfect fifth');
  await page.getByTestId('continue').click();

  // ---- Ear training: hear it, then pick. What is played is graded, and it is not on the page. ----
  const ear = current(page);
  await expect(ear).toContainText('Which interval do you hear?');
  await expect(ear.getByTestId('listen')).toContainText('This question is about hearing.');
  await expect(ear.getByTestId('listen')).toContainText('a skip is not counted as a miss');
  await expect(ear.getByTestId('staff')).toHaveCount(0);
  expect(everSent('C 4, half note; E 4, half note.') && everSent('"key"'), 'the lesson never sends a key').toBe(false);
  const before = (await plays(page)).length;
  await ear.getByTestId('play-sound').click();
  await expect.poll(async () => (await plays(page)).length).toBe(before + 1);
  const heard = (await plays(page)).at(-1)!;
  expect(heard.notes.map((n) => n.midi)).toEqual([60, 64]);
  // Replay is allowed, as often as the learner likes.
  await expect(ear.getByTestId('play-sound')).toHaveText(/Play the sound again/, { timeout: 15_000 });
  await ear.getByTestId('play-sound').click();
  await expect.poll(async () => (await plays(page)).length).toBe(before + 2);
  await expect(ear.getByTestId('play-state')).toHaveText(/Playing…|Played 2 times\.|Sound could not start/);
  // Four semitones were played, so "major third" is right.
  await expect(ear.getByRole('radio')).toHaveCount(3);
  await ear.getByRole('radio', { name: 'major third' }).check();
  await page.getByTestId('check-answer').click();
  await expect(ear.getByTestId('attempt-result')).toContainText('Right');
  // Now everything that was heard is there to read: the notes, drawn and in words.
  await expect(ear.getByTestId('notation')).toContainText('The notes in this question');
  await expect(ear.getByTestId('staff')).toHaveAttribute('aria-label', /C 4, half note; E 4, half note\./);
  await page.getByTestId('continue').click();

  // ---- A theory question from memory: typed, graded by code, and it writes a receipt. ----
  const theory = current(page);
  await expect(theory).toContainText('Which note is a major third above D?');
  await theory.getByTestId('music-text').fill('Gb');
  await page.getByTestId('submit-verify').click();
  // How sure comes before any sign of right or wrong.
  await expect(page.getByTestId('verify-result')).toHaveCount(0);
  await page.getByTestId('confidence-row').getByRole('button', { name: 'Pretty sure' }).click();
  // The right sound under the wrong name: a written answer is held to its spelling.
  await expect(theory.getByTestId('verify-result')).toContainText('Not yet');
  await expect(theory.getByTestId('verify-result')).toContainText('That is the right sound under a different name.');
  await expect(theory.getByTestId('verify-result')).toContainText('F#');
  await page.getByTestId('continue').click();

  // ---- A listening check, skipped: not measured, and never a miss. ----
  const skip = current(page);
  await expect(skip).toContainText('Which interval is it this time?');
  await expect(skip.getByTestId('skip-listening')).toBeVisible();
  const playsBeforeSkip = (await plays(page)).length;
  await skip.getByTestId('skip-listening').click();
  await expect(skip.getByTestId('verify-result')).toContainText('Skipped');
  await expect(skip.getByTestId('verify-result')).toContainText('You skipped this listening question, so it was not measured. It does not count against you.');
  await expect(skip.getByTestId('verify-result')).not.toContainText('Not yet');
  // No "how sure" was asked, nothing was played, and what would have been heard is shown.
  await expect(page.getByTestId('confidence-row')).toHaveCount(0);
  expect((await plays(page)).length).toBe(playsBeforeSkip);
  await expect(skip.getByTestId('staff')).toHaveAttribute('aria-label', /D 4, half note; A 4, half note\./);
  await expect(skip).toContainText('perfect fifth');
  await page.getByTestId('continue').click();

  // ---- The receipts: one for the theory answer, one "not measured" for the skip, both by code. ----
  const rows = await receipts(page);
  expect(rows.map((r) => [r.kind, r.grade, r.rating, r.grader_identity, r.confidence])).toEqual([
    ['encode', 'lapsed', 'again', 'code', 70],
    ['encode', 'ungradable', null, 'code', null],
  ]);
  expect(rows[0]!.production).toBe('Gb');
  expect(rows[1]!.ungradable_reason).toBe('You skipped this listening question, so it was not measured. It does not count against you.');
  // Practice answers leave no receipt: only the two checks did. A reload keeps both results.
  await page.goto(courseUrl);
  await page.getByTestId('open-les1').click();
  await expect(page.getByTestId('verify-result').first()).toContainText('Not yet');
  await expect(page.getByTestId('verify-result').nth(1)).toContainText('Skipped');

  // Nothing went wrong on the page, and nothing was fetched from anywhere else.
  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
});

test('music on a phone, in the dark, with the keyboard alone', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await startMusicLesson(page, 'Pianist');
  await toExplanation(page);
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  // The notation step: named controls, nothing that fails the static checks, reachable by Tab.
  const shown = current(page).getByTestId('notation');
  await expect(shown.getByTestId('staff').locator('svg')).toBeVisible();
  await expectNamedControls(shown, 'notation');
  expect(await musicProblems(shown)).toEqual([]);
  // Its own text alternative and its own state in words.
  await expect(shown.getByTestId('staff')).toHaveAttribute('aria-label', /^Music notation\. Treble clef, key of C major\./);
  await expect(shown.getByTestId('play-state')).toHaveAttribute('role', 'status');
  await expect(shown.getByTestId('play-state')).toHaveAttribute('aria-live', 'polite');
  await expectKeyboardReach(page, shown, 'notation');
  expect(await sideways()).toBeLessThanOrEqual(1);
  // Play with the keyboard.
  await shown.getByTestId('play-sound').focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await plays(page)).length).toBe(1);

  await toPractice(page);
  // A typed answer, sent with Enter.
  const read = current(page);
  await read.getByTestId('music-text').focus();
  await page.keyboard.type('perfect fifth');
  await page.keyboard.press('Enter');
  await expect(read.getByTestId('attempt-result')).toContainText('Right');
  await page.getByTestId('continue').focus();
  await page.keyboard.press('Enter');

  // The listening question: play, pick with the arrow keys, check, all without a pointer.
  const ear = current(page);
  const form = ear.getByTestId('music-answer');
  await expect(form).toBeVisible();
  await expectNamedControls(form, 'the listening question');
  expect(await musicProblems(form)).toEqual([]);
  // Tab walks the form in order. The choices are one stop, as a group of radio buttons is: the
  // arrow keys move inside it. "Check my answer" is off until something is chosen.
  await ear.getByTestId('play-sound').focus();
  const stops: string[] = [];
  for (let i = 0; i < 5; i++) {
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const s = getComputedStyle(el);
      const ringed = el.closest('label') ? getComputedStyle(el.closest('label')!).boxShadow !== 'none' : false;
      return { name: el.getAttribute('data-testid') ?? el.getAttribute('type') ?? el.tagName, marked: (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none' || ringed, inside: !!el.closest('[data-testid="music-answer"]') };
    });
    expect(at.inside, `Tab left the listening question at stop ${i + 1} (${at.name})`).toBe(true);
    expect(at.marked, `no visible focus on ${at.name}`).toBe(true);
    stops.push(at.name);
    await page.keyboard.press('Tab');
  }
  expect(stops).toEqual(['play-sound', 'radio', 'hint', 'tell', 'skip-listening']);
  await ear.getByTestId('play-sound').focus();
  await page.keyboard.press('Space');
  await expect.poll(async () => (await plays(page)).length).toBe(2);
  await ear.getByRole('radio', { name: 'minor third' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(ear.getByRole('radio', { name: 'major third' })).toBeChecked();
  await page.getByTestId('check-answer').focus();
  await page.keyboard.press('Enter');
  await expect(ear.getByTestId('attempt-result')).toContainText('Right');
  expect(await sideways()).toBeLessThanOrEqual(1);
});

// ---- Screenshots (docs/screenshots/music). Run with PACE_SHOTS=1. ----

test('screenshots of notation, a theory question and a listening question', async ({ page }) => {
  test.skip(!process.env.PACE_SHOTS, 'Set PACE_SHOTS=1 to write the screenshots.');
  test.setTimeout(240_000);
  const dir = 'docs/screenshots/music';
  mkdirSync(dir, { recursive: true });
  const views = [
    { width: 1360, height: 900, scheme: 'light', profile: 'Shots wide' },
    { width: 390, height: 844, scheme: 'dark', profile: 'Shots phone' },
  ] as const;
  for (const view of views) {
    await page.setViewportSize({ width: view.width, height: view.height });
    await page.emulateMedia({ colorScheme: view.scheme });
    // Each size gets a profile and a course of its own, so start from the profile picker.
    await page.goto('/');
    await page.evaluate(() => localStorage.removeItem('pace.profile'));
    await startMusicLesson(page, view.profile);
    const shot = async (name: string, target: Locator) => {
      await target.scrollIntoViewIfNeeded();
      await page.locator('body').click({ position: { x: 2, y: 2 } });
      await target.screenshot({ path: `${dir}/${name}-${view.width}-${view.scheme}.png` });
    };
    await toExplanation(page);
    await expect(current(page).getByTestId('staff').locator('svg')).toBeVisible();
    await current(page).getByText('In words').click();
    await shot('notation', current(page));
    await toPractice(page);
    await expect(current(page).getByTestId('staff').locator('svg')).toBeVisible();
    await current(page).getByTestId('music-text').fill('perfect fifth');
    await shot('notation-question', current(page));
    await page.getByTestId('check-answer').click();
    await page.getByTestId('continue').click();
    // The listening question, before answering and after.
    await current(page).getByRole('radio', { name: 'major third' }).check();
    await shot('ear-training', current(page));
    await page.getByTestId('check-answer').click();
    await expect(current(page).getByTestId('staff').locator('svg')).toBeVisible();
    await shot('ear-training-answered', current(page));
    await page.getByTestId('continue').click();
    // The theory question from memory, then its result.
    await current(page).getByTestId('music-text').fill('F#');
    await shot('theory-question', current(page));
    await page.getByTestId('submit-verify').click();
    await page.getByTestId('confidence-row').getByRole('button', { name: 'Certain' }).click();
    await expect(current(page).getByTestId('verify-result')).toContainText('Got it');
    await shot('theory-result', current(page));
    await page.getByTestId('continue').click();
    await current(page).getByTestId('skip-listening').click();
    await expect(current(page).getByTestId('staff').locator('svg')).toBeVisible();
    await shot('ear-training-skipped', current(page));
  }
});

// ---- Reviews. The lessons are taken through the API by the scripted learner the route tests use,
// so the time in the browser goes on the review page itself. ----

/** The interval between two named notes, counted the way the lesson teaches: "Name the interval from C up to G." */
const byCounting = (stem: string): string => {
  const named = /from ([A-G][#b]?) up to ([A-G][#b]?)/.exec(stem);
  return named ? formatValue(evaluateCall(`interval_between('${named[1]}', '${named[2]}')`)) : '';
};
/** The interval between two notes that were played, from how far apart they are. */
const byEar = (sound: { events: { midi: number[] }[] }): string => EAR_INTERVALS[(sound.events[1]?.midi[0] ?? 0) - (sound.events[0]?.midi[0] ?? 0)] ?? 'octave';
/** What a learner who knows the Demo music course writes for each of its typed checks. */
const KNOWN: Record<string, string> = {
  'Which note is a major third above D?': 'F#',
  'How many sharps or flats are in the key signature of A major?': '3 sharps',
  'Name the interval from E up to B.': 'perfect fifth',
};

/** A scripted learner for the Demo music lessons. It works from what is on the page: it counts, listens, or remembers. */
function musicLearner(step: StepView): LessonAction {
  switch (step.type) {
    case 'read':
    case 'explain':
      return { type: 'continue' };
    case 'predict':
      return step.attempts.length === 0 ? { type: 'commit', noIdea: true } : { type: 'continue' };
    case 'self_explain':
    case 'analogy':
      return step.text === null ? { type: 'commit', text: 'Because the letters match but the size in semitones differs.' } : { type: 'continue' };
    case 'widget':
      return { type: 'continue' };
    case 'ladder':
      if (step.canContinue) return { type: 'continue' };
      if (!step.problem) return { type: 'ladder_step', text: 'my guess at the next step' };
      return { type: 'ladder_answer', text: step.problem.music?.sound ? byEar(step.problem.music.sound) : byCounting(step.problem.stem) };
    case 'exercise':
      // Practice leaves no receipt, so it is passed over: ask to be told, then carry on.
      return step.canContinue ? { type: 'continue' } : { type: 'tell' };
    case 'verify': {
      if (step.phase === 'graded') return { type: 'continue' };
      if (step.phase === 'confidence') return { type: 'confidence', value: 70 };
      if (step.phase === 'grading') return { type: 'regrade' };
      const sound = step.exercise.music?.sound;
      const text = sound ? byEar(sound) : (KNOWN[step.exercise.prompt_md] ?? '');
      return { type: 'answer', response: step.exercise.type === 'ear_training' ? { type: 'ear_training', text } : { type: step.exercise.type === 'notation_read' ? 'notation_read' : 'music_theory', text } };
    }
  }
}

/** Takes one whole Demo music lesson through the API, once it has been written. */
async function takeLesson(page: Page, skillId: string, index: number) {
  type Detail = { lessons: { id: string; status: string }[] };
  await expect.poll(async () => (await api<Detail>(page, 'GET', `/api/skills/${skillId}`)).lessons[index]?.status, { timeout: 30_000 }).toBe('ready');
  const lessonId = (await api<Detail>(page, 'GET', `/api/skills/${skillId}`)).lessons[index]!.id;
  let dto = await api<LessonPlayDto>(page, 'POST', `/api/lessons/${lessonId}/start`);
  for (let i = 0; i < 200 && !dto.view!.completed; i++) {
    dto = await api<LessonPlayDto>(page, 'POST', `/api/lessons/${lessonId}/act`, { action: musicLearner(dto.view!.steps.at(-1)!) });
    if (!dto.view) throw new Error(`The scripted learner was refused at step ${i}: ${JSON.stringify(dto)}`);
  }
  expect(dto.view!.completed, `lesson ${index + 1} finished`).toBe(true);
}

test('a review of music procedures: a fresh problem typed, and a listening problem played then skipped', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1360, height: 900 });
  await openAs(page, 'Music reviewer');
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Music theory basics');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  await expect(page.getByTestId('open-les1')).toBeVisible({ timeout: 30_000 });
  const skillId = page.url().split('/skills/')[1]!.split(/[/?#]/)[0]!;
  await takeLesson(page, skillId, 0);
  await takeLesson(page, skillId, 1); // Name an interval from its two notes
  await takeLesson(page, skillId, 2); // Recognize an interval by ear
  // Three days on, the first reviews are due.
  await api(page, 'POST', '/api/test/clock', { advanceDays: 3 });

  await page.goto('/');
  await page.getByTestId('start-reviews').first().click();
  const item = page.getByTestId('review-item');
  let typed = 0;
  let skipped = 0;
  for (let i = 0; i < 12; i++) {
    // Wait for the next card to be ready to answer (or for the end), so nothing here acts on the card just finished.
    await expect(page.getByTestId('submit-review').or(page.getByTestId('review-summary'))).toBeVisible({ timeout: 20_000 });
    if (await page.getByTestId('review-summary').isVisible()) break;
    const form = item.getByTestId('music-answer');
    if (await form.getByTestId('listen').count()) {
      // A listening problem made from the template: sound only, the names of the template to pick from.
      await expect(item).toContainText('Listen to the two notes. What interval do you hear?');
      await expect(form.getByTestId('staff')).toHaveCount(0);
      await expect(form.getByRole('radio')).toHaveCount(5);
      const before = (await plays(page)).length;
      await form.getByTestId('play-sound').click();
      await expect.poll(async () => (await plays(page)).length).toBe(before + 1);
      const heard = (await plays(page)).at(-1)!;
      expect(heard.notes).toHaveLength(2);
      expect([3, 4, 5, 7, 12]).toContain(heard.notes[1]!.midi - heard.notes[0]!.midi);
      await form.getByTestId('skip-listening').click();
      await expect(page.getByTestId('review-result')).toContainText('Skipped');
      await expect(page.getByTestId('review-result')).toContainText('It does not count against you.');
      // No "how sure", no next date (nothing was measured), and the notes are now there to read.
      await expect(page.getByTestId('review-confidence')).toHaveCount(0);
      await expect(page.getByTestId('next-due')).toHaveCount(0);
      await expect(item.getByTestId('notation')).toContainText('The notes in this question');
      skipped++;
    } else if (await form.count()) {
      // A written problem made from the template: typed, and graded by code.
      const stem = ((await item.locator('.text-lg').first().textContent()) ?? '').trim();
      expect(stem).toMatch(/^Name the interval from [A-G] up to [A-G]\.$/);
      await form.getByTestId('music-text').fill(byCounting(stem));
      await page.getByTestId('submit-review').click();
      await page.getByTestId('review-confidence').getByRole('button', { name: 'Pretty sure' }).click();
      await expect(page.getByTestId('review-result')).toContainText('Got it');
      await expect(page.getByTestId('next-due')).toBeVisible();
      typed++;
    } else {
      const box = item.getByRole('textbox', { name: 'Your answer' });
      await box.fill('The idea holds because of the reason it rests on, as the lesson said.');
      await expect(box).toHaveValue(/The idea holds/);
      await page.getByTestId('submit-review').click();
      await page.getByTestId('review-confidence').getByRole('button', { name: 'Pretty sure' }).click();
      await expect(page.getByTestId('review-result')).toBeVisible({ timeout: 20_000 });
    }
    await page.getByTestId('review-continue').click();
  }
  expect([typed, skipped]).toEqual([1, 1]);

  // The receipts: the typed one moved its schedule; the skipped one is "not measured" and moved nothing.
  const rows = (await receipts(page)).filter((r) => r.kind === 'review' && r.grader_identity === 'code');
  expect(rows.map((r) => [r.node_key, r.grade, r.rating]).sort()).toEqual([
    ['n3', 'recalled', 'easy'],
    ['n4', 'ungradable', null],
  ]);
});
