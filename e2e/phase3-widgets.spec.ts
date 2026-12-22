import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { WIDGET_FIXTURE_LIST } from '../packages/core/src/widgets/fixtures';
import { expectKeyboardReach, expectNamedControls, movingParts, staticProblems } from './a11y';

// The widget catalog (spec/08 §8.3). The first tests use the app's widget test page, which draws
// each widget from JSON handed to it; the last ones take a Demo lesson that uses widgets, to show a
// recall question becoming a receipt. Everything is Demo mode: no test calls Claude Code.
const NAMES = WIDGET_FIXTURE_LIST.map((w) => w.widget);
const VIEWS = [
  { width: 1360, height: 900, scheme: 'light' },
  { width: 390, height: 844, scheme: 'dark' },
] as const;

/** The JSON the tests hand to the page: the catalog's fixtures with a few values changed, so a pass can only come from the JSON. */
const CUSTOM = JSON.parse(JSON.stringify(WIDGET_FIXTURE_LIST)) as typeof WIDGET_FIXTURE_LIST;
for (const asset of CUSTOM) {
  if (asset.widget === 'parameter_slider') asset.params.sliders[0]!.label = 'Rate per year (from JSON)';
  if (asset.widget === 'contrast_toggle') asset.params.rows[3]!.b_md = 'About five minutes, as before.';
  if (asset.widget === 'state_stepper') asset.params.columns[1] = 'Total so far (from JSON)';
  // Text that looks like markup must arrive as text, never as elements or handlers.
  if (asset.widget === 'drag_to_order') asset.params.instruction = 'Order these <img src=x onerror="window.__xss=1"> parts <script>window.__xss=2</script>';
}

async function openFixtures(page: Page, assets: unknown = CUSTOM) {
  await page.addInitScript((json) => {
    (window as unknown as { __paceWidgets: unknown }).__paceWidgets = json;
  }, assets);
  await page.goto('/dev/widgets');
  await expect(page.getByTestId('widget-fixtures')).toBeVisible();
}
const widget = (page: Page, name: string): Locator => page.locator(`[data-testid="widget"][data-widget="${name}"]`);
const state = (w: Locator): Locator => w.getByTestId('widget-state');
/** Moves keyboard focus to a control and presses keys on it; nothing here uses the mouse. */
async function press(page: Page, control: Locator, ...keys: string[]) {
  await control.focus();
  for (const key of keys) await page.keyboard.press(key);
}

test('every widget renders from JSON alone, and nothing in that JSON becomes markup', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await openFixtures(page);
  for (const name of NAMES) {
    await expect(widget(page, name), name).toBeVisible();
    await expect(state(widget(page, name)), name).not.toBeEmpty();
  }
  await expect(page.getByTestId('widget')).toHaveCount(8);
  // The values changed in the JSON are the ones on the page.
  await expect(widget(page, 'parameter_slider').getByRole('slider', { name: 'Rate per year (from JSON)' })).toBeVisible();
  await expect(widget(page, 'state_stepper').getByRole('columnheader', { name: 'Total so far (from JSON)' })).toBeVisible();
  // Markup-looking text is shown as the characters it is.
  await expect(widget(page, 'drag_to_order')).toContainText('Order these <img src=x onerror="window.__xss=1"> parts <script>window.__xss=2</script>');
  const report = await page.getByTestId('widget-fixtures').evaluate((root) => ({
    xss: (window as unknown as { __xss?: number }).__xss ?? null,
    injected: root.querySelectorAll('script, iframe, object, embed, img, foreignObject, style, link').length,
    handlers: [...root.querySelectorAll('*')].filter((el) => [...el.attributes].some((a) => a.name.toLowerCase().startsWith('on'))).length,
    links: root.querySelectorAll('a[href]').length,
  }));
  expect(report).toEqual({ xss: null, injected: 0, handlers: 0, links: 0 });
  expect(errors).toEqual([]);

  // A different list of JSON draws a different page: one widget, twice, and nothing else.
  const page2 = await page.context().newPage();
  await openFixtures(page2, [CUSTOM[4], CUSTOM[4]]);
  await expect(page2.getByTestId('widget')).toHaveCount(2);
  await expect(page2.locator('[data-widget="contrast_toggle"]')).toHaveCount(2);
  await page2.close();
});

test('every widget can be operated with the keyboard alone', async ({ page }) => {
  await openFixtures(page);

  await test.step('parameter_slider: arrow keys move a slider and the plot answers', async () => {
    const w = widget(page, 'parameter_slider');
    const before = await w.getByTestId('slider-plot').innerHTML();
    await expect(w.getByTestId('slider-readout')).toHaveText('201');
    await press(page, w.getByRole('slider', { name: 'Rate per year (from JSON)' }), 'ArrowRight', 'ArrowRight');
    await expect(w.getByRole('slider', { name: 'Rate per year (from JSON)' })).toHaveValue('8');
    await expect(state(w)).toContainText('Rate per year (from JSON): 8%');
    await expect(w.getByTestId('slider-readout')).toHaveText('412');
    expect(await w.getByTestId('slider-plot').innerHTML()).not.toBe(before);
    await press(page, w.getByRole('slider', { name: 'Starting amount' }), 'End');
    await expect(state(w)).toContainText('Starting amount: 300');
  });

  await test.step('feature_navigator: moving one dimension changes the whole outcome', async () => {
    const w = widget(page, 'feature_navigator');
    await expect(w.getByTestId('navigator-outcome')).toContainText('A wide rectangle');
    await press(page, w.getByRole('slider', { name: 'Height' }), 'ArrowRight', 'ArrowRight', 'ArrowRight');
    await expect(w.getByTestId('navigator-outcome')).toContainText('A square');
    await expect(state(w)).toContainText('Width: 6; Height: 6. That makes: A square. Area: 36 squares; Distance around: 24.');
    await press(page, w.getByRole('slider', { name: 'Height' }), 'ArrowRight');
    await expect(w.getByTestId('navigator-outcome')).toContainText('A tall rectangle');
  });

  await test.step('predict_reveal_plot: the measured values appear only after the guess is locked in', async () => {
    const w = widget(page, 'predict_reveal_plot');
    await expect(w).not.toContainText('Measured');
    await expect(w).not.toContainText('flattens');
    await expect(w).not.toContainText('58%');
    await press(page, w.getByRole('slider', { name: 'After 20 minutes: your value' }), 'ArrowRight', 'ArrowRight');
    await expect(state(w)).toContainText('After 20 minutes: 60%');
    await press(page, w.getByRole('slider', { name: 'After 1 day: your value' }), 'Home');
    await press(page, w.getByRole('button', { name: 'Lock in my guess' }), 'Enter');
    await expect(w).toContainText('Measured');
    await expect(state(w)).toContainText('After 20 minutes: you said 60%, it was 58%; After 1 hour: you said 50%, it was 44%; After 1 day: you said 0%, it was 33%.');
    await expect(w).toContainText('Most of the loss comes within the first hour');
    await expect(w.getByRole('slider')).toHaveCount(0);
    await expect(w.getByRole('button', { name: 'Lock in my guess' })).toHaveCount(0);
  });

  await test.step('drag_to_order: move-up and move-down buttons rebuild the order; marks appear after a check', async () => {
    const w = widget(page, 'drag_to_order');
    const texts = async () => w.getByTestId('order-list').locator('li > div > p:first-child').allTextContents();
    const right = ['Try to bring the answer back from memory', 'Compare it with the full answer', 'Say how well you knew it', 'The next review is booked, sooner or later'];
    expect(await texts()).not.toEqual(right);
    await expect(w).not.toContainText('In place');
    await expect(w).not.toContainText('The effort of recalling');
    // The first check is of the shuffled order, which is never the right one.
    await press(page, w.getByRole('button', { name: 'Check my order' }), 'Enter');
    await expect(w).toContainText('Not in place yet.');
    await expect(w.getByRole('button', { name: 'Check my order' })).toHaveCount(0);
    // Now put each item where it belongs, top down, pressing its own "up" button.
    for (const [i, text] of right.entries()) {
      for (let at = (await texts()).indexOf(text); at > i; at--) await press(page, w.getByRole('button', { name: `Move “${text}” up` }), 'Enter');
    }
    expect(await texts()).toEqual(right);
    await expect(state(w)).toContainText('4 of 4 are in place.');
    await expect(w).toContainText('That’s the order');
    await expect(w).toContainText('The effort of recalling is what strengthens the memory');
    // A move down works too, and is announced.
    await press(page, w.getByRole('button', { name: `Move “${right[0]}” down` }), 'Enter');
    await expect(state(w)).toContainText('2 of 4 are in place.');
    await expect(w.locator('[aria-live="assertive"]')).toHaveText(`“${right[0]}” is now number 2 of 4.`);
  });

  await test.step('contrast_toggle: the switch flips every row that changes', async () => {
    const w = widget(page, 'contrast_toggle');
    await expect(w.getByTestId('contrast-rows')).toContainText('Read the page again from the top.');
    await press(page, w.getByRole('radio', { name: 'Recalling it' }), 'Enter');
    await expect(w.getByRole('radio', { name: 'Recalling it' })).toBeChecked();
    await expect(w.getByTestId('contrast-rows')).toContainText('Close the page and write down what you remember.');
    await expect(w.getByTestId('contrast-rows')).not.toContainText('Read the page again from the top.');
    // The row changed in the JSON now differs between the two settings, so all four are marked as changing.
    await expect(state(w)).toHaveText('Showing: Recalling it. Changes when you flip: What you do, How it feels, What it tells you, Time it takes.');
    await press(page, w.getByRole('radio', { name: 'Reading it again' }), 'Space');
    await expect(w.getByRole('radio', { name: 'Reading it again' })).toBeChecked();
  });

  await test.step('worked_example_stepper: each step waits for a guess', async () => {
    const w = widget(page, 'worked_example_stepper');
    await expect(w).not.toContainText('Find 10%');
    await expect(w).not.toContainText('Result');
    await w.getByRole('textbox', { name: 'Which easy percentage would you find first?' }).focus();
    await page.keyboard.type('Ten percent');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(w.getByTestId('stepper-steps')).toContainText('Find 10%: 80 ÷ 10 = 8.');
    await expect(w.getByTestId('stepper-steps')).toContainText('Your guess was: Ten percent');
    await expect(w).not.toContainText('Halve it');
    await expect(state(w)).toHaveText('1 of 3 steps shown. Step 2 is waiting for your guess.');
    // An empty guess is allowed: "show me" is a fair answer.
    await press(page, w.getByRole('button', { name: 'Show this step' }), 'Enter');
    await press(page, w.getByRole('button', { name: 'Show this step' }), 'Enter');
    await expect(w).toContainText('So 15% of 80 is 12.');
    await expect(state(w)).toHaveText('All 3 steps are shown, with the result.');
    await expect(w.getByRole('button', { name: 'Show this step' })).toHaveCount(0);
  });

  await test.step('state_stepper: forward and back through the trace', async () => {
    const w = widget(page, 'state_stepper');
    await expect(w.getByRole('row')).toHaveCount(2);
    await expect(w.getByRole('button', { name: 'Back' })).toBeDisabled();
    await press(page, w.getByRole('button', { name: 'Next step' }), 'Enter', 'Enter');
    await expect(w.getByRole('row')).toHaveCount(4);
    await expect(state(w)).toHaveText('Step 3 of 5: Read the second number. Number read: 7 (changed); Total so far (from JSON): 11 (changed).');
    await expect(w.locator('tr[aria-current="step"]')).toContainText('changed');
    await press(page, w.getByRole('button', { name: 'Back' }), 'Enter');
    await expect(state(w)).toContainText('Step 2 of 5');
    await press(page, w.getByRole('button', { name: 'Start again' }), 'Enter');
    await expect(w.getByRole('row')).toHaveCount(2);
  });

  await test.step('concept_minimap: the neighbors and their states are in the page as words', async () => {
    const w = widget(page, 'concept_minimap');
    await expect(w.locator('[data-node="n1"]')).toContainText('In progress');
    await expect(w.locator('[data-node="n0"]')).toContainText('Mastered');
    await expect(w.locator('[data-node="n9"]')).toContainText('Slipping: due for another look');
    await expect(state(w)).toContainText('It leads to: The percent sign (not started); Finding a percentage of a number (not started).');
    await expect(w.getByTestId('widget-text-alternative')).toBeHidden();
    await press(page, w.locator('summary'), 'Enter');
    await expect(w.getByTestId('widget-text-alternative')).toBeVisible();
  });
});

for (const view of VIEWS) {
  test(`every widget passes the accessibility checks at ${view.width} wide, ${view.scheme}`, async ({ page }) => {
    await page.setViewportSize({ width: view.width, height: view.height });
    await page.emulateMedia({ colorScheme: view.scheme, reducedMotion: 'reduce' });
    await openFixtures(page);
    const controls: Record<string, number> = {};
    /** One pass of every check over one widget, as it stands. */
    const check = async (name: string, when: string) => {
      const w = widget(page, name);
      const what = `${name}, ${when}, ${view.width} ${view.scheme}`;
      await expectNamedControls(w, what);
      expect(await staticProblems(w), what).toEqual([]);
      expect(await movingParts(w), `${what}: nothing moves with reduce-motion on`).toEqual([]);
      controls[name] = await expectKeyboardReach(page, w, what);
    };
    for (const name of NAMES) await check(name, 'as first shown');

    // The same checks again on the states a learner reaches: revealed values, marked items, shown steps.
    await widget(page, 'predict_reveal_plot').getByRole('button', { name: 'Lock in my guess' }).click();
    await check('predict_reveal_plot', 'after the reveal');
    await widget(page, 'drag_to_order').getByRole('button', { name: 'Check my order' }).click();
    await check('drag_to_order', 'after a check');
    await widget(page, 'contrast_toggle').getByRole('radio', { name: 'Recalling it' }).click();
    await check('contrast_toggle', 'flipped');
    for (let i = 0; i < 3; i++) await widget(page, 'worked_example_stepper').getByRole('button', { name: 'Show this step' }).click();
    await check('worked_example_stepper', 'with every step shown');
    for (let i = 0; i < 4; i++) await widget(page, 'state_stepper').getByRole('button', { name: 'Next step' }).click();
    await check('state_stepper', 'at the last step');
    await widget(page, 'concept_minimap').locator('summary').click();
    await check('concept_minimap', 'with its description open');

    // Every widget has at least one control a keyboard reaches (the description toggle, if nothing else).
    for (const name of NAMES) expect(controls[name], name).toBeGreaterThan(0);
    // The page as a whole never scrolls sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
}

test('the accessibility checks catch the faults they are there for', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openFixtures(page);
  const w = widget(page, 'state_stepper');
  expect(await staticProblems(w)).toEqual([]);
  // With motion allowed, the buttons do ease; the check sees it. (With reduce-motion on it finds nothing: see above.)
  expect((await movingParts(w)).length).toBeGreaterThan(0);
  // Break the widget on purpose, one fault of each kind, and each is reported.
  await w.evaluate((el) => {
    const add = (html: string) => el.insertAdjacentHTML('beforeend', html);
    add('<p style="color:#9aa3c6;background:#ffffff">faint words</p>');
    add('<svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>');
    add('<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">');
    add('<button style="width:12px;height:12px;padding:0;min-height:0" aria-label="tiny"></button>');
    add('<button tabindex="5">jumps the queue</button>');
    add('<label for="nowhere">points at nothing</label>');
    add('<ul><div>not an item</div></ul>');
    add('<div style="width:3000px">far too wide</div>');
    el.querySelector('th')!.removeAttribute('scope');
    el.querySelector('[data-testid="widget-state"]')!.removeAttribute('aria-live');
    el.querySelector('[data-testid="widget-text-alternative"]')!.textContent = '';
  });
  const found = (await staticProblems(w)).join('\n');
  for (const fault of [
    'contrast 2.49 on <p> "faint words"',
    'an svg is neither aria-hidden nor a named image',
    'an image has no alt',
    'target 12×12 on <button> "tiny"',
    'positive tabindex on <button> "jumps the queue"',
    'a label points at nothing',
    'a list holds something that is not a list item',
    'a table header has no scope',
    'the state description is not a polite status',
    'no text alternative',
    'wider than its column',
  ]) {
    expect(found, fault).toContain(fault);
  }
  // A control with no name, and one the Tab key can't reach in order, both fail their checks.
  await w.evaluate((el) => el.insertAdjacentHTML('afterbegin', '<button><span aria-hidden="true">×</span></button>'));
  await expect(expectNamedControls(w, 'broken')).rejects.toThrow(/every control needs a name/);
  await expect(expectKeyboardReach(page, w, 'broken')).rejects.toThrow(/Tab reaches every control, in order|Tab left the widget/);
  // A widget whose only control throws the focus out of the widget fails too, rather than passing as "reached".
  const map = widget(page, 'concept_minimap');
  await map.evaluate((el) => el.querySelector('summary')!.addEventListener('focus', () => document.querySelector<HTMLElement>('[data-widget="state_stepper"] button')!.focus()));
  await expect(expectKeyboardReach(page, map, 'focus thrown out')).rejects.toThrow(/Tab left the widget/);
});

test('the widgets expose the roles and names assistive technology reads', async ({ page }) => {
  await openFixtures(page, WIDGET_FIXTURE_LIST);
  await expect(widget(page, 'parameter_slider')).toMatchAriaSnapshot(`
    - region "Move the sliders":
      - slider "Yearly rate"
      - slider "Starting amount"
      - figure:
        - list:
          - listitem: Growth on growth (solid line)
          - listitem: The same amount added each year (dashed line)
      - term: Gap after 20 years
      - definition: "201"
      - status
      - group: Describe this in words
  `);
  await expect(widget(page, 'feature_navigator')).toMatchAriaSnapshot(`
    - region "Change one thing at a time":
      - slider "Width"
      - slider "Height"
      - paragraph: A wide rectangle
      - list:
        - listitem: Area 18 squares
        - listitem: Distance around 18
      - status
  `);
  await expect(widget(page, 'predict_reveal_plot')).toMatchAriaSnapshot(`
    - region "Draw it first":
      - list:
        - listitem: Right away (given) 100%
        - listitem:
          - 'slider "After 20 minutes: your value"'
        - listitem:
          - 'slider "After 1 hour: your value"'
        - listitem:
          - 'slider "After 1 day: your value"'
        - listitem: After 6 days (given) 25%
      - button "Lock in my guess"
      - status
  `);
  await expect(widget(page, 'drag_to_order').getByRole('listitem').first()).toMatchAriaSnapshot(`
    - listitem:
      - paragraph
      - button /Move “.+” up/ [disabled]
      - button /Move “.+” down/
  `);
  await expect(widget(page, 'contrast_toggle')).toMatchAriaSnapshot(`
    - region "Flip the switch":
      - radiogroup "How you go over the material":
        - radio "Reading it again" [checked]
        - radio "Recalling it"
      - term: What you do Changes
      - definition
      - term: How it feels Changes
      - definition
      - term: What it tells you Changes
      - definition
      - term: Time it takes Stays the same
      - definition
      - status
  `);
  await expect(widget(page, 'worked_example_stepper')).toMatchAriaSnapshot(`
    - region "Step by step":
      - list:
        - listitem:
          - textbox "Which easy percentage would you find first?"
          - button "Show this step"
        - listitem:
          - paragraph: Step 2
          - paragraph: Not shown yet.
        - listitem:
          - paragraph: Step 3
          - paragraph: Not shown yet.
      - status: 0 of 3 steps shown. Step 1 is waiting for your guess.
  `);
  await expect(widget(page, 'state_stepper')).toMatchAriaSnapshot(`
    - region "Follow it through":
      - button "Back" [disabled]
      - button "Next step"
      - button "Start again" [disabled]
      - region "The steps so far":
        - table:
          - rowgroup:
            - row "Step Number read Running total":
              - columnheader "Step"
              - columnheader "Number read"
              - columnheader "Running total"
          - rowgroup:
            - row "1. Start none yet 0":
              - rowheader "1. Start"
              - cell "none yet"
              - cell "0"
      - status
  `);
  await expect(widget(page, 'concept_minimap')).toMatchAriaSnapshot(`
    - region "Where this sits":
      - paragraph: Builds on
      - list:
        - listitem: Counting in tens Mastered
        - listitem: "Fractions as parts of a whole Slipping: due for another look"
      - paragraph: You are here
      - list:
        - listitem: What a percentage is In progress
      - paragraph: Leads to
      - list:
        - listitem: The percent sign Not started
        - listitem: Finding a percentage of a number Not started
      - status
  `);
});

// ---- Widgets inside a lesson ----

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

const current = (page: Page) => page.locator('[aria-current="step"]');
/** The mark beside one concept on the course page; its name says how far along the learner is. */
const conceptMark = (page: Page, title: string) => page.getByRole('listitem').filter({ hasText: title }).last().getByRole('img');

test('in a lesson: the widget waits for a prediction, and its recall questions become receipts', async ({ page }) => {
  test.setTimeout(120_000);
  const sent: string[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/lessons/')) sent.push(await r.text().catch(() => ''));
  });
  const everSent = (text: string) => sent.some((body) => body.includes(text));

  // A Demo skill whose name asks for the widget samples.
  await openAs(page, 'Widgets');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill('Interactive explainers');
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  // Before the lesson, the first concept has not been started.
  await expect(conceptMark(page, 'Sample idea 1: what it is')).toHaveAccessibleName('Not started');
  const courseUrl = page.url();
  await page.getByTestId('open-les1').click({ timeout: 30_000 });
  await page.getByTestId('start-lesson').click();

  // Up to the widget: the opening question, a prediction, the explanation.
  await page.getByTestId('continue').click();
  await page.getByTestId('no-idea').click();
  await page.getByRole('button', { name: 'Show me how it works' }).click();
  await page.getByTestId('continue').click();
  await expect(current(page)).toContainText('something to try for yourself');
  await page.getByTestId('continue').click();

  // The prediction gate. Nothing of the widget is in the page, or in anything the server has sent.
  const step = page.getByTestId('widget-step');
  await expect(step).toContainText('Two savings pots start with the same amount');
  await expect(page.getByTestId('widget')).toHaveCount(0);
  await expect(page.getByTestId('continue')).toHaveCount(0);
  for (const hidden of ['Growth on growth', 'Yearly rate', 'what happens to the gap between the two lines']) expect(everSent(hidden), hidden).toBe(false);
  await step.getByLabel('Your guess').fill('A lot, I think.');
  await page.getByTestId('widget-commit-guess').click();

  // Predict, then act: the widget arrives, and answers the keyboard.
  const w = page.getByTestId('widget');
  await expect(w).toBeVisible();
  await expect(step).toContainText('Your guess first');
  await press(page, w.getByRole('slider', { name: 'Yearly rate' }), 'ArrowRight', 'ArrowRight');
  await expect(w.getByTestId('widget-state')).toContainText('Yearly rate: 8%');
  // Then explain: moving on needs the learner's own words first.
  await expect(page.getByTestId('continue')).toHaveCount(0);
  await expect(page.getByTestId('widget-explain')).toContainText('what happens to the gap between the two lines');
  await step.getByLabel('What you noticed').fill('The gap grows faster as the rate goes up, because growth is added to growth.');
  await page.getByTestId('widget-commit-explain').click();
  await expect(step).toContainText('You wrote');
  await page.getByTestId('continue').click();

  // The first recall question: a protected check, answered with the widget out of sight.
  const verify = page.getByTestId('verify');
  await expect(verify).toContainText('From memory: two pots start with the same amount');
  await expect(page.getByTestId('recall-note')).toBeVisible();
  await expect(page.getByTestId('widget')).toHaveCount(0);
  await expect(verify.getByTestId('hint')).toHaveCount(0);
  await expect(verify.getByTestId('tell')).toHaveCount(0);
  expect(everSent('each year’s gain is itself added')).toBe(false);
  await verify.getByLabel('Your answer').fill('The one that adds growth on growth, because each gain grows too.');
  await page.getByTestId('submit-verify').click();
  // Confidence before feedback, as on any check.
  await expect(page.getByTestId('confidence-row')).toBeVisible();
  await expect(page.getByTestId('verify-result')).toHaveCount(0);
  expect(everSent('each year’s gain is itself added')).toBe(false);
  await page.getByRole('button', { name: 'Pretty sure' }).click();
  await expect(page.getByTestId('verify-result')).toContainText('Got it', { timeout: 15_000 });
  await expect(page.getByTestId('verify-result')).toContainText('Present: States the central idea correctly');
  await expect(page.getByTestId('verify-result')).toContainText('each year’s gain is itself added');
  // The widget is back in view now that the answer is in.
  await expect(page.getByTestId('widget')).toHaveCount(1);
  await page.getByTestId('continue').click();

  // The second recall question, answered "I don't know": graded honestly, like any other.
  await expect(page.getByTestId('verify').last()).toContainText('From memory: what happens to the gap');
  await page.getByTestId('dont-know').click();
  await page.getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByTestId('verify-result').last()).toContainText('Not yet', { timeout: 15_000 });
  await page.getByTestId('continue').click();
  // The next widget's lead-in, then the widget itself, waiting behind its own gate.
  await page.getByTestId('continue').click();
  await expect(page.getByTestId('widget-step').last()).toContainText('never looks at it again');
  await expect(page.getByTestId('widget')).toHaveCount(1);

  // The receipts did what receipts do: the concept is in progress, though its own verify item is still far off.
  await page.goto(courseUrl);
  await expect(conceptMark(page, 'Sample idea 1: what it is')).toHaveAccessibleName('In progress');
  await expect(conceptMark(page, 'Sample term 2: a name to remember')).toHaveAccessibleName('Not started');
  // And a reload of the lesson keeps the place, the widget and what was written.
  await page.getByTestId('open-les1').click();
  await expect(page.getByTestId('verify-result').first()).toContainText('Got it');
  await expect(page.getByTestId('widget-step').first()).toContainText('The gap grows faster as the rate goes up');
});

test('in a lesson: a widget step fits a phone, in the dark, and passes the same checks', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await openAs(page, 'Widgets');
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('skills-list').getByRole('link', { name: /Interactive explainers/ }).click();
  await page.getByTestId('open-les1').click();
  // The second widget: the plot whose values wait for a guess. Its gate first, by keyboard.
  const step = page.getByTestId('widget-step').last();
  await expect(page.getByTestId('widget')).toHaveCount(1);
  await press(page, step.getByRole('button', { name: 'I have no idea' }), 'Enter');
  const w = page.locator('[data-testid="widget"][data-widget="predict_reveal_plot"]');
  await expect(w).toBeVisible();
  await expect(step).not.toContainText('What was measured');
  await expect(page.getByTestId('widget-explain')).toHaveCount(1); // the first widget's, already answered
  await expectNamedControls(w, 'the plot in a lesson');
  expect(await staticProblems(w)).toEqual([]);
  await expectKeyboardReach(page, w, 'the plot in a lesson');

  // Lock in a guess with the keyboard; the server then sends the measured values and the explain prompt.
  await press(page, w.getByRole('slider', { name: 'After 1 hour: your value' }), 'ArrowLeft');
  await press(page, w.getByRole('button', { name: 'Lock in my guess' }), 'Enter');
  await expect(w).toContainText('What was measured');
  await expect(w.getByTestId('widget-state')).toContainText('After 1 hour: you said 45%, it was 44%');
  await expect(page.getByTestId('widget-explain').last()).toContainText('How did the real line differ');
  expect(await staticProblems(w)).toEqual([]);
  expect(await movingParts(step)).toEqual([]);
  // The whole lesson page, widget steps included, never scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

// ---- Screenshots (docs/screenshots/widgets). Run with PACE_SHOTS=1. ----

test('screenshots of every widget', async ({ page }) => {
  test.skip(!process.env.PACE_SHOTS, 'Set PACE_SHOTS=1 to write the screenshots.');
  const dir = 'docs/screenshots/widgets';
  mkdirSync(dir, { recursive: true });
  for (const view of VIEWS) {
    await page.setViewportSize({ width: view.width, height: view.height });
    await page.emulateMedia({ colorScheme: view.scheme });
    await openFixtures(page, WIDGET_FIXTURE_LIST);
    // Each widget in a state that shows what it does, reached the way a learner would.
    await press(page, widget(page, 'parameter_slider').getByRole('slider', { name: 'Yearly rate' }), 'ArrowRight', 'ArrowRight');
    await widget(page, 'predict_reveal_plot').getByRole('slider', { name: 'After 20 minutes: your value' }).fill('80');
    await widget(page, 'predict_reveal_plot').getByRole('slider', { name: 'After 1 hour: your value' }).fill('70');
    await widget(page, 'predict_reveal_plot').getByRole('slider', { name: 'After 1 day: your value' }).fill('55');
    await widget(page, 'predict_reveal_plot').getByRole('button', { name: 'Lock in my guess' }).click();
    await widget(page, 'drag_to_order').getByRole('button', { name: 'Check my order' }).click();
    await widget(page, 'worked_example_stepper').getByRole('textbox').fill('Find ten percent first');
    await widget(page, 'worked_example_stepper').getByRole('button', { name: 'Show this step' }).click();
    await widget(page, 'state_stepper').getByRole('button', { name: 'Next step' }).click();
    await widget(page, 'state_stepper').getByRole('button', { name: 'Next step' }).click();
    await page.locator('body').click({ position: { x: 2, y: 2 } });
    for (const name of NAMES) await widget(page, name).screenshot({ path: `${dir}/${name}-${view.width}-${view.scheme}.png` });
  }
});
