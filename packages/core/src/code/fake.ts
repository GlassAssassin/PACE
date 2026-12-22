// A stand-in for the browser sandbox, for unit and route tests only. It runs nothing. It answers
// the way the real sandbox would for the few pieces of code a test deals in: the reference solution
// passes every test, and anything else fails the first one. Two markers let a test stage the cases
// the verification queue exists for. The real runners are tested in the browser (e2e/phase4-*.spec.ts).
import type { RunResult, RunStatus, TestResult } from './protocol';
import type { CodeCheckItem, CodeCheckReport } from './verify';
import type { RunnableExercise } from './schema';
import type { LessonOutput } from '../lessons/schema';
import { isRunnable } from './schema';

/** Put this in a reference solution to make the stand-in fail it against its own first test. */
export const FAKE_FAILS = 'fake-sandbox: fails its own tests';
/** Put this in a broken solution to make the stand-in pass it, as if the tests could not tell it apart. */
export const FAKE_SURVIVES = 'fake-sandbox: slips past the tests';

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

const result = (id: string, passed: boolean, rows: TestResult['rows']): TestResult => ({
  id,
  passed,
  reason: passed ? 'pass' : 'wrong',
  expected: passed ? null : 'the right result',
  actual: passed ? null : 'something else',
  message: null,
  rows,
});

/**
 * What the sandbox would report for `code`. With `capture`, SQL tests report rows instead of a
 * verdict (as the verification queue asks): the reference solution's rows differ from anyone else's.
 */
export function fakeRun(e: RunnableExercise, code: string, opts: { capture?: boolean; status?: RunStatus } = {}): RunResult {
  const solution = e.type === 'sql' ? e.answer.solution_sql : e.answer.solution_code;
  const right = (squash(code) === squash(solution) && !code.includes(FAKE_FAILS)) || code.includes(FAKE_SURVIVES);
  const status = opts.status ?? 'ok';
  const dead = status === 'crashed' || status === 'unavailable';
  return {
    type: 'result',
    id: 'fake',
    status,
    stdout: '',
    stderr: '',
    truncated: false,
    timedOut: status === 'timeout',
    durationMs: 1,
    tests: e.tests.map((t, i): TestResult => {
      if (dead) return { id: t.id, passed: false, reason: 'not_run', expected: null, actual: null, message: null, rows: null };
      if (status !== 'ok') return { id: t.id, passed: false, reason: status === 'timeout' ? 'timeout' : 'memory', expected: null, actual: null, message: null, rows: null };
      if (e.type === 'sql' && opts.capture) {
        // The query "ran"; whether its rows are right is the server's to decide.
        const wrongHere = !right && i === 0;
        return result(t.id, true, [[wrongHere ? 0 : 1, t.id]]);
      }
      return result(t.id, right || i > 0, null);
    }),
  };
}

/** The report an app window would send for a claimed check, with every run made by the stand-in. */
export function fakeCheckReport(lesson: LessonOutput, items: CodeCheckItem[], opts: { status?: RunStatus } = {}): CodeCheckReport {
  return {
    items: items.map((item) => {
      const e = lesson.exercises.find((x) => x.id === item.exerciseId);
      if (!e || !isRunnable(e)) throw new Error(`No code exercise "${item.exerciseId}" in this lesson.`);
      return { exerciseId: item.exerciseId, runs: item.runs.map((r) => ({ role: r.role, id: r.id, result: fakeRun(e, r.code, { capture: true, status: opts.status }) })) };
    }),
  };
}
