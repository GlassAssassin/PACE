import { describe, expect, it } from 'vitest';
import type { TutorAskDto, TutorCardDto } from '../api';
import type { ChatEvent, ChatSession } from '../provider';
import type { ReviewCardInfo, ReviewItemView } from '../reviews/session';
import { generateVariant, type VariantTemplate } from '../variants/template';
import { WIDGET_FIXTURES } from '../widgets/fixtures';
import { runTutorTurn, WITHHELD_ARGS, type ToolOutcome, type TurnRecord, type TutorEvent } from './engine';
import type { LeakRules } from './leakFilter';
import { reviewAssistance, reviewLeakRules, reviewTutorContext, safeToShow, type ReviewTutorInput } from './reviewContext';
import { checkAddedItem } from './reviewItems';
import { checkToolCall, runMusicCheck, runResultForModel, signalsCorrectness, tutorNotationProblems, tutorWidgetAsset, type Assistance, type ToolArgs, type TutorToolCall } from './tools';

function scripted(replies: string[]): ChatSession & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    async *send(text: string): AsyncIterable<ChatEvent> {
      sent.push(text);
      for (const piece of (replies.shift() ?? 'Nothing more to say.').match(/.{1,6}/gs) ?? []) yield { type: 'text', text: piece };
      yield { type: 'turn_end', usage: { inputTokens: 1, outputTokens: 1 }, model: 'test-model' };
    },
    close() {},
  };
}

async function turn(chat: ChatSession, execute: (call: TutorToolCall, so: { shown: string }) => ToolOutcome | Promise<ToolOutcome>, opts: { assistance?: Assistance; rules?: LeakRules | null } = {}): Promise<{ events: TutorEvent[]; record: TurnRecord; text: string }> {
  const run = runTutorTurn({ chat, message: 'hello', assistance: opts.assistance ?? 'open', rules: opts.rules ?? null, execute });
  const events: TutorEvent[] = [];
  let next = await run.next();
  while (!next.done) {
    events.push(next.value);
    next = await run.next();
  }
  return { events, record: next.value, text: events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('') };
}

const tag = (name: string, args: unknown): string => `<tool name="${name}">${JSON.stringify(args)}</tool>`;
const contrast = WIDGET_FIXTURES.contrast_toggle;
const widgetArgs = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  widget: contrast.widget,
  params: contrast.params,
  prediction_gate: contrast.prediction_gate,
  explain_prompt: contrast.explain_prompt,
  retrieval_prompts: ['Which row stayed the same?', 'What does recalling tell you?'],
  text_alternative: contrast.text_alternative,
  ...over,
});
const notation = { clef: 'treble', key: 'C', meter: '4/4', tempo: 96, events: [{ notes: ['C4'], duration: 'q' }, { notes: ['E4'], duration: 'q' }, { notes: ['G4'], duration: 'h' }] };
const rubric = [
  { id: 'c1', criterion: 'Says a tenth is found by moving the decimal point', points: 2, core: true },
  { id: 'c2', criterion: 'Gives one example', points: 1, core: false },
];
const reviewItem = { prompt_md: 'From memory: how do you find a tenth of a number, and why does it work?', rubric };

/** One valid call of every tool that this part added, by name. */
const NEW_TOOLS: Record<string, unknown> = {
  confidence_pick: {},
  show_widget: widgetArgs(),
  play_notation: { notation, caption: 'Three notes going up.' },
  add_review_item: reviewItem,
  save_note: { note: 'Likes an example before the rule.' },
  speak: { text: 'Buenos días', language_code: 'es-ES', rate: 0.8 },
  open_sandbox: { language: 'python', code: 'print(6 * 7)\n', instructions_md: 'Change a number and run it again.' },
};
const RUN_CHECKS: unknown[] = [
  { kind: 'music_theory', call: 'interval_between("C4", "G4")' },
  { kind: 'code', language: 'python', code: 'print(6 * 7)' },
];

describe('the tutor’s tools: validation and the assistance state', () => {
  it.each(Object.entries(NEW_TOOLS))('accepts a valid %s when help is open', (name, args) => {
    expect(checkToolCall(name, args, 'open')).toMatchObject({ ok: true, call: { name } });
  });

  it.each(Object.entries(NEW_TOOLS))('refuses %s before the learner has answered, whatever its arguments', (name, args) => {
    expect(checkToolCall(name, args, 'after_grading')).toEqual({ ok: false, error: `"${name}" isn't allowed until the learner has answered this item.` });
  });

  it('refuses run_check for music and for code before the learner has answered, and accepts both after', () => {
    for (const args of RUN_CHECKS) {
      expect(checkToolCall('run_check', args, 'after_grading')).toMatchObject({ ok: false, error: expect.stringMatching(/until the learner has answered/) });
      expect(checkToolCall('run_check', args, 'open')).toMatchObject({ ok: true });
    }
  });

  it.each<[string, unknown]>([
    ['confidence_pick', { item_id: 'x'.repeat(41) }],
    ['show_widget', widgetArgs({ retrieval_prompts: ['only one'] })],
    ['show_widget', widgetArgs({ prediction_gate: '   ' })],
    ['show_widget', { widget: 'contrast_toggle' }],
    ['play_notation', { notation: { ...notation, tempo: 900 }, caption: 'Too fast.' }],
    ['play_notation', { notation: { ...notation, events: [{ notes: ['H4'], duration: 'q' }] }, caption: 'No such note.' }],
    ['play_notation', { abc: 'X:1\nK:C\nCEG', tempo_bpm: 96, caption: 'ABC text is not taken.' }],
    ['add_review_item', { prompt_md: 'short', rubric }],
    ['add_review_item', { prompt_md: reviewItem.prompt_md, rubric: [] }],
    ['add_review_item', { prompt_md: reviewItem.prompt_md, rubric: [{ id: 'bad id!', criterion: 'x', points: 1, core: true }] }],
    ['save_note', { note: 'x'.repeat(241) }],
    ['save_note', { note: '  ' }],
    ['run_check', { kind: 'music_theory', call: 'x'.repeat(201) }],
    ['run_check', { kind: 'code', language: 'bash', code: 'rm -rf /' }],
    ['run_check', { kind: 'code', language: 'python', code: 'x'.repeat(4001) }],
    ['run_check', { kind: 'math', expression: '1+1', code: 'print(1)' }],
    ['speak', { text: '   ', language_code: 'es' }],
    ['speak', { text: 'x'.repeat(301), language_code: 'es' }],
    ['speak', { text: 'Hola', language_code: 'Spanish (Spain)' }],
    ['speak', { text: 'Hola', language_code: 'es', rate: 3 }],
    ['speak', { text: 'Hola' }],
    ['open_sandbox', { language: 'bash', code: 'rm -rf /', instructions_md: 'Run it.' }],
    ['open_sandbox', { language: 'python', code: '', instructions_md: 'Run it.' }],
    ['open_sandbox', { language: 'python', code: 'x'.repeat(4001), instructions_md: 'Run it.' }],
    ['open_sandbox', { language: 'python', code: 'print(1)' }],
  ])('refuses %s with invalid arguments', (name, args) => {
    expect(checkToolCall(name, args, 'open')).toMatchObject({ ok: false });
  });

  it('takes a language tag the way browsers name voices, and fills in an everyday speaking rate', () => {
    for (const tag of ['es', 'pt-BR', 'zh-Hans-CN', 'yue-HK', 'es-419', 'de-CH-1901', 'sl-rozaj-biske']) expect(checkToolCall('speak', { text: 'x', language_code: tag }, 'open')).toMatchObject({ ok: true, call: { args: { language_code: tag, rate: 0.9 } } });
    for (const tag of ['e', 'english', 'es_ES', 'es-', 'es--ES', 'es-ES-ES', 'x-private', '../etc', `es-${'abcdefgh-'.repeat(5)}x`]) expect(checkToolCall('speak', { text: 'x', language_code: tag }, 'open')).toMatchObject({ ok: false });
  });

  it('takes code that is all quotes and line breaks, which doubles in size as JSON, and still caps what a tool may carry', () => {
    const code = '"\n'.repeat(2000);
    expect(JSON.stringify(code).length).toBeGreaterThan(8000);
    expect(checkToolCall('open_sandbox', { language: 'python', code, instructions_md: 'Run it.' }, 'open')).toMatchObject({ ok: true });
    expect(checkToolCall('run_check', { kind: 'code', language: 'python', code }, 'open')).toMatchObject({ ok: true });
    expect(checkToolCall('open_sandbox', { language: 'python', code: 'print(1)', instructions_md: 'Run it.', junk: 'y'.repeat(13_000) }, 'open')).toEqual({ ok: false, error: 'The arguments are too large.' });
  });

  it('gives a widget more room than other tools, and still caps it', () => {
    const big = widgetArgs({ text_alternative: 'x'.repeat(1100) });
    expect(JSON.stringify(big).length).toBeGreaterThan(2000);
    expect(checkToolCall('show_widget', big, 'open')).toMatchObject({ ok: true });
    expect(checkToolCall('show_widget', widgetArgs({ params: { junk: 'y'.repeat(13_000) } }), 'open')).toEqual({ ok: false, error: 'The arguments are too large.' });
  });
});

describe('a tool whose text gives a protected answer away', () => {
  const rules: LeakRules = { keys: ['mitochondria'], optionIds: [], visible: ['Which part of the cell releases energy?'] };

  it.each<[string, unknown]>([
    ['save_note', { note: 'The answer here is mitochondria.' }],
    ['add_review_item', { prompt_md: 'Why are mitochondria called the powerhouse of the cell?', rubric }],
    ['play_notation', { notation, caption: 'This is what mitochondria sound like.' }],
    ['show_widget', widgetArgs({ explain_prompt: 'Remember: it is the mitochondria.' })],
    ['confidence_pick', { item_id: 'mitochondria' }],
    ['run_check', { kind: 'code', language: 'python', code: 'print("mitochondria")' }],
    ['run_check', { kind: 'music_theory', call: 'note_name("mitochondria")' }],
  ])('refuses %s, runs nothing, and does not keep the arguments', async (name, args) => {
    const ran: string[] = [];
    const { record, events } = await turn(scripted([`One moment.\n${tag(name, args)}\nHave a go first.`]), (call) => (ran.push(call.name), { note: '' }), { assistance: 'after_grading', rules });
    expect(ran).toEqual([]);
    expect(record.tools).toEqual([{ name, args: WITHHELD_ARGS, ok: false, error: expect.stringMatching(/stated something the learner has not reached/) }]);
    expect(JSON.stringify(record)).not.toContain('mitochondria');
    expect(JSON.stringify(events)).not.toContain('mitochondria');
  });
});

describe('a turn that ends on a question for the learner’s window', () => {
  const ask: TutorAskDto = { id: 'ask1', kind: 'confidence' };

  it('ends the model’s turn at confidence_pick: nothing after the tag is shown, and no result is sent yet', async () => {
    const chat = scripted([`Before I say anything about that, one question.\n${tag('confidence_pick', {})}\nYou got it right!`]);
    const { events, record, text } = await turn(chat, () => ({ note: '', wait: ask }));
    expect(text).toBe('Before I say anything about that, one question.\n');
    expect(text).not.toMatch(/right/);
    // The model was not sent a result: only the learner has one.
    expect(chat.sent).toHaveLength(1);
    expect(events.filter((e) => e.type === 'ask')).toEqual([{ type: 'ask', ask }]);
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(record.awaiting).toEqual(ask);
    expect(record.tools).toEqual([{ name: 'confidence_pick', args: {}, ok: true, result: undefined }]);
    expect(record.toolErrors.join(' ')).toMatch(/after a tool that returns a result was not shown/);
  });

  it('hands the tool what the learner has been shown of the reply so far, so a pick after a verdict can be refused', async () => {
    const seen: string[] = [];
    const chat = scripted([`Not quite. How sure were you?\n${tag('confidence_pick', {})}\n`]);
    const { record } = await turn(chat, (_call, so) => {
      seen.push(so.shown);
      return signalsCorrectness(so.shown) ? { note: '', refused: 'you had already signaled how the answer did.' } : { note: '', wait: ask };
    });
    expect(seen).toEqual(['Not quite. How sure were you?\n']);
    expect(record.awaiting).toBeNull();
    expect(record.tools).toMatchObject([{ name: 'confidence_pick', ok: false }]);
    expect(record.toolErrors[0]).toMatch(/already signaled/);
  });

  it('counts the notes the app put under the reply as shown, and stops showing a reply once the learner has left the step', async () => {
    const seen: string[] = [];
    const chat = scripted([`Let me note that.\n${tag('save_note', { note: 'Your answer is correct.' })}\n${tag('confidence_pick', {})}\n`]);
    await turn(chat, (call, so) => {
      if (call.name === 'save_note') return { note: `Noted for next time: ${call.args.note}` };
      seen.push(so.shown);
      return signalsCorrectness(so.shown) ? { note: '', refused: 'already signaled' } : { note: '', wait: ask };
    });
    expect(seen).toEqual(['Let me note that.\n\nNoted for next time: Your answer is correct.']);
    expect(signalsCorrectness(seen[0]!)).toBe(true);

    // The learner leaves after the first sentence: the rest is read to its end, and none of it is shown or recorded.
    let pieces = 0;
    const run = runTutorTurn({ chat: scripted(['First sentence here. Second sentence, with the whole idea in it. Third.']), message: 'hello', assistance: 'open', rules: null, execute: () => ({ note: '' }), stillThere: () => ++pieces <= 3 });
    const events: TutorEvent[] = [];
    let next = await run.next();
    while (!next.done) {
      events.push(next.value);
      next = await run.next();
    }
    expect(events.filter((e) => e.type === 'text')).toHaveLength(3);
    expect(next.value.text).toBe('First sentence her');
    expect(next.value.ended).toBe('done');
    expect(next.value.toolErrors.join(' ')).toMatch(/moved to another step/);
  });

  it('waits for a tool that takes time, and draws what it shows', async () => {
    const card: TutorCardDto = { kind: 'review_item', id: 'i1', prompt_md: reviewItem.prompt_md, status: 'checking', reason: null };
    const chat = scripted([`I will bring that back.\n${tag('add_review_item', reviewItem)}\nIt joins your reviews once it is checked.`]);
    const { events, record, text } = await turn(chat, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { note: '', result: { id: 'i1' }, show: card };
    });
    expect(events.filter((e) => e.type === 'show')).toEqual([{ type: 'show', card }]);
    expect(text).toBe('I will bring that back.\nIt joins your reviews once it is checked.');
    expect(record.tools).toMatchObject([{ name: 'add_review_item', ok: true, result: { id: 'i1' } }]);
  });
});

describe('signalsCorrectness', () => {
  it.each(['That’s right.', "That's not quite it yet.", 'Yes, and why?', 'Correct!', 'Not quite. Look again.', 'You are very close.', 'Well done, now explain it.', 'Hmm. Nope, try again.', 'Exactly right.', 'Great, now the next part.', "You've got it."])('sees a verdict in %j', (text) => {
    expect(signalsCorrectness(text)).toBe(true);
  });

  it.each(['Before I say anything about that, one question.', 'What was your first step?', 'Tell me how you got there.', 'Which part is the right-hand side?', 'Close the bracket first, then tell me why.', 'Good question to ask yourself: what is a tenth?', 'How sure are you?', ''])('sees none in %j', (text) => {
    expect(signalsCorrectness(text)).toBe(false);
  });
});

describe('run_check for music and code', () => {
  it('works out a whitelisted music call, and refuses anything else as an error to report', () => {
    expect(runMusicCheck('interval_between("C4", "G4")')).toEqual({ ok: true, value: 'perfect fifth' });
    expect(runMusicCheck('chord_notes("D", "minor")')).toEqual({ ok: true, value: 'D F A' });
    expect(runMusicCheck('process.exit(1)')).toMatchObject({ ok: false });
    expect(runMusicCheck('interval_between("C4")')).toMatchObject({ ok: false });
    expect(runMusicCheck('constructor("x")')).toMatchObject({ ok: false });
  });

  it('tells the model what a snippet printed, and claims nothing about code that did not run', () => {
    expect(runResultForModel({ status: 'ok', stdout: '42\n', stderr: '' })).toEqual({ status: 'ran', stdout: '42\n' });
    expect(runResultForModel({ status: 'timeout', stdout: '', stderr: 'still going' })).toEqual({ status: 'stopped at the time limit', stdout: '', error_output: 'still going' });
    for (const status of ['unavailable', 'crashed'] as const) {
      const told = runResultForModel({ status, stdout: 'ignored', stderr: '' });
      expect(Object.keys(told)).toEqual(['error']);
      expect(String(told.error)).toMatch(/nothing is known/);
    }
  });
});

describe('show_widget and play_notation go through a lesson’s own checks', () => {
  const args = (over: Record<string, unknown> = {}) => widgetArgs(over) as ToolArgs<'show_widget'>;

  it('accepts every catalog fixture that needs no course map', () => {
    for (const fixture of Object.values(WIDGET_FIXTURES)) {
      const built = tutorWidgetAsset(args({ widget: fixture.widget, params: fixture.params, prediction_gate: fixture.prediction_gate, explain_prompt: fixture.explain_prompt, text_alternative: fixture.text_alternative }), fixture.widget === 'concept_minimap' ? fixture.params.focus : 'n1');
      expect(built, fixture.widget).toMatchObject({ ok: true, asset: { widget: fixture.widget } });
    }
  });

  it('refuses a widget that is not in the catalog, has the wrong params, breaks a sanity rule, or gives its own answer away', () => {
    expect(tutorWidgetAsset(args({ widget: 'iframe_embed' }), 'n1')).toEqual({ ok: false, error: '"iframe_embed" is not in the widget catalog.' });
    expect(tutorWidgetAsset(args({ params: { html: '<script>alert(1)</script>' } }), 'n1')).toMatchObject({ ok: false });
    const stepper = WIDGET_FIXTURES.worked_example_stepper;
    const leaky = args({ widget: stepper.widget, params: stepper.params, prediction_gate: `Guess first. (${stepper.params.result_md})` });
    expect(tutorWidgetAsset(leaky, 'n1')).toMatchObject({ ok: false, error: expect.stringMatching(/gives away/) });
    const map = WIDGET_FIXTURES.concept_minimap;
    expect(tutorWidgetAsset(args({ widget: map.widget, params: map.params }), 'some-other-node')).toMatchObject({ ok: false, error: expect.stringMatching(/params\.focus/) });
    const slider = WIDGET_FIXTURES.parameter_slider;
    const flat = structuredClone(slider.params);
    flat.sliders[0]!.min = flat.sliders[0]!.max;
    expect(tutorWidgetAsset(args({ widget: slider.widget, params: flat }), 'n1')).toMatchObject({ ok: false });
  });

  it('checks a notation the way a lesson’s notation is checked', () => {
    expect(tutorNotationProblems({ notation: notation as ToolArgs<'play_notation'>['notation'], caption: 'ok' })).toEqual([]);
    const tooLow = { ...notation, events: [{ notes: ['C1'], duration: 'q' }] } as ToolArgs<'play_notation'>['notation'];
    expect(tutorNotationProblems({ notation: tooLow, caption: 'x' }).length).toBeGreaterThan(0);
  });
});

describe('what the tutor is told beside a review question', () => {
  const template: VariantTemplate = {
    stem: 'What is {p}% of {n}?',
    params: [
      { name: 'p', type: 'int', min: 30, max: 30, step: 1, options: null },
      { name: 'n', type: 'int', min: 80, max: 80, step: 1, options: null },
    ],
    constraints: [],
    answer: { kind: 'math_expr', expr: 'tenth * p / 10', call: null, language: null, solution_code: null, tests: null },
    check_md: 'Find a tenth by moving the decimal point one place left.',
    steps: [{ name: 'tenth', label: 'A tenth of the number', expr: 'n / 10' }],
  };
  const card: ReviewCardInfo = {
    cardId: 'card1',
    skillId: 's1',
    skillTitle: 'Percentages',
    nodeKey: 'n1',
    nodeTitle: 'A tenth of a number',
    kind: 'concept',
    contentVersionId: 'v1',
    itemId: 'r1',
    source: 'prompt',
    prompt_md: 'Explain how to find a tenth of a number.',
    rubric: [{ id: 'c1', criterion: 'Moves the decimal point one place to the left', points: 2, core: true }],
    template: null,
    reteach_md: 'Dividing by ten shifts every digit one place to the right, which is the same as moving the decimal point one place left.',
    reteach_assets: [],
    memory_hook_md: 'Ten is one zero: one place.',
  };
  const item = (over: Partial<ReviewItemView> = {}): ReviewItemView => ({
    id: 'card1.1',
    skillId: 's1',
    skillTitle: 'Percentages',
    nodeTitle: 'A tenth of a number',
    attemptNo: 1,
    prompt_md: card.prompt_md!,
    input: 'text',
    phase: 'answer',
    response: null,
    confidence: null,
    result: null,
    reteach_md: null,
    reteach_assets: [],
    memory_hook_md: null,
    gradingError: null,
    ...over,
  });
  const input = (over: Partial<ReviewTutorInput> = {}): ReviewTutorInput => ({
    item: item(),
    card,
    variant: null,
    node: { key: 'n1', title: 'A tenth of a number', kind: 'concept', claim: 'A tenth of a number is that number with its decimal point moved one place to the left.' },
    scope: { in_scope: [], out_of_scope: [] },
    minutesElapsed: 3,
    notes: ['Likes an example first.'],
    ...over,
  });
  const SECRETS = ['decimal point', 'one place', 'Ten is one zero', 'Dividing by ten', 'criterion', 'rubric', 'claim', 'reteach', 'memory_hook', 'answer_key'];

  it.each(['answer', 'confidence', 'grading'] as const)('holds nothing that could be leaked while the question is in its %s phase', (phase) => {
    const now = input({ item: item({ phase, response: phase === 'answer' ? null : 'I move the point.', confidence: phase === 'grading' ? 70 : null }) });
    expect(reviewAssistance(now.item)).toBe('after_grading');
    const sent = JSON.stringify(reviewTutorContext(now, 'just_tell_me'));
    for (const secret of SECRETS) expect(sent, secret).not.toContain(secret);
    // Not even the learner's own answer goes: the tutor has no business weighing it before the grader does.
    expect(sent).not.toContain('I move the point');
    expect(reviewTutorContext(now, null)).toMatchObject({ place: 'review', exercise_state: { id: 'card1.1', type: 'free_recall', prompt_md: card.prompt_md, assistance: 'after_grading' }, lesson: { segment_kind: 'review', node: { title: 'A tenth of a number', kind: 'concept' }, alt_explanations: [] } });
  });

  it('keeps a question closed while its grade could not be worked out', () => {
    expect(reviewAssistance(item({ phase: 'grading', response: 'x', gradingError: 'Grading didn’t finish.' }))).toBe('after_grading');
  });

  it('opens up once the answer is graded: the grade, the idea and the explanation', () => {
    const graded = input({
      item: item({ phase: 'graded', response: 'You move the point.', confidence: 70, result: { grade: 'partial', feedbackLine: 'Right idea; say which way.', criteria: [{ criterion: card.rubric[0]!.criterion, status: 'partly' }], ungradableReason: null, answer_md: null, check_md: null, nextDueAt: null, growthLine: null, askAgain: false } }),
    });
    expect(reviewAssistance(graded.item)).toBe('open');
    expect(reviewLeakRules(graded)).toBeNull();
    expect(reviewTutorContext(graded, null)).toMatchObject({
      lesson: { node: { claim: graded.node.claim }, alt_explanations: [{ content_md: card.reteach_md }] },
      exercise_state: { assistance: 'open', learner_answer: 'You move the point.', last_grade: 'partial', last_feedback_line: 'Right idea; say which way.', memory_hook_md: card.memory_hook_md, asked_again_later: false },
      notes: ['Likes an example first.'],
    });
  });

  it('blocks the idea, the rubric and the explanation of a recall question in a reply', () => {
    const rules = reviewLeakRules(input())!;
    expect(rules.keys).toEqual([]);
    expect(rules.visible).toEqual([card.prompt_md]);
    expect(safeToShow('Move the decimal point one place to the left.', rules)).toBe(false);
    expect(safeToShow('Dividing by ten shifts every digit one place to the right.', rules)).toBe(false);
    expect(safeToShow('The question asks you to explain a method in your own words.', rules)).toBe(true);
    expect(safeToShow('anything at all', null)).toBe(true);
  });

  it('blocks the computed key and every step of a generated problem, and never sends them', () => {
    const variant = generateVariant(template, 'seed:card1.1');
    const now = input({ item: item({ prompt_md: variant.stem, input: 'number' }), card: { ...card, source: 'variant_template', template }, variant });
    const rules = reviewLeakRules(now)!;
    expect(variant.stem).toBe('What is 30% of 80?');
    // The final answer, and the value of the step the template names.
    expect(rules.keys).toEqual(['24', '8']);
    expect(safeToShow('The answer is 24.', rules)).toBe(false);
    expect(safeToShow('It comes to 24', rules)).toBe(false);
    expect(safeToShow('First find a tenth: that is 8.', rules)).toBe(false);
    expect(safeToShow('It asks for a percentage of 80.', rules)).toBe(true);
    const sent = JSON.stringify(reviewTutorContext(now, null));
    expect(sent).not.toContain('decimal point');
    expect(sent).not.toMatch(/"(?:answer|key|value|expr)[a-z_]*":/);
    expect(reviewTutorContext(now, null)).toMatchObject({ exercise_state: { type: 'worked_problem', prompt_md: 'What is 30% of 80?' } });
  });
});

describe('checkAddedItem', () => {
  const args = (over: Partial<ToolArgs<'add_review_item'>> = {}) => ({ ...reviewItem, ...over }) as ToolArgs<'add_review_item'>;

  it('passes a question with one core criterion', () => {
    expect(checkAddedItem(args(), [])).toEqual([]);
  });

  it('refuses a rubric without exactly one core criterion', () => {
    expect(checkAddedItem(args({ rubric: rubric.map((r) => ({ ...r, core: true })) }), [])[0]).toMatch(/exactly one criterion must be core/);
    expect(checkAddedItem(args({ rubric: rubric.map((r) => ({ ...r, core: false })) }), [])[0]).toMatch(/exactly one criterion must be core/);
  });

  it('refuses a question that states its own answer, is not a question, or links off the allowlist', () => {
    expect(checkAddedItem(args({ prompt_md: 'Remember this: Says a tenth is found by moving the decimal point. Explain it.' }), [])[0]).toMatch(/gives its own answer away/);
    expect(checkAddedItem(args({ prompt_md: 'A tenth of eighty is eight.' }), [])[0]).toMatch(/must ask the learner something/);
    expect(checkAddedItem(args({ prompt_md: 'What does [this page](https://evil.example/x) say about tenths?' }), [])[0]).toMatch(/only allowlisted sites/);
  });

  it('refuses a question already added, and a twenty-first in one skill', () => {
    expect(checkAddedItem(args(), [{ promptMd: `  ${reviewItem.prompt_md.toUpperCase()} `, status: 'checking' }])[0]).toMatch(/already been added/);
    // One that was turned down or removed may be asked for again.
    expect(checkAddedItem(args(), [{ promptMd: reviewItem.prompt_md, status: 'rejected' }, { promptMd: reviewItem.prompt_md, status: 'removed' }])).toEqual([]);
    const full = Array.from({ length: 20 }, (_, i) => ({ promptMd: `Question ${i}?`, status: 'scheduled' }));
    expect(checkAddedItem(args(), full)[0]).toMatch(/already has 20 added questions/);
  });
});
