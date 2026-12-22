import { describe, expect, it } from 'vitest';
import { demoExam } from '../../../ai/src/demoContent';
import type { LevelExamJson } from '@pace/db';
import { applyExamPatches, checkExamBuild, normalizePrompt, type ExamCheckContext } from './checks';
import { examPolicy } from './policy';
import { capstoneExercise, examBodyOf, examBuildOutput, examOutputOf, type ExamBuildOutput } from './schema';

const plan: LevelExamJson = {
  format: 'written',
  components: [{ id: 'x1', strand: 'ideas', task: 'Explain and solve', node_ids: ['n1', 'n2', 'n3'], weight_points: 1, rubric: [] }],
  pass_policy: { min_overall: 0.8, min_component: 0.65 },
};
const NODES = [
  { id: 'n1', title: 'An idea', kind: 'concept' },
  { id: 'n2', title: 'A term', kind: 'fact' },
  { id: 'n3', title: 'A method', kind: 'procedure' },
];
const ctx = (mode: 'level_exam' | 'capstone' = 'level_exam', over: Partial<ExamCheckContext> = {}): ExamCheckContext => ({
  mode,
  levelKey: 'L1',
  nodeKeys: NODES.map((n) => n.id),
  canDoIds: ['cd1', 'cd2'],
  components: plan.components.map((c) => ({ id: c.id, strand: c.strand, node_ids: c.node_ids })),
  policy: examPolicy(plan),
  seenPrompts: [],
  capabilities: [],
  ...over,
});
const build = (mode: 'level_exam' | 'capstone' = 'level_exam', sitting = 1): ExamBuildOutput =>
  examBuildOutput.parse(demoExam({ mode, sitting_no: sitting, level: { id: 'L1', can_do: [{ id: 'cd1' }, { id: 'cd2' }] }, nodes: NODES, exam_spec: { components: plan.components }, capstone_spec: { title: 'A project' } }));
/** A copy of the demo exam with one change made. */
const changed = (change: (out: any) => void, mode: 'level_exam' | 'capstone' = 'level_exam'): ExamBuildOutput => {
  const out = structuredClone(build(mode));
  change(out);
  return out;
};

describe('checkExamBuild: a level exam', () => {
  it('accepts the demo exam as it stands', () => {
    expect(checkExamBuild(build(), ctx())).toEqual([]);
  });

  it('wants one component per entry of the exam plan, with the same strand', () => {
    expect(checkExamBuild(changed((o) => (o.level_exam.components[0].id = 'other')), ctx()).join('\n')).toMatch(/exam plan's component "x1" is missing/);
    expect(checkExamBuild(changed((o) => (o.level_exam.components[0].strand = 'methods')), ctx()).join('\n')).toMatch(/the exam plan says "ideas"/);
  });

  it('wants every item in exactly one component, on a node that component tests', () => {
    expect(checkExamBuild(changed((o) => o.level_exam.components[0].item_ids.pop()), ctx()).join('\n')).toMatch(/no component uses this item/);
    expect(checkExamBuild(changed((o) => o.level_exam.components[0].item_ids.push('x1')), ctx()).join('\n')).toMatch(/already in component x1/);
    expect(checkExamBuild(changed((o) => (o.level_exam.items[0].node_id = 'n9')), ctx()).join('\n')).toMatch(/must be one of this level's nodes/);
    const narrow = ctx('level_exam', { components: [{ id: 'x1', strand: 'ideas', node_ids: ['n1'] }] });
    expect(checkExamBuild(build(), narrow).join('\n')).toMatch(/component x1 tests n1/);
  });

  it('refuses hints, menus and a missing explanation', () => {
    expect(checkExamBuild(changed((o) => (o.level_exam.items[0].hints = [{ rung: 'H1', text_md: 'Think.' }])), ctx()).join('\n')).toMatch(/an exam has no hints/);
    expect(checkExamBuild(changed((o) => (o.level_exam.items[0].explanation_md = ' ')), ctx()).join('\n')).toMatch(/write the explanation/);
    const menu = changed((o) => Object.assign(o.level_exam.items[0], { type: 'mcq', options: [{ id: 'a', text_md: 'One' }, { id: 'b', text_md: 'Two' }], answer: { option_ids: ['a'] }, rubric: [] }));
    expect(checkExamBuild(menu, ctx()).join('\n')).toMatch(/never offers a menu/);
  });

  it('wants a rubric with exactly one core criterion on every open item', () => {
    expect(checkExamBuild(changed((o) => (o.level_exam.items[0].rubric = [])), ctx()).join('\n')).toMatch(/an open item needs a rubric/);
    expect(checkExamBuild(changed((o) => o.level_exam.items[0].rubric.forEach((r: any) => (r.core = true))), ctx()).join('\n')).toMatch(/exactly one criterion must be core, found 2/);
  });

  it('wants every can-do statement covered, by items that exist', () => {
    expect(checkExamBuild(changed((o) => o.level_exam.coverage.pop()), ctx()).join('\n')).toMatch(/can-do "cd2" is not covered/);
    expect(checkExamBuild(changed((o) => (o.level_exam.coverage[0].item_ids = ['x9'])), ctx()).join('\n')).toMatch(/there is no item "x9"/);
  });

  it('refuses a question the learner has already met, whatever its capitals and punctuation', () => {
    const seen = build().level_exam!.items[0]!.prompt_md;
    expect(normalizePrompt('  **What** is 20% of 150?  ')).toBe('what is 20% of 150');
    expect(checkExamBuild(build(), ctx('level_exam', { seenPrompts: [normalizePrompt(seen.toUpperCase())] })).join('\n')).toMatch(/already met this exact question/);
    // A retake is written in new words, so it passes against the first exam's questions.
    expect(checkExamBuild(build('level_exam', 2), ctx('level_exam', { seenPrompts: build().level_exam!.items.map((e) => normalizePrompt(e.prompt_md)) }))).toEqual([]);
  });

  it('adds up the minutes itself, and refuses an exam that runs over', () => {
    expect(checkExamBuild(changed((o) => (o.level_exam.items[0].est_minutes = 60)), ctx()).join('\n')).toMatch(/add up to 6\d minutes; stay under 45/);
  });

  it('refuses a performance item the device cannot run, a link off the allowlist, and the wrong mode', () => {
    expect(checkExamBuild(changed((o) => (o.level_exam.components[0].requires_capability = 'mic_stt')), ctx()).join('\n')).toMatch(/"mic_stt" is not available/);
    expect(checkExamBuild(changed((o) => (o.level_exam.items[0].explanation_md = 'See https://example.com/answers')), ctx()).join('\n')).toMatch(/only allowlisted sites/);
    expect(checkExamBuild(build('capstone'), ctx()).join('\n')).toMatch(/mode: expected "level_exam"/);
    expect(checkExamBuild(changed((o) => (o.level_id = 'L2')), ctx()).join('\n')).toMatch(/level_id: expected "L1"/);
  });
});

describe('checkExamBuild: a capstone', () => {
  it('accepts the demo brief, and builds the one item it is graded as', () => {
    const out = build('capstone');
    expect(checkExamBuild(out, ctx('capstone'))).toEqual([]);
    const item = capstoneExercise(out.capstone!);
    expect(item).toMatchObject({ id: 'capstone', type: 'free_response', node_id: null, hints: [] });
    expect(item.rubric.map((r) => [r.id, r.points, r.core])).toEqual([['k1', 4, true], ['k2', 2, false], ['k3', 2, false]]);
  });

  it('refuses a deliverable the app cannot grade, a rubric without one core, and nodes from elsewhere', () => {
    expect(checkExamBuild(changed((o) => (o.capstone.deliverable.kind = 'recording'), 'capstone'), ctx('capstone')).join('\n')).toMatch(/only text can be handed in/);
    expect(checkExamBuild(changed((o) => o.capstone.rubric.forEach((r: any) => (r.core = false)), 'capstone'), ctx('capstone')).join('\n')).toMatch(/exactly one criterion must be core, found 0/);
    expect(checkExamBuild(changed((o) => (o.capstone.rubric[0].node_ids = ['n9']), 'capstone'), ctx('capstone')).join('\n')).toMatch(/"n9" is not a node of this level/);
    // The graders read every criterion with its description as one text of at most 6,000 characters. Each description is
    // within its own limit here, and together they would be cut: the brief is refused, so no criterion is graded without one.
    const six = (description: string) =>
      changed((o) => {
        o.capstone.rubric.push(...['k4', 'k5', 'k6'].map((id) => ({ ...o.capstone.rubric[1], id })));
        o.capstone.rubric.forEach((r: any) => (r.description = description));
      }, 'capstone');
    const long = six('Shown in full. '.repeat(99));
    expect(long.capstone!.rubric.every((r) => r.description.length <= 1500)).toBe(true);
    expect(checkExamBuild(long, ctx('capstone')).join('\n')).toMatch(/keep them under 6000, so that the grader reads every one in full/);
    expect(checkExamBuild(six('Shown in full.'), ctx('capstone'))).toEqual([]);
  });
});

describe('applyExamPatches', () => {
  const body = examBodyOf(build());

  it('replaces one whole field of one item and leaves the rest alone', () => {
    const patched = applyExamPatches(body, [{ issue_id: 'i1', target: 'exercise', id: 'x2', field: 'accept', value_json: '["personalised","Personalised"]' }]);
    expect(patched.problems).toEqual([]);
    expect(patched.body!.exercises.find((e) => e.id === 'x2')!.accept).toEqual(['personalised', 'Personalised']);
    expect(examOutputOf(patched.body!).level_exam!.items.filter((e) => e.id !== 'x2')).toEqual(examOutputOf(body).level_exam!.items.filter((e) => e.id !== 'x2'));
  });

  it('refuses a patch that would change what an item is, or the shape of the exam', () => {
    const tryPatch = (target: any, id: string, field: string, value = '"x"') => applyExamPatches(body, [{ issue_id: 'i1', target, id, field, value_json: value }]).problems.join('\n');
    expect(tryPatch('exercise', 'x1', 'node_id', '"n3"')).toMatch(/not a field of exercise x1 that can be replaced/);
    expect(tryPatch('exercise', 'x1', 'type', '"mcq"')).toMatch(/can be replaced/);
    expect(tryPatch('exercise', 'x9', 'prompt_md')).toMatch(/there is no exercise "x9"/);
    expect(tryPatch('component', 'exam', 'items', '[]')).toMatch(/can be replaced/);
    expect(tryPatch('segment', 's1', 'content_md')).toMatch(/can't be patched here/);
    expect(tryPatch('exercise', 'x1', 'rubric', '{not json')).toMatch(/not valid JSON/);
    // A value that breaks the item's shape is caught when the result is validated again.
    expect(tryPatch('exercise', 'x1', 'rubric', '"none"')).toMatch(/after patches/);
  });

  it('patches a capstone criterion or the brief itself', () => {
    const cap = examBodyOf(build('capstone'));
    const patched = applyExamPatches(cap, [
      { issue_id: 'i1', target: 'rubric_criterion', id: 'k2', field: 'criterion', value_json: '"Shows the working"' },
      { issue_id: 'i2', target: 'component', id: 'capstone', field: 'title', value_json: '"A clearer title"' },
    ]);
    expect(patched.problems).toEqual([]);
    const out = examOutputOf(patched.body!).capstone!;
    expect([out.title, out.rubric[1]!.criterion]).toEqual(['A clearer title', 'Shows the working']);
    // The item the grader sees is rebuilt from the corrected brief.
    expect(patched.body!.exercises[0]!.rubric[1]!.criterion).toBe('Shows the working');
  });
});
