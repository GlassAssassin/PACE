import { describe, expect, it } from 'vitest';
import { demoLesson } from '../../../ai/src/demoContent';
import { currentCapabilities } from '../catalog';
import type { Exercise } from '../content/exercise';
import { checkLesson, hintLeaks, hintNamesOption, lessonToolResults, type LessonCheckContext } from './checks';
import { lessonOutput, type LessonOutput, type Segment } from './schema';

const NODES = [
  { id: 'n1', title: 'What a percentage is', kind: 'concept', probe: 'What does percent mean?', practice: null },
  { id: 'n2', title: 'The percent sign', kind: 'fact', probe: 'What is the sign for percent?', practice: null },
  { id: 'n3', title: 'Find a percentage of a number', kind: 'procedure', probe: 'What is 20% of 150?', practice: { variant_template: null } },
];
const PLAN = [
  { node_id: 'n1', sequencing: 'example_first', primary_format: 'visual', ladder_start: null, feedback_condition: 'hint_ladder' },
  { node_id: 'n2', sequencing: 'example_first', primary_format: 'text', ladder_start: null, feedback_condition: 'hint_ladder' },
  { node_id: 'n3', sequencing: 'example_first', primary_format: 'text', ladder_start: 'L1', feedback_condition: 'hint_ladder' },
] as const;

const lesson = (): LessonOutput => lessonOutput.parse(demoLesson({ lesson: { id: 'les1' }, nodes: NODES, teaching_plan: PLAN }));
const context = (overrides: Partial<LessonCheckContext> = {}): LessonCheckContext => ({
  lessonKey: 'les1',
  nodes: [
    { key: 'n1', kind: 'concept', hasTemplate: false },
    { key: 'n2', kind: 'fact', hasTemplate: false },
    { key: 'n3', kind: 'procedure', hasTemplate: false },
  ],
  plan: [...PLAN],
  capabilities: currentCapabilities(),
  ...overrides,
});
const problems = (change: (l: LessonOutput) => void, ctx = context()): string => {
  const l = lesson();
  change(l);
  return checkLesson(l, ctx).join('\n');
};
const segment = <K extends Segment['kind']>(l: LessonOutput, node: string, kind: K) => l.segments.find((s) => s.node_id === node && s.kind === kind) as Extract<Segment, { kind: K }>;
const exerciseOf = (l: LessonOutput, node: string, kind: 'practice' | 'verify'): Exercise => {
  const id = segment(l, node, kind).exercise_ids[0]!;
  return l.exercises.find((e) => e.id === id)! as Exercise;
};
const dropSegment = (l: LessonOutput, node: string, kind: Segment['kind']) => {
  l.segments = l.segments.filter((s) => !(s.node_id === node && s.kind === kind));
};

describe('hintLeaks', () => {
  it('finds an answer of four or more characters inside a hint', () => {
    expect(hintLeaks('Remember: the answer is **Photosynthesis**.', 'photosynthesis')).toBe(true);
    expect(hintLeaks('Think about how plants make food.', 'photosynthesis')).toBe(false);
  });

  it('finds a numeric answer only as a whole number', () => {
    expect(hintLeaks('So the tip is £8.10.', '£8.10')).toBe(true);
    expect(hintLeaks('Ten percent of £45 is £4.50.', '£8.10')).toBe(false);
    expect(hintLeaks('Start from 120 and halve it.', '12')).toBe(false);
    expect(hintLeaks('You should get 12 in the end.', '12')).toBe(true);
    expect(hintLeaks('Halve it once: 30.5 is not it.', '30')).toBe(false);
    // Negative answers, fractions and ranges: the minus sign and the slash must not break the pattern.
    expect(hintLeaks('The slope is -4.', '-4')).toBe(true);
    expect(hintLeaks('Count the rise, then the run.', '-4')).toBe(false);
    expect(hintLeaks('So you get -12 in the end.', '-12')).toBe(true);
    expect(hintLeaks('The slope comes to 3/4.', '3/4')).toBe(true);
  });

  it('skips answers too short to match on purpose', () => {
    expect(hintLeaks('Is it a or b?', 'a')).toBe(false);
    expect(hintLeaks('The verb ser is irregular.', 'ser')).toBe(false);
    expect(hintLeaks('Count up to 7.', '7')).toBe(false);
    expect(hintLeaks('Split the bill into 2 parts first.', '2')).toBe(false);
  });

  it('catches a one-digit answer where the hint announces it', () => {
    expect(hintLeaks('The answer is 7.', '7')).toBe(true);
    expect(hintLeaks('So 14 / 2 = 7', '7')).toBe(true);
    expect(hintLeaks('Halve it and you get **7**.', '7')).toBe(true);
    expect(hintLeaks('That gives 70, not the final figure.', '7')).toBe(false);
  });

  it('catches a hint that names a correct option', () => {
    expect(hintNamesOption('The answer is b.', ['b'])).toBe(true);
    expect(hintNamesOption('Pick option C here.', ['c'])).toBe(true);
    expect(hintNamesOption('Compare option a with what you know about b.', ['b'])).toBe(false);
    expect(hintNamesOption('Choose between the options by checking the units.', ['b'])).toBe(false);
    expect(hintNamesOption('So choose (b).', ['b'])).toBe(true);
    // The letter "a" is also a word: only explicit wording counts.
    expect(hintNamesOption('Choose a strategy to compare the fractions.', ['a'])).toBe(false);
    expect(hintNamesOption('The answer is a fraction of the total.', ['a'])).toBe(false);
    expect(hintNamesOption('Pick a number between the two.', ['a'])).toBe(false);
    expect(hintNamesOption('The answer is a.', ['a'])).toBe(true);
    expect(hintNamesOption('Look again at option a', ['a'])).toBe(true);
  });
});

describe('checkLesson', () => {
  it('accepts the sample lesson for a concept, a fact and a procedure', () => {
    expect(checkLesson(lesson(), context())).toEqual([]);
  });

  it('accepts a procedure whose template came with the course map', () => {
    const l = lessonOutput.parse(demoLesson({ lesson: { id: 'les1' }, nodes: [{ ...NODES[2], practice: { variant_template: {} } }], teaching_plan: PLAN }));
    expect(l.variant_templates).toEqual([]);
    expect(checkLesson(l, context({ nodes: [{ key: 'n3', kind: 'procedure', hasTemplate: true }] }))).toEqual([]);
  });

  it.each<[string, (l: LessonOutput) => void, string]>([
    ['the wrong lesson id', (l) => (l.lesson_id = 'les9'), 'lesson_id: expected "les1"'],
    ['a segment for a node outside the lesson', (l) => (l.segments[0]!.node_id = 'n9'), '"n9" is not a node of this lesson'],
    ['an explanation before the prediction', (l) => l.segments.reverse(), 'must open with open_gap, then predict'],
    ['a node with no prediction', (l) => dropSegment(l, 'n1', 'predict'), 'needs exactly one predict segment, found 0'],
    ['a node with no verify item', (l) => dropSegment(l, 'n1', 'verify'), 'must end with verify, then close'],
    ['a concept with no hint ladder', (l) => dropSegment(l, 'n1', 'struggle'), 'a concept needs a struggle segment'],
    ['a concept with no self-explanation', (l) => dropSegment(l, 'n1', 'self_explain'), 'a concept needs a self_explain segment'],
    ['a fact with no explanation', (l) => dropSegment(l, 'n2', 'resolve'), 'needs a resolve segment'],
    ['a node with no practice', (l) => dropSegment(l, 'n2', 'practice'), 'needs a practice segment before verify'],
    ['a procedure with no ladder', (l) => (segment(l, 'n3', 'practice').ladder = null), "a procedure's first practice segment needs a ladder"],
    ['a ladder that starts on the wrong rung', (l) => (segment(l, 'n3', 'practice').ladder!.start = 'L3'), 'the teaching plan says "L1"'],
    ['a ladder whose key step does not exist', (l) => (segment(l, 'n3', 'practice').ladder!.principle_step_id = 'w9'), '"w9" is not one of the steps'],
    ['the wrong primary format', (l) => (segment(l, 'n2', 'resolve').format = 'visual'), 'the teaching plan says "text"'],
    ['a visual explanation with no diagram', (l) => (segment(l, 'n1', 'resolve').assets = []), 'the visual format needs a mermaid or svg asset'],
    ['a concept with no second format', (l) => (segment(l, 'n1', 'resolve').alt_explanations = []), 'a concept needs one explanation in a different format'],
    ['a fact with no memory hook', (l) => (segment(l, 'n2', 'resolve').memory_hook_md = null), 'a fact needs a memory hook'],
    ['a diagram with no description', (l) => (segment(l, 'n1', 'resolve').assets[0]!.alt_text = null), 'a mermaid asset needs alt_text'],
    ['hints out of order', (l) => segment(l, 'n1', 'struggle').hints.reverse(), 'needs exactly four rungs, H1 to H4 in order'],
    ['a hint ladder attached to the wrong segment', (l) => (segment(l, 'n1', 'struggle').for_segment_id = segment(l, 'n1', 'resolve').id), "must name this node's predict segment"],
    ['a practice item with too few hints', (l) => exerciseOf(l, 'n1', 'practice').hints.pop(), 'needs exactly four rungs'],
    ['a verify item with hints', (l) => (exerciseOf(l, 'n1', 'verify').hints = [{ rung: 'H1', text_md: 'A nudge.' }]), 'a verify item has no hints'],
    ['a verify item that is a menu', (l) => {
      const [practiceId, verifyId] = [exerciseOf(l, 'n1', 'practice').id, exerciseOf(l, 'n1', 'verify').id];
      segment(l, 'n1', 'verify').exercise_ids = [practiceId];
      segment(l, 'n1', 'practice').exercise_ids = [verifyId];
    }, 'a verify item must be free_recall, never a menu'],
    ['an exercise nothing uses', (l) => (segment(l, 'n2', 'practice').exercise_ids = []), 'no practice or verify segment uses this exercise'],
    ['an exercise used twice', (l) => segment(l, 'n1', 'verify').exercise_ids.push(segment(l, 'n1', 'practice').exercise_ids[0]!), 'is already used by segment'],
    ['an exercise on the wrong node', (l) => (exerciseOf(l, 'n1', 'practice').node_id = 'n2'), 'expected "n1", the node of segment'],
    ['an exercise id that does not exist', (l) => segment(l, 'n1', 'practice').exercise_ids.push('e99'), 'there is no exercise "e99"'],
    ['an open item with two core criteria', (l) => exerciseOf(l, 'n1', 'verify').rubric.forEach((r) => (r.core = true)), 'exactly one criterion must be core, found 2'],
    ['an open item with no rubric', (l) => (exerciseOf(l, 'n3', 'verify').rubric = []), 'an open item needs a rubric'],
    ['a hint that gives the answer away', (l) => (exerciseOf(l, 'n2', 'practice').hints[3]!.text_md = 'It starts with P: Personalized.'), 'the hint contains the answer ("Personalized")'],
    ['a hint that states the number', (l) => (exerciseOf(l, 'n3', 'practice').hints[2]!.text_md = 'You should land on 30.'), 'the hint contains the answer ("30")'],
    ['a hint that names the right option', (l) => (exerciseOf(l, 'n1', 'practice').hints[3]!.text_md = 'Honestly, the answer is a.'), 'the hint names a correct option'],
    ['a review item that shares an exercise id', (l) => (l.review_items[0]!.id = l.exercises[0]!.id), 'is also an exercise id'],
    ['nodes taught out of the planned order', (l) => (l.segments = [...l.segments.filter((s) => s.node_id !== 'n1'), ...l.segments.filter((s) => s.node_id === 'n1')]), 'teach the nodes one after another in the planned order (n1, n2, n3)'],
    ['nodes interleaved with each other', (l) => {
      const close = l.segments.findIndex((s) => s.node_id === 'n1' && s.kind === 'close');
      const [moved] = l.segments.splice(close, 1);
      l.segments.push(moved!);
    }, "keeping each node's segments together"],
    ['a procedure that explains itself before the first practice', (l) => {
      const at = l.segments.findIndex((s) => s.node_id === 'n3' && s.kind === 'practice');
      l.segments.splice(at, 0, { id: 'sx', node_id: 'n3', kind: 'self_explain', prompt_md: 'Why does it work?', model_answer_md: 'Because ten percent is a tenth.', est_minutes: 1 });
    }, 'a procedure explains nothing before the first practice (found self_explain)'],
    ['a procedure with no template and no fallback', (l) => (l.variant_templates = []), 'n3 has no variant template yet'],
    ['a broken template', (l) => (l.variant_templates[0]!.template!.answer.expr = 'n * q'), 'variant_templates.n3: Answer expr reads unknown name "q"'],
    ['a null template with no reason', (l) => (l.variant_templates[0] = { node_id: 'n3', template: null, null_reason: ' ' }), 'a null template needs a null_reason'],
    ['a node with no review item', (l) => (l.review_items = l.review_items.filter((r) => r.node_id !== 'n2')), 'n2 needs at least one review item'],
    ['a review item with no question', (l) => (l.review_items.find((r) => r.node_id === 'n1')!.prompt_md = null), 'a prompt review item needs its question'],
    ['a templated procedure reviewed only by a fixed question', (l) => {
      const r = l.review_items.find((x) => x.node_id === 'n3')!;
      r.source = 'prompt';
      r.prompt_md = 'What is 10% of 90?';
      r.rubric = [{ id: 'c1', criterion: 'method', points: 1, core: true }];
    }, 'one of its review items must use source "variant_template"'],
    ['a link outside the allowlist', (l) => (segment(l, 'n1', 'connect').content_md = 'See [this page](https://example.com/percent) and https://en.wikipedia.org/wiki/Percentage.'), 'remove https://example.com/percent'],
  ])('rejects %s', (_name, change, expected) => {
    expect(problems(change)).toContain(expected);
  });

  it('does not call it a leak when the answer is already in the question', () => {
    const cloze = (hint: string) => (l: LessonOutput) => {
      const old = exerciseOf(l, 'n1', 'practice');
      const hints = old.hints.map((h, i) => (i === 0 ? { ...h, text_md: hint } : h));
      l.exercises[l.exercises.indexOf(old)] = {
        ...old,
        options: undefined,
        type: 'cloze',
        prompt_md: '60% = {{b1}}/100 = {{b2}} (as a decimal)',
        answer: { blanks: [{ id: 'b1', accept: ['60'] }, { id: 'b2', accept: ['0.6', '0.60'] }] },
        hints,
        distractor_feedback: [],
      } as unknown as Exercise;
    };
    // "60" is in the question itself, so a hint may say it.
    expect(problems(cloze('Think of 60% as 60 shaded squares on a 100-square.'))).toBe('');
    // The decimal is not in the question, so a hint may not.
    expect(problems(cloze('Sixty hundredths is written 0.60.'))).toContain('the hint contains the answer ("0.60")');
  });

  it('allows links to allowlisted sites', () => {
    expect(problems((l) => (segment(l, 'n1', 'connect').content_md = 'See https://en.wikipedia.org/wiki/Percentage.'))).toBe('');
  });

  it('checks the keys of closed exercises', () => {
    const mcq = (l: LessonOutput) => exerciseOf(l, 'n1', 'practice') as Extract<Exercise, { type: 'mcq' }>;
    expect(problems((l) => (mcq(l).answer.option_ids = ['z']))).toContain('"z" is not one of the options');
    expect(problems((l) => (mcq(l).distractor_feedback[0]!.option_id = 'a'))).toContain('"a" is a correct option');
    expect(problems((l) => (mcq(l).options[1]!.id = 'a'))).toContain('options: the id "a" is used twice');
  });

  it('refuses an exercise id that would be mistaken for a ladder step or split a step name', () => {
    expect(problems((l) => (exerciseOf(l, 'n1', 'practice').id = 'ladder'))).toContain('"ladder" can\'t be an exercise id');
    expect(problems((l) => (exerciseOf(l, 'n1', 'practice').id = 'p.1'))).toContain('"p.1" can\'t be an exercise id');
  });

  it('checks cloze blanks, orderings and matchings', () => {
    const swap = (l: LessonOutput, replacement: Record<string, unknown>) => {
      const old = exerciseOf(l, 'n1', 'practice');
      const i = l.exercises.indexOf(old);
      l.exercises[i] = { ...old, options: undefined, ...replacement } as unknown as Exercise;
    };
    const cloze = { type: 'cloze', prompt_md: 'One half is {{b1}} percent, a quarter is {{b3}}.', answer: { blanks: [{ id: 'b1', accept: ['fifty'] }, { id: 'b2', accept: ['25'] }] } };
    const text = problems((l) => swap(l, cloze));
    expect(text).toContain('the blank {{b2}} is missing from the prompt');
    expect(text).toContain("the prompt's {{b3}} has no answer");

    const items = [{ id: 'x', text_md: 'one' }, { id: 'y', text_md: 'two' }, { id: 'z', text_md: 'three' }];
    expect(problems((l) => swap(l, { type: 'ordering', items, answer: { order: ['x', 'y'] } }))).toContain('must list every item id exactly once');
    expect(problems((l) => swap(l, { type: 'ordering', items, answer: { order: ['z', 'x', 'y'] } }))).toBe('');

    const matching = { type: 'matching', left: items.slice(0, 2), right: items, answer: { pairs: [{ left: 'x', right: 'q' }, { left: 'x', right: 'y' }] } };
    const m = problems((l) => swap(l, matching));
    expect(m).toContain('"q" is not on the right');
    expect(m).toContain('every left item must be paired exactly once');
  });

  it('rejects svg that is more than shapes and text', () => {
    const bad = ['<svg><script>alert(1)</script></svg>', '<svg onload="x()"><rect/></svg>', '<svg><a href="https://example.com">x</a></svg>', '<svg><image xlink:href="x.png"/></svg>', '<svg><rect><animate attributeName="x" dur="1s"/></rect></svg>', '<svg><style>rect{fill:red}</style></svg>', 'not svg'];
    for (const content of bad) {
      const text = problems((l) => (segment(l, 'n1', 'resolve').assets = [{ kind: 'svg', content, alt_text: 'A picture', language: null }]));
      expect(text, content).toMatch(/svg (may contain shapes and text only|content must start with <svg)/);
    }
    // The standard namespace is part of every real SVG, and a gradient reference stays inside the picture.
    const good = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="5" height="5" fill="url(#g)"/><text x="1" y="9">50%</text></svg>';
    expect(problems((l) => (segment(l, 'n1', 'resolve').assets = [{ kind: 'svg', content: good, alt_text: 'A half-filled square', language: null }]))).toBe('');
  });

  it('accepts a procedure with three fallback instances instead of a template', () => {
    const instance = { stem_md: 'What is 10% of 70?', final_answer_md: '7', check_md: '' };
    const change = (count: number) => (l: LessonOutput) => {
      l.variant_templates = [{ node_id: 'n3', template: null, null_reason: 'Every instance needs its own wording.' }];
      segment(l, 'n3', 'practice').ladder!.fallback_instances = Array.from({ length: count }, () => instance);
      const r = l.review_items.find((x) => x.node_id === 'n3')!;
      Object.assign(r, { source: 'prompt', prompt_md: 'What is 10% of 90?', rubric: [{ id: 'c1', criterion: 'method', points: 1, core: true }] });
    };
    expect(problems(change(3))).toBe('');
    expect(problems(change(2))).toContain('give 3 fallback instances');
  });

  it('tells the reviewer what code already checked, with a sample from each template', () => {
    const results = lessonToolResults(lesson(), context());
    expect(results.variant_templates).toEqual([{ node_id: 'n3', samples_drawn: 20, all_valid: true, example: { stem: expect.stringMatching(/^What is \d+% of \d+\?$/), answer: expect.any(Number), steps: [{ label: 'Ten percent of the number', value: expect.any(Number) }, { label: 'Five percent of the number', value: expect.any(Number) }] } }]);
    expect(results.not_checked_by_code).toContain('rubric fairness');
  });
});
