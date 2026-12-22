import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { demoLesson, demoVerify } from '../../../ai/src/demoContent';
import { currentCapabilities } from '../catalog';
import { checkLesson, type LessonCheckContext } from '../lessons/checks';
import { lessonOutput, type LessonOutput } from '../lessons/schema';
import type { Exercise } from './exercise';
import { disallowedLinks, isAllowedLink, LINK_ALLOWLIST } from './links';
import { applyLessonPatches, checkReviewOutput, checkSolveOutput, compareKeys, lessonSolveItems, verifyOutput, type VerifyOutput } from './verify';

const NODES = [
  { id: 'n1', title: 'What a percentage is', kind: 'concept', probe: 'What does percent mean?', practice: null },
  { id: 'n2', title: 'The percent sign', kind: 'fact', probe: 'What is the sign for percent?', practice: null },
  { id: 'n3', title: 'Find a percentage of a number', kind: 'procedure', probe: 'What is 20% of 150?', practice: { variant_template: null } },
];
const PLAN = NODES.map((n) => ({ node_id: n.id, sequencing: 'example_first', primary_format: 'text', ladder_start: n.kind === 'procedure' ? 'L1' : null, feedback_condition: 'hint_ladder' })) as LessonCheckContext['plan'];
const lesson = (): LessonOutput => lessonOutput.parse(demoLesson({ lesson: { id: 'les1' }, nodes: NODES, teaching_plan: PLAN }));
const context: LessonCheckContext = {
  lessonKey: 'les1',
  nodes: NODES.map((n) => ({ key: n.id, kind: n.kind as 'concept', hasTemplate: false })),
  plan: PLAN,
  capabilities: currentCapabilities(),
};
const recheck = (patched: LessonOutput) => checkLesson(patched, context);
const byType = (l: LessonOutput, type: Exercise['type']) => l.exercises.find((e) => e.type === type)! as Exercise;
const review = (overrides: Partial<VerifyOutput>): VerifyOutput =>
  verifyOutput.parse({ mode: 'review', verdict: 'pass', resolutions: [], issues: [], patches: [], regenerate_reason: null, checked_summary: 'Checked.', warnings: [], ...overrides });
const issue = (id: string, severity: 'critical' | 'major' | 'minor', targetId: string) => ({ id, target: 'exercise' as const, target_id: targetId, severity, type: 'wrong_answer_key' as const, explanation: 'The key is wrong.', suggested_fix: '' });

describe('the link allowlist', () => {
  it('matches the list the web app renders with', () => {
    const web = readFileSync(fileURLToPath(new URL('../../../../apps/web/src/render/links.ts', import.meta.url)), 'utf8');
    const webList = [...web.slice(web.indexOf('['), web.indexOf(']')).matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(webList).toEqual(LINK_ALLOWLIST);
  });

  it('accepts only https links to listed sites', () => {
    expect(isAllowedLink('https://en.wikipedia.org/wiki/Percentage')).toBe(true);
    expect(isAllowedLink('http://en.wikipedia.org/wiki/Percentage')).toBe(false);
    expect(isAllowedLink('https://wikipedia.org.evil.example/x')).toBe(false);
    expect(isAllowedLink('https://user:pw@wikipedia.org/')).toBe(false);
    expect(isAllowedLink('javascript:alert(1)')).toBe(false);
  });

  it('does not mistake an XML namespace for a link', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink=\'http://www.w3.org/1999/xlink\' viewBox="0 0 10 10"><rect width="5" height="5"/></svg>';
    expect(disallowedLinks({ assets: [{ kind: 'svg', content: svg }] })).toEqual([]);
    // A real link next to a namespace is still found.
    expect(disallowedLinks(`${svg} see http://www.w3.org/TR/SVG2/`)).toEqual(['http://www.w3.org/TR/SVG2/']);
  });

  it('checks every link destination, whatever its scheme', () => {
    const text = [
      '[a file](ftp://example.com/file)',
      '[no scheme](//example.com/x)',
      '[script](javascript:alert(1))',
      '[mail](mailto:user@example.com)',
      '[relative](../notes)',
      '<ftp://example.org/y>',
      'bare //cdn.example.net/z and gopher://old.example/',
      '[fine](https://en.wikipedia.org/wiki/Percentage) and <https://docs.python.org/3/>',
    ].join(' ');
    expect(disallowedLinks(text).sort()).toEqual(
      ['../notes', '//cdn.example.net/z', '//example.com/x', 'ftp://example.com/file', 'ftp://example.org/y', 'gopher://old.example/', 'javascript:alert(1', 'mailto:user@example.com'].sort(),
    );
    // A one-letter scheme and a reference-style link are caught too.
    expect(disallowedLinks('Open x://evil.example/path now.')).toEqual(['x://evil.example/path']);
    expect(disallowedLinks('Write to [the author][ref].\n\n[ref]: mailto:user@example.com')).toEqual(['mailto:user@example.com']);
    expect(disallowedLinks('See [the article][w].\n\n  [w]: https://en.wikipedia.org/wiki/Ratio "Ratio"')).toEqual([]);
    // Browsers open these spellings too, so they count as links, in a diagram's source as anywhere else.
    for (const odd of ['https:/evil.example/x', 'https:evil.example/x', 'https:\\\\evil.example/x', 'http:/evil.example']) {
      expect(disallowedLinks({ assets: [{ kind: 'mermaid', content: `flowchart LR\nA-->B\nclick A href "${odd}"` }] })).toEqual([odd]);
    }
    expect(disallowedLinks('https:/en.wikipedia.org/wiki/Ratio')).toEqual([]);
    expect(disallowedLinks('The scheme https: comes first. Is http:x a port?')).toEqual([]);
    // Ordinary prose and arithmetic are not links.
    expect(disallowedLinks('Is 10 // 3 the same as 3? Compare a/b with c//d. See [the note] (above).')).toEqual([]);
  });

  it('finds disallowed links anywhere in nested content', () => {
    const content = { a: ['See https://example.com/x.', { b: 'and www.evil.example, or https://docs.python.org/3/' }], c: 3 };
    expect(disallowedLinks(content)).toEqual(['https://example.com/x', 'www.evil.example']);
  });
});

describe('the solve whitelist', () => {
  it('carries the question and what a learner sees, and nothing that gives an answer away', () => {
    const l = lesson();
    const items = lessonSolveItems(l);
    expect(items).toHaveLength(l.exercises.length + l.review_items.filter((r) => r.source === 'prompt').length);
    const allowed = new Set(['item_id', 'type', 'prompt_md', 'options', 'items', 'left', 'right', 'assets', 'answer_format']);
    for (const item of items) for (const key of Object.keys(item)) expect(allowed.has(key), key).toBe(true);

    const sent = JSON.stringify(items);
    for (const secret of ['A complete answer states the idea', 'Demo mode: with the real AI engine', 'Read the question again', 'States the central idea correctly', 'cause and effect', 'Divide by 200', 'personalised']) {
      expect(sent, secret).not.toContain(secret);
    }
    // The teaching text and the worked example never go either.
    expect(sent).not.toContain('Double it for twenty percent');
    expect(sent).not.toContain('this is where the idea is explained');
  });

  it('shows orderings and match lists in an order that says nothing about the key', () => {
    const l = lesson();
    const base = byType(l, 'mcq');
    const items = [{ id: 's1', text_md: 'Zip it up' }, { id: 's2', text_md: 'Mix the batter' }, { id: 's3', text_md: 'Bake it' }];
    const ordering = { ...base, id: 'o1', type: 'ordering', items, answer: { order: ['s1', 's2', 's3'] } } as unknown as Exercise;
    const matching = { ...base, id: 'm1', type: 'matching', left: items, right: items, answer: { pairs: items.map((i) => ({ left: i.id, right: i.id })) } } as unknown as Exercise;
    const sent = lessonSolveItems({ ...l, exercises: [ordering, matching] });
    expect(sent[0]!.items!.map((i) => i.id)).toEqual(['s3', 's2', 's1']);
    expect(sent[1]!.right!.map((i) => i.id)).toEqual(['s3', 's2', 's1']);
  });

  it('tells the solver how to write each kind of answer', () => {
    const items = lessonSolveItems(lesson());
    expect(items.find((i) => i.type === 'mcq')!.answer_format).toContain('id of the one correct option');
    expect(items.find((i) => i.type === 'worked_problem')!.answer_format).toContain('final answer alone on the first line');
  });
});

describe('compareKeys', () => {
  const compare = (e: Exercise, answer: string) => compareKeys({ ...lesson(), exercises: [e] }, [{ item_id: e.id, my_answer_md: answer }])[0]!.agreement;

  it('matches the demo solver against the demo keys', () => {
    const l = lesson();
    const solved = demoVerify({ mode: 'solve', solve_items: lessonSolveItems(l) }) as VerifyOutput;
    const result = compareKeys(l, solved.resolutions);
    expect(result.filter((r) => r.agreement === 'mismatch')).toEqual([]);
    expect(result.filter((r) => r.agreement === 'match').length).toBeGreaterThanOrEqual(4);
  });

  it('compares option picks exactly', () => {
    const mcq = byType(lesson(), 'mcq');
    expect(compare(mcq, 'a')).toBe('match');
    expect(compare(mcq, '`a`.')).toBe('match');
    expect(compare(mcq, 'b')).toBe('mismatch');
    expect(compare(mcq, 'The first statement')).toBe('needs_judgment');
    const multi = { ...mcq, type: 'multi_select', answer: { option_ids: ['a', 'c'] } } as Exercise;
    expect(compare(multi, 'c, a')).toBe('match');
    expect(compare(multi, 'a')).toBe('mismatch');
  });

  it('compares short answers and numbers the way a grader would', () => {
    const short = byType(lesson(), 'short_answer');
    expect(compare(short, 'personalized')).toBe('match');
    expect(compare(short, 'Personalzed')).toBe('needs_judgment');
    expect(compare(short, 'Anki')).toBe('mismatch');
    const worked = byType(lesson(), 'worked_problem');
    expect(compare(worked, '30\n\n10% of 200 is 20, 5% is 10.')).toBe('match');
    expect(compare(worked, '**Answer:** 30')).toBe('match');
    expect(compare(worked, '32')).toBe('mismatch');
    expect(compare(worked, 'About thirty')).toBe('needs_judgment');
    expect(compare({ ...worked, answer: { ...(worked as Extract<Exercise, { type: 'worked_problem' }>).answer, final_answer_md: '£8.10' } } as Exercise, '8.1 pounds')).toBe('match');
  });

  it('reads a key written as math or as a sentence, and nothing that is not one number', () => {
    const worked = byType(lesson(), 'worked_problem') as Extract<Exercise, { type: 'worked_problem' }>;
    const keyed = (final_answer_md: string) => ({ ...worked, answer: { ...worked.answer, final_answer_md } }) as Exercise;
    // The forms a real model writes a slope of two thirds in (real-engine check, 16 Nov 2026).
    for (const key of ['$\\frac{2}{3}$', '$m = \\frac{2}{3}$', '\\(\\tfrac{2}{3}\\)', 'The slope is $\\dfrac{2}{3}$.', 'Slope: **2/3**', '2/3.', 'The slope is 2/3', '$2/3$']) {
      expect([key, compare(keyed(key), '2/3\n\nRise 4 over run 6.')]).toEqual([key, 'match']);
      expect([key, compare(keyed(key), '3/2')]).toEqual([key, 'mismatch']);
    }
    expect(compare(keyed('$-\\frac{3}{2}$'), '−3/2')).toBe('match');
    expect(compare(keyed('$\\frac{-3}{2}$'), 'm = -1.5')).toBe('match');
    expect(compare(keyed('The y-intercept is $-5$.'), '-5')).toBe('match');
    expect(compare(keyed('$x = 3$'), 'x equals 3')).toBe('match');
    // Money keeps its meaning with or without math delimiters.
    expect(compare(keyed('$8.10'), '8.1')).toBe('match');
    expect(compare(keyed('$\\$8.10$'), '$8.10')).toBe('match');
    // More than one number, or none, is left for the reviewer: never a guess.
    for (const key of ['$x = 3$ or $x = 5$', 'x = 2, y = 3', '$\\frac{4}{6} = \\frac{2}{3}$', 'Slope 2 and intercept 3', 'It rises 3 for every 1 across', '$\\frac{a}{b}$', '(2, 3)']) {
      expect([key, compare(keyed(key), '3')]).toEqual([key, 'needs_judgment']);
    }
  });

  it('compares orderings, matchings and cloze blanks', () => {
    const base = byType(lesson(), 'mcq');
    const items = [{ id: 'x', text_md: 'one' }, { id: 'y', text_md: 'two' }, { id: 'z', text_md: 'three' }];
    const ordering = { ...base, type: 'ordering', items, answer: { order: ['z', 'x', 'y'] } } as unknown as Exercise;
    expect(compare(ordering, 'z, x, y')).toBe('match');
    expect(compare(ordering, 'x, y, z')).toBe('mismatch');
    expect(compare(ordering, 'z, x')).toBe('needs_judgment');
    const matching = { ...base, type: 'matching', left: items.slice(0, 2), right: items, answer: { pairs: [{ left: 'x', right: 'z' }, { left: 'y', right: 'x' }] } } as unknown as Exercise;
    expect(compare(matching, 'x=z\ny=x')).toBe('match');
    expect(compare(matching, 'x = z, y = y')).toBe('mismatch');
    expect(compare(matching, 'x=z')).toBe('needs_judgment');
    const cloze = { ...base, type: 'cloze', prompt_md: 'Half is {{b1}} percent; a quarter is {{b2}}.', answer: { blanks: [{ id: 'b1', accept: ['50', 'fifty'] }, { id: 'b2', accept: ['25'] }] } } as unknown as Exercise;
    expect(compare(cloze, 'b1=fifty\nb2=25')).toBe('match');
    expect(compare(cloze, 'b1: 50; b2: 20')).toBe('mismatch');
    expect(compare(cloze, 'b1=50')).toBe('needs_judgment');
  });

  it('leaves free text to the reviewer', () => {
    expect(compare(byType(lesson(), 'free_recall'), 'Anything at all')).toBe('needs_judgment');
  });
});

describe('checkSolveOutput', () => {
  it('needs an answer for every item and nothing else', () => {
    const items = lessonSolveItems(lesson());
    const solved = demoVerify({ mode: 'solve', solve_items: items }) as VerifyOutput;
    expect(checkSolveOutput(solved, items)).toEqual([]);
    const short = { ...solved, resolutions: [...solved.resolutions.slice(1), { item_id: 'zz', my_answer_md: 'x', confidence: 'low' as const }] };
    const problems = checkSolveOutput(short, items).join('\n');
    expect(problems).toContain(`no answer for ${items[0]!.item_id}`);
    expect(problems).toContain('zz are not items that were sent');
    expect(checkSolveOutput({ ...solved, mode: 'review' }, items)).toContain('mode: expected "solve"');
    expect(checkSolveOutput({ ...solved, resolutions: [...solved.resolutions, solved.resolutions[0]!] }, items).join()).toContain('answered more than once');
  });
});

describe('patches', () => {
  it('replaces one whole field of an entity named by ID', () => {
    const l = lesson();
    const target = byType(l, 'worked_problem');
    const patched = applyLessonPatches(l, [{ issue_id: 'i1', target: 'exercise', id: target.id, field: 'answer', value_json: JSON.stringify({ final_answer_md: '31', check_md: '' }) }]);
    expect(patched.problems).toEqual([]);
    expect(byType(patched.lesson!, 'worked_problem').answer).toEqual({ final_answer_md: '31', check_md: '' });
    // The original is untouched: versions never change once stored.
    expect(byType(l, 'worked_problem').answer).toMatchObject({ final_answer_md: '30' });
  });

  it('refuses unknown entities, fixed fields, bad JSON and values the schema rejects', () => {
    const l = lesson();
    const id = l.exercises[0]!.id;
    const attempt = (p: Partial<{ target: string; id: string; field: string; value_json: string }>) =>
      applyLessonPatches(l, [{ issue_id: 'i1', target: 'exercise', id, field: 'prompt_md', value_json: '"New question?"', ...p }]).problems.join('\n');
    expect(attempt({})).toBe('');
    expect(attempt({ id: 'e99' })).toContain('there is no exercise "e99"');
    expect(attempt({ field: 'id' })).toContain('"id" is not a field');
    expect(attempt({ field: 'node_id' })).toContain('"node_id" is not a field');
    expect(attempt({ field: 'nonsense' })).toContain('"nonsense" is not a field');
    expect(attempt({ value_json: '{oops' })).toContain('not valid JSON');
    expect(attempt({ value_json: '42' })).toContain('after patches, exercises.0.prompt_md');
    expect(attempt({ target: 'rubric_criterion', id: 'c1' })).toContain("can't be patched in a lesson");
    expect(applyLessonPatches(l, [{ issue_id: 'i1', target: 'variant_template', id: 'n3', field: 'null_reason', value_json: '"x"' }]).problems).toEqual([]);
  });
});

describe('checkReviewOutput', () => {
  const l = lesson();
  const target = byType(l, 'worked_problem');
  const goodPatch = { issue_id: 'i1', target: 'exercise' as const, id: target.id, field: 'explanation_md', value_json: '"Find ten percent, then build up."' };

  it('accepts a clean pass, and a pass with only minor notes', () => {
    expect(checkReviewOutput(review({}), l, recheck)).toEqual([]);
    expect(checkReviewOutput(review({ issues: [issue('i1', 'minor', target.id)] }), l, recheck)).toEqual([]);
  });

  it('refuses a pass that lists a serious issue', () => {
    expect(checkReviewOutput(review({ issues: [issue('i1', 'critical', target.id)] }), l, recheck).join()).toContain('"pass" means no critical or major issues');
  });

  it('needs a fix to patch every serious issue with patches that apply', () => {
    const issues = [issue('i1', 'critical', target.id), issue('i2', 'major', target.id)];
    expect(checkReviewOutput(review({ verdict: 'fix', issues, patches: [] }), l, recheck).join()).toContain('a "fix" verdict needs patches');
    expect(checkReviewOutput(review({ verdict: 'fix', issues, patches: [goodPatch] }), l, recheck).join()).toContain('nothing patches i2');
    expect(checkReviewOutput(review({ verdict: 'fix', issues: [issues[0]!], patches: [{ ...goodPatch, issue_id: 'i9' }] }), l, recheck).join()).toContain('issue_id "i9" is not one of the issues');
    expect(checkReviewOutput(review({ verdict: 'fix', issues: [issues[0]!], patches: [goodPatch] }), l, recheck)).toEqual([]);
  });

  it('refuses a patch that would break a code check', () => {
    const leak = { ...goodPatch, field: 'hints', value_json: JSON.stringify([1, 2, 3, 4].map((n) => ({ rung: `H${n}`, text_md: n === 4 ? 'The answer is 30.' : 'Think.' }))) };
    const practice = l.exercises.find((e) => e.type === 'worked_problem' && e.hints.length === 4)!;
    const problems = checkReviewOutput(review({ verdict: 'fix', issues: [issue('i1', 'critical', practice.id)], patches: [{ ...leak, id: practice.id }] }), l, recheck);
    expect(problems.join()).toContain('after patches, exercises.');
    expect(problems.join()).toContain('the hint contains the answer');
  });

  it('needs a reason to regenerate, and a verdict at all', () => {
    expect(checkReviewOutput(review({ verdict: 'regenerate' }), l, recheck).join()).toContain('say why the content must be regenerated');
    expect(checkReviewOutput(review({ verdict: 'regenerate', regenerate_reason: 'The explanations are wrong throughout.' }), l, recheck)).toEqual([]);
    expect(checkReviewOutput(review({ verdict: null }), l, recheck).join()).toContain('a review needs pass, fix or regenerate');
  });
});
