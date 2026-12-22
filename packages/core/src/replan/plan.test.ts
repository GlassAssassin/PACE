import { describe, expect, it } from 'vitest';
import type { Exercise } from '../content/exercise';
import { actionTitle, checkReplan, type CourseShape } from './plan';
import { replanOutput, type RemediationNode, type ReplanAction, type ReplanOutput } from './schema';

/**
 * A small course: one level, two units. Lesson les1 (n1, n2) is done; les2 (n3, n4) and les3
 * (n5) have not been started. n4 requires n3; n5 is in the second unit.
 */
function shape(): CourseShape {
  const node = (key: string, unitId: string, order: number, requires: string[] = [], kind = 'concept') => ({ nodeKey: key, title: `Topic ${key}`, unitId, levelId: 'lv1', order, kind, strand: 's1', state: 'untouched', edges: { requires, contrasts_with: [], analogous_to: [] } });
  const lesson = (key: string, unitId: string, order: number, nodeKeys: string[], status: string) => ({ id: key, lessonKey: key, unitId, levelId: 'lv1', order, nodeKeys, status });
  return {
    levelRows: [{ id: 'lv1', levelKey: 'L1', name: 'Basics', order: 0 }],
    unitRows: [
      { id: 'u1', unitKey: 'U1', levelId: 'lv1', order: 0, title: 'First unit' },
      { id: 'u2', unitKey: 'U2', levelId: 'lv1', order: 1, title: 'Second unit' },
    ],
    nodes: [node('n1', 'u1', 0), node('n2', 'u1', 1, ['n1']), node('n3', 'u1', 2), node('n4', 'u1', 3, ['n3']), node('n5', 'u2', 4, ['n2'])],
    lessons: [lesson('les1', 'u1', 0, ['n1', 'n2'], 'done'), lesson('les2', 'u1', 1, ['n3', 'n4'], 'ready'), lesson('les3', 'u2', 2, ['n5'], 'queued')],
    eligible: new Set(['n3', 'n4', 'n5']),
    taught: new Set(['n1', 'n2']),
  } as unknown as CourseShape;
}

const why = { reason: 'Because of how it is going.', evidence: ['n2: 3 lapses in the last 4 reviews'] };
const proof = (id: string, nodeId: string, over: Partial<Exercise> = {}): Exercise =>
  ({
    id,
    node_id: nodeId,
    type: 'free_recall',
    difficulty: 5,
    prompt_md: 'From memory, what is the idea?',
    assets: [],
    answer: { model_answer_md: 'A complete answer states the idea and why it holds.' },
    accept: [],
    rubric: [
      { id: 'c1', criterion: 'States the idea', points: 2, core: true },
      { id: 'c2', criterion: 'Gives the reason', points: 1, core: false },
    ],
    hints: [],
    explanation_md: 'Why the idea holds.',
    distractor_feedback: [],
    misconception_tags: [],
    solicit_explanation: false,
    sources: [],
    est_minutes: 2,
    ...over,
  }) as Exercise;
const extra = (over: Partial<RemediationNode> = {}): RemediationNode => ({
  id: 'rn1',
  title: 'The idea, taken apart again',
  kind: 'concept',
  claim: 'The idea, set against the mistake.',
  probe: 'What is the difference?',
  rubric: [
    { id: 'c1', criterion: 'States the idea', core: true },
    { id: 'c2', criterion: 'Says why the mistake fails', core: false },
  ],
  transfer_probe: null,
  edges: { requires: ['n2'], contrasts_with: [], analogous_to: [] },
  threshold: false,
  strand: 's1',
  level_id: 'L1',
  unit_id: 'U1',
  est_minutes: 10,
  exercise_types: ['free_recall'],
  tools_required: [],
  misconceptions_addressed: ['mix_up'],
  mastery_policy: 'default_concept',
  viz: null,
  contrast: null,
  practice: null,
  ...over,
});
const out = (actions: ReplanAction[], over: Partial<ReplanOutput> = {}): ReplanOutput => ({ actions, no_change_reasons: [], learner_message_md: actions.length ? 'Here is what changes.' : '', warnings: [], ...over });
const issues = (actions: ReplanAction[], over: Partial<ReplanOutput> = {}): string[] => checkReplan(out(actions, over), shape());

describe('checkReplan', () => {
  it('accepts "nothing should change" only with a reason and no message', () => {
    expect(issues([], { no_change_reasons: ['Going to plan.'] })).toEqual([]);
    expect(issues([])).toEqual(['no_change_reasons: say why nothing should change']);
    expect(issues([], { no_change_reasons: ['x'], learner_message_md: 'Something changed.' })).toEqual(['learner_message_md: leave it empty when nothing changes']);
    expect(issues([{ action: 'adjust_pacing', lessons_per_week: 3, ...why }], { learner_message_md: ' ' })).toEqual(['learner_message_md: say in 1 to 3 sentences what changes and why']);
  });

  it('lets a skip touch only unstarted topics, each tested by a real question with no hints', () => {
    const skip = (over: Partial<Extract<ReplanAction, { action: 'skip_with_proof' }>> = {}): ReplanAction => ({ action: 'skip_with_proof', node_ids: ['n3'], proof_items: [proof('p1', 'n3'), proof('p2', 'n3')], ...why, ...over });
    expect(issues([skip()])).toEqual([]);
    expect(issues([skip({ node_ids: ['n1'], proof_items: [proof('p1', 'n1'), proof('p2', 'n1')] })])).toEqual(['actions[0].node_ids: "n1" is not in eligible_node_ids']);
    expect(issues([skip({ node_ids: ['n3', 'n4'] })])).toEqual(['actions[0].proof_items: no item tests "n4"']);
    expect(issues([skip({ proof_items: [proof('p1', 'n3'), proof('p2', 'n5')] })])).toEqual(['actions[0].proof_items.p2.node_id: must be one of this action\'s node_ids']);
    expect(issues([skip({ proof_items: [proof('p1', 'n3'), proof('p1', 'n3')] })])).toContain('actions[0].proof_items: the id "p1" is used twice');
    const hinted = proof('p2', 'n3', { hints: [{ rung: 'orient', text_md: 'Think about it.' }] } as unknown as Partial<Exercise>);
    expect(issues([skip({ proof_items: [proof('p1', 'n3'), hinted] })])).toEqual(['actions[0].proof_items.p2.hints: a proof item has no hints']);
    const closed = { ...proof('p2', 'n3'), type: 'short_answer', answer: { canonical: '4' } } as unknown as Exercise;
    expect(issues([skip({ proof_items: [proof('p1', 'n3'), closed] })])[0]).toBe('actions[0].proof_items.p2.type: a proof item is free_recall or worked_problem');
    // A rubric with no core criterion is sent back, as it would be in a lesson.
    const loose = proof('p2', 'n3', { rubric: [{ id: 'c1', criterion: 'x', points: 1, core: false }, { id: 'c2', criterion: 'y', points: 1, core: false }] } as Partial<Exercise>);
    expect(issues([skip({ proof_items: [proof('p1', 'n3'), loose] })]).length).toBeGreaterThan(0);
  });

  it('only merges unstarted topics of one unit, and only into fewer lessons', () => {
    expect(issues([{ action: 'compress', node_ids: ['n3', 'n4'], target_lessons: 1, ...why }])).toEqual(['actions[0].target_lessons: these nodes are already planned as 1 lessons; propose fewer or drop the action']);
    expect(issues([{ action: 'compress', node_ids: ['n4', 'n5'], target_lessons: 1, ...why }])).toEqual([
      'actions[0].node_ids: compress nodes of one unit at a time',
      'actions[0].node_ids: "n3" shares a planned lesson with these nodes; include it, or leave that lesson out',
    ]);
    expect(issues([{ action: 'compress', node_ids: ['n1', 'n2'], target_lessons: 1, ...why }])).toEqual(['actions[0].node_ids: "n1" is not in eligible_node_ids', 'actions[0].node_ids: "n2" is not in eligible_node_ids']);
    // Two lessons into one is a real change.
    const two = shape();
    (two.lessons as unknown as { nodeKeys: string[] }[])[1]!.nodeKeys = ['n3'];
    (two.lessons as unknown[]).splice(2, 0, { id: 'les4', lessonKey: 'les4', unitId: 'u1', levelId: 'lv1', order: 2, nodeKeys: ['n4'], status: 'queued' });
    expect(checkReplan(out([{ action: 'compress', node_ids: ['n3', 'n4'], target_lessons: 1, ...why }]), two)).toEqual([]);
    // Only whole lessons that follow one another: n4 could otherwise land ahead of the n3 it requires.
    const three = shape();
    (three.lessons as unknown as { nodeKeys: string[] }[])[1]!.nodeKeys = ['n3'];
    (three.lessons as unknown[]).splice(2, 0, { id: 'les4', lessonKey: 'les4', unitId: 'u1', levelId: 'lv1', order: 2, nodeKeys: ['n4', 'n6'], status: 'queued' }, { id: 'les5', lessonKey: 'les5', unitId: 'u1', levelId: 'lv1', order: 3, nodeKeys: ['n7'], status: 'queued' });
    (three.nodes as unknown[]).push({ nodeKey: 'n6', title: 'Topic n6', unitId: 'u1', levelId: 'lv1', order: 5, edges: { requires: [], contrasts_with: [], analogous_to: [] } }, { nodeKey: 'n7', title: 'Topic n7', unitId: 'u1', levelId: 'lv1', order: 6, edges: { requires: ['n6'], contrasts_with: [], analogous_to: [] } });
    for (const k of ['n6', 'n7']) three.eligible.add(k);
    expect(checkReplan(out([{ action: 'compress', node_ids: ['n3', 'n4'], target_lessons: 1, ...why }]), three)).toEqual(['actions[0].node_ids: "n6" shares a planned lesson with these nodes; include it, or leave that lesson out']);
    expect(checkReplan(out([{ action: 'compress', node_ids: ['n3', 'n7'], target_lessons: 1, ...why }]), three)).toEqual(['actions[0].node_ids: these nodes are not planned one after another; compress a run of neighboring lessons']);
    expect(checkReplan(out([{ action: 'compress', node_ids: ['n3', 'n4', 'n6', 'n7'], target_lessons: 2, ...why }]), three)).toEqual([]);
  });

  it('places an extra lesson before an unstarted topic, in its unit, built on what was already taught', () => {
    const add = (node: RemediationNode, before = 'n3'): ReplanAction => ({ action: 'insert_remediation', before_node_id: before, new_nodes: [node], misconception_tags: ['mix_up'], ...why });
    expect(issues([add(extra())])).toEqual([]);
    expect(issues([add(extra(), 'n2')])).toEqual(['actions[0].before_node_id: "n2" is not in eligible_node_ids']);
    expect(issues([add(extra({ unit_id: 'U2' }))])).toEqual(['actions[0].new_nodes.rn1.unit_id: expected "U1", the unit of before_node_id']);
    expect(issues([add(extra({ level_id: 'L2' }))])).toEqual(['actions[0].new_nodes.rn1.level_id: expected "L1", the level of before_node_id']);
    expect(issues([add(extra({ kind: 'procedure' }))])).toEqual(['actions[0].new_nodes.rn1: a remediation node is a concept or a fact with practice: null']);
    expect(issues([add(extra({ edges: { requires: ['n4'], contrasts_with: [], analogous_to: [] } }))])).toEqual([
      'actions[0].new_nodes.rn1.edges.requires: "n4" has not been taught yet; require the node the learner struggled with',
      'actions[0].new_nodes.rn1.edges.requires: must include the existing node the learner struggled with',
    ]);
    expect(issues([add(extra({ edges: { requires: ['n99'], contrasts_with: [], analogous_to: [] } }))])).toEqual([
      'actions[0].new_nodes.rn1.edges.requires: "n99" is not a node of this course',
      'actions[0].new_nodes.rn1.edges.requires: must include the existing node the learner struggled with',
    ]);
    expect(issues([add(extra({ rubric: [{ id: 'c1', criterion: 'a', core: true }, { id: 'c2', criterion: 'b', core: true }] }))])).toEqual(['actions[0].new_nodes.rn1.rubric: exactly one criterion must be core']);
    // Two new nodes: the second may build on the first, never the other way around, so there can be no loop.
    const pair = (first: string[], second: string[]): ReplanAction => ({
      action: 'insert_remediation',
      before_node_id: 'n3',
      new_nodes: [extra({ edges: { requires: first, contrasts_with: [], analogous_to: [] } }), extra({ id: 'rn2', edges: { requires: second, contrasts_with: [], analogous_to: [] } })],
      misconception_tags: [],
      ...why,
    });
    expect(issues([pair(['n2'], ['n2', 'rn1'])])).toEqual([]);
    expect(issues([pair(['n2', 'rn2'], ['n2', 'rn1'])])).toEqual(['actions[0].new_nodes.rn1.edges.requires: "rn2" comes after this node; list it first']);
    // A topic skipped by proof was never taught here, so nothing can be built on it.
    const skipped = shape();
    skipped.taught.delete('n2');
    expect(checkReplan(out([add(extra())]), skipped)).toEqual([
      'actions[0].new_nodes.rn1.edges.requires: "n2" has not been taught yet; require the node the learner struggled with',
      'actions[0].new_nodes.rn1.edges.requires: must include the existing node the learner struggled with',
    ]);
    expect(issues([add(extra({ viz: { affordance: 'some', widget: 'parameter_slider', hook: 'x' } }))])).toContain('actions[0].new_nodes.rn1.viz: must be null');
    // The replanner's own IDs are a separate series, and the schema holds it to that.
    expect(replanOutput.safeParse(out([add(extra({ id: 'n9' as 'rn1' }))])).success).toBe(false);
    expect(replanOutput.safeParse(out([add(extra({ edges: { requires: [], contrasts_with: [], analogous_to: [] } }))])).success).toBe(false);
  });

  it('reorders a unit\'s unstarted topics only into an order that keeps prerequisites first', () => {
    expect(issues([{ action: 'reorder', unit_id: 'U1', node_order: ['n3', 'n4'], ...why }])).toEqual([]);
    expect(issues([{ action: 'reorder', unit_id: 'U1', node_order: ['n4', 'n3'], ...why }])).toEqual(['actions[0].node_order: "n4" requires "n3", which would now come after it']);
    expect(issues([{ action: 'reorder', unit_id: 'U1', node_order: ['n3', 'n2'], ...why }])).toEqual(['actions[0].node_order: list every eligible node of U1 exactly once (n3, n4)']);
    expect(issues([{ action: 'reorder', unit_id: 'U9', node_order: ['n3', 'n4'], ...why }])).toEqual(['actions[0].unit_id: "U9" is not a unit of this course']);
  });

  it('refuses two changes to the same topic, and two changes of pace', () => {
    const twice: ReplanAction[] = [
      { action: 'skip_with_proof', node_ids: ['n3'], proof_items: [proof('p1', 'n3'), proof('p2', 'n3')], ...why },
      { action: 'reorder', unit_id: 'U1', node_order: ['n3', 'n4'], ...why },
    ];
    expect(issues(twice)).toEqual(['actions: "n3" is changed by more than one action']);
    expect(issues([{ action: 'adjust_pacing', lessons_per_week: 3, ...why }, { action: 'adjust_pacing', lessons_per_week: 4, ...why }])).toEqual(['actions: propose at most one adjust_pacing']);
    // More than a lesson a day cannot be applied, so it cannot be offered.
    expect(replanOutput.safeParse(out([{ action: 'adjust_pacing', lessons_per_week: 8, ...why }])).success).toBe(false);
    expect(replanOutput.safeParse(out([{ action: 'adjust_pacing', lessons_per_week: 7, ...why }])).success).toBe(true);
  });
});

describe('actionTitle', () => {
  it('says each change in plain words, with the topics\' own titles', () => {
    const s = shape();
    expect(actionTitle({ action: 'skip_with_proof', node_ids: ['n3'], proof_items: [proof('p1', 'n3'), proof('p2', 'n3')], ...why }, s)).toBe('Skip “Topic n3” if you can answer 2 questions on it');
    expect(actionTitle({ action: 'compress', node_ids: ['n3', 'n4'], target_lessons: 1, ...why }, s)).toBe('Cover “Topic n3”, “Topic n4” in one lesson');
    expect(actionTitle({ action: 'insert_remediation', before_node_id: 'n3', new_nodes: [extra()], misconception_tags: [], ...why }, s)).toBe('Add a short lesson: “The idea, taken apart again”');
    expect(actionTitle({ action: 'reorder', unit_id: 'U1', node_order: ['n3', 'n4'], ...why }, s)).toBe('Change the order of what comes next in “First unit”');
    expect(actionTitle({ action: 'adjust_pacing', lessons_per_week: 1, ...why }, s)).toBe('Plan for one lesson a week');
  });
});
