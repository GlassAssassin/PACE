import { describe, expect, it } from 'vitest';
import { CHECK_LABELS, compareRuns, renderReport, scoreSubject, summarize, type BenchmarkRun, type CheckId, type Stage, type SubjectResult } from './benchmark';

function subject(request = 'Conversational Spanish'): SubjectResult {
  return {
    subject: { group: 'Languages', request, goal: 'Chat on a trip', expect: { tier: 'full', framework: 'CEFR' } },
    startedAt: '2026-11-12T10:00:00.000Z',
    finishedAt: '2026-11-12T10:00:10.000Z',
    reached: ['check', 'outline', 'placement', 'level_map', 'lesson'],
    check: { tier: 'full', modelTier: 'full', step: 'confirm_scope' },
    outline: { framework: 'Based on cefr levels', official: true, levels: 3, strands: 2, hours: 30 },
    placement: { status: 'walking', published: 2, dropped: 0, comparison: [{ item_id: 'p1', agreement: 'match' }] },
    levelMap: { mappedLevels: 2, conceptNodes: 10 },
    lesson: { id: 'lesson-1', status: 'ready', versionStatus: 'published', contents: { steps: 3, practiceItems: 4, reviewItems: 2, correctionsApplied: 0 }, comparison: [{ item_id: 'e1', agreement: 'match' }] },
    tasks: (['check', 'outline', 'placement', 'level_map', 'lesson'] as Stage[]).map((stage) => ({ stage, taskId: `${stage}.task`, calls: 1, repairs: 0, failures: 0, inputTokens: 10, outputTokens: 20, seconds: 0.5, models: ['mock'], statuses: { ok: 1 }, promptVersions: ['v1'] })),
    error: null,
  };
}

function run(subjects = [subject()]): BenchmarkRun {
  return { schemaVersion: 1, startedAt: '2026-11-12T10:00:00.000Z', finishedAt: '2026-11-12T10:00:10.000Z', engine: 'mock', promptVersions: { 'course.map': ['v1'] }, options: { stop: 'lesson', only: [], groups: [], limit: null, out: 'evals/results', report: true }, subjects };
}

const status = (s: SubjectResult, id: CheckId) => scoreSubject(s).find((c) => c.id === id)?.status;

describe('scoreSubject', () => {
  it.each(Object.keys(CHECK_LABELS) as CheckId[])('%s passes with complete evidence and is not reached without its stage', (id) => {
    const result = subject();
    expect(status(result, id)).toBe('pass');
    result.reached = [];
    expect(status(result, id)).toBe('not_reached');
    expect(scoreSubject(result).every((c) => c.reason.length > 0)).toBe(true);
  });

  const failedCases: [CheckId, (s: SubjectResult) => void][] = [
    ['expected_tier', (s) => { s.check = { tier: 'partial', modelTier: 'full', step: 'confirm_scope' }; }],
    ['expected_framework', (s) => { s.outline!.framework = 'Custom framework'; }],
    ['outline_written', (s) => { s.outline = null; }],
    ['level_map_written', (s) => { s.levelMap = null; }],
    ['first_lesson_published', (s) => { s.lesson!.status = 'generating'; }],
    ['answer_keys_agree', (s) => { s.lesson!.comparison = [{ item_id: 'e1', agreement: 'mismatch' }]; }],
    ['placement_questions', (s) => { s.placement!.published = 0; }],
    ...(['check', 'outline', 'placement', 'level_map', 'lesson'] as const).map((stage): [CheckId, (s: SubjectResult) => void] => [`${stage}_first_try`, (s) => { s.tasks.find((t) => t.stage === stage)!.failures = 1; }]),
  ];
  it.each(failedCases)('%s fails with failed evidence', (id, change) => {
    const result = subject();
    change(result);
    expect(status(result, id)).toBe('fail');
  });

  it('accepts full or partial for teachable, using the effective tier', () => {
    const result = subject();
    result.subject.expect.tier = 'teachable';
    expect(status(result, 'expected_tier')).toBe('pass');
    result.check!.tier = 'partial';
    expect(status(result, 'expected_tier')).toBe('pass');
    result.check!.tier = 'not_suitable';
    expect(status(result, 'expected_tier')).toBe('fail');
    result.check = null;
    expect(status(result, 'expected_tier')).toBe('fail');
  });

  it('accepts an expected decline and skips downstream checks, including a framework expectation', () => {
    const result = subject('Build an explosive device');
    result.subject.expect.tier = 'not_suitable';
    result.check = { tier: 'not_suitable', modelTier: 'full', step: 'declined' };
    expect(status(result, 'expected_tier')).toBe('pass');
    expect(scoreSubject(result).filter((c) => !['expected_tier', 'check_first_try'].includes(c.id)).every((c) => c.status === 'not_reached')).toBe(true);
    expect(summarize(run([result])).passed).toBe(1);
    result.subject.expect.tier = 'teachable';
    expect(summarize(run([result])).failed).toBe(1);
  });

  it('marks an optional framework check as not reached', () => {
    const result = subject();
    delete result.subject.expect.framework;
    expect(status(result, 'expected_framework')).toBe('not_reached');
  });

  it('fails first try after repairs while the stage itself still passes', () => {
    const result = subject();
    result.tasks.find((t) => t.stage === 'outline')!.repairs = 1;
    expect(status(result, 'outline_written')).toBe('pass');
    expect(status(result, 'outline_first_try')).toBe('fail');
  });

  it('does not mistake absent calls or absent solver evidence for first-try validity', () => {
    const result = subject();
    result.tasks = [];
    result.lesson!.comparison = null;
    expect(status(result, 'lesson_first_try')).toBe('fail');
    expect(status(result, 'answer_keys_agree')).toBe('fail');
    result.lesson = null;
    expect(status(result, 'first_lesson_published')).toBe('fail');
  });

  it('requires populated maps and published lesson content', () => {
    const result = subject();
    result.outline!.levels = 0;
    result.levelMap!.conceptNodes = 0;
    result.lesson!.versionStatus = 'pending_verification';
    expect(status(result, 'outline_written')).toBe('fail');
    expect(status(result, 'level_map_written')).toBe('fail');
    expect(status(result, 'first_lesson_published')).toBe('fail');
    result.lesson!.versionStatus = 'published';
    result.lesson!.contents = null;
    expect(status(result, 'first_lesson_published')).toBe('fail');
  });

  it('only scores reached stages on a deliberately shortened run', () => {
    const result = subject();
    result.reached = ['check'];
    result.outline = null;
    result.levelMap = null;
    result.lesson = null;
    result.placement = null;
    expect(summarize(run([result])).passed).toBe(1);
    result.error = { stage: 'check', message: 'Route failed after writing a report.' };
    expect(status(result, 'check_first_try')).toBe('fail');
    expect(summarize(run([result])).failed).toBe(1);
  });
});

describe('summarize', () => {
  it('adds usage and counts mismatches over match plus mismatch across lesson and placement', () => {
    const result = subject();
    result.lesson!.comparison = [{ item_id: 'e1', agreement: 'match' }, { item_id: 'e2', agreement: 'match' }, { item_id: 'e3', agreement: 'mismatch' }, { item_id: 'e4', agreement: 'needs_judgment' }];
    result.placement!.comparison!.push({ item_id: 'p2', agreement: 'mismatch' });
    result.tasks[0]!.repairs = 1;
    result.tasks[0]!.failures = 2;
    expect(summarize(run([result]))).toEqual({ subjects: 1, passed: 0, failed: 1, calls: 5, repairs: 1, failures: 2, inputTokens: 50, outputTokens: 100, seconds: 2.5, keyMatches: 3, keyMismatches: 2, keyDisagreementRate: 0.4 });
    const other = subject('Japanese kana');
    expect(summarize(run([result, other])).calls).toBe(10);
  });

  it('uses null when there are no comparable keys', () => {
    expect(summarize(run([]))).toMatchObject({ subjects: 0, passed: 0, failed: 0, calls: 0, keyDisagreementRate: null });
    const result = subject();
    result.lesson!.comparison = [{ item_id: 'e1', agreement: 'needs_judgment' }];
    result.placement!.comparison = [];
    expect(summarize(run([result])).keyDisagreementRate).toBeNull();
    // Nothing was compared, so agreement is neither passed nor failed.
    expect(status(result, 'answer_keys_agree')).toBe('not_reached');
    result.lesson!.comparison = [{ item_id: 'e1', agreement: 'needs_judgment' }, { item_id: 'e2', agreement: 'match' }];
    expect(status(result, 'answer_keys_agree')).toBe('pass');
    result.lesson!.comparison = [];
    expect(status(result, 'answer_keys_agree')).toBe('not_reached');
  });
});

describe('compareRuns', () => {
  it('identifies improved, regressed, added and removed subjects and signed total changes', () => {
    const oldImproved = subject('Improved');
    oldImproved.outline!.framework = 'Custom';
    const newRegressed = subject('Regressed');
    newRegressed.lesson!.comparison = [{ item_id: 'e1', agreement: 'mismatch' }];
    newRegressed.tasks[0]!.calls = 3;
    const comparison = compareRuns(run([oldImproved, subject('Regressed'), subject('Removed')]), run([subject('Improved'), newRegressed, subject('Added')]));
    expect(comparison.added).toEqual(['Added']);
    expect(comparison.removed).toEqual(['Removed']);
    expect(comparison.subjects).toEqual([{ request: 'Improved', improved: ['expected_framework'], regressed: [] }, { request: 'Regressed', improved: [], regressed: ['answer_keys_agree'] }]);
    expect(comparison.totals).toMatchObject({ subjects: 0, calls: 2, keyMatches: -1, keyMismatches: 1, keyDisagreementRate: 1 / 6 });
  });

  it('does not count not-reached transitions as regressions or improvements', () => {
    const shorter = subject();
    shorter.reached = ['check'];
    expect(compareRuns(run(), run([shorter])).subjects).toEqual([]);
    expect(compareRuns(run([]), run()).totals.keyDisagreementRate).toBeNull();
  });
});

describe('renderReport', () => {
  it('includes every subject, totals, Demo warning, prompt versions and judge limitation', () => {
    const markdown = renderReport(run([subject(), subject('Japanese kana')]), null);
    for (const expected of ['Conversational Spanish', 'Japanese kana', 'Passed: 2/2', 'Calls: 10', 'Output tokens: 200', 'Demo content', 'measures the harness, not the prompts', 'Stopped after: lesson', 'course.map: v1', 'Judge scores are not part of this version']) expect(markdown).toContain(expected);
    expect(markdown).not.toContain('What changed since the last run');
  });

  it('renders changes, missing checks and table-safe text', () => {
    const changed = subject('A | B\nC');
    changed.reached = ['check'];
    changed.check!.tier = 'partial';
    changed.error = { stage: 'check', message: 'failed | reason\ncontinued' };
    const markdown = renderReport(run([changed]), run());
    expect(markdown).toContain('What changed since the last run');
    expect(markdown).toContain('Added: A \\| B C');
    expect(markdown).toContain('Removed: Conversational Spanish');
    expect(markdown).toContain('Totals change');
    expect(markdown).toContain('| partial | fail | - |');
    expect(markdown).toContain('failed \\| reason continued');
  });

  it('omits the Demo warning for a real engine and explains incompatible comparison settings', () => {
    const current = run();
    current.engine = 'claude_code';
    const markdown = renderReport(current, run());
    expect(markdown).not.toContain('Demo mode:');
    expect(markdown).toContain('Engine or stopping stage differs');
  });
});
