// The two other designs of the written "Need more information" check (Part 2m): a short explanation shown one way
// or the other between a practice problem and a question from memory. What each may be written on, what the model
// may write for it, how a review may correct it, and the rule by which a result counts.
import { describe, expect, it } from 'vitest';
import type { ProbeDesignJson } from '@pace/db';
import { evaluate, type Observation } from './experiments';
import {
  bothHelpsMet,
  bothRecapsNeeded,
  checkProbe,
  choosePair,
  coldAnswerRight,
  comparisonMet,
  designFor,
  designOf,
  explanationShown,
  hasExplanation,
  PAIR_NEEDS,
  probeAsLesson,
  probeBlocked,
  probeOutput,
  probeOutputOf,
  probeStratum,
  PROBE_RULES,
  PROBE_TRAITS,
  recapHoldMs,
  type PairCandidate,
  type ProbeOutput,
} from './probe';
import { applyProbePatches, checkProbeReview, PROBE_CHECKED_BY_CODE, probeCheckedByCode } from './probeTasks';

const DAY = 86_400_000;
const NOW = Date.parse('2030-03-01T12:00:00.000Z');
const sequencing: ProbeDesignJson = {
  kind: 'sequencing_pair',
  experiment: 'sequencing',
  arms: [
    { arm_id: 'a1', node_id: 'n1', condition: 'example_first' },
    { arm_id: 'a2', node_id: 'n2', condition: 'rule_first' },
  ],
};
const format: ProbeDesignJson = {
  kind: 'format_pair',
  experiment: 'format',
  arms: [
    { arm_id: 'a1', node_id: 'n1', condition: 'text' },
    { arm_id: 'a2', node_id: 'n2', condition: 'visual' },
  ],
};
const feedback = designFor(['n1', 'n2'], 'p1');

const RULE = 'To find a percentage of an amount, write the percentage as a fraction of one hundred and multiply the amount by it.';
const EXAMPLE = 'Take 15% of 80. Fifteen percent is 15/100. Multiply: 80 times 15 is 1,200, and 1,200 divided by 100 is 12. So 15% of 80 is 12.';
const WORDS = 'A percentage is a share of one hundred. To take a percentage of an amount, cut the amount into a hundred equal parts and take as many parts as the percentage says. Cutting into a hundred is dividing by one hundred, and taking parts is multiplying.';
const PICTURE = { kind: 'mermaid', content: 'graph LR; A[The amount] --> B[One hundred equal parts] --> C[Take as many as the percentage]', alt_text: 'Three boxes in a row: the amount, cut into one hundred equal parts, of which as many are taken as the percentage says.', language: null };
const SOLUTION = 'Twenty percent is twenty out of every hundred. Write it as 20/100, multiply by 150, and the result is thirty.';
const MODEL = 'A quarter off means the price falls by 25 parts in every hundred, so a 60 pound coat falls by 15 pounds to 45.';
const shared = (node: string) => ({ node_id: node, difficulty: 4, assets: [], accept: [], distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 0.5 });

/** A check of either design that passes every rule; each test spoils one thing. */
function good(design: ProbeDesignJson): ProbeOutput {
  const teach = (condition: string) => (design.kind === 'sequencing_pair' ? { rule_md: RULE, example_md: EXAMPLE } : condition === 'visual' ? { content_md: 'A percentage of an amount, as three steps from left to right.', assets: [PICTURE] } : { content_md: WORDS, assets: [] });
  return probeOutput.parse({
    learner_intro_md: 'Need more information: two ideas about percentages, each with a practice problem, a short recap and one question from memory. It counts as practice too.',
    segments: design.arms.map((arm, i) => ({ ...arm, exercise_ids: [`p${i + 1}`, `c${i + 1}`], est_seconds: 90, teach: teach(arm.condition) })),
    exercises: design.arms.flatMap((arm, i) => [
      { ...shared(arm.node_id), id: `p${i + 1}`, type: 'short_answer', prompt_md: 'What is 20% of 150?', answer: { canonical: '30' }, rubric: [], hints: [], explanation_md: SOLUTION },
      {
        ...shared(arm.node_id),
        id: `c${i + 1}`,
        type: 'free_recall',
        prompt_md: 'From memory: a coat costs 60 pounds and is a quarter off. Say what it costs now and how you know.',
        answer: { model_answer_md: MODEL },
        rubric: [{ id: 'r1', criterion: 'Takes a quarter as 25 in every hundred', points: 1, core: true }],
        hints: [],
        explanation_md: '',
      },
    ]),
  });
}
const spoil = (design: ProbeDesignJson, change: (out: any) => void): string[] => {
  const out = good(design);
  change(out);
  return checkProbe(out, design);
};

describe('which question a check is for, and the two concepts it may use', () => {
  it('tosses the two ways of its own question, one each, and leaves the first design as it was', () => {
    for (const [experiment, kind, ways] of [
      ['sequencing', 'sequencing_pair', ['example_first', 'rule_first']],
      ['format', 'format_pair', ['text', 'visual']],
      ['feedback', 'feedback_pair', ['hint_ladder', 'worked_solution']],
    ] as const) {
      const design = designOf(experiment, ['n1', 'n2'], 'probe-1');
      expect([design.kind, design.experiment]).toEqual([kind, experiment]);
      expect(design.arms.map((a) => [a.arm_id, a.node_id])).toEqual([['a1', 'n1'], ['a2', 'n2']]);
      expect(design.arms.map((a) => a.condition).sort()).toEqual([...ways].sort());
      // The same check always gets the same toss.
      expect(designOf(experiment, ['n1', 'n2'], 'probe-1')).toEqual(design);
    }
    expect(designOf('feedback', ['n1', 'n2'], 'p9')).toEqual(designFor(['n1', 'n2'], 'p9'));
    expect([hasExplanation(sequencing), hasExplanation(format), hasExplanation(feedback)]).toEqual([true, true, false]);
  });

  it('is a fair coin across checks for each question', () => {
    for (const experiment of ['sequencing', 'format'] as const) {
      const first = Array.from({ length: 400 }, (_, i) => designOf(experiment, ['n1', 'n2'], `probe-${i}`).arms[0]!.condition);
      const share = first.filter((c) => c === first[0]).length / first.length;
      expect(share).toBeGreaterThan(0.4);
      expect(share).toBeLessThan(0.6);
    }
  });

  const candidate = (nodeKey: string, over: Partial<PairCandidate> = {}): PairCandidate => ({ nodeKey, kind: 'concept', levelId: 'L1', estMinutes: 20, learnedAt: NOW - 10 * DAY, order: Number(nodeKey.slice(1)), reviewed: true, shaky: false, live: true, ...over });

  it('uses only two concepts that both slipped at their last review, in the two designs with an explanation', () => {
    const firm = [candidate('n1'), candidate('n2'), candidate('n3', { shaky: true })];
    // The help after a miss is met on any concept, so that design takes a pair with one shaky concept, or none.
    expect(choosePair(firm, new Set(), NOW, PAIR_NEEDS.feedback)).not.toBeNull();
    expect(choosePair(firm, new Set(), NOW)).toEqual(choosePair(firm, new Set(), NOW, PAIR_NEEDS.feedback));
    // An explanation can only be told apart on concepts the learner will miss: one shaky concept is not a pair.
    expect(choosePair(firm, new Set(), NOW, PAIR_NEEDS.sequencing)).toBeNull();
    const two = [...firm, candidate('n4', { shaky: true })];
    expect(choosePair(two, new Set(), NOW, PAIR_NEEDS.sequencing)!.map((c) => c.nodeKey)).toEqual(['n3', 'n4']);
    // A concept a check has used is not used again, whatever design used it.
    expect(choosePair(two, new Set(['n4']), NOW, PAIR_NEEDS.sequencing)).toBeNull();
  });

  it('asks for a picture only where the course map says one fits both concepts', () => {
    const shaky = [candidate('n1', { shaky: true }), candidate('n2', { shaky: true, visual: true }), candidate('n3', { shaky: true })];
    expect(choosePair(shaky, new Set(), NOW, PAIR_NEEDS.sequencing)).not.toBeNull();
    expect(choosePair(shaky, new Set(), NOW, PAIR_NEEDS.format)).toBeNull();
    const fits = [...shaky, candidate('n4', { shaky: true, visual: true })];
    expect(choosePair(fits, new Set(), NOW, PAIR_NEEDS.format)!.map((c) => c.nodeKey)).toEqual(['n2', 'n4']);
    // A concept that fits a picture but was recalled in full is still not used.
    expect(choosePair([candidate('n1', { visual: true }), candidate('n2', { visual: true })], new Set(), NOW, PAIR_NEEDS.format)).toBeNull();
  });

  it('is not offered for a week after a written check of any design was skipped', () => {
    const facts = { hasProfile: true, mode: 'standard' as const, focusProfile: false, now: NOW };
    expect([...PROBE_TRAITS].sort()).toEqual(['feedback_style', 'format_mix', 'sequencing']);
    for (const traitId of PROBE_TRAITS) {
      const skipped = (daysAgo: number) => [{ traitId, outcome: 'skipped' as const, at: NOW - daysAgo * DAY, today: false }];
      expect(probeBlocked({ ...facts, history: skipped(6) })).toBe('skipped');
      expect(probeBlocked({ ...facts, history: skipped(8) })).toBeNull();
    }
    // The other kind of check, made of reviews, is skipped on its own account.
    expect(probeBlocked({ ...facts, history: [{ traitId: 'calibration', outcome: 'skipped', at: NOW - DAY, today: false }] })).toBeNull();
  });
});

describe('what the model may write for a check with an explanation', () => {
  it('accepts a check of either design that follows it', () => {
    expect(checkProbe(good(sequencing), sequencing)).toEqual([]);
    expect(checkProbe(good(format), format)).toEqual([]);
  });

  it('gives the practice problem no hints: it is answered once, and its working is shown at the end', () => {
    const hints = ['Think.', 'Write it as a fraction.', 'Multiply.', 'It is 30.'].map((text_md, i) => ({ rung: `H${i + 1}`, text_md }));
    expect(spoil(sequencing, (o) => (o.exercises[0].hints = hints)).join('\n')).toMatch(/p1\.hints: in a sequencing_pair check the practice problem has none/);
    expect(spoil(format, (o) => (o.exercises[2].hints = hints)).join('\n')).toMatch(/p2\.hints: in a format_pair check the practice problem has none/);
    // The worked solution is still needed: it is what is shown at the end.
    expect(spoil(sequencing, (o) => (o.exercises[0].explanation_md = 'Thirty.')).join('\n')).toMatch(/p1\.explanation_md: needs the worked solution/);
  });

  it('keeps the practice problem to what a first try can show: words, a few plain choices, and a short working', () => {
    expect(spoil(sequencing, (o) => (o.exercises[0].assets = [PICTURE])).join('\n')).toMatch(/p1\.assets: in a sequencing_pair check the practice problem has none/);
    expect(spoil(format, (o) => (o.exercises[0].prompt_md = 'x'.repeat(601))).join('\n')).toMatch(/p1\.prompt_md: at most 600 characters in a format_pair check; this is 601/);
    expect(spoil(sequencing, (o) => (o.exercises[2].explanation_md = 'y'.repeat(601))).join('\n')).toMatch(/p2\.explanation_md: at most 600 characters/);
    const asChoice = (options: { id: string; text_md: string }[]) => (o: any) => {
      for (const i of [0, 2]) Object.assign(o.exercises[i], { type: 'mcq', options, answer: { option_ids: ['a'] } });
    };
    const three = [{ id: 'a', text_md: 'Thirty' }, { id: 'b', text_md: 'Thirty-five' }, { id: 'c', text_md: 'Three' }];
    expect(spoil(sequencing, asChoice(three))).toEqual([]);
    // The learner's choice comes back as its words: two options with the same words could not be told apart.
    expect(spoil(sequencing, asChoice([...three, { id: 'd', text_md: ' Thirty ' }])).join('\n')).toMatch(/p1\.options: no two options may have the same words/);
    expect(spoil(sequencing, asChoice(Array.from({ length: 7 }, (_, i) => ({ id: `o${i}`.replace('o0', 'a'), text_md: `Choice ${i}` })))).join('\n')).toMatch(/p1\.options: at most 6 in a sequencing_pair check/);
    expect(spoil(sequencing, asChoice([{ id: 'a', text_md: 'z'.repeat(401) }, { id: 'b', text_md: 'No' }])).join('\n')).toMatch(/p1\.options: each at most 400 characters/);
  });

  it('refuses an arm with no explanation, half of one, or parts that belong to the other design', () => {
    expect(spoil(sequencing, (o) => delete o.segments[1].teach).join('\n')).toMatch(/segments\.1\.teach: a sequencing_pair arm needs its short explanation/);
    expect(spoil(sequencing, (o) => delete o.segments[0].teach.example_md).join('\n')).toMatch(/segments\.0\.teach: needs both rule_md and example_md/);
    expect(spoil(sequencing, (o) => (o.segments[0].teach.content_md = WORDS)).join('\n')).toMatch(/rule_md and example_md and nothing else/);
    expect(spoil(format, (o) => delete o.segments[0].teach.content_md).join('\n')).toMatch(/segments\.0\.teach: needs content_md/);
    expect(spoil(format, (o) => (o.segments[0].teach.rule_md = RULE)).join('\n')).toMatch(/a format_pair explanation is content_md/);
  });

  it('keeps each part to a size that can be read in half a minute, and the two explanations alike in length', () => {
    expect(spoil(sequencing, (o) => (o.segments[0].teach.rule_md = 'Multiply.')).join('\n')).toMatch(/rule_md: the rule must be 40 to 600 characters long; this is 9/);
    expect(spoil(sequencing, (o) => (o.segments[0].teach.example_md = 'x'.repeat(801))).join('\n')).toMatch(/example_md: the example must be 60 to 800 characters long/);
    const long = spoil(sequencing, (o) => (o.segments[1].teach.example_md = `${EXAMPLE} ${EXAMPLE} ${EXAMPLE}`.slice(0, 780)));
    expect(long.join('\n')).toMatch(/the two explanations must be about the same length/);
    expect(spoil(format, (o) => (o.segments[0].teach.content_md = 'Too short to explain anything.')).join('\n')).toMatch(/the explanation in words must be 150 to 1200 characters long/);
  });

  it('wants a real picture where a picture was assigned, and none where words were', () => {
    expect(spoil(format, (o) => (o.segments[1].teach.assets = [])).join('\n')).toMatch(/segments\.1\.teach\.assets: the arm shown as a picture needs exactly one mermaid or svg asset/);
    expect(spoil(format, (o) => (o.segments[1].teach.assets = [PICTURE, PICTURE])).join('\n')).toMatch(/needs exactly one mermaid or svg asset/);
    expect(spoil(format, (o) => (o.segments[1].teach.assets = [{ kind: 'code', content: 'x = 1', alt_text: null, language: 'python' }])).join('\n')).toMatch(/needs exactly one mermaid or svg asset/);
    expect(spoil(format, (o) => (o.segments[1].teach.assets = [{ ...PICTURE, alt_text: null }])).join('\n')).toMatch(/a mermaid asset needs alt_text/);
    // A long caption would be an explanation in words with a decoration beside it.
    expect(spoil(format, (o) => (o.segments[1].teach.content_md = WORDS + WORDS)).join('\n')).toMatch(/the caption of the picture must be 20 to 300 characters long/);
    expect(spoil(format, (o) => (o.segments[0].teach.assets = [PICTURE])).join('\n')).toMatch(/segments\.0\.teach\.assets: the arm explained in words has none/);
    // A drawing may hold shapes and text only, as anywhere in the app.
    expect(spoil(format, (o) => (o.segments[1].teach.assets = [{ kind: 'svg', content: '<svg><script>x</script></svg>', alt_text: 'A box.', language: null }])).join('\n')).toMatch(/svg may contain shapes and text only/);
  });

  it('refuses an explanation that holds the answer to the question from memory that follows it', () => {
    expect(spoil(sequencing, (o) => (o.segments[0].teach.example_md = `Take a coat. ${MODEL}`)).join('\n')).toMatch(/segments\.0\.teach: holds the model answer of the question from memory that follows it, word for word/);
    // Spacing and capitals do not hide a copy.
    expect(spoil(format, (o) => (o.segments[0].teach.content_md = `${WORDS}\n\n${MODEL.toUpperCase().replace(/ /g, '  ')}`)).join('\n')).toMatch(/holds the model answer/);
    // The picture's own words are read too.
    expect(spoil(format, (o) => (o.segments[1].teach.assets = [{ ...PICTURE, alt_text: MODEL }])).join('\n')).toMatch(/segments\.1\.teach: holds the model answer/);
    // The other concept's answer is not this explanation's business.
    expect(spoil(sequencing, (o) => (o.exercises[3].answer.model_answer_md = RULE))).not.toEqual([]);
    expect(spoil(sequencing, (o) => (o.exercises[1].answer.model_answer_md = 'A different answer that the recap of the first idea does not hold at all.'))).toEqual([]);
  });

  it('still holds every rule the first design has: the arm copied, two matched halves, three minutes', () => {
    expect(spoil(sequencing, (o) => (o.segments[0].condition = 'rule_first')).join('\n')).toMatch(/must copy the design's arm exactly/);
    expect(spoil(format, (o) => (o.exercises[2].difficulty = 6)).join('\n')).toMatch(/the two practice problems must have the same difficulty/);
    expect(spoil(sequencing, (o) => (o.segments[0].est_seconds = 120)).join('\n')).toMatch(/must fit in 180/);
    expect(spoil(format, (o) => (o.exercises[3].rubric = [...o.exercises[3].rubric, { id: 'r2', criterion: 'Says why', points: 1, core: false }])).join('\n')).toMatch(/rubrics of the same size/);
    expect(spoil(sequencing, (o) => (o.learner_intro_md = 'Need more information: an experiment on whether the example or the rule goes first.')).join('\n')).toMatch(/leave out "experiment"/);
  });

  it('leaves the first design exactly as it was: no explanation is asked for, and one that is written is not kept', () => {
    const hints = ['Think about what a percentage is of.', 'Write the percentage as a fraction of 100.', 'Multiply that fraction by the whole.', 'It is 30.'].map((text_md, i) => ({ rung: `H${i + 1}`, text_md }));
    const out = probeOutput.parse({
      ...good(sequencing),
      learner_intro_md: 'Need more information: two quick practice problems on percentages, about a minute each.',
      segments: feedback.arms.map((arm, i) => ({ ...arm, exercise_ids: [`p${i + 1}`, `c${i + 1}`], est_seconds: 80, teach: { rule_md: RULE, example_md: EXAMPLE } })),
      exercises: good(sequencing).exercises.map((e) => (e.type === 'short_answer' ? { ...e, hints } : e)),
    });
    expect(checkProbe(out, feedback)).toEqual([]);
    const body = probeAsLesson(out, feedback);
    expect(body.segments.map((s) => s.kind)).toEqual(['practice', 'verify', 'practice', 'verify']);
    expect(Object.keys(body.probe)).toEqual(['intro_md', 'practice', 'checks']);
    expect(JSON.stringify(body)).not.toContain(RULE);
  });
});

describe('a check with an explanation as the learner takes it', () => {
  it('is both problems first, then each explanation with its question from memory, then how the problems work out', () => {
    const body = probeAsLesson(good(sequencing), sequencing);
    expect(body.segments.map((s) => `${s.id}:${s.kind}`)).toEqual(['a1q:predict', 'a2q:predict', 'a1t:resolve', 'a1v:verify', 'a2t:resolve', 'a2v:verify', 'a1e:close', 'a2e:close']);
    expect(Math.round(body.segments.reduce((sum, s) => sum + s.est_minutes, 0) * 60)).toBe(180);
    // A problem is asked the way a lesson asks for a first try: its words, and nothing of its key or its working.
    const asked = body.segments[0]!;
    expect(asked.kind === 'predict' && [asked.prompt_md, asked.response_kind, asked.choices]).toEqual(['What is 20% of 150?', 'free_text', []]);
    // No practice step holds it, so the lesson player never sends its key; the blind solver and the reviewer still get it.
    expect(body.segments.some((s) => s.kind === 'practice')).toBe(false);
    expect(body.exercises.map((e) => e.id)).toEqual(['p1', 'c1', 'p2', 'c2']);
    // How it works out comes last: the problem again, the right answer, the working.
    const end = body.segments.at(-2)!;
    expect(end.kind === 'close' && end.content_md).toBe(`> What is 20% of 150?\n\n**30**\n\n${SOLUTION}`);
    expect(JSON.stringify(body.segments.slice(0, 6))).not.toContain(SOLUTION);
    expect(body.probe.practice).toEqual({ a1: 'p1', a2: 'p2' });
    expect(body.probe.checks).toEqual({ a1: 'c1', a2: 'c2' });
    expect(body.probe.teach).toEqual({ a1: { rule_md: RULE, example_md: EXAMPLE }, a2: { rule_md: RULE, example_md: EXAMPLE } });
  });

  it('puts the same two parts in the order of the arm: code orders them, not the model', () => {
    const body = probeAsLesson(good(sequencing), sequencing);
    const shown = body.segments.filter((s) => s.kind === 'resolve');
    expect(shown.map((s) => s.kind === 'resolve' && s.content_md)).toEqual([`${EXAMPLE}\n\n${RULE}`, `${RULE}\n\n${EXAMPLE}`]);
    expect(shown.every((s) => s.kind === 'resolve' && s.format === 'text' && s.assets.length === 0 && s.alt_explanations.length === 0 && s.memory_hook_md === null)).toBe(true);
    // Turn the toss round and the same writing is shown the other way around.
    const turned: ProbeDesignJson = { ...sequencing, arms: [{ ...sequencing.arms[0]!, condition: 'rule_first' }, { ...sequencing.arms[1]!, condition: 'example_first' }] } as ProbeDesignJson;
    expect(explanationShown(turned, 0, { rule_md: RULE, example_md: EXAMPLE }).content_md).toBe(`${RULE}\n\n${EXAMPLE}`);
    expect(explanationShown(turned, 1, { rule_md: RULE, example_md: EXAMPLE }).content_md).toBe(`${EXAMPLE}\n\n${RULE}`);
  });

  it('shows words on one concept and a picture with its caption on the other', () => {
    const body = probeAsLesson(good(format), format);
    const [words, picture] = body.segments.filter((s) => s.kind === 'resolve');
    expect(words!.kind === 'resolve' && [words!.format, words!.content_md, words!.assets]).toEqual(['text', WORDS, []]);
    expect(picture!.kind === 'resolve' && [picture!.format, picture!.assets.map((a) => a.kind)]).toEqual(['visual', ['mermaid']]);
  });

  it('can be read back as the model wrote it, so a corrected copy is checked by the same rules', () => {
    for (const design of [sequencing, format]) {
      const out = good(design);
      const back = probeOutputOf(probeAsLesson(out, design), design);
      expect(back.segments).toEqual(out.segments);
      expect(checkProbe(back, design)).toEqual([]);
    }
  });
});

describe('how a review may correct a check with an explanation', () => {
  const body = () => probeAsLesson(good(sequencing), sequencing);
  const patch = (target: string, id: string, field: string, value: unknown) => ({ issue_id: 'i1', target, id, field, value_json: JSON.stringify(value) }) as never;

  it('replaces one part of one arm, and the explanation is put together again in the arm\'s order', () => {
    const better = 'A percentage of an amount is that many hundredths of it: divide the amount by one hundred, then multiply by the percentage.';
    const { body: next, problems } = applyProbePatches(body(), sequencing, [patch('segment', 'a1', 'rule_md', better)]);
    expect(problems).toEqual([]);
    expect(next!.probe.teach!.a1).toEqual({ rule_md: better, example_md: EXAMPLE });
    const shown = next!.segments.find((s) => s.id === 'a1t');
    expect(shown!.kind === 'resolve' && shown!.content_md).toBe(`${EXAMPLE}\n\n${better}`);
    // The other arm, and every exercise, is as it was.
    expect(next!.segments.find((s) => s.id === 'a2t')).toEqual(body().segments.find((s) => s.id === 'a2t'));
    expect(next!.exercises).toEqual(body().exercises);
  });

  it('still corrects an exercise, as in the first design', () => {
    const rubric = [{ id: 'r1', criterion: 'Works out the new price', points: 1, core: true }];
    const { body: next, problems } = applyProbePatches(body(), sequencing, [patch('exercise', 'c1', 'rubric', rubric)]);
    expect(problems).toEqual([]);
    expect(next!.exercises.find((e) => e.id === 'c1')!.rubric).toEqual(rubric);
  });

  it('refuses a correction that names no arm, a part the design does not have, or text that is not JSON', () => {
    expect(applyProbePatches(body(), sequencing, [patch('segment', 'a1t', 'rule_md', RULE)]).problems.join('\n')).toMatch(/to correct an explanation, name its arm \("a1" or "a2"\); there is no arm "a1t"/);
    expect(applyProbePatches(body(), sequencing, [patch('segment', 'a1', 'content_md', WORDS)]).problems.join('\n')).toMatch(/"content_md" is not a part of a sequencing_pair explanation that can be replaced; use rule_md or example_md/);
    expect(applyProbePatches(body(), sequencing, [{ issue_id: 'i1', target: 'segment', id: 'a1', field: 'rule_md', value_json: '{not json' } as never]).problems.join('\n')).toMatch(/value_json: not valid JSON/);
    expect(applyProbePatches(body(), sequencing, [patch('node', 'n1', 'claim', 'x')]).problems.join('\n')).toMatch(/only a whole field of an exercise can be corrected/);
  });

  it('takes an arm\'s id only when it is one of the design\'s own arms: a name every object answers to changes nothing', () => {
    for (const id of ['__proto__', 'constructor', 'toString', 'a3']) {
      const result = applyProbePatches(body(), sequencing, [patch('segment', id, 'rule_md', 'A rule that must never be written anywhere at all, on any object.')]);
      expect(result.body).toBeNull();
      expect(result.problems.join('\n')).toMatch(/there is no arm/);
    }
    expect(({} as Record<string, unknown>).rule_md).toBeUndefined();
    expect(Object.hasOwn(Object.prototype, 'rule_md')).toBe(false);
  });

  it('carries a corrected practice problem into the step that asks it and the note that ends the check', () => {
    const { body: next, problems } = applyProbePatches(body(), sequencing, [patch('exercise', 'p1', 'prompt_md', 'What is 20% of 250?'), patch('exercise', 'p1', 'answer', { canonical: '50' })]);
    expect(problems).toEqual([]);
    const asked = next!.segments.find((s) => s.id === 'a1q')!;
    expect(asked.kind === 'predict' && asked.prompt_md).toBe('What is 20% of 250?');
    const end = next!.segments.find((s) => s.id === 'a1e')!;
    expect(end.kind === 'close' && end.content_md.startsWith('> What is 20% of 250?\n\n**50**')).toBe(true);
  });

  it('refuses a correction after which the check would break a rule the first writing had to keep', () => {
    expect(applyProbePatches(body(), sequencing, [patch('segment', 'a1', 'rule_md', 'Multiply.')]).problems.join('\n')).toMatch(/after corrections, segments\.0\.teach\.rule_md: the rule must be 40 to 600 characters long/);
    expect(applyProbePatches(body(), sequencing, [patch('segment', 'a2', 'example_md', `In short: ${MODEL}`)]).problems.join('\n')).toMatch(/after corrections, segments\.1\.teach: holds the model answer/);
    expect(applyProbePatches(body(), sequencing, [patch('segment', 'a1', 'rule_md', 12)]).problems.join('\n')).toMatch(/after corrections, the explanation of a1\.rule_md/);
    const picture = probeAsLesson(good(format), format);
    expect(applyProbePatches(picture, format, [patch('segment', 'a2', 'assets', [])]).problems.join('\n')).toMatch(/after corrections, segments\.1\.teach\.assets: the arm shown as a picture needs exactly one/);
  });

  it('sends a bad correction back to the reviewer instead of storing it', () => {
    const review = (patches: unknown[]) =>
      ({ mode: 'review', verdict: 'fix', resolutions: [], issues: [{ id: 'i1', target: 'segment', target_id: 'a1', severity: 'major', type: 'other', explanation: 'The rule is vague.', suggested_fix: 'Say it exactly.' }], patches, regenerate_reason: null, checked_summary: '', warnings: [] }) as never;
    expect(checkProbeReview(review([patch('segment', 'a1', 'rule_md', 'Multiply.')]), body(), sequencing).join('\n')).toMatch(/after corrections/);
    expect(checkProbeReview(review([patch('segment', 'a1', 'rule_md', RULE.replace('write', 'put'))]), body(), sequencing)).toEqual([]);
  });

  it('does not let the first design be corrected through an explanation it does not have', () => {
    const hints = ['Think.', 'Write it as a fraction of 100.', 'Multiply that by the whole.', 'It is 30.'].map((text_md, i) => ({ rung: `H${i + 1}`, text_md }));
    const out = probeOutput.parse({ ...good(sequencing), segments: feedback.arms.map((arm, i) => ({ ...arm, exercise_ids: [`p${i + 1}`, `c${i + 1}`], est_seconds: 80 })), exercises: good(sequencing).exercises.map((e) => (e.type === 'short_answer' ? { ...e, hints } : e)) });
    expect(applyProbePatches(probeAsLesson(out, feedback), feedback, [patch('segment', 'a1', 'rule_md', RULE)]).problems.join('\n')).toMatch(/only a whole field of an exercise can be corrected in a check, not a "segment"/);
  });

  it('tells the reviewer what code checked, by design', () => {
    expect(probeCheckedByCode(feedback)).toEqual([...PROBE_CHECKED_BY_CODE]);
    expect(probeCheckedByCode(sequencing).join('\n')).toMatch(/rule_md and example_md/);
    expect(probeCheckedByCode(format).join('\n')).toMatch(/exactly one mermaid or svg asset/);
    for (const design of [sequencing, format]) expect(probeCheckedByCode(design).join('\n')).toMatch(/no hints, no assets, and a short worked solution/);
  });
});

describe('when a check with an explanation counts', () => {
  const body = probeAsLesson(good(sequencing), sequencing);
  const missed = { attempts: [{ text: '35', noIdea: false }], hints: 0 };
  const right = { attempts: [{ text: '30', noIdea: false }], hints: 0 };
  const noIdea = { attempts: [{ text: '', noIdea: true }], hints: 0 };

  it('counts when both practice problems were missed at the first try, which is known before either explanation is shown', () => {
    expect(bothRecapsNeeded(body, sequencing, { a1q: missed, a2q: missed })).toBe(true);
    expect(comparisonMet(body, sequencing, { steps: { a1q: missed, a2q: missed } })).toBe(true);
    // "I have no idea" says plainly that the learner did not have it: a miss.
    expect(bothRecapsNeeded(body, sequencing, { a1q: noIdea, a2q: missed })).toBe(true);
    // Both problems are the first two steps: nothing the toss decided has been shown when the last of them is answered.
    expect(body.segments.slice(0, 2).map((s) => s.kind)).toEqual(['predict', 'predict']);
  });

  it('counts for nothing when either problem was got right at once: that explanation had nothing to teach', () => {
    expect(bothRecapsNeeded(body, sequencing, { a1q: missed, a2q: right })).toBe(false);
    expect(bothRecapsNeeded(body, sequencing, { a1q: right, a2q: right })).toBe(false);
    // A problem never reached, or reached and not answered, was not missed.
    expect(bothRecapsNeeded(body, sequencing, { a1q: missed })).toBe(false);
    expect(bothRecapsNeeded(body, sequencing, { a1q: missed, a2q: { attempts: [], hints: 0 } })).toBe(false);
    expect(comparisonMet(body, sequencing, {})).toBe(false);
  });

  it('reads nothing that happens after the problems: no time on a recap and no pause decides what counts', () => {
    // Whatever else the stored state holds, the rule looks at the two first tries and nothing more.
    const steps = { a1q: missed, a2q: missed, a1t: { showing: 0, switches: 0 }, 'a1v.c1': { response: null } };
    expect(comparisonMet(body, sequencing, { steps, shown: { a1t: NOW, a2t: NOW + 3 * DAY } })).toBe(true);
    expect(comparisonMet(body, sequencing, { steps })).toBe(true);
    expect(comparisonMet(body, sequencing, { steps: { ...steps, a2q: right }, shown: { a1t: NOW, a2t: NOW } })).toBe(false);
  });

  it('marks a first try from the words that come back, and takes words that are no option as a wrong answer', () => {
    const typed = good(sequencing).exercises[0]!;
    if (typed.type !== 'short_answer') throw new Error('expected a typed answer');
    expect([coldAnswerRight(typed, '30'), coldAnswerRight(typed, ' 30 '), coldAnswerRight(typed, '35'), coldAnswerRight(typed, '')]).toEqual([true, true, false, false]);
    const choice = { ...typed, type: 'mcq' as const, options: [{ id: 'a', text_md: 'Thirty' }, { id: 'b', text_md: 'Thirty-five' }], answer: { option_ids: ['a'] } };
    expect([coldAnswerRight(choice, 'Thirty'), coldAnswerRight(choice, ' Thirty '), coldAnswerRight(choice, 'Thirty-five'), coldAnswerRight(choice, 'a'), coldAnswerRight(choice, 'Something else')]).toEqual([true, true, false, false, false]);
    // With a choice problem the rule reads the same way.
    const out = good(sequencing);
    const picked = probeAsLesson({ ...out, exercises: out.exercises.map((e) => (e.type === 'short_answer' ? { ...e, ...{ type: 'mcq' as const, options: choice.options, answer: choice.answer } } : e)) } as ProbeOutput, sequencing);
    const pick = (text: string) => ({ attempts: [{ text, noIdea: false }], hints: 0 });
    expect(bothRecapsNeeded(picked, sequencing, { a1q: pick('Thirty-five'), a2q: pick('Thirty-five') })).toBe(true);
    expect(bothRecapsNeeded(picked, sequencing, { a1q: pick('Thirty-five'), a2q: pick('Thirty') })).toBe(false);
  });

  it('leaves the first design to its own rule, and is never met by a check of the first design', () => {
    const hints = ['Think.', 'Write it as a fraction of 100.', 'Multiply that by the whole.', 'It is 30.'].map((text_md, i) => ({ rung: `H${i + 1}`, text_md }));
    const out = probeOutput.parse({ ...good(sequencing), segments: feedback.arms.map((arm, i) => ({ ...arm, exercise_ids: [`p${i + 1}`, `c${i + 1}`], est_seconds: 80 })), exercises: good(sequencing).exercises.map((e) => (e.type === 'short_answer' ? { ...e, hints } : e)) });
    const first = probeAsLesson(out, feedback);
    const steps = { 'a1p.p1': { attempts: [{ correct: false }] }, 'a2p.p2': { attempts: [{ correct: false }] } };
    expect(comparisonMet(first, feedback, { steps })).toBe(bothHelpsMet(first, feedback, steps));
    expect(comparisonMet(first, feedback, { steps })).toBe(true);
    expect(bothRecapsNeeded(first, feedback, { a1q: missed, a2q: missed })).toBe(false);
    // And a check with an explanation is not counted by the first design's steps.
    expect(comparisonMet(body, sequencing, { steps })).toBe(false);
  });

  it('holds every explanation on screen for the same few seconds, counted from when it was last shown', () => {
    expect(recapHoldMs(NOW, NOW)).toBe(PROBE_RULES.readMs);
    expect(recapHoldMs(NOW, NOW + 1_200)).toBe(PROBE_RULES.readMs - 1_200);
    expect(recapHoldMs(NOW, NOW + PROBE_RULES.readMs)).toBe(0);
    expect(recapHoldMs(NOW, NOW + DAY)).toBe(0);
    // One with no record of being shown is held for the whole of it: nothing is assumed.
    expect(recapHoldMs(undefined, NOW)).toBe(PROBE_RULES.readMs);
  });
});

describe('what a check with an explanation adds to its question', () => {
  const pairs = (experiment: 'sequencing' | 'format', n: number, first: (i: number) => number, second: (i: number) => number): Observation[] => {
    const [x, y] = experiment === 'sequencing' ? ['example_first', 'rule_first'] : ['text', 'visual'];
    return Array.from({ length: n }, (_, i) => [
      { nodeId: `${probeStratum(`p${i}`)}:a1`, stratum: probeStratum(`p${i}`), arm: x!, outcome: first(i) },
      { nodeId: `${probeStratum(`p${i}`)}:a2`, stratum: probeStratum(`p${i}`), arm: y!, outcome: second(i) },
    ]).flat();
  };

  it('is two results of its own question, compared with each other and with nothing else', () => {
    for (const experiment of ['sequencing', 'format'] as const) {
      expect(evaluate(experiment, pairs(experiment, 14, () => 0, () => 1), 'seed').status).toBe('collecting');
      const readout = evaluate(experiment, pairs(experiment, 15, () => 0, () => 1), 'seed');
      expect(readout.status === 'suggestive_difference' && readout.betterArm).toBe(experiment === 'sequencing' ? 'rule_first' : 'visual');
      expect(evaluate(experiment, pairs(experiment, 15, (i) => i % 2, (i) => i % 2), 'seed').status).toBe('cannot_tell');
    }
  });

  it('stands beside what lessons found for the same question, each check in a stratum of its own', () => {
    const lessons: Observation[] = Array.from({ length: 20 }, (_, i) => ({ nodeId: `s:n${i}`, stratum: 'concept|plain|general', arm: i % 2 ? 'example_first' : 'rule_first', outcome: 1 }));
    expect(evaluate('sequencing', lessons, 'seed').status).toBe('collecting');
    expect(evaluate('sequencing', [...lessons, ...pairs('sequencing', 5, () => 1, () => 1)], 'seed').status).toBe('cannot_tell');
  });

  it('does not mistake a learner with good and bad days for a difference between the two ways', () => {
    let called = 0;
    const runs = 200;
    for (let run = 0; run < runs; run++) {
      let state = run * 7919 + 29;
      const next = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648);
      const days = Array.from({ length: 15 }, () => (next() < 0.5 ? 1 : 0));
      const first = days.map((day) => (next() < 0.2 ? 1 - day : day));
      const second = days.map((day) => (next() < 0.2 ? 1 - day : day));
      if (evaluate('sequencing', pairs('sequencing', 15, (i) => first[i]!, (i) => second[i]!), `seed${run}`, { shuffles: 400 }).status === 'suggestive_difference') called++;
    }
    expect(called / runs).toBeLessThan(0.1);
  });
});
