// What code can check about a code exercise without running it (the `checked` stage, spec/04 §4.7).
// Whether the reference solution really passes its own tests is not decided here: that needs the
// sandbox, and it is decided by `decideCodeCheck` from what an app window reports.
import { sameCode } from './grade';
import type { RunnableExercise } from './schema';

const duplicates = (items: string[]): string[] => [...new Set(items.filter((x, i) => items.indexOf(x) !== i))];
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Anything in an HTML answer that would reach outside the page. None of it would load in the sandbox anyway. */
const HTML_REACHES_OUT = /<\s*(script|iframe|object|embed|link|base|form|meta)\b|\b(?:src|href|action|srcset|poster)\s*=\s*["']?\s*(?:https?:)?\/\/|url\(\s*["']?\s*(?:https?:)?\/\/|@import/i;

/**
 * The rules for one `code` or `sql` exercise. `placed` says where the lesson uses it:
 * a practice item carries hints, a verify item carries none (the lesson's own checks see to that).
 */
export function checkRunnable(at: string, e: RunnableExercise, issues: string[]): void {
  for (const d of duplicates(e.tests.map((t) => t.id))) issues.push(`${at}.tests: the id "${d}" is used twice`);
  for (const d of duplicates(e.answer.mutants.map((m) => m.id))) issues.push(`${at}.answer.mutants: the id "${d}" is used twice`);
  if (e.rubric.length > 0) issues.push(`${at}.rubric: a ${e.type} exercise is graded by its tests; leave rubric empty`);
  if (e.accept.length > 0) issues.push(`${at}.accept: leave accept empty for a ${e.type} exercise`);
  if (!e.tests.some((t) => !t.hidden)) issues.push(`${at}.tests: at least one test must be visible (hidden: false), so the learner can see what is asked`);

  const solution = e.type === 'sql' ? e.answer.solution_sql : e.answer.solution_code;
  if (sameCode(e.starter_code, solution)) issues.push(`${at}.starter_code: the starter code is the solution`);
  e.answer.mutants.forEach((m, i) => {
    if (sameCode(m.code, solution)) issues.push(`${at}.answer.mutants.${m.id}: a broken solution must differ from the reference solution`);
    if (e.answer.mutants.findIndex((x) => sameCode(x.code, m.code)) !== i) issues.push(`${at}.answer.mutants.${m.id}: the same code is listed twice`);
  });
  // The solution, written out in a hint, is the answer given away.
  const leak = e.hints.find((h) => squash(solution).length >= 12 && squash(h.text_md).includes(squash(solution)));
  if (leak) issues.push(`${at}.hints.${leak.rung}: the hint contains the whole solution; no rung may reveal it`);

  if (e.type === 'sql') {
    if (!/\bcreate\s+table\b/i.test(e.setup_sql)) issues.push(`${at}.setup_sql: must create at least one table`);
    return;
  }

  const kinds = new Set(e.tests.map((t) => t.kind));
  if (e.language === 'html') {
    if ([...kinds].some((k) => k !== 'dom')) issues.push(`${at}.tests: an html exercise is checked with "dom" tests only`);
    for (const [where, code] of [['answer.solution_code', solution], ['starter_code', e.starter_code], ...e.answer.mutants.map((m) => [`answer.mutants.${m.id}`, m.code])] as [string, string][]) {
      if (HTML_REACHES_OUT.test(code)) issues.push(`${at}.${where}: an html exercise is one page of HTML with its CSS in a <style> block; no scripts, forms, frames or anything loaded from elsewhere`);
    }
    if (e.data_task) issues.push(`${at}.data_task: an html exercise is never a data task`);
  } else {
    if (kinds.has('dom')) issues.push(`${at}.tests: "dom" tests are for html exercises; use "expression" or "output"`);
    if (e.language !== 'python') {
      const withInput = e.tests.find((t) => t.kind === 'output' && t.stdin !== '');
      if (withInput) issues.push(`${at}.tests.${withInput.id}: only python programs can read input; leave stdin empty`);
    }
  }
}

/** What the reviewer is told code has checked about code exercises (prompt 11, `tool_results`). */
export const CODE_CHECKS_SUMMARY =
  'every code and sql exercise has unique test ids, at least one visible test, a starter that differs from the solution, and broken solutions that differ from it; an html exercise has no scripts and loads nothing from elsewhere; no hint contains the whole solution (string check)';
