// Grading a code answer from what the sandbox reported (spec/09 §9.7: deterministic grading first).
//
// Code decides the grade; no model is asked. The rule that matters most here is spec/10 §10.9: when
// the sandbox could not decide (it never started, or it died with no verdict), the answer is
// `ungradable`. That is never a pass and never a fail: it lowers nothing and schedules nothing.
// A run that the limits stopped is different. The learner's code ran too long or asked for too
// much memory, and that is a failed test like any other.
//
// The server cannot run the code itself (DECISIONS D12), so it takes the browser's word for what
// happened. That is the spec's own position (spec/10 §10.5): the learner controls their browser,
// and this is self-study.
import type { Grade } from '@pace/db';
import type { RunResult, TestResult } from './protocol';
import type { ExpectedRows, RunnableExercise, RunnableResponse } from './schema';

export interface CodeJudgement {
  grade: Grade;
  /** Tests passed over tests set, from 0 to 1. */
  score: number;
  passed: number;
  total: number;
  /** One short sentence for the learner. */
  feedbackLine: string;
  ungradableReason: string | null;
  /** True when the question was left for the computer and nothing was measured. */
  postponed?: boolean;
}

export const UNGRADABLE = {
  not_run: 'Your code was not run, so it could not be checked.',
  unavailable: 'The code runner did not start on this device, so your code could not be checked.',
  crashed: 'The code runner stopped before it could finish, so your code could not be checked.',
  incomplete: 'The code runner did not report every test, so your code could not be checked.',
  not_checked: 'This exercise has not been checked yet, so your code could not be graded.',
  postponed: 'Code is run at the computer, so this one was left for there. Nothing was checked, and it does not count against you.',
} as const;

const ungradable = (reason: string, total: number): CodeJudgement => ({ grade: 'ungradable', score: 0, passed: 0, total, feedbackLine: 'This could not be checked, so it is not counted.', ungradableReason: reason });

/**
 * Code with only what can never matter set aside: line endings, spaces at the ends of lines, and blank
 * lines at the start and end. Spaces inside a line are kept: in Python they are the program, and in any
 * language they may sit inside a string.
 */
export const tidyCode = (code: string): string =>
  code
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
export const sameCode = (a: string, b: string): boolean => tidyCode(a) === tidyCode(b);

/** True when the learner sent nothing of their own: an empty editor, or the starter code untouched. */
export function isBlankCode(e: RunnableExercise, code: string): boolean {
  return !code.trim() || sameCode(code, e.starter_code);
}

/** The run's verdict on each of the exercise's tests, in the exercise's order; null if the report does not cover them exactly. */
export function testVerdicts(e: RunnableExercise, run: RunResult): TestResult[] | null {
  if (run.tests.length !== e.tests.length) return null;
  const byId = new Map(run.tests.map((t) => [t.id, t]));
  if (byId.size !== run.tests.length) return null;
  const out: TestResult[] = [];
  for (const test of e.tests) {
    const r = byId.get(test.id);
    // A "pass" that carries a failure reason, or the reverse, is not a verdict.
    if (!r || r.passed !== (r.reason === 'pass')) return null;
    out.push(r);
  }
  return out;
}

/**
 * Turns one answer into a grade. All tests passed is `recalled`; at least half is `partial`;
 * anything less is `lapsed`. A blank answer is `lapsed` without a run: "I don't know" is an answer.
 */
export function judgeRun(e: RunnableExercise, response: Pick<RunnableResponse, 'code' | 'run'> & { postponed?: boolean }, expected: ExpectedRows | null): CodeJudgement {
  const total = e.tests.length;
  // Left for the computer, on a device with no code runner. This comes before the blank check: nothing was asked for here.
  if (response.postponed) return { ...ungradable(UNGRADABLE.postponed, total), feedbackLine: 'Left for the computer. It does not count against you.', postponed: true };
  if (isBlankCode(e, response.code)) {
    return { grade: 'lapsed', score: 0, passed: 0, total, feedbackLine: 'No answer this time. The solution below shows one way to do it.', ungradableReason: null };
  }
  // A SQL item's right answers come from its sandbox check. Without them nothing was compared.
  if (e.type === 'sql' && e.tests.some((t) => !expected?.[t.id])) return ungradable(UNGRADABLE.not_checked, total);
  const run = response.run;
  if (!run) return ungradable(UNGRADABLE.not_run, total);
  if (run.status === 'unavailable') return ungradable(UNGRADABLE.unavailable, total);
  if (run.status === 'crashed') return ungradable(UNGRADABLE.crashed, total);
  const verdicts = testVerdicts(e, run);
  if (!verdicts) return ungradable(UNGRADABLE.incomplete, total);
  // A run that ended `ok` reached every test. One that the limits stopped may have tests left over; they did not pass.
  if (run.status === 'ok' && verdicts.some((v) => v.reason === 'not_run')) return ungradable(UNGRADABLE.incomplete, total);

  const passed = verdicts.filter((v) => v.passed).length;
  // A run the limits stopped is never a full answer, even if every test had reported a pass by then:
  // the code was still running, or still asking for memory, when it was stopped.
  const stoppedWhole = run.status !== 'ok' && passed === total;
  const score = total === 0 ? 0 : stoppedWhole ? 0.5 : passed / total;
  const grade: Grade = stoppedWhole ? 'partial' : passed === total ? 'recalled' : passed * 2 >= total && passed > 0 ? 'partial' : 'lapsed';
  const stopped = run.status === 'timeout' ? ' Your code ran for too long and was stopped.' : run.status === 'memory' ? ' Your code used too much memory and was stopped.' : '';
  const feedbackLine = stoppedWhole
    ? `Every test had passed, but${stopped.replace(/^ Your code/, ' your code')}`
    : passed === total
      ? total === 1
        ? 'The test passed.'
        : `All ${total} tests passed.`
      : `${total === 1 ? 'The test did not pass.' : `${passed} of ${total} tests passed.`}${stopped}`;
  return { grade, score, passed, total, feedbackLine, ungradableReason: null };
}
