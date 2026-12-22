// Checking a lesson's own code before it is published (spec/10 §10.5 "the verification queue";
// spec/14 §14.5 the mutation check; DECISIONS D12 and §2.13).
//
// The server never runs the code. An open app window is handed a list of runs, makes them in its
// sandbox frame, and reports what happened. This file holds the two pure halves of that: which
// runs to make (`codeCheckItems`), and what the report means (`decideCodeCheck`). The decision is
// code's, made from the report by the rules below; no model is asked.
//
// For each code exercise:
//   1. the reference solution must pass every one of the exercise's tests;
//   2. the starter code must not pass them all (the exercise is not already solved);
//   3. every broken solution must fail at least one test (the tests can tell right from wrong).
// For SQL the tests are sets of data, and "passing" means returning the same rows as the reference
// solution. The reference solution's rows are recorded here and become the expected rows a
// learner's query is compared with; the server compares the broken solutions' rows itself.
import { z } from 'zod';
import { itemKey } from '../content/exercise';
import type { LessonOutput } from '../lessons/schema';
import { testVerdicts } from './grade';
import { runResultSchema, type RunPlan, type RunResult, type SqlRows } from './protocol';
import { sameRows } from './rows';
import { isRunnable, runPlan, type ExpectedRows, type RunnableExercise } from './schema';

export const CHECK_ROLES = ['reference', 'starter', 'mutant'] as const;
export type CheckRole = (typeof CHECK_ROLES)[number];

export interface CodeCheckRun {
  role: CheckRole;
  /** `reference`, `starter`, or the broken solution's id. */
  id: string;
  code: string;
}

/** One exercise's share of a check: how to run it, and the pieces of code to run. */
export interface CodeCheckItem {
  exerciseId: string;
  plan: RunPlan;
  runs: CodeCheckRun[];
}

export const runnableExercises = (lesson: LessonOutput): RunnableExercise[] => lesson.exercises.filter(isRunnable);

/** True when a lesson holds code that must be run in the sandbox before it may be published. */
export const needsCodeCheck = (lesson: LessonOutput): boolean => runnableExercises(lesson).length > 0;

export function codeCheckItems(lesson: LessonOutput): CodeCheckItem[] {
  return runnableExercises(lesson).map((e) => ({
    exerciseId: e.id,
    // SQL runs report their rows (no expected rows are passed), so the server can compare them itself.
    plan: runPlan(e, null),
    runs: [
      { role: 'reference', id: 'reference', code: e.type === 'sql' ? e.answer.solution_sql : e.answer.solution_code },
      { role: 'starter', id: 'starter', code: e.starter_code },
      ...e.answer.mutants.map((m): CodeCheckRun => ({ role: 'mutant', id: m.id, code: m.code })),
    ],
  }));
}

/** What an app window sends back: for each exercise, the sandbox's result for each run. */
export const codeCheckReportSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        exerciseId: itemKey,
        runs: z.array(z.strictObject({ role: z.enum(CHECK_ROLES), id: z.string().min(1).max(40), result: runResultSchema })).max(8),
      }),
    )
    .max(40),
});
export type CodeCheckReport = z.infer<typeof codeCheckReportSchema>;

/** One line per exercise for the record and for the reviewer (`tool_results.code_sandbox`). */
export interface CodeCheckSummary {
  exercise_id: string;
  language: string;
  tests: number;
  reference_passed: number;
  starter_fails: boolean;
  mutants: number;
  mutants_caught: number;
}

export type CodeCheckDecision =
  | { outcome: 'passed'; expected: Record<string, ExpectedRows>; summary: CodeCheckSummary[] }
  | { outcome: 'failed'; reasons: string[]; summary: CodeCheckSummary[] }
  /** The sandbox could not say. `blamesContent` is true when the code itself may have brought the runner down. */
  | { outcome: 'undecided'; reason: string; blamesContent: boolean };

const short = (s: string | null, max = 160): string => (s === null ? '' : s.length > max ? `${s.slice(0, max)}…` : s);

/** Did this run fail to pass, as a broken solution should? Null when the sandbox gave no verdict. */
function failsSomewhere(e: RunnableExercise, run: RunResult, reference: ExpectedRows | null): boolean | null {
  if (run.status === 'unavailable' || run.status === 'crashed') return null;
  // Stopped by a limit: it did not pass.
  if (run.status === 'timeout' || run.status === 'memory') return true;
  const verdicts = testVerdicts(e, run);
  if (!verdicts) return null;
  // A run that ended normally reached every test. One that says it did, with a test unreached, has shown nothing.
  if (verdicts.some((v) => v.reason === 'not_run')) return null;
  if (e.type !== 'sql') return verdicts.some((v) => !v.passed);
  // SQL: the server compares the rows itself, against what the reference solution returned.
  return verdicts.some((v) => !v.passed || v.rows === null || !sameRows(v.rows, reference?.[v.id] ?? [], e.ordered));
}

export function decideCodeCheck(lesson: LessonOutput, report: CodeCheckReport): CodeCheckDecision {
  const reasons: string[] = [];
  const summary: CodeCheckSummary[] = [];
  const expected: Record<string, ExpectedRows> = {};
  const undecided = (reason: string, blamesContent: boolean): CodeCheckDecision => ({ outcome: 'undecided', reason, blamesContent });

  for (const e of runnableExercises(lesson)) {
    const at = `exercises.${e.id}`;
    const item = report.items.find((i) => i.exerciseId === e.id);
    const runOf = (role: CheckRole, id: string): RunResult | undefined => item?.runs.find((r) => r.role === role && r.id === id)?.result;
    const reference = runOf('reference', 'reference');
    if (!reference) return undecided(`${at}: the report has no run of the reference solution`, false);
    if (reference.status === 'unavailable') return undecided(`${at}: the code runner did not start`, false);
    if (reference.status === 'crashed') return undecided(`${at}: the code runner stopped while running the reference solution`, true);

    const line: CodeCheckSummary = { exercise_id: e.id, language: e.type === 'sql' ? 'sql' : e.language, tests: e.tests.length, reference_passed: 0, starter_fails: false, mutants: e.answer.mutants.length, mutants_caught: 0 };
    summary.push(line);

    if (reference.status === 'timeout' || reference.status === 'memory') {
      reasons.push(`${at}: its own solution ${reference.status === 'timeout' ? 'was still running at the time limit' : 'asked for more memory than a run is allowed'}, so it cannot be used`);
      continue;
    }
    const verdicts = testVerdicts(e, reference);
    if (!verdicts) return undecided(`${at}: the report does not cover every test of the reference solution`, false);
    if (verdicts.some((v) => v.reason === 'not_run')) return undecided(`${at}: the run of the reference solution ended without reaching every test`, true);
    line.reference_passed = verdicts.filter((v) => v.passed).length;
    const failed = verdicts.filter((v) => !v.passed);
    for (const v of failed.slice(0, 3)) {
      const detail = v.reason === 'wrong' ? `expected ${short(v.expected)}, got ${short(v.actual)}` : v.reason === 'error' ? `error: ${short(v.message)}` : v.reason;
      reasons.push(`${at}: its own solution fails its own test "${v.id}" (${detail})`);
    }
    if (failed.length > 0) continue;

    let rows: ExpectedRows | null = null;
    if (e.type === 'sql') {
      rows = {};
      for (const v of verdicts) {
        if (v.rows === null) return undecided(`${at}: the report has no rows for test "${v.id}"`, false);
        rows[v.id] = v.rows as SqlRows;
      }
      // A query that returns nothing on every set of data cannot tell a right answer from most wrong ones.
      if (Object.values(rows).every((r) => r.length === 0)) {
        reasons.push(`${at}: its own solution returns no rows on any test's data, so the tests cannot tell a right query from a wrong one`);
        continue;
      }
      expected[e.id] = rows;
    }

    const starter = runOf('starter', 'starter');
    if (!starter) return undecided(`${at}: the report has no run of the starter code`, false);
    const starterFails = failsSomewhere(e, starter, rows);
    if (starterFails === null) return undecided(`${at}: the code runner gave no verdict on the starter code`, starter.status === 'crashed');
    line.starter_fails = starterFails;
    if (!starterFails) reasons.push(`${at}: the starter code already passes every test, so there is nothing for the learner to do`);

    for (const m of e.answer.mutants) {
      const run = runOf('mutant', m.id);
      if (!run) return undecided(`${at}: the report has no run of the broken solution "${m.id}"`, false);
      const caught = failsSomewhere(e, run, rows);
      if (caught === null) return undecided(`${at}: the code runner gave no verdict on the broken solution "${m.id}"`, run.status === 'crashed');
      if (caught) line.mutants_caught++;
      else reasons.push(`${at}: the broken solution "${m.id}" passes every test; add a test that catches it`);
    }
  }
  return reasons.length > 0 ? { outcome: 'failed', reasons: reasons.slice(0, 12), summary } : { outcome: 'passed', expected, summary };
}
