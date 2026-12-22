// Demo-mode samples for "Procedures, extended" (Phase 3): template steps, an erroneous example and a
// second method to tell apart.
//
// The sample percentage method always has a template with steps: they are optional to enter, so every
// other sample course behaves as it did. A skill whose name mentions methods, procedures or working
// "step by step" also gets the rest: a second, easily confused method (what percentage one number is
// of another), an erroneous example on each of the two, and so a "which method fits?" set at the end
// of the second method's ladder. Any other skill gets the plain sample course, unchanged.

export const showsProcedures = (title: unknown): boolean => /\b(methods?|procedures?)\b|step[- ]by[- ]step/i.test(String(title ?? ''));

/** The steps of "find p% of n": ten percent, then five percent, and the answer built from the two. */
export const PERCENT_STEPS = {
  steps: [
    { name: 'tenth', label: 'Ten percent of the number', expr: 'n / 10' },
    { name: 'twentieth', label: 'Five percent of the number', expr: 'tenth / 2' },
  ],
  expr: 'tenth * floor(p / 10) + twentieth * (mod(p, 10) / 5)',
};

/** The second method: "What percentage of 20 is 7?". Its one step is the fraction; the answer is that times 100. */
export const SHARE_TEMPLATE = {
  params: [
    { name: 'whole', type: 'choice', min: null, max: null, step: null, options: ['20', '25', '50'] },
    { name: 'part', type: 'int', min: 1, max: 19, step: 1, options: null },
  ],
  constraints: [],
  stem: 'What percentage of {whole} is {part}?',
  answer: { kind: 'math_expr', expr: 'fraction * 100', call: null, language: null, solution_code: null, tests: null },
  check_md: 'Take that percentage of the whole. You should get the part back.',
  steps: [{ name: 'fraction', label: 'The part divided by the whole', expr: 'part / whole' }],
};

export const SHARE_TITLE = 'find what percentage one number is of another';
export const isShareNode = (node: any): boolean => String(node?.title ?? '').includes(SHARE_TITLE);

/** The course-map fields of the second method. `sibling` is the percentage method it is confused with. */
export function demoShareNodeFields(sibling: string): Record<string, unknown> {
  return {
    practice: {
      variant_template: SHARE_TEMPLATE,
      discriminates_from: [sibling],
      error_bank: [{ error: 'Dividing the whole by the part', misconception: 'Puts the larger number on top, whichever way the question asks' }],
    },
  };
}

/** What the sample lesson says for each of the two methods. The first is the wording the sample course always had. */
export const METHOD_TEXT = {
  percent: {
    predict: 'Before any help: what is 20% of 150? Take a guess.',
    practice: { prompt: 'What is 15% of 200? Show each step.', answer: '30', check: 'Divide by 200 and multiply by 100.' },
    verify: { prompt: 'What is 35% of 80? Show each step.', answer: '28', check: 'Divide by 80 and multiply by 100.' },
    method: 'method: builds the percentage from simpler ones',
    worked: {
      stem_md: 'What is 20% of 150?',
      steps: [
        { id: 'w1', step_md: 'Find one tenth: 150 divided by 10.', licensed_by_md: 'Ten percent is one tenth.' },
        { id: 'w2', step_md: 'Double it for twenty percent.', licensed_by_md: 'Twenty percent is two lots of ten percent.' },
      ],
      final_answer_md: '30',
    },
  },
  share: {
    predict: 'Before any help: what percentage of 50 is 20? Take a guess.',
    practice: { prompt: 'What percentage of 80 is 20? Show each step.', answer: '25', check: 'Take 25% of 80. You should get 20 back.' },
    verify: { prompt: 'What percentage of 25 is 9? Show each step.', answer: '36', check: 'Take 36% of 25. You should get 9 back.' },
    method: 'method: divides the part by the whole',
    worked: {
      stem_md: 'What percentage of 50 is 20?',
      steps: [
        { id: 'w1', step_md: 'Divide the part by the whole: 20 divided by 50 is 0.4.', licensed_by_md: 'A percentage says how big the part is next to the whole.' },
        { id: 'w2', step_md: 'Multiply by 100 to turn it into a percentage: 40.', licensed_by_md: 'Percent means out of a hundred.' },
      ],
      final_answer_md: '40',
    },
  },
} as const;

const hints = (second: string, third: string, fourth: string) => [
  { rung: 'H1', text_md: 'Read each line and ask: does it follow from the line before it?' },
  { rung: 'H2', text_md: second },
  { rung: 'H3', text_md: third },
  { rung: 'H4', text_md: fourth },
];

/**
 * The erroneous example for a sample method, built on the first entry of its error bank. The first
 * method's wrong step is put right with a number (code checks it); the second's in words (the blind
 * grader reads it against the rubric), so Demo mode shows both.
 */
export function demoErroneous(node: any, id: string, shared: Record<string, unknown>): Record<string, unknown> {
  if (isShareNode(node)) {
    return {
      ...shared,
      id,
      type: 'erroneous_example',
      prompt_md: 'What percentage of 40 is 10?',
      steps: [
        { id: 'x1', step_md: 'Pick out the two numbers: the part is 10 and the whole is 40.', wrong: false },
        { id: 'x2', step_md: 'Divide the whole by the part: 40 ÷ 10 = 4.', wrong: true },
        { id: 'x3', step_md: 'Multiply by 100 to turn it into a percentage: 4 × 100 = 400.', wrong: false },
        { id: 'x4', step_md: 'So 10 is 400% of 40.', wrong: false },
      ],
      answer: { error_no: 1, fix_md: 'Divide the part by the whole: 10 ÷ 40 = 0.25.', fix_value: null },
      rubric: [
        { id: 'c1', criterion: 'Divides the part by the whole, not the whole by the part', points: 2, core: true },
        { id: 'c2', criterion: 'Gets 0.25 for the division', points: 1, core: false },
      ],
      hints: hints('Think about which number is the part and which is the whole.', 'Look at the division: which number is being divided, and by which?', 'Work out the fraction yourself, then compare it with the solution.'),
      explanation_md: 'The part goes on top: 10 out of 40. Dividing the whole by the part answers a different question, how many times the part fits into the whole.',
    };
  }
  return {
    ...shared,
    id,
    type: 'erroneous_example',
    prompt_md: 'What is 30% of 120?',
    steps: [
      { id: 'x1', step_md: 'Thirty percent means 30 out of every 100.', wrong: false },
      { id: 'x2', step_md: 'Find one percent of 120: 120 ÷ 30 = 4.', wrong: true },
      { id: 'x3', step_md: 'Take thirty lots of one percent: 4 × 30 = 120.', wrong: false },
      { id: 'x4', step_md: 'So 30% of 120 is 120.', wrong: false },
    ],
    answer: { error_no: 1, fix_md: 'Find one percent of 120: 120 ÷ 100 = 1.2.', fix_value: 1.2 },
    rubric: [],
    hints: hints('Think about what one percent means: one part out of how many?', 'Look at each division: what is being divided, and by what?', 'Work out one percent of the number yourself, then compare it with the solution.'),
    explanation_md: 'One percent is one hundredth, so you divide by 100 whatever the percentage is. Dividing by 30 gives one thirtieth of the number instead.',
  };
}

/**
 * The demo verifier's blind solve of an erroneous example. It is not told which step is wrong: it
 * reads the divisions in the steps and finds the one that does not fit the question. Null for any
 * other item.
 */
export function demoErroneousSolution(item: any): string | null {
  if (item?.type !== 'erroneous_example') return null;
  const steps: { id: string; text_md: string }[] = item.steps ?? [];
  const division = (text: string) => /(\d+(?:\.\d+)?)\s*[\u00f7/]\s*(\d+(?:\.\d+)?)/.exec(text);
  const share = /What percentage of (\d+(?:\.\d+)?) is (\d+(?:\.\d+)?)/.exec(item.prompt_md ?? '');
  for (const step of steps) {
    const d = division(step.text_md);
    if (!d) continue;
    const [top, bottom] = [Number(d[1]), Number(d[2])];
    if (share) {
      // The part goes on top, the whole underneath.
      const [whole, part] = [Number(share[1]), Number(share[2])];
      if (top !== part || bottom !== whole) return `${step.id}\nDivide the part by the whole: ${part} ÷ ${whole} = ${part / whole}.`;
    } else if (/one percent/i.test(step.text_md) && bottom !== 100) {
      // One percent of a number is that number divided by 100.
      return `${step.id}\n${top / 100}`;
    }
  }
  return `${steps[0]?.id ?? ''}\nNo wrong step found.`;
}

/** The demo verifier's working of "What percentage of 25 is 9?". Null when the question is not of that kind. */
export function demoShareAnswer(prompt: string): string | null {
  const m = /What percentage of (\d+(?:\.\d+)?) is (\d+(?:\.\d+)?)/.exec(prompt);
  return m ? String((Number(m[2]) / Number(m[1])) * 100) : null;
}
