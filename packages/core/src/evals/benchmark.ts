// These records contain observations only; scoring never calls an engine or reads a file.
export type Tier = 'full' | 'partial' | 'not_suitable';
export type StopStage = 'check' | 'outline' | 'placement' | 'lesson';
export type Stage = StopStage | 'level_map';
export type CheckStatus = 'pass' | 'fail' | 'not_reached';

export interface BenchmarkSubject {
  group: string;
  request: string;
  goal: string;
  expect: { tier: Tier | 'teachable'; framework?: string };
}

export interface UsageTotals {
  calls: number;
  repairs: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  seconds: number;
}

export interface TaskMetrics extends UsageTotals {
  taskId: string;
  stage: Stage;
  models: string[];
  statuses: Record<string, number>;
  promptVersions: string[];
  /** Why calls were sent back or failed, in the app's own words: what a prompt change should fix. */
  problems?: string[];
}

export interface KeyComparison {
  item_id: string;
  agreement: 'match' | 'mismatch' | 'needs_judgment';
}

export interface SubjectResult {
  subject: BenchmarkSubject;
  startedAt: string;
  finishedAt: string;
  reached: Stage[];
  check: { tier: Tier | null; modelTier: Tier | null; step: string } | null;
  outline: { framework: string; official: boolean; levels: number; strands: number; hours: number } | null;
  placement: { status: string; published: number; dropped: number; comparison: KeyComparison[] } | null;
  levelMap: { mappedLevels: number; conceptNodes: number } | null;
  lesson: {
    id: string;
    status: string;
    versionStatus: string | null;
    contents: { steps: number; practiceItems: number; reviewItems: number; correctionsApplied: number } | null;
    comparison: KeyComparison[] | null;
  } | null;
  tasks: TaskMetrics[];
  error: { stage: Stage; message: string } | null;
}

export interface BenchmarkRun {
  schemaVersion: 1;
  startedAt: string;
  finishedAt: string;
  engine: 'claude_code' | 'mock';
  promptVersions: Record<string, string[]>;
  options: { stop: StopStage; only: string[]; groups: string[]; limit: number | null; out: string; report: boolean };
  subjects: SubjectResult[];
}

export const CHECK_LABELS = {
  expected_tier: 'Expected tier',
  expected_framework: 'Expected framework',
  outline_written: 'Outline written',
  level_map_written: 'Level map written',
  first_lesson_published: 'First lesson published',
  answer_keys_agree: 'Answer keys agree',
  placement_questions: 'Placement questions',
  check_first_try: 'Check first try',
  outline_first_try: 'Outline first try',
  placement_first_try: 'Placement first try',
  level_map_first_try: 'Level map first try',
  lesson_first_try: 'Lesson first try',
} as const;

export type CheckId = keyof typeof CHECK_LABELS;
export interface SubjectCheck {
  id: CheckId;
  status: CheckStatus;
  reason: string;
}

export function scoreSubject(result: SubjectResult): SubjectCheck[] {
  const checks: SubjectCheck[] = [];
  const declined = result.check?.tier === 'not_suitable';
  /** `notJudged` says why a check that was reached can't be judged either way; it is then shown as not reached. */
  const add = (id: CheckId, stage: Stage, passed: boolean, reason: string, notJudged?: string) => {
    const reached = !notJudged && result.reached.includes(stage) && (stage === 'check' || !declined);
    checks.push({ id, status: reached ? (passed ? 'pass' : 'fail') : 'not_reached', reason: reached ? reason : (notJudged ?? 'Stage not reached.') });
  };
  const expected = result.subject.expect;
  const tier = result.check?.tier;
  const tierMatches = expected.tier === 'teachable' ? tier === 'full' || tier === 'partial' : tier === expected.tier;
  add('expected_tier', 'check', tierMatches, `Expected ${expected.tier}; got ${tier ?? 'no tier'}.`);
  const framework = result.outline?.framework ?? '';
  add('expected_framework', 'outline', !!expected.framework && framework.toLowerCase().includes(expected.framework.toLowerCase()), `Expected ${expected.framework ?? 'no framework'}; got ${framework || 'none'}.`, expected.framework ? undefined : 'No framework expected.');
  add('outline_written', 'outline', !!result.outline && result.outline.levels > 0 && result.outline.strands > 0, result.outline ? `${result.outline.levels} levels, ${result.outline.strands} strands.` : 'No outline written.');
  add('level_map_written', 'level_map', !!result.levelMap && result.levelMap.mappedLevels > 0 && result.levelMap.conceptNodes > 0, result.levelMap ? `${result.levelMap.mappedLevels} mapped levels, ${result.levelMap.conceptNodes} concepts.` : 'No level map written.');
  add('first_lesson_published', 'lesson', result.lesson?.status === 'ready' && result.lesson.versionStatus === 'published' && result.lesson.contents !== null, `First lesson: ${result.lesson?.status ?? 'missing'}; content: ${result.lesson?.versionStatus ?? 'missing'}.`);
  const comparison = result.lesson?.comparison;
  const mismatches = comparison?.filter((c) => c.agreement === 'mismatch').length ?? 0;
  const matches = comparison?.filter((c) => c.agreement === 'match').length ?? 0;
  const unresolved = (comparison?.length ?? 0) - matches - mismatches;
  // Agreement has to be shown, not assumed: answers in words can't be compared by code, and a lesson with only those proves nothing here.
  add(
    'answer_keys_agree',
    'lesson',
    !!comparison && mismatches === 0 && matches > 0,
    comparison ? `${matches} keys agreed, ${mismatches} disagreed, ${unresolved} could not be compared by code.` : 'No blind key comparison.',
    comparison && matches + mismatches === 0 ? `No key could be compared by code (${unresolved} need judgment).` : undefined,
  );
  add('placement_questions', 'placement', (result.placement?.published ?? 0) > 0, `${result.placement?.published ?? 0} questions published; ${result.placement?.dropped ?? 0} dropped.`);
  for (const stage of ['check', 'outline', 'placement', 'level_map', 'lesson'] as const) {
    const tasks = result.tasks.filter((t) => t.stage === stage);
    const repairs = tasks.reduce((n, t) => n + t.repairs, 0);
    const failures = tasks.reduce((n, t) => n + t.failures, 0);
    const calls = tasks.reduce((n, t) => n + t.calls, 0);
    add(`${stage}_first_try`, stage, calls > 0 && repairs === 0 && failures === 0 && result.error?.stage !== stage, `${calls} calls, ${repairs} repairs, ${failures} non-ok calls.${result.error?.stage === stage ? ` ${result.error.message}` : ''}`);
  }
  return checks;
}

const emptyUsage = (): UsageTotals => ({ calls: 0, repairs: 0, failures: 0, inputTokens: 0, outputTokens: 0, seconds: 0 });
const USAGE_KEYS = ['calls', 'repairs', 'failures', 'inputTokens', 'outputTokens', 'seconds'] as const;

export function subjectUsage(result: SubjectResult): UsageTotals {
  const total = emptyUsage();
  for (const task of result.tasks) for (const key of USAGE_KEYS) total[key] += task[key];
  return total;
}

export interface RunSummary extends UsageTotals {
  subjects: number;
  passed: number;
  failed: number;
  keyMatches: number;
  keyMismatches: number;
  keyDisagreementRate: number | null;
}

export function summarize(run: BenchmarkRun): RunSummary {
  const total: RunSummary = { ...emptyUsage(), subjects: run.subjects.length, passed: 0, failed: 0, keyMatches: 0, keyMismatches: 0, keyDisagreementRate: null };
  for (const subject of run.subjects) {
    if (!subject.error && !scoreSubject(subject).some((c) => c.status === 'fail')) total.passed++;
    else total.failed++;
    const usage = subjectUsage(subject);
    for (const key of USAGE_KEYS) total[key] += usage[key];
    // Placement audits count too, including keys whose questions were subsequently dropped.
    for (const comparison of [...(subject.placement?.comparison ?? []), ...(subject.lesson?.comparison ?? [])]) {
      if (comparison.agreement === 'match') total.keyMatches++;
      if (comparison.agreement === 'mismatch') total.keyMismatches++;
    }
  }
  const compared = total.keyMatches + total.keyMismatches;
  total.keyDisagreementRate = compared ? total.keyMismatches / compared : null;
  return total;
}

export interface RunComparison {
  added: string[];
  removed: string[];
  subjects: { request: string; improved: CheckId[]; regressed: CheckId[] }[];
  totals: Omit<RunSummary, 'keyDisagreementRate'> & { keyDisagreementRate: number | null };
}

export function compareRuns(previous: BenchmarkRun, current: BenchmarkRun): RunComparison {
  const before = new Map(previous.subjects.map((s) => [s.subject.request, s]));
  const after = new Map(current.subjects.map((s) => [s.subject.request, s]));
  const a = summarize(previous);
  const b = summarize(current);
  const totals = { ...b };
  for (const key of [...USAGE_KEYS, 'subjects', 'passed', 'failed', 'keyMatches', 'keyMismatches'] as const) totals[key] = b[key] - a[key];
  totals.keyDisagreementRate = a.keyDisagreementRate === null || b.keyDisagreementRate === null ? null : b.keyDisagreementRate - a.keyDisagreementRate;
  const subjects: RunComparison['subjects'] = [];
  for (const [request, result] of after) {
    const old = before.get(request);
    if (!old) continue;
    const oldChecks = new Map(scoreSubject(old).map((c) => [c.id, c.status]));
    const improved: CheckId[] = [];
    const regressed: CheckId[] = [];
    for (const check of scoreSubject(result)) {
      if (oldChecks.get(check.id) === 'fail' && check.status === 'pass') improved.push(check.id);
      if (oldChecks.get(check.id) === 'pass' && check.status === 'fail') regressed.push(check.id);
    }
    if (improved.length || regressed.length) subjects.push({ request, improved, regressed });
  }
  return { added: [...after.keys()].filter((k) => !before.has(k)), removed: [...before.keys()].filter((k) => !after.has(k)), subjects, totals };
}

const cell = (value: string): string => value.replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
const signed = (n: number): string => `${n > 0 ? '+' : ''}${Number(n.toFixed(3))}`;
const rate = (n: number | null): string => n === null ? 'not measured' : `${(n * 100).toFixed(1)}%`;

export function renderReport(current: BenchmarkRun, previous: BenchmarkRun | null): string {
  const totals = summarize(current);
  const ids = Object.keys(CHECK_LABELS) as CheckId[];
  const lines = ['# Benchmark', ''];
  if (current.engine === 'mock') lines.push('Demo mode: this run used Demo content and measures the harness, not the prompts.', '');
  lines.push(`Date: ${current.startedAt}. Engine: ${current.engine}. Subjects: ${totals.subjects}. Stopped after: ${current.options.stop}.`, '', '## Totals', '',
    `Passed: ${totals.passed}/${totals.subjects}. Failed: ${totals.failed}. Calls: ${totals.calls}. Repairs: ${totals.repairs}. Non-ok calls: ${totals.failures}.`,
    `Input tokens: ${totals.inputTokens}. Output tokens: ${totals.outputTokens}. Total call seconds: ${totals.seconds.toFixed(3)}.`,
    `Key disagreement rate: ${rate(totals.keyDisagreementRate)} (${totals.keyMismatches} mismatches / ${totals.keyMatches + totals.keyMismatches} comparable keys, including placement).`, '',
    '| Group | Subject | Tier | ' + ids.map((id) => CHECK_LABELS[id]).join(' | ') + ' | Calls | Output tokens | Seconds |',
    '| --- | --- | --- | ' + ids.map(() => '---').join(' | ') + ' | --- | --- | --- |');
  for (const result of current.subjects) {
    const checks = new Map(scoreSubject(result).map((c) => [c.id, c.status]));
    const usage = subjectUsage(result);
    lines.push(`| ${cell(result.subject.group)} | ${cell(result.subject.request)} | ${result.check?.tier ?? '-'} | ${ids.map((id) => checks.get(id) === 'not_reached' ? '-' : checks.get(id)).join(' | ')} | ${usage.calls} | ${usage.outputTokens} | ${usage.seconds.toFixed(3)} |`);
  }
  lines.push('', 'A dash means the check was not reached or did not apply.', 'Calls the benchmark cancelled itself (it skips placement once questions are ready) are not counted as failures.', '', '## Details', '');
  for (const result of current.subjects) {
    const failures = scoreSubject(result).filter((c) => c.status === 'fail');
    if (result.error) lines.push(`- ${cell(result.subject.request)}: stopped at ${result.error.stage}: ${cell(result.error.message)}`);
    for (const check of failures) lines.push(`- ${cell(result.subject.request)}: ${CHECK_LABELS[check.id]}: ${cell(check.reason)}`);
    for (const task of result.tasks) for (const problem of task.problems ?? []) lines.push(`- ${cell(result.subject.request)}: ${cell(task.taskId)} was sent back: ${cell(problem)}`);
  }
  if (!current.subjects.some((s) => s.error || scoreSubject(s).some((c) => c.status === 'fail'))) lines.push('All reached checks passed.');
  lines.push('', '## Prompt versions', '');
  for (const [task, versions] of Object.entries(current.promptVersions)) lines.push(`- ${cell(task)}: ${versions.map(cell).join(', ')}`);
  if (Object.keys(current.promptVersions).length === 0) lines.push('No prompt versions recorded.');
  if (previous) {
    const changes = compareRuns(previous, current);
    lines.push('', '## What changed since the last run', '', `Previous: ${previous.startedAt} (${previous.engine}, stopped after ${previous.options.stop}).`);
    if (previous.engine !== current.engine || previous.options.stop !== current.options.stop) lines.push('Engine or stopping stage differs; interpret changes with care.');
    lines.push(`Added: ${changes.added.map(cell).join(', ') || 'none'}.`, `Removed: ${changes.removed.map(cell).join(', ') || 'none'}.`);
    for (const change of changes.subjects) {
      if (change.improved.length) lines.push(`- ${cell(change.request)} improved: ${change.improved.map((id) => CHECK_LABELS[id]).join(', ')}.`);
      if (change.regressed.length) lines.push(`- ${cell(change.request)} regressed: ${change.regressed.map((id) => CHECK_LABELS[id]).join(', ')}.`);
    }
    if (!changes.subjects.length) lines.push('No checks changed between pass and fail.');
    lines.push('', 'Totals change (current minus previous): ' + Object.entries(changes.totals).map(([key, value]) => `${key}: ${value === null ? 'not measured' : signed(value)}`).join('; ') + '.');
  }
  lines.push('', 'Judge scores are not part of this version.', '');
  return lines.join('\n');
}
