// The code add-on's rules, without a browser: the exercise shapes, what code checks before a run,
// how a run becomes a grade, and what a sandbox report means for a lesson's own code. The sandbox
// itself is tested in a real browser (e2e/phase4-sandbox.spec.ts); here a stand-in reports for it.
import { describe, expect, it } from 'vitest';
import { demoLesson } from '../../../ai/src/demoContent';
import { currentCapabilities, EXERCISE_TYPES } from '../catalog';
import { exerciseSchema } from '../content/exercise';
import { compareKeys, lessonSolveItems } from '../content/verify';
import { checkLesson, type LessonCheckContext } from '../lessons/checks';
import { lessonOutput, type LessonOutput } from '../lessons/schema';
import { CODE_EXAMPLE, codeCatalog, SQL_EXAMPLE } from './catalog';
import { checkRunnable } from './checks';
import { FAKE_FAILS, FAKE_SURVIVES, fakeCheckReport, fakeRun } from './fake';
import { isBlankCode, judgeRun, sameCode, tidyCode, UNGRADABLE } from './grade';
import { DEFAULT_LIMITS, fromSandboxSchema, runRequest, runRequestSchema, runResultSchema, toSandboxSchema, unavailableResult, type RunResult } from './protocol';
import { rowsText, sameRows } from './rows';
import { codeExerciseSchema, isRunnable, lessonExerciseSchema, lessonResponseSchema, publicCode, runPlan, solutionMarkdown, sqlExerciseSchema, type CodeExercise, type RunnableExercise, type SqlExercise } from './schema';
import { codeCheckItems, codeCheckReportSchema, decideCodeCheck, needsCodeCheck } from './verify';
import { describeFailure, describeRun, describeTest } from './words';

const NODES = [
  { id: 'n1', title: 'Write a small function', kind: 'procedure', probe: 'Solve a standard example.', practice: null },
  { id: 'n2', title: 'A name to remember', kind: 'fact', probe: 'Say what it is.', practice: null },
  { id: 'n3', title: 'What it is', kind: 'concept', probe: 'Explain it.', practice: null },
];
const PLAN = NODES.map((n) => ({ node_id: n.id, sequencing: 'example_first' as const, primary_format: 'text' as const, ladder_start: n.kind === 'procedure' ? ('L1' as const) : null, feedback_condition: 'hint_ladder' as const }));
/** The Demo lesson a programming skill gets: code exercises in Python, TypeScript, JavaScript, SQL and HTML. */
const codingLesson = (): LessonOutput => lessonOutput.parse(demoLesson({ skill: { title: 'Python programming' }, lesson: { id: 'les1' }, nodes: NODES, teaching_plan: PLAN }));
const context = (): LessonCheckContext => ({ lessonKey: 'les1', nodes: NODES.map((n) => ({ key: n.id, kind: n.kind as 'procedure' | 'fact' | 'concept', hasTemplate: false })), plan: PLAN, capabilities: currentCapabilities() });
const runnable = (l: LessonOutput): RunnableExercise[] => l.exercises.filter(isRunnable);
const code = (overrides: Partial<CodeExercise> = {}): CodeExercise => ({ ...structuredClone(CODE_EXAMPLE), ...overrides });
const sql = (overrides: Partial<SqlExercise> = {}): SqlExercise => ({ ...structuredClone(SQL_EXAMPLE), ...overrides });
const issuesOf = (e: RunnableExercise): string => {
  const issues: string[] = [];
  checkRunnable('exercises.x', e, issues);
  return issues.join('\n');
};
const solutionOf = (e: RunnableExercise): string => (e.type === 'sql' ? e.answer.solution_sql : e.answer.solution_code);

describe('the code exercise types', () => {
  it('are in the shared exercise shape, and the catalog examples are valid as they stand', () => {
    expect(codeExerciseSchema.parse(CODE_EXAMPLE)).toEqual(CODE_EXAMPLE);
    expect(sqlExerciseSchema.parse(SQL_EXAMPLE)).toEqual(SQL_EXAMPLE);
    expect(issuesOf(CODE_EXAMPLE)).toBe('');
    expect(issuesOf(SQL_EXAMPLE)).toBe('');
    expect(EXERCISE_TYPES).toEqual(expect.arrayContaining(['code', 'sql']));
    expect(currentCapabilities().addons_available).toContain('code_runner');
    const catalog = codeCatalog(currentCapabilities().exercise_types);
    expect(catalog.map((c) => c.type)).toEqual(['code', 'sql']);
    for (const entry of catalog) expect(lessonExerciseSchema.safeParse(entry.example).success).toBe(true);
    // A device without the code runner is told about neither.
    expect(codeCatalog(['free_recall'])).toEqual([]);
  });

  it('may only appear in a lesson: every other generator keeps the plain exercise schema, which refuses them', () => {
    expect(lessonExerciseSchema.safeParse(CODE_EXAMPLE).success).toBe(true);
    expect(exerciseSchema.safeParse(CODE_EXAMPLE).success).toBe(false);
    expect(exerciseSchema.safeParse(SQL_EXAMPLE).success).toBe(false);
  });

  it('the Demo lesson for a programming skill passes every code check, in Python, TypeScript, JavaScript, SQL and HTML', () => {
    const lesson = codingLesson();
    expect(checkLesson(lesson, context())).toEqual([]);
    const languages = runnable(lesson).map((e) => (e.type === 'sql' ? 'sql' : e.language));
    expect([...new Set(languages)].sort()).toEqual(['html', 'javascript', 'python', 'sql', 'typescript']);
    // The method is checked from memory by code; ideas and terms still by free recall.
    const verify = lesson.segments.filter((s) => s.kind === 'verify').map((s) => lesson.exercises.find((e) => e.id === s.exercise_ids[0])!.type);
    expect(verify).toEqual(['code', 'free_recall', 'free_recall']);
    expect(needsCodeCheck(lesson)).toBe(true);
    // Any other Demo skill is unchanged: no code, nothing to wait for.
    const plain = lessonOutput.parse(demoLesson({ skill: { title: 'Percentages' }, lesson: { id: 'les1' }, nodes: NODES, teaching_plan: PLAN }));
    expect(needsCodeCheck(plain)).toBe(false);
  });

  it('a code item is a verify item only for a method, and never carries hints there', () => {
    const lesson = codingLesson();
    const onConcept = structuredClone(lesson);
    const conceptVerify = onConcept.segments.find((s) => s.kind === 'verify' && s.node_id === 'n3')!;
    const html = onConcept.exercises.find((e) => e.type === 'code' && e.language === 'html')!;
    const practice = onConcept.segments.find((s) => s.kind === 'practice' && s.node_id === 'n3')!;
    if (practice.kind !== 'practice' || conceptVerify.kind !== 'verify') throw new Error('unexpected lesson');
    const recall = conceptVerify.exercise_ids[0]!;
    practice.exercise_ids = practice.exercise_ids.filter((id) => id !== html.id).concat(recall);
    conceptVerify.exercise_ids = [html.id];
    expect(checkLesson(onConcept, context()).join('\n')).toMatch(/a verify item must be free_recall/);

    const hinted = structuredClone(lesson);
    const methodVerify = hinted.exercises.find((e) => e.type === 'code' && e.language === 'javascript')!;
    methodVerify.hints = hinted.exercises.find((e) => e.hints.length === 4)!.hints;
    expect(checkLesson(hinted, context()).join('\n')).toMatch(/a verify item has no hints/);
  });

  it('refuses what code can see is wrong before anything is run', () => {
    expect(issuesOf(code({ tests: CODE_EXAMPLE.tests.map((t) => ({ ...t, hidden: true })) }))).toMatch(/at least one test must be visible/);
    expect(issuesOf(code({ starter_code: CODE_EXAMPLE.answer.solution_code }))).toMatch(/the starter code is the solution/);
    expect(issuesOf(code({ answer: { ...CODE_EXAMPLE.answer, mutants: [{ id: 'm1', code: `${CODE_EXAMPLE.answer.solution_code}\n`, note: 'Same.' }] } }))).toMatch(/must differ from the reference solution/);
    expect(issuesOf(code({ answer: { ...CODE_EXAMPLE.answer, mutants: [CODE_EXAMPLE.answer.mutants[0]!, { ...CODE_EXAMPLE.answer.mutants[0]!, id: 'm9' }] } }))).toMatch(/the same code is listed twice/);
    expect(issuesOf(code({ tests: [CODE_EXAMPLE.tests[0]!, { ...CODE_EXAMPLE.tests[1]!, id: 't1' }] }))).toMatch(/the id "t1" is used twice/);
    expect(issuesOf(code({ rubric: [{ id: 'c1', criterion: 'Works', points: 1, core: true }] }))).toMatch(/graded by its tests/);
    expect(issuesOf(code({ hints: CODE_EXAMPLE.hints.map((h, i) => (i === 3 ? { ...h, text_md: `Write this:\n${CODE_EXAMPLE.answer.solution_code}` } : h)) }))).toMatch(/hints\.H4: the hint contains the whole solution/);
    // Tests that do not fit the language.
    expect(issuesOf(code({ tests: [{ id: 't1', name: 'a heading', hidden: false, kind: 'dom', selector: 'h1', check: { is: 'exists' } }] }))).toMatch(/"dom" tests are for html exercises/);
    expect(issuesOf(code({ language: 'javascript', tests: [{ id: 't1', name: 'echoes', hidden: false, kind: 'output', stdin: 'hi', expect_stdout: 'hi' }] }))).toMatch(/only python programs can read input/);
    expect(issuesOf(code({ language: 'html' }))).toMatch(/checked with "dom" tests only/);
    // An HTML answer is one page with nothing loaded from elsewhere.
    const page = (solution: string) => code({ language: 'html', starter_code: '<h1></h1>', tests: [{ id: 't1', name: 'a heading', hidden: false, kind: 'dom', selector: 'h1', check: { is: 'exists' } }], answer: { solution_code: solution, mutants: [{ id: 'm1', code: '<h2>x</h2>', note: 'Wrong level.' }] } });
    expect(issuesOf(page('<h1>Hi</h1>'))).toBe('');
    for (const bad of ['<h1>Hi</h1><script>alert(1)</script>', '<h1>Hi</h1><img src="https://example.com/x.png">', '<h1>Hi</h1><style>@import "x.css";</style>', '<h1>Hi</h1><link rel="stylesheet" href="x.css">', '<h1>Hi</h1><form action="/x"></form>']) {
      expect(issuesOf(page(bad)), bad).toMatch(/no scripts, forms, frames or anything loaded from elsewhere/);
    }
    expect(issuesOf(sql({ setup_sql: "INSERT INTO books VALUES (1, 'Dune', 1965);" }))).toMatch(/must create at least one table/);
  });

  it('gives a learner the tests and the starter, and never the solution or the broken solutions', () => {
    for (const e of [CODE_EXAMPLE, SQL_EXAMPLE] as RunnableExercise[]) {
      const sent = JSON.stringify(publicCode(e, e.type === 'sql' ? { t1: [['Atonement']], t2: [['Gilead']] } : null));
      expect(sent).not.toContain(solutionOf(e).trim());
      for (const m of e.answer.mutants) expect(sent).not.toContain(m.code.trim());
      for (const m of e.answer.mutants) expect(sent).not.toContain(m.note);
      expect(sent).toContain(e.starter_code.trim().split('\n')[0]!.slice(0, 20));
    }
    // Shown once the reveal policy allows it, fenced so the code cannot break out of its block.
    expect(solutionMarkdown(CODE_EXAMPLE)).toMatch(/^```python\ndef count_vowels/);
    expect(solutionMarkdown(code({ answer: { ...CODE_EXAMPLE.answer, solution_code: 'x = """```"""' } }))).toMatch(/^````python\n/);
    // A blind solver is not given code items: their check is the sandbox, not a second opinion.
    const lesson = codingLesson();
    const solved = lessonSolveItems(lesson).map((i) => i.item_id);
    for (const e of runnable(lesson)) expect(solved).not.toContain(e.id);
    expect(compareKeys(lesson, [{ item_id: runnable(lesson)[0]!.id, my_answer_md: 'anything' }])[0]!.agreement).toBe('needs_judgment');
  });
});

describe('the message channel', () => {
  const plan = runPlan(CODE_EXAMPLE, null);
  const request = runRequest(plan, 'x = 1', 'run-1');

  it('carries a run request and nothing else: an unknown field is an error, both ways', () => {
    expect(runRequestSchema.safeParse(request).success).toBe(true);
    expect(toSandboxSchema.safeParse(request).success).toBe(true);
    for (const extra of [{ token: 'abc' }, { profileId: 'p1' }, { cookies: 'x' }]) expect(toSandboxSchema.safeParse({ ...request, ...extra }).success).toBe(false);
    expect(toSandboxSchema.safeParse({ ...request, language: 'ruby' }).success).toBe(false);
    expect(toSandboxSchema.safeParse({ ...request, limits: { ...request.limits, timeMs: 10 * 60_000 } }).success).toBe(false);
    expect(toSandboxSchema.safeParse({ ...request, files: [{ name: 'a', content: 'x'.repeat(64_001) }] }).success).toBe(false);
    expect(toSandboxSchema.safeParse({ type: 'eval', code: 'x' }).success).toBe(false);

    const result = fakeRun(CODE_EXAMPLE, CODE_EXAMPLE.answer.solution_code);
    expect(fromSandboxSchema.safeParse(result).success).toBe(true);
    expect(fromSandboxSchema.safeParse({ ...result, token: 'abc' }).success).toBe(false);
    expect(fromSandboxSchema.safeParse({ ...result, tests: [{ ...result.tests[0], html: '<script>' }] }).success).toBe(false);
    expect(fromSandboxSchema.safeParse({ ...result, status: 'passed' }).success).toBe(false);
    expect(fromSandboxSchema.safeParse({ ...result, stdout: 'x'.repeat(2 * 1024 * 1024) }).success).toBe(false);
  });

  it('uses the limits of the spec: 5 seconds, 64 KB of output, and 30 seconds for a data task', () => {
    expect(DEFAULT_LIMITS).toEqual({ timeMs: 5000, outputBytes: 64 * 1024, memoryMb: 256 });
    expect(runPlan(code({ data_task: true }), null).limits.timeMs).toBe(30_000);
    expect(runRequest(plan, 'x', 'r', ['t1']).tests.map((t) => t.id)).toEqual(['t1']);
    expect(unavailableResult('r', plan.tests)).toMatchObject({ status: 'unavailable', tests: [{ reason: 'not_run' }, { reason: 'not_run' }, { reason: 'not_run' }] });
  });
});

describe('grading a run', () => {
  const pass = (e: RunnableExercise = CODE_EXAMPLE): RunResult => fakeRun(e, solutionOf(e));
  const withResults = (passed: boolean[], status: RunResult['status'] = 'ok'): RunResult => ({
    ...pass(),
    status,
    timedOut: status === 'timeout',
    tests: CODE_EXAMPLE.tests.map((t, i) => ({ id: t.id, passed: passed[i]!, reason: passed[i] ? 'pass' : status === 'timeout' ? 'timeout' : 'wrong', expected: null, actual: null, message: null, rows: null })),
  });
  const judge = (run: RunResult | null, codeText = 'def count_vowels(text):\n    return 3\n') => judgeRun(CODE_EXAMPLE, { code: codeText, run }, null);

  it('all tests passed is recalled; at least half is partial; less is lapsed', () => {
    expect(judge(withResults([true, true, true]))).toMatchObject({ grade: 'recalled', score: 1, passed: 3, total: 3, feedbackLine: 'All 3 tests passed.', ungradableReason: null });
    expect(judge(withResults([true, true, false]))).toMatchObject({ grade: 'partial', passed: 2, feedbackLine: '2 of 3 tests passed.' });
    expect(judge(withResults([true, false, false]))).toMatchObject({ grade: 'lapsed', passed: 1 });
    expect(judge(withResults([false, false, false]))).toMatchObject({ grade: 'lapsed', score: 0 });
  });

  it('a run the limits stopped is a failed run, with the reason said', () => {
    expect(judge(withResults([true, false, false], 'timeout'))).toMatchObject({ grade: 'lapsed', feedbackLine: '1 of 3 tests passed. Your code ran for too long and was stopped.' });
    expect(judge({ ...withResults([false, false, false]), status: 'memory' })).toMatchObject({ grade: 'lapsed', ungradableReason: null });
  });

  it('is ungradable, never a pass or a fail, when the sandbox could not decide', () => {
    expect(judge(null)).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE.not_run });
    expect(judge(fakeRun(CODE_EXAMPLE, 'x', { status: 'unavailable' }))).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE.unavailable });
    expect(judge(fakeRun(CODE_EXAMPLE, 'x', { status: 'crashed' }))).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE.crashed });
    // A report that does not cover the exercise's tests exactly says nothing either.
    const run = pass();
    expect(judge({ ...run, tests: run.tests.slice(0, 2) })).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE.incomplete });
    expect(judge({ ...run, tests: [...run.tests.slice(0, 2), { ...run.tests[2]!, id: 't9' }] })).toMatchObject({ grade: 'ungradable' });
    expect(judge({ ...run, tests: [run.tests[0]!, run.tests[0]!, run.tests[2]!] })).toMatchObject({ grade: 'ungradable' });
    // "Passed" with a failure reason, or the reverse, is not a verdict.
    expect(judge({ ...run, tests: run.tests.map((t, i) => (i === 0 ? { ...t, passed: true, reason: 'wrong' as const } : t)) })).toMatchObject({ grade: 'ungradable' });
    // A run that ended normally but left a test unreached cannot be counted.
    expect(judge({ ...run, tests: run.tests.map((t, i) => (i === 2 ? { ...t, passed: false, reason: 'not_run' as const } : t)) })).toMatchObject({ grade: 'ungradable' });
    for (const outcome of [judge(null), judge(fakeRun(CODE_EXAMPLE, 'x', { status: 'crashed' }))]) expect(outcome.score).toBe(0);
  });

  it('a blank answer, or the starter code untouched, is lapsed without a run', () => {
    expect(isBlankCode(CODE_EXAMPLE, '  \n')).toBe(true);
    expect(isBlankCode(CODE_EXAMPLE, CODE_EXAMPLE.starter_code.replace(/\n/g, '\r\n'))).toBe(true);
    expect(isBlankCode(CODE_EXAMPLE, 'def count_vowels(text):\n    return 0\n')).toBe(false);
    expect(judge(null, '')).toMatchObject({ grade: 'lapsed', ungradableReason: null });
    // Even a "passing" report does not make the untouched starter right.
    expect(judge(pass(), CODE_EXAMPLE.starter_code)).toMatchObject({ grade: 'lapsed' });
  });

  it('an SQL answer is ungradable until the lesson has its expected rows from the sandbox check', () => {
    const answer = { code: 'SELECT 1;', run: pass(SQL_EXAMPLE) };
    expect(judgeRun(SQL_EXAMPLE, answer, null)).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE.not_checked });
    expect(judgeRun(SQL_EXAMPLE, answer, { t1: [['x']] })).toMatchObject({ grade: 'ungradable' });
    expect(judgeRun(SQL_EXAMPLE, answer, { t1: [['x']], t2: [['y']] })).toMatchObject({ grade: 'recalled' });
  });

  it('accepts a code answer as a lesson response, and refuses one with anything extra in its run', () => {
    expect(lessonResponseSchema.safeParse({ type: 'code', code: 'x = 1', run: pass() }).success).toBe(true);
    expect(lessonResponseSchema.safeParse({ type: 'sql', code: 'SELECT 1', run: null }).success).toBe(true);
    expect(lessonResponseSchema.safeParse({ type: 'code', code: 'x = 1', run: { ...pass(), grade: 'recalled' } }).success).toBe(false);
    expect(lessonResponseSchema.safeParse({ type: 'code', code: 'x'.repeat(64_001), run: null }).success).toBe(false);
  });
});

describe('comparing SQL rows', () => {
  it('compares values and the number of columns, with or without order', () => {
    const rows = [['a', 1], ['b', 2]];
    expect(sameRows(rows, [['a', 1], ['b', 2]], true)).toBe(true);
    expect(sameRows(rows, [['b', 2], ['a', 1]], true)).toBe(false);
    expect(sameRows(rows, [['b', 2], ['a', 1]], false)).toBe(true);
    expect(sameRows(rows, [['a', 1]], false)).toBe(false);
    expect(sameRows(rows, [['a', 1], ['a', 1]], false)).toBe(false);
    expect(sameRows([['a', 1]], [['a']], false)).toBe(false);
    expect(sameRows([[null]], [[0]], false)).toBe(false);
    expect(sameRows([['1']], [[1]], false)).toBe(false);
    // Sums in floating point agree within a tiny tolerance.
    expect(sameRows([[0.1 + 0.2]], [[0.3]], false)).toBe(true);
    expect(sameRows([[0.31]], [[0.3]], true)).toBe(false);
    expect(sameRows([], [], true)).toBe(true);
    expect(rowsText([])).toBe('no rows');
    expect(rowsText([['a', 1, null]])).toBe("('a', 1, NULL)");
  });
});

describe('results in plain words', () => {
  const [t1, t2] = runPlan(CODE_EXAMPLE, null).tests;
  const result = (fields: object) => ({ id: 't1', passed: false, reason: 'wrong' as const, expected: null, actual: null, message: null, rows: null, ...fields });

  it('says what a test asks for, why it failed, and how the run went', () => {
    expect(describeTest(t1!)).toBe("count_vowels('banana') should give 3");
    expect(describeTest({ id: 'o', kind: 'output', stdin: '', expect_stdout: 'hi\n' })).toBe('It should print "hi\\n"');
    expect(describeTest({ id: 'd', kind: 'dom', selector: 'h1', check: { is: 'text', text: 'Hello' } })).toBe('The text of h1 should be "Hello"');
    expect(describeTest({ id: 'd', kind: 'dom', selector: 'li', check: { is: 'count', count: 3 } })).toBe('The page should have 3 elements matching li');
    expect(describeTest(runPlan(SQL_EXAMPLE, { t1: [['a'], ['b']], t2: [] }).tests[0]!)).toBe('The query should return 2 rows');
    expect(t2).toBeDefined();

    expect(describeFailure(result({ expected: '3', actual: '2' }), DEFAULT_LIMITS)).toBe('Expected 3. Your code gave 2.');
    expect(describeFailure(result({ reason: 'error', message: 'NameError: name x is not defined (line 2)' }), DEFAULT_LIMITS)).toBe('Your code stopped with an error: NameError: name x is not defined (line 2)');
    expect(describeFailure(result({ reason: 'timeout' }), DEFAULT_LIMITS)).toBe('Your code was still running after 5 seconds, so it was stopped. Look for a loop that never ends.');
    expect(describeFailure(result({ reason: 'memory' }), DEFAULT_LIMITS)).toBe('Your code asked for more than 256 MB of memory, so it was stopped.');
    expect(describeFailure(result({ reason: 'not_run' }), DEFAULT_LIMITS)).toBe('This test was not reached, because the run was stopped first.');
    expect(describeFailure(result({ passed: true, reason: 'pass' }), DEFAULT_LIMITS)).toBe('');

    const run = fakeRun(CODE_EXAMPLE, CODE_EXAMPLE.answer.solution_code);
    expect(describeRun(run, DEFAULT_LIMITS)).toBe('All 3 tests passed.');
    expect(describeRun(fakeRun(CODE_EXAMPLE, 'wrong'), DEFAULT_LIMITS)).toBe('2 of 3 tests passed.');
    expect(describeRun({ ...fakeRun(CODE_EXAMPLE, 'wrong', { status: 'timeout' }), truncated: true }, DEFAULT_LIMITS)).toBe('0 of 3 tests passed. It ran for more than 5 seconds and was stopped. It printed more than can be shown, so the output is cut short.');
    expect(describeRun(fakeRun(CODE_EXAMPLE, 'x', { status: 'unavailable' }), DEFAULT_LIMITS)).toMatch(/did not start, so nothing was run/);
    expect(describeRun(fakeRun(CODE_EXAMPLE, 'x', { status: 'crashed' }), DEFAULT_LIMITS)).toMatch(/nothing can be said about your code/);
  });
});

describe('checking a lesson\'s own code (the verification queue\'s decision)', () => {
  /** A lesson with one code exercise changed, and the report a window would send for it. */
  const lessonWith = (change: (e: RunnableExercise) => void, pick: (e: RunnableExercise) => boolean = (e) => e.type === 'code' && e.language === 'python') => {
    const lesson = codingLesson();
    change(runnable(lesson).find(pick)!);
    return lesson;
  };
  const decide = (lesson: LessonOutput, status?: RunResult['status']) => decideCodeCheck(lesson, fakeCheckReport(lesson, codeCheckItems(lesson), { status }));

  it('asks a window to run the reference solution, the starter and every broken solution of every code exercise', () => {
    const lesson = codingLesson();
    const items = codeCheckItems(lesson);
    expect(items.map((i) => i.exerciseId)).toEqual(runnable(lesson).map((e) => e.id));
    for (const item of items) {
      const e = runnable(lesson).find((x) => x.id === item.exerciseId)!;
      expect(item.runs.map((r) => r.role)).toEqual(['reference', 'starter', ...e.answer.mutants.map(() => 'mutant')]);
      expect(item.runs[0]!.code).toBe(solutionOf(e));
      // SQL runs report their rows, so the server can compare them itself.
      if (e.type === 'sql') expect(item.plan.tests.every((t) => t.kind === 'rows' && t.expect === null)).toBe(true);
    }
    expect(codeCheckReportSchema.safeParse(fakeCheckReport(lesson, items)).success).toBe(true);
  });

  it('passes a lesson whose solutions pass their tests and whose broken solutions fail them', () => {
    const lesson = codingLesson();
    const decision = decide(lesson);
    expect(decision.outcome).toBe('passed');
    if (decision.outcome !== 'passed') return;
    expect(decision.summary).toHaveLength(runnable(lesson).length);
    for (const line of decision.summary) expect(line).toMatchObject({ reference_passed: line.tests, starter_fails: true, mutants_caught: line.mutants });
    // The SQL exercise's expected rows are whatever its reference solution returned.
    const query = runnable(lesson).find((e) => e.type === 'sql')!;
    expect(Object.keys(decision.expected)).toEqual([query.id]);
    expect(Object.keys(decision.expected[query.id]!)).toEqual(query.tests.map((t) => t.id));
  });

  it('refuses a lesson whose own solution fails its own tests', () => {
    const decision = decide(lessonWith((e) => { if (e.type === 'code') e.answer.solution_code += `# ${FAKE_FAILS}\n`; }));
    expect(decision.outcome).toBe('failed');
    if (decision.outcome !== 'failed') return;
    expect(decision.reasons.join('\n')).toMatch(/its own solution fails its own test "t1" \(expected the right result, got something else\)/);
  });

  it('refuses a lesson whose own solution runs out of time or memory', () => {
    for (const status of ['timeout', 'memory'] as const) {
      const lesson = codingLesson();
      const report = fakeCheckReport(lesson, codeCheckItems(lesson));
      report.items[0]!.runs[0]!.result = fakeRun(runnable(lesson)[0]!, 'x', { status });
      const decision = decideCodeCheck(lesson, report);
      expect(decision.outcome).toBe('failed');
      if (decision.outcome === 'failed') expect(decision.reasons[0]).toMatch(status === 'timeout' ? /still running at the time limit/ : /more memory than a run is allowed/);
    }
  });

  it('refuses a lesson whose tests cannot tell a broken solution from the right one (the mutation check)', () => {
    const decision = decide(lessonWith((e) => { e.answer.mutants[1]!.code += ` # ${FAKE_SURVIVES}`; }));
    expect(decision.outcome).toBe('failed');
    if (decision.outcome === 'failed') expect(decision.reasons.join('\n')).toMatch(/the broken solution "m2" passes every test; add a test that catches it/);
    // The same for SQL, where the server compares the rows itself.
    const query = decide(lessonWith((e) => { e.answer.mutants[0]!.code += ` -- ${FAKE_SURVIVES}`; }, (e) => e.type === 'sql'));
    expect(query.outcome).toBe('failed');
  });

  it('refuses a lesson whose starter code already passes', () => {
    const decision = decide(lessonWith((e) => { e.starter_code += ` # ${FAKE_SURVIVES}`; }));
    expect(decision.outcome).toBe('failed');
    if (decision.outcome === 'failed') expect(decision.reasons.join('\n')).toMatch(/the starter code already passes every test/);
  });

  it('refuses an SQL exercise whose solution returns no rows on any data', () => {
    const lesson = codingLesson();
    const report = fakeCheckReport(lesson, codeCheckItems(lesson));
    const item = report.items.find((i) => runnable(lesson).find((e) => e.id === i.exerciseId)!.type === 'sql')!;
    for (const t of item.runs[0]!.result.tests) t.rows = [];
    const decision = decideCodeCheck(lesson, report);
    expect(decision.outcome).toBe('failed');
    if (decision.outcome === 'failed') expect(decision.reasons.join('\n')).toMatch(/returns no rows on any test's data/);
  });

  it('decides nothing when the sandbox gave no verdict, and says whether the code may be to blame', () => {
    expect(decide(codingLesson(), 'unavailable')).toMatchObject({ outcome: 'undecided', blamesContent: false });
    expect(decide(codingLesson(), 'crashed')).toMatchObject({ outcome: 'undecided', blamesContent: true });
    // A report that leaves something out decides nothing either.
    const lesson = codingLesson();
    const report = fakeCheckReport(lesson, codeCheckItems(lesson));
    expect(decideCodeCheck(lesson, { items: report.items.slice(1) })).toMatchObject({ outcome: 'undecided', blamesContent: false });
    const noMutant = structuredClone(report);
    noMutant.items[0]!.runs.pop();
    expect(decideCodeCheck(lesson, noMutant)).toMatchObject({ outcome: 'undecided' });
    const short = structuredClone(report);
    short.items[0]!.runs[0]!.result.tests.pop();
    expect(decideCodeCheck(lesson, short)).toMatchObject({ outcome: 'undecided' });
    // A broken solution the limits stopped did not pass: that counts as caught.
    const stopped = structuredClone(report);
    stopped.items[0]!.runs.at(-1)!.result = fakeRun(runnable(lesson)[0]!, 'x', { status: 'timeout' });
    expect(decideCodeCheck(lesson, stopped).outcome).toBe('passed');
  });

  it('does not take the window\'s word for a pass: a report cannot carry a verdict of its own', () => {
    const lesson = codingLesson();
    const report = fakeCheckReport(lesson, codeCheckItems(lesson));
    expect(codeCheckReportSchema.safeParse({ ...report, outcome: 'passed' }).success).toBe(false);
    expect(codeCheckReportSchema.safeParse({ items: [{ ...report.items[0], verified: true }] }).success).toBe(false);
    expect(runResultSchema.safeParse(report.items[0]!.runs[0]!.result).success).toBe(true);
  });
});

describe('points an independent review raised', () => {
  it('spaces inside a line are part of the code: a change there is an answer, not a blank', () => {
    const spaced = code({ starter_code: 'def label():\n    return "a b"\n' });
    expect(isBlankCode(spaced, 'def label():\n    return "a  b"\n')).toBe(false);
    // In Python the indentation is the program.
    const indented = code({ starter_code: 'def f(xs):\n    for x in xs:\n        t = x\n        return t\n' });
    expect(isBlankCode(indented, 'def f(xs):\n    for x in xs:\n        t = x\n    return t\n')).toBe(false);
    // Line endings, spaces at the ends of lines and blank lines around the code still do not make an answer.
    expect(isBlankCode(spaced, '\r\n\r\ndef label():   \r\n    return "a b"\t\r\n\r\n')).toBe(true);
    expect(sameCode('a = 1\n\nb = 2', 'a = 1\nb = 2')).toBe(false);
    expect(tidyCode('  x\n')).toBe('  x');
    // The same rule decides whether a starter or a broken solution is the solution: one that differs only by indentation is not.
    expect(issuesOf(code({ starter_code: 'def count_vowels(text):\n        return sum(1 for ch in text.lower() if ch in \'aeiou\')\n' }))).toBe('');
    expect(issuesOf(code({ starter_code: `${CODE_EXAMPLE.answer.solution_code.replace(/\n/g, '  \r\n')}\n\n` }))).toMatch(/the starter code is the solution/);
  });

  it('a run the limits stopped is never a full answer, even when every test had reported a pass', () => {
    const run = fakeRun(CODE_EXAMPLE, CODE_EXAMPLE.answer.solution_code);
    const answer = { code: CODE_EXAMPLE.answer.solution_code, run: { ...run, status: 'timeout' as const, timedOut: true } };
    expect(judgeRun(CODE_EXAMPLE, answer, null)).toMatchObject({ grade: 'partial', score: 0.5, passed: 3, total: 3, feedbackLine: 'Every test had passed, but your code ran for too long and was stopped.', ungradableReason: null });
    expect(judgeRun(CODE_EXAMPLE, { ...answer, run: { ...run, status: 'memory' as const } }, null)).toMatchObject({ grade: 'partial', feedbackLine: 'Every test had passed, but your code used too much memory and was stopped.' });
  });

  it('a run that ended normally with a test unreached shows nothing: not a caught broken solution, and not a failed reference', () => {
    const lesson = codingLesson();
    const report = fakeCheckReport(lesson, codeCheckItems(lesson));
    const unreached = (role: 'reference' | 'mutant') => {
      const copy = structuredClone(report);
      const run = copy.items[0]!.runs.find((r) => r.role === role)!.result;
      // Says it finished, yet its last test was never run. A broken solution has not been shown to fail.
      run.tests = run.tests.map((t, i) => (i === run.tests.length - 1 ? { ...t, passed: false, reason: 'not_run' as const } : { ...t, passed: true, reason: 'pass' as const, expected: null, actual: null }));
      return decideCodeCheck(lesson, copy);
    };
    expect(unreached('mutant')).toMatchObject({ outcome: 'undecided' });
    expect(unreached('reference')).toMatchObject({ outcome: 'undecided', blamesContent: true });
  });

  it('rows in any order are paired one for one, however close their numbers are', () => {
    expect(sameRows([[1], [1.000000004]], [[1.000000004], [1]], false)).toBe(true);
    expect(sameRows([[1], [1]], [[1], [2]], false)).toBe(false);
    expect(sameRows([[2], [1], [1]], [[1], [2], [1]], false)).toBe(true);
    expect(sameRows([['a', null], ['a', 1]], [['a', 1], ['a', null]], false)).toBe(true);
  });
});
