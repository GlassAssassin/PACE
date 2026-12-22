import { describe, expect, it } from 'vitest';
import type { ExamPolicyJson, LevelExamJson } from '@pace/db';
import { capstonePassed, EXAM_READY_SHARE, examPolicy, examReadiness, levelAchieved, partLabels, scoreExam, type ScoredItem } from './policy';

describe('the names the parts of an exam are shown under', () => {
  it('numbers the parts that share a name and leaves the others as they are', () => {
    expect(partLabels(['Graphing', 'Slope', 'Equations', 'Slope'])).toEqual(['Graphing', 'Slope, part 1', 'Equations', 'Slope, part 2']);
    expect(partLabels(['Key ideas'])).toEqual(['Key ideas']);
    expect(partLabels([])).toEqual([]);
  });
});

const plan = (min_overall = 0.8, min_component = 0.65): LevelExamJson => ({
  format: 'written',
  components: [
    { id: 'x1', strand: 'ideas', task: 'Explain', node_ids: ['n1', 'n2'], weight_points: 3, rubric: [] },
    { id: 'x2', strand: 'methods', task: 'Solve', node_ids: ['n3'], weight_points: 1, rubric: [] },
  ],
  pass_policy: { min_overall, min_component },
});
const policy: ExamPolicyJson = examPolicy(plan());
const components = plan().components;
const item = (itemId: string, nodeKey: string, componentId: string, grade: ScoredItem['grade'], score: number | null): ScoredItem => ({ itemId, nodeKey, componentId, grade, score });
const ORDER = ['n1', 'n2', 'n3'];

describe('examPolicy', () => {
  it('takes its minimums from the course map and names every component as required', () => {
    expect(examPolicy(plan(0.9, 0.7))).toMatchObject({ id: 'level_exam_v1', min_overall: 0.9, min_component: 0.7, required_components: ['x1', 'x2'], on_fail: 'review_then_retake', retake: 'new_items' });
    // The time rules sit together: how long an exam may be planned for, and how it may be paused.
    expect(examPolicy(plan())).toMatchObject({ max_total_minutes: 45, max_pauses: 2, max_pause_minutes: 10 });
  });
  it('never goes below the app’s own floors, whatever the map says', () => {
    expect(examPolicy(plan(0.2, 0.1))).toMatchObject({ min_overall: 0.8, min_component: 0.65 });
    expect(examPolicy(plan(5, 5))).toMatchObject({ min_overall: 1, min_component: 1 });
  });
  it('keeps each minimum to whole points out of 100, rounded up, so the screen shows the figure the rule uses', () => {
    expect(examPolicy(plan(0.805, 0.701))).toMatchObject({ min_overall: 0.81, min_component: 0.71 });
    expect(examPolicy(plan(0.85, 0.7))).toMatchObject({ min_overall: 0.85, min_component: 0.7 });
  });
});

describe('examReadiness', () => {
  it('is not ready while any live idea is untaught', () => {
    expect(examReadiness(['mastered', 'mastered', 'mastered', 'untouched'])).toMatchObject({ total: 4, taught: 3, mastered: 3, ready: false });
    expect(examReadiness(['mastered', 'mastered', 'mastered', 'frontier']).ready).toBe(false);
  });
  it('needs three quarters of the live ideas mastered, rounded up', () => {
    expect(EXAM_READY_SHARE).toBe(0.75);
    expect(examReadiness(['mastered', 'mastered', 'mastered', 'learning'])).toMatchObject({ needed: 3, mastered: 3, ready: true });
    expect(examReadiness(['mastered', 'mastered', 'learning', 'learning'])).toMatchObject({ needed: 3, ready: false });
    expect(examReadiness(['mastered', 'mastered', 'mastered', 'mastered', 'learning'])).toMatchObject({ needed: 4, ready: true });
    expect(examReadiness(['mastered', 'mastered', 'mastered', 'learning', 'learning'])).toMatchObject({ needed: 4, ready: false });
  });
  it('does not count a decaying idea as mastered, and leaves retired ideas out altogether', () => {
    expect(examReadiness(['mastered', 'mastered', 'decaying', 'decaying'])).toMatchObject({ taught: 4, mastered: 2, ready: false });
    expect(examReadiness(['mastered', 'retired', 'retired'])).toMatchObject({ total: 1, taught: 1, needed: 1, ready: true });
  });
  it('is never ready for a level with nothing in it', () => {
    expect(examReadiness([])).toMatchObject({ total: 0, ready: false });
    expect(examReadiness(['retired'])).toMatchObject({ total: 0, ready: false });
  });
});

describe('scoreExam', () => {
  it('passes when every component and the weighted overall reach their minimums', () => {
    const scored = scoreExam(policy, components, [item('a', 'n1', 'x1', 'recalled', 1), item('b', 'n2', 'x1', 'partial', 0.667), item('c', 'n3', 'x2', 'recalled', 1)], ORDER);
    expect(scored.passed).toBe(true);
    expect(scored.result).toMatchObject({ outcome: 'passed', deferredReason: null, revisit: ['n2'] });
    // x1 = (1 + 0.667) / 2 = 0.8335, stored as 0.833 (cut, never rounded up); overall = (0.8335 × 3 + 1 × 1) / 4 = 0.875125.
    expect(scored.components).toEqual([
      { id: 'x1', strand: 'ideas', weight: 0.75, score: 0.833, items: 2, graded: 2, recalled: 1, met: true },
      { id: 'x2', strand: 'methods', weight: 0.25, score: 1, items: 1, graded: 1, recalled: 1, met: true },
    ]);
    expect(scored.result.overall).toBe(0.875);
  });

  it('fails on the overall score even when every component clears its own minimum', () => {
    const scored = scoreExam(policy, components, [item('a', 'n1', 'x1', 'partial', 0.7), item('b', 'n2', 'x1', 'partial', 0.7), item('c', 'n3', 'x2', 'partial', 0.7)], ORDER);
    expect(scored.components.every((c) => c.met)).toBe(true);
    expect(scored).toMatchObject({ passed: false, result: { outcome: 'failed', overall: 0.7, revisit: ['n1', 'n2', 'n3'] } });
  });

  it('fails on one weak component even when the overall score is high', () => {
    // The light component is missed outright; the heavy one is perfect: overall 0.75 × 1 + 0.25 × 0 = 0.75.
    const low = scoreExam(policy, components, [item('a', 'n1', 'x1', 'recalled', 1), item('b', 'n2', 'x1', 'recalled', 1), item('c', 'n3', 'x2', 'lapsed', 0)], ORDER);
    expect(low).toMatchObject({ passed: false, result: { outcome: 'failed', revisit: ['n3'] } });
    // With weights 9 to 1 the overall is 0.9, over the bar, and the weak component still fails it.
    const heavy = [{ ...components[0]!, weight_points: 9 }, components[1]!];
    const scored = scoreExam(policy, heavy, [item('a', 'n1', 'x1', 'recalled', 1), item('c', 'n3', 'x2', 'lapsed', 0)], ORDER);
    expect(scored.result.overall).toBe(0.9);
    expect(scored).toMatchObject({ passed: false, result: { outcome: 'failed' } });
    expect(scored.components[1]).toMatchObject({ score: 0, met: false });
  });

  it('sits exactly on the line as a pass', () => {
    const scored = scoreExam(policy, components, [item('a', 'n1', 'x1', 'partial', 0.8), item('c', 'n3', 'x2', 'partial', 0.8)], ORDER);
    expect(scored).toMatchObject({ passed: true, result: { outcome: 'passed', overall: 0.8 } });
    const under = scoreExam(policy, components, [item('a', 'n1', 'x1', 'partial', 0.799), item('c', 'n3', 'x2', 'partial', 0.8)], ORDER);
    expect(under).toMatchObject({ passed: false, result: { outcome: 'failed', overall: 0.799 } });
  });

  it('never rounds a score up to the line: a hair under is a fail, and is shown as under', () => {
    // 0.8, 0.8 and 0.799 average 0.79967: rounding to three places would make it 0.800 and a pass.
    const one = [{ ...components[0]!, weight_points: 1 }];
    const policyOne = { ...policy, required_components: ['x1'] };
    const overall = scoreExam(policyOne, one, [item('a', 'n1', 'x1', 'partial', 0.8), item('b', 'n1', 'x1', 'partial', 0.8), item('c', 'n2', 'x1', 'partial', 0.799)], ORDER);
    expect(overall).toMatchObject({ passed: false, result: { outcome: 'failed', overall: 0.799 } });
    // The same for a part's own minimum: 0.65, 0.65 and 0.649 average 0.64967.
    const part = scoreExam(policyOne, one, [item('a', 'n1', 'x1', 'partial', 0.65), item('b', 'n1', 'x1', 'partial', 0.65), item('c', 'n2', 'x1', 'partial', 0.649)], ORDER);
    expect(part.components[0]).toMatchObject({ score: 0.649, met: false });
    expect(part.passed).toBe(false);
  });

  it('treats a score that is on the line only up to floating-point noise as on the line', () => {
    // 0.1 + 0.7 is 0.7999999999999999 in floating point; three such parts must still count as 0.8.
    const one = [{ ...components[0]!, weight_points: 1 }];
    const scored = scoreExam({ ...policy, required_components: ['x1'] }, one, [item('a', 'n1', 'x1', 'partial', 0.1 + 0.7), item('b', 'n1', 'x1', 'partial', 0.8)], ORDER);
    expect(scored).toMatchObject({ passed: true, result: { outcome: 'passed', overall: 0.8 } });
  });

  it('leaves an answer that could not be graded out of the score, and never calls the exam passed on part of the evidence', () => {
    const scored = scoreExam(policy, components, [item('a', 'n1', 'x1', 'recalled', 1), item('b', 'n2', 'x1', 'ungradable', 0), item('c', 'n3', 'x2', 'recalled', 1)], ORDER);
    // The ungradable answer is not a miss: the part's score is the mean of what was graded.
    expect(scored.components[0]).toMatchObject({ score: 1, items: 2, graded: 1, met: true });
    // But a pass needs every answer graded, so an unreadable answer can't be a way around the exam.
    expect(scored).toMatchObject({ passed: null, result: { outcome: 'deferred', overall: 1, revisit: [] } });
    expect(scored.result.deferredReason).toContain('1 of your 3 answers could not be graded');
  });

  it('does not count an ungradable answer against the learner: a fail must hold even if it had been fully right', () => {
    const one = [{ ...components[0]!, weight_points: 1 }];
    const policyOne = { ...policy, required_components: ['x1'] };
    // Two graded at 0.7 and two ungradable: 0.7 is under the bar, but with the other two right it would be 0.85.
    const open = scoreExam(policyOne, one, [item('a', 'n1', 'x1', 'partial', 0.7), item('b', 'n1', 'x1', 'partial', 0.7), item('c', 'n2', 'x1', 'ungradable', 0), item('d', 'n2', 'x1', 'ungradable', 0)], ORDER);
    expect(open).toMatchObject({ passed: null, result: { outcome: 'deferred', overall: 0.7 } });
    // Two misses and one ungradable: even with that one right it is 1 in 3, so it is a fail.
    const shut = scoreExam(policyOne, one, [item('a', 'n1', 'x1', 'lapsed', 0), item('b', 'n1', 'x1', 'lapsed', 0), item('c', 'n2', 'x1', 'ungradable', 0)], ORDER);
    expect(shut).toMatchObject({ passed: false, result: { outcome: 'failed', overall: 0, deferredReason: null } });
  });

  it('defers, with the reason, when a required component has nothing that could be graded', () => {
    const scored = scoreExam(policy, components, [item('a', 'n1', 'x1', 'recalled', 1), item('c', 'n3', 'x2', 'ungradable', 0)], ORDER);
    expect(scored.passed).toBeNull();
    expect(scored.result).toMatchObject({ outcome: 'deferred', overall: 1 });
    expect(scored.result.deferredReason).toContain('1 of your 2 answers could not be graded');
    expect(scored.components[1]).toMatchObject({ score: null, met: null, graded: 0 });
  });

  it('fails rather than defers when what was graded already falls short', () => {
    const scored = scoreExam(policy, components, [item('a', 'n1', 'x1', 'lapsed', 0), item('c', 'n3', 'x2', 'ungradable', 0)], ORDER);
    expect(scored).toMatchObject({ passed: false, result: { outcome: 'failed', overall: 0, deferredReason: null } });
  });

  it('counts a question the clock cut off as unanswered: it earns nothing, and points at no idea to go back over', () => {
    const cutOff: ScoredItem = { ...item('b', 'n2', 'x1', 'lapsed', 0), unanswered: true };
    // One of two in the first part unanswered: 0.5 there, which is under the part's minimum.
    const failed = scoreExam(policy, components, [item('a', 'n1', 'x1', 'recalled', 1), cutOff, item('c', 'n3', 'x2', 'recalled', 1)], ORDER);
    expect(failed).toMatchObject({ passed: false, result: { outcome: 'failed', overall: 0.625, deferredReason: null, revisit: [] } });
    expect(failed.components[0]).toMatchObject({ score: 0.5, items: 2, graded: 2, recalled: 1, met: false });
    expect(failed.result.items[1]).toEqual({ itemId: 'b', nodeKey: 'n2', componentId: 'x1', grade: 'lapsed', score: 0, unanswered: true });
    expect(failed.result.items[0]).not.toHaveProperty('unanswered');
    // An answered miss beside it is still something to go back over.
    const mixed = scoreExam(policy, components, [item('a', 'n1', 'x1', 'partial', 0.5), cutOff, item('c', 'n3', 'x2', 'recalled', 1)], ORDER);
    expect(mixed.result.revisit).toEqual(['n1']);
    // Unanswered is not "could not be graded": it never turns a fail into "no result yet".
    const nothing = scoreExam(policy, components, [{ ...item('a', 'n1', 'x1', 'lapsed', 0), unanswered: true }, cutOff, { ...item('c', 'n3', 'x2', 'lapsed', 0), unanswered: true }], ORDER);
    expect(nothing).toMatchObject({ passed: false, result: { outcome: 'failed', overall: 0, revisit: [] } });
  });

  it('defers when nothing at all could be graded, or a required component has no questions', () => {
    const none = scoreExam(policy, components, [item('a', 'n1', 'x1', 'ungradable', 0), item('c', 'n3', 'x2', null, null)], ORDER);
    expect(none).toMatchObject({ passed: null, result: { outcome: 'deferred', overall: null } });
    const empty = scoreExam(policy, components, [item('a', 'n1', 'x1', 'recalled', 1)], ORDER);
    expect(empty.result).toMatchObject({ outcome: 'deferred', deferredReason: expect.stringContaining('no questions that could be graded') });
    expect(scoreExam(policy, components, [], ORDER)).toMatchObject({ passed: null, result: { outcome: 'deferred', overall: null, revisit: [] } });
  });

  it('lists what to go back over in course order, each idea once', () => {
    const scored = scoreExam(policy, components, [item('c', 'n3', 'x2', 'lapsed', 0), item('a', 'n1', 'x1', 'partial', 0.5), item('b', 'n1', 'x1', 'lapsed', 0), item('d', 'n9', 'x1', 'lapsed', 0)], ORDER);
    expect(scored.result.revisit).toEqual(['n1', 'n3', 'n9']);
  });

  it('gives the same result however many times it is worked out', () => {
    const items = [item('a', 'n1', 'x1', 'recalled', 1), item('b', 'n2', 'x1', 'lapsed', 0), item('c', 'n3', 'x2', 'recalled', 1)];
    const once = scoreExam(policy, components, items, ORDER);
    expect(scoreExam(policy, components, items, ORDER)).toEqual(once);
    // The order the answers are listed in changes nothing about the scores or the outcome.
    const reversed = scoreExam(policy, components, [...items].reverse(), ORDER);
    expect(reversed.components).toEqual(once.components);
    expect(reversed.result).toMatchObject({ outcome: once.result.outcome, overall: once.result.overall, revisit: once.result.revisit });
  });
});

describe('the capstone and the level', () => {
  it('passes the capstone on enough points with the core criterion not missed', () => {
    expect(capstonePassed(policy, 'recalled', 1)).toBe(true);
    expect(capstonePassed(policy, 'partial', 0.8)).toBe(true);
    expect(capstonePassed(policy, 'partial', 0.79)).toBe(false);
    // A missed core is graded lapsed, however many other points were earned.
    expect(capstonePassed(policy, 'lapsed', 0.9)).toBe(false);
    expect(capstonePassed(policy, 'ungradable', 0)).toBeNull();
  });
  it('counts a level as achieved only with both the exam and the capstone', () => {
    expect([levelAchieved(true, true), levelAchieved(true, false), levelAchieved(false, true), levelAchieved(false, false)]).toEqual([true, false, false, false]);
  });
});
