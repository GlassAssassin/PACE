// One sample of every widget (spec/08 §8.3: "a new widget needs a component, a params schema, a test
// fixture and an entry in the catalog"). Plain JSON, with no schema library, so the browser's test
// page, Demo mode and the unit tests can all use the same ones. `retrieval_prompts` name exercises
// that the lesson using a fixture must supply.
import type { WidgetAsset, WidgetAssetOf, WidgetName } from './schema';
import type { MinimapNode } from './view';

export const WIDGET_FIXTURES: { [N in WidgetName]: WidgetAssetOf<N> } = {
  parameter_slider: {
    kind: 'widget',
    widget: 'parameter_slider',
    params: {
      sliders: [
        { name: 'r', label: 'Yearly rate', min: 0, max: 10, step: 1, initial: 6, unit: '%' },
        { name: 's', label: 'Starting amount', min: 100, max: 300, step: 50, initial: 200, unit: '' },
      ],
      x: { label: 'Years', min: 0, max: 20, unit: '' },
      y: { label: 'Amount', min: 0, max: 2100, unit: '' },
      curves: [
        { label: 'Growth on growth', expr: 's * (1 + r / 100) ^ x' },
        { label: 'The same amount added each year', expr: 's * (1 + r / 100 * x)' },
      ],
      readouts: [{ label: 'Gap after 20 years', expr: 'round(s * (1 + r / 100) ^ 20 - s * (1 + r / 100 * 20))', unit: '' }],
    },
    prediction_gate: 'Two savings pots start with the same amount and the same yearly rate. One adds growth on top of growth; the other adds the same amount every year. After 20 years, how far apart do you think they are: barely, or a lot?',
    explain_prompt: 'In a sentence or two: what happens to the gap between the two lines as the rate goes up, and why?',
    retrieval_prompts: ['w1a', 'w1b'],
    text_alternative:
      'A plot of amount against years, from 0 to 20, with two lines that start at the same point. One slider sets the yearly rate from 0 to 10 percent; the other sets the starting amount. A number under the plot gives the gap between the two lines after 20 years. Move a slider and read the lines and the gap again.',
  },
  feature_navigator: {
    kind: 'widget',
    widget: 'feature_navigator',
    params: {
      dimensions: [
        { name: 'w', label: 'Width', min: 1, max: 10, step: 1, initial: 6, low_label: 'Narrow', high_label: 'Wide' },
        { name: 'h', label: 'Height', min: 1, max: 10, step: 1, initial: 3, low_label: 'Short', high_label: 'Tall' },
      ],
      outputs: [
        { label: 'Area', expr: 'w * h', min: 0, max: 100, unit: 'squares' },
        { label: 'Distance around', expr: '2 * (w + h)', min: 0, max: 40, unit: '' },
      ],
      outcomes: [
        { when: 'w == h', label: 'A square', description_md: 'Both sides match. For this distance around, no rectangle holds more.' },
        { when: 'w > h', label: 'A wide rectangle', description_md: 'Wider than it is tall.' },
        { when: null, label: 'A tall rectangle', description_md: 'Taller than it is wide.' },
      ],
    },
    prediction_gate: 'A rectangle keeps the same distance around while you make it wider and shorter. Does its area stay the same, grow or shrink? Take a guess.',
    explain_prompt: 'What did you notice about the area as the shape moved toward a square, and away from it?',
    retrieval_prompts: ['w2a', 'w2b'],
    text_alternative:
      'Two sliders set the width and the height of a rectangle, each from 1 to 10. Beside them are the name of the shape you have made and two measures of it, the area and the distance around, each as a number and a bar. Change one side at a time and read the measures again.',
  },
  predict_reveal_plot: {
    kind: 'widget',
    widget: 'predict_reveal_plot',
    params: {
      x_label: 'Time since learning',
      y: { label: 'Still remembered', min: 0, max: 100, step: 5, unit: '%' },
      points: [
        { label: 'Right away', value: 100, given: true },
        { label: 'After 20 minutes', value: 58, given: false },
        { label: 'After 1 hour', value: 44, given: false },
        { label: 'After 1 day', value: 33, given: false },
        { label: 'After 6 days', value: 25, given: true },
      ],
      reveal_md: 'Most of the loss comes within the first hour. After that the line flattens: the last days cost far less than the first minutes. (Sample figures, after Ebbinghaus, 1885.)',
    },
    prediction_gate: 'Someone learns a list and never looks at it again. Is more of it lost in the first hour, or between the first day and the sixth? Say which, and why.',
    explain_prompt: 'How did the real line differ from the one you drew? Say what that tells you about when a first review should come.',
    retrieval_prompts: ['w3a', 'w3b'],
    text_alternative:
      'A chart of how much of a list is still remembered at five moments after learning it, on a scale from 0 to 100 percent. The first and last moments are filled in. You set your own value for the three in between, lock them in, and the measured values then appear beside yours.',
  },
  drag_to_order: {
    kind: 'widget',
    widget: 'drag_to_order',
    params: {
      instruction: 'Put the four parts of one review in the order they happen.',
      items: [
        { id: 'recall', text: 'Try to bring the answer back from memory', why: 'The effort of recalling is what strengthens the memory, so it comes before any help.' },
        { id: 'check', text: 'Compare it with the full answer', why: 'Feedback only helps once there is an attempt to compare it with.' },
        { id: 'rate', text: 'Say how well you knew it', why: 'The rating needs both the attempt and the comparison.' },
        { id: 'book', text: 'The next review is booked, sooner or later', why: 'How far away it is depends on the rating.' },
      ],
    },
    prediction_gate: 'In a review, which comes first: seeing the answer, or trying to recall it? Say why you think so.',
    explain_prompt: 'Why would swapping the first two parts make the review weaker?',
    retrieval_prompts: ['w4a', 'w4b'],
    text_alternative:
      'A list of four parts of one review, in a mixed-up order. Each has a button to move it up and a button to move it down. Put them in the order they happen, then have the order checked: each part is then marked as in place or not, with the reason it belongs where it does.',
  },
  contrast_toggle: {
    kind: 'widget',
    widget: 'contrast_toggle',
    params: {
      dimension: 'How you go over the material',
      a_label: 'Reading it again',
      b_label: 'Recalling it',
      rows: [
        { aspect: 'What you do', a_md: 'Read the page again from the top.', b_md: 'Close the page and write down what you remember.' },
        { aspect: 'How it feels', a_md: 'Smooth and familiar.', b_md: 'Slow, with gaps.' },
        { aspect: 'What it tells you', a_md: 'Very little: the page is doing the remembering.', b_md: 'Exactly what you can bring back, and what you can’t.' },
        { aspect: 'Time it takes', a_md: 'A few minutes.', b_md: 'A few minutes.' },
      ],
    },
    prediction_gate: 'Two people spend the same five minutes on a page. One reads it again; the other closes it and writes down what they remember. Who will know more of it next week? Take a guess.',
    explain_prompt: 'Which rows changed when you flipped the switch, and which one stayed the same? Say why that matters.',
    retrieval_prompts: ['w5a', 'w5b'],
    text_alternative:
      'A table that compares two ways of going over a page: reading it again, and recalling it. A switch flips the whole table from one way to the other. Each row is one aspect, such as what you do or how it feels, and is marked as changing or staying the same.',
  },
  worked_example_stepper: {
    kind: 'widget',
    widget: 'worked_example_stepper',
    params: {
      stem_md: 'What is **15% of 80**?',
      steps: [
        { id: 'k1', ask: 'Which easy percentage would you find first?', step_md: 'Find 10%: 80 ÷ 10 = 8.', why_md: 'Ten percent is one tenth, so divide by ten.' },
        { id: 'k2', ask: 'How can you get the remaining part from what you now have?', step_md: 'Halve it for 5%: 8 ÷ 2 = 4.', why_md: 'Five percent is half of ten percent.' },
        { id: 'k3', ask: 'What do you do with the two parts?', step_md: 'Add them: 8 + 4 = 12.', why_md: 'Fifteen percent is ten percent plus five percent.' },
      ],
      result_md: 'So 15% of 80 is **12**.',
    },
    prediction_gate: 'Before any steps: how would you start working out a percentage like this in your head? A rough plan is enough.',
    explain_prompt: 'Why does splitting the percentage into easy parts give the right answer?',
    retrieval_prompts: ['w6a', 'w6b'],
    text_alternative:
      'A percentage problem solved in three steps. Each step is hidden behind a question about what should come next. Type a guess, or leave it empty, and the step appears with the reason it is allowed. The result is shown after the last step.',
  },
  state_stepper: {
    kind: 'widget',
    widget: 'state_stepper',
    params: {
      columns: ['Number read', 'Running total'],
      steps: [
        { label: 'Start', values: ['none yet', '0'], note_md: 'Nothing has been read, so the total starts at zero.' },
        { label: 'Read the first number', values: ['4', '4'], note_md: 'The total takes in the 4.' },
        { label: 'Read the second number', values: ['7', '11'], note_md: 'The new number is added to what was already there.' },
        { label: 'Read the third number', values: ['2', '13'], note_md: 'Only the total carries over from step to step.' },
        { label: 'Nothing left to read', values: ['none left', '13'], note_md: 'The total is the answer.' },
      ],
    },
    prediction_gate: 'To add up a list of numbers one at a time, what is the one thing you have to keep in mind between numbers?',
    explain_prompt: 'In your own words: what changes at every step, and what is thrown away?',
    retrieval_prompts: ['w7a', 'w7b'],
    text_alternative:
      'A table that follows a running total while three numbers are read one after another. Buttons step forward and back. At each step the table shows the number just read and the total so far, with the value that changed marked, and a line saying what happened.',
  },
  concept_minimap: {
    kind: 'widget',
    widget: 'concept_minimap',
    params: { focus: 'n1', note_md: 'This idea is the ground the next ones stand on.' },
    prediction_gate: 'Before you look at the map: which idea you already know do you think this one leans on most?',
    explain_prompt: 'Pick one idea that comes after this one. How do you think this one helps with it?',
    retrieval_prompts: ['w8a', 'w8b'],
    text_alternative:
      'A small map with this idea in the middle. The ideas it builds on are listed before it, and the ideas that build on it after it. Each one is labeled with how far along you are with it.',
  },
};

export const WIDGET_FIXTURE_LIST: WidgetAsset[] = Object.values(WIDGET_FIXTURES);

/** A small course map for drawing the minimap fixture outside a lesson. */
export const MINIMAP_FIXTURE_MAP: MinimapNode[] = [
  { key: 'n0', title: 'Counting in tens', state: 'mastered', requires: [] },
  { key: 'n9', title: 'Fractions as parts of a whole', state: 'decaying', requires: [] },
  { key: 'n1', title: 'What a percentage is', state: 'learning', requires: ['n0', 'n9'] },
  { key: 'n2', title: 'The percent sign', state: 'frontier', requires: ['n1'] },
  { key: 'n3', title: 'Finding a percentage of a number', state: 'untouched', requires: ['n1'] },
];
