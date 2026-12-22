import { describe, expect, it } from 'vitest';
import { demoGrade } from '../../../ai/src/demoContent';
import type { RubricRow } from '../content/exercise';
import { checkGradeOutput, combine, deriveGrade, gradeOutput, judge, lowerGrade, needsSecondGrade, ratingFor, readCriteria, type GradeItem, type GradeOutput } from './grade';

const rubric: RubricRow[] = [
  { id: 'c1', criterion: 'States the central idea', points: 2, core: true },
  { id: 'c2', criterion: 'Gives the reason', points: 1, core: false },
  { id: 'c3', criterion: 'Gives an example', points: 1, core: false },
];
const c = (id: string, status: 'met' | 'partly' | 'missed', points: number) => ({ criterion_id: id, status, points_awarded: points, note: '' });
const all = (s1: [string, number], s2: [string, number], s3: [string, number]) => [c('c1', s1[0] as 'met', s1[1]), c('c2', s2[0] as 'met', s2[1]), c('c3', s3[0] as 'met', s3[1])];
const item = (overrides: Partial<GradeItem['item']> = {}): GradeItem => ({
  sid: 'a1.1',
  kind: 'encode',
  item: { type: 'free_recall', node_kind: 'concept', claim: 'A claim.', prompt_md: 'Explain it.', rubric, answer_key: null, ...overrides },
  production: 'An answer.',
  production_truncated: false,
  confidence: 70,
  tool_results: [],
  measurement_notes: [],
  appeal: null,
});
const output = (overrides: Record<string, unknown> = {}): GradeOutput =>
  gradeOutput.parse({
    results: [
      {
        sid: 'a1.1',
        grade: 'recalled',
        criteria: all(['met', 2], ['met', 1], ['met', 1]),
        error_class: null,
        misconceptions: [],
        rubric_notes: '',
        probe_gap: [],
        feedback_line: 'Complete.',
        ungradable_reason: null,
        measurement_caveat: null,
        unverified_by_execution: false,
        appeal_outcome: null,
        agrees_with_tutor: null,
        ...overrides,
      },
    ],
    warnings: [],
  });

describe('deriveGrade and judge', () => {
  it('derives the grade from the criteria: all met, core missed, or in between', () => {
    expect(deriveGrade(rubric, all(['met', 2], ['met', 1], ['met', 1]))).toBe('recalled');
    expect(deriveGrade(rubric, all(['met', 2], ['missed', 0], ['met', 1]))).toBe('partial');
    expect(deriveGrade(rubric, all(['partly', 1], ['met', 1], ['met', 1]))).toBe('partial');
    // A wrong core is lapsed however many other criteria are met.
    expect(deriveGrade(rubric, all(['missed', 0], ['met', 1], ['met', 1]))).toBe('lapsed');
    expect(deriveGrade(rubric, [])).toBe('lapsed');
  });

  it('reads each criterion as the lower of its status and its points', () => {
    const read = readCriteria(rubric, [c('c1', 'met', 1), c('c2', 'missed', 1), c('c3', 'met', 9)]);
    expect(read.map((x) => [x.status, x.points_awarded])).toEqual([
      ['partly', 1],
      ['missed', 1],
      ['met', 1],
    ]);
  });

  it('keeps the lower of the grader’s grade and the derived one, and flags a mismatch', () => {
    const inflated = judge(rubric, { grade: 'recalled', criteria: all(['met', 2], ['missed', 0], ['met', 1]) });
    expect(inflated).toMatchObject({ grade: 'partial', modelGrade: 'recalled', score: 0.75 });
    expect(inflated.flags[0]).toContain('grade_mismatch');
    // A grader stricter than its own criteria also stands.
    expect(judge(rubric, { grade: 'lapsed', criteria: all(['met', 2], ['met', 1], ['met', 1]) })).toMatchObject({ grade: 'lapsed', score: 1 });
    expect(judge(rubric, { grade: 'partial', criteria: all(['met', 2], ['missed', 0], ['missed', 0]) }).flags).toEqual([]);
    expect(lowerGrade('recalled', 'lapsed')).toBe('lapsed');
  });

  it('handles ungradable before anything else', () => {
    expect(judge(rubric, { grade: 'ungradable', criteria: [] })).toEqual({ grade: 'ungradable', modelGrade: 'ungradable', score: 0, criteria: [], flags: [] });
  });
});

describe('second grader', () => {
  it('is wanted for a partial on a boundary only', () => {
    const near = judge(rubric, { grade: 'partial', criteria: all(['met', 2], ['met', 1], ['missed', 0]) });
    const coreShaky = judge(rubric, { grade: 'partial', criteria: all(['partly', 1], ['missed', 0], ['missed', 0]) });
    const clear = judge(rubric, { grade: 'partial', criteria: all(['met', 2], ['missed', 0], ['missed', 0]) });
    expect(needsSecondGrade(rubric, near)).toBe(true);
    expect(needsSecondGrade(rubric, coreShaky)).toBe(true);
    expect(needsSecondGrade(rubric, clear)).toBe(false);
    expect(needsSecondGrade(rubric, judge(rubric, { grade: 'recalled', criteria: all(['met', 2], ['met', 1], ['met', 1]) }))).toBe(false);
  });

  it('takes the lower of two graders and flags a disagreement', () => {
    const partial = judge(rubric, { grade: 'partial', criteria: all(['met', 2], ['met', 1], ['missed', 0]) });
    const lapsed = judge(rubric, { grade: 'lapsed', criteria: all(['missed', 0], ['met', 1], ['missed', 0]) });
    const both = combine(partial, lapsed);
    expect(both.grade).toBe('lapsed');
    expect(both.flags).toContain('graders_disagree: partial and lapsed');
    expect(combine(partial, partial)).toEqual(partial);
  });
});

describe('ratingFor', () => {
  it('maps grades to schedule ratings', () => {
    expect(ratingFor('recalled', 90)).toBe('easy');
    expect(ratingFor('recalled', 70)).toBe('easy');
    expect(ratingFor('recalled', 50)).toBe('good');
    expect(ratingFor('recalled', null)).toBe('good');
    expect(ratingFor('partial', 90)).toBe('hard');
    expect(ratingFor('lapsed', 90)).toBe('again');
    expect(ratingFor('ungradable', 90)).toBeNull();
    // Being told the answer is "hard" at best.
    expect(ratingFor('recalled', 90, true)).toBe('hard');
  });
});

describe('checkGradeOutput', () => {
  it('accepts a consistent result and the demo grader’s output', () => {
    expect(checkGradeOutput(output(), [item()])).toEqual([]);
    expect(checkGradeOutput(gradeOutput.parse(demoGrade({ items: [item()] })), [item()])).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['a different sid', { sid: 'zz' }, 'expected exactly one result with sid "a1.1"'],
    ['a missing criterion', { criteria: [c('c1', 'met', 2), c('c2', 'met', 1)] }, 'needs exactly one entry for "c3"'],
    ['a criterion that is not in the rubric', { criteria: [...all(['met', 2], ['met', 1], ['met', 1]), c('c9', 'met', 1)] }, '"c9" is not in the rubric'],
    ['too many points', { criteria: all(['met', 3], ['met', 1], ['met', 1]) }, 'must be a whole number from 0 to 2'],
    ['half points', { criteria: all(['met', 1.5], ['met', 1], ['met', 1]) }, 'must be a whole number'],
    ['ungradable with no reason', { grade: 'ungradable', criteria: [] }, 'an ungradable result needs its reason'],
    ['a probe gap that names no criterion', { probe_gap: ['c7'] }, 'probe_gap: "c7" is not in the rubric'],
    ['an error class on a concept', { grade: 'partial', error_class: 'slip' }, 'only for procedure items'],
  ])('rejects %s', (_name, overrides, expected) => {
    expect(checkGradeOutput(output(overrides), [item()]).join('\n')).toContain(expected);
  });

  it('allows an error class on a procedure graded below recalled, and an ungradable result with its reason', () => {
    const procedure = item({ node_kind: 'procedure' });
    expect(checkGradeOutput(output({ grade: 'partial', error_class: 'slip', criteria: all(['met', 2], ['missed', 0], ['met', 1]) }), [procedure])).toEqual([]);
    expect(checkGradeOutput(output({ grade: 'ungradable', criteria: [], ungradable_reason: 'The recording is silent.' }), [item()])).toEqual([]);
  });
});
