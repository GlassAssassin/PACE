// Test results in plain words, for the screen and for a screen reader. Pure text: no markup.
import type { RunLimits, RunResult, RunTest, TestResult } from './protocol';

const seconds = (ms: number): string => {
  const s = ms / 1000;
  return `${Number.isInteger(s) ? s : s.toFixed(1)} ${s === 1 ? 'second' : 'seconds'}`;
};

const rowCount = (n: number): string => `${n} ${n === 1 ? 'row' : 'rows'}`;

/** What a test asks for, in one line. Used for the tests a learner is allowed to see. */
export function describeTest(test: RunTest): string {
  switch (test.kind) {
    case 'expression':
      return `${test.expr} should give ${test.expect}`;
    case 'output':
      return test.stdin ? `With the input ${JSON.stringify(test.stdin)}, it should print ${JSON.stringify(test.expect_stdout)}` : `It should print ${JSON.stringify(test.expect_stdout)}`;
    case 'dom': {
      const c = test.check;
      if (c.is === 'exists') return `The page should have an element matching ${test.selector}`;
      if (c.is === 'count') return `The page should have ${c.count} ${c.count === 1 ? 'element' : 'elements'} matching ${test.selector}`;
      if (c.is === 'text') return `The text of ${test.selector} should be "${c.text}"`;
      if (c.is === 'style') return `The ${c.property} of ${test.selector} should be ${c.value}`;
      return `The ${c.name} of ${test.selector} should be "${c.value}"`;
    }
    case 'rows':
      return test.expect ? `The query should return ${rowCount(test.expect.length)}` : 'The query should run and return rows';
  }
}

/** Why a test did not pass, in one or two short sentences. Empty for a pass. */
export function describeFailure(result: TestResult, limits: RunLimits): string {
  switch (result.reason) {
    case 'pass':
      return '';
    case 'wrong':
      if (result.expected !== null && result.actual !== null) return `Expected ${result.expected}. Your code gave ${result.actual}.`;
      return result.message ?? 'The result was not what the test expected.';
    case 'error':
      return result.message ? `Your code stopped with an error: ${result.message}` : 'Your code stopped with an error.';
    case 'timeout':
      return `Your code was still running after ${seconds(limits.timeMs)}, so it was stopped. Look for a loop that never ends.`;
    case 'memory':
      return `Your code asked for more than ${limits.memoryMb} MB of memory, so it was stopped.`;
    case 'not_run':
      return 'This test was not reached, because the run was stopped first.';
  }
}

/** One sentence on the run as a whole: how many passed, or why nothing could be said. */
export function describeRun(run: RunResult, limits: RunLimits): string {
  if (run.status === 'unavailable') return 'The code runner did not start, so nothing was run. Try again.';
  if (run.status === 'crashed') return 'The code runner stopped unexpectedly, so nothing can be said about your code. Try again.';
  const total = run.tests.length;
  const passed = run.tests.filter((t) => t.passed).length;
  const count = total === 0 ? 'Your code ran.' : passed === total ? (total === 1 ? 'The test passed.' : `All ${total} tests passed.`) : total === 1 ? 'The test did not pass.' : `${passed} of ${total} tests passed.`;
  const stopped = run.status === 'timeout' ? ` It ran for more than ${seconds(limits.timeMs)} and was stopped.` : run.status === 'memory' ? ` It asked for more than ${limits.memoryMb} MB of memory and was stopped.` : '';
  return `${count}${stopped}${run.truncated ? ' It printed more than can be shown, so the output is cut short.' : ''}`;
}
