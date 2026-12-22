import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../apps/server/src/app';
import { createServices } from '../apps/server/src/services';
import { aiCallLog, asc, engineConfig, eq } from '../packages/db/src/index';
import { resolvePaths } from '../packages/core/src/paths';
import { promptVersion } from '../packages/core/src/prompts';
import { MAX_REPAIRS } from '../packages/core/src/tasks/runner';
import { gradeAuditTask, goldToGradeItem } from '../packages/core/src/evals/auditTask';
import {
  auditIdentity, auditRun, auditVerdict, renderAuditReport, sampleGold, summarizeAudit,
  type AuditJudgment, type GraderAudit,
} from '../packages/core/src/evals/graderAudit';
import { readGold, validateGoldBalance } from '../packages/core/src/evals/goldSet';
import { ownerMarksPaths, ownerPartFor } from '../packages/core/src/evals/ownerMarksStore';
import { judge } from '../packages/core/src/grading/grade';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 5398;
const USAGE = [
  'Usage: tsx scripts/grader-audit.ts [--mock] [--yes] [--runs n] [--sample n] [--seed n] [--out dir] [--gold file] [--no-report]',
  '       tsx scripts/grader-audit.ts --render result.json [--to report.md]   (writes a saved audit’s report again: no grading, no calls)',
].join('\n');
interface Options { mock: boolean; yes: boolean; runs: number; sample: number | null; seed: number; out: string; gold: string; report: boolean; render: string | null; to: string | null }
/** The owner's own marks, and the gold sets they are compared with, are always the repo's own. */
const OWNER = ownerMarksPaths(join(ROOT, 'evals'));

function parseArgs(args: string[]): Options {
  const options: Options = { mock: false, yes: false, runs: 3, sample: null, seed: 1, out: join(ROOT, 'evals/results/grader-audit'), gold: join(ROOT, 'evals/gold/assessor-gold.jsonl'), report: true, render: null, to: null };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--mock') options.mock = true;
    else if (arg === '--yes') options.yes = true;
    else if (arg === '--no-report') options.report = false;
    else if (arg === '--runs' || arg === '--sample' || arg === '--seed' || arg === '--out' || arg === '--gold' || arg === '--render' || arg === '--to') {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}.`);
      if (arg === '--render') { options.render = resolve(value); continue; }
      if (arg === '--to') { options.to = resolve(value); continue; }
      if (arg === '--gold') { options.gold = resolve(value); continue; }
      if (arg === '--out') { options.out = resolve(value); continue; }
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`${arg} must be a safe integer.`);
      const n = Number(value);
      if (arg !== '--seed' && n < 1) throw new Error(`${arg} must be positive.`);
      if (arg === '--runs') options.runs = n;
      if (arg === '--sample') options.sample = n;
      if (arg === '--seed') {
        if (n > 0xffffffff) throw new Error('--seed must be between 0 and 4294967295.');
        options.seed = n;
      }
    } else throw new Error(`Unknown argument: ${arg ?? ''}.`);
  }
  // Keep the historic default folder; each additional set gets a sibling folder.
  if (!args.includes('--out') && basename(options.gold) !== 'assessor-gold.jsonl') options.out = join(ROOT, 'evals/results', basename(options.gold, '.jsonl'));
  if (options.to && !options.render) throw new Error('--to goes with --render.');
  if (options.render && args.some((a) => a.startsWith('--') && a !== '--render' && a !== '--to')) throw new Error('--render takes only --to.');
  return options;
}

/** The newest saved audit in a folder; with `before`, the newest one saved before that file. */
function previousAudit(out: string, before?: string): GraderAudit | null {
  if (!existsSync(out)) return null;
  for (const file of readdirSync(out).filter((f) => /^\d{4}-\d{2}-\d{2}T[\d-]+Z\.json$/.test(f) && (before === undefined || f < before)).sort().reverse()) {
    try {
      const audit = JSON.parse(readFileSync(join(out, file), 'utf8')) as GraderAudit;
      if (audit.schemaVersion === 1 && Array.isArray(audit.items) && Array.isArray(audit.runs) && audit.identity && audit.options) return audit;
    } catch { /* Ignore unrelated or incomplete result files. */ }
  }
  return null;
}

/**
 * Writes a saved audit's report again, with what the owner's marks say now. It grades nothing and
 * calls no engine: the figures come from the saved judgments, the marks from `evals/marks/`.
 */
function renderSaved(result: string, to: string | null): void {
  const audit = JSON.parse(readFileSync(result, 'utf8')) as GraderAudit;
  if (audit.schemaVersion !== 1 || !Array.isArray(audit.items) || !Array.isArray(audit.runs) || !audit.identity || !audit.options) throw new Error('That file is not a saved grader audit.');
  const target = to ?? join(dirname(result), 'REPORT.md');
  writeFileSync(target, renderAuditReport(audit, previousAudit(dirname(result), basename(result)), ownerPartFor(OWNER, audit)), 'utf8');
  console.log(`Report written again from ${basename(result)}: ${target}`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.render) return renderSaved(options.render, options.to);
  const goldText = readFileSync(options.gold, 'utf8');
  const all = readGold(goldText);
  if (all.some((row) => row.assessment_kind)) validateGoldBalance(all);
  const rows = options.sample === null ? all : sampleGold(all, options.sample, options.seed);
  const calls = rows.length * options.runs;
  if (!Number.isSafeInteger(calls * (MAX_REPAIRS + 1))) throw new Error('Requested audit is too large.');
  // Keep this before service creation: even profile setup must not trigger a paid call.
  if (!options.mock && !options.yes) {
    console.log(`Would run ${rows.length} items × ${options.runs} runs = ${calls} grading calls, using the owner's Claude plan (repairs may add calls).`);
    console.log('No calls made; run again with --yes to go ahead.');
    return;
  }
  process.env.PACE_FORCE_ADAPTER = options.mock ? 'mock' : 'claude_code';
  const previous = previousAudit(options.out);
  const home = mkdtempSync(join(tmpdir(), 'pace-grader-audit-'));
  let services: ReturnType<typeof createServices> | undefined;
  const audit: GraderAudit = {
    goldSet: { file: basename(options.gold), constructionPlans: all.every((row) => row.assessment_kind !== undefined) },
    schemaVersion: 1, startedAt: new Date().toISOString(), finishedAt: '', engine: options.mock ? 'mock' : 'claude_code',
    identity: auditIdentity({ goldHash: createHash('sha256').update(goldText).digest('hex'), model: options.mock ? 'mock' : 'unknown', promptVersion: '' }),
    options: { runs: options.runs, sample: options.sample, seed: options.seed },
    items: rows.map((row) => ({ sid: row.sid, case_type: row.case_type, gold: row.gold_grade, disputed: row.disputed !== undefined && row.disputed !== null && row.disputed !== false })),
    runs: [], stopReason: null,
  };
  try {
    services = createServices({ paths: resolvePaths(home), promptsDir: join(ROOT, 'runtime-prompts'), version: 'grader-audit' });
    const s = services;
    const cap = s.config().dailyCallCap;
    s.db.update(engineConfig).set({ adapter: audit.engine, dailyCallCap: Math.max(cap, calls * (MAX_REPAIRS + 1)) }).where(eq(engineConfig.id, 'default')).run();
    audit.identity.promptVersion = promptVersion({ dir: s.promptsDir, overridesDir: s.paths.promptOverrides }, gradeAuditTask.promptFile);
    const app = createApp({ launchSecret: null /* in-process only: no port is opened */, services: s, port: PORT });
    const response = await app.request(`http://127.0.0.1:${PORT}/api/profiles`, {
      method: 'POST', headers: { host: `127.0.0.1:${PORT}`, 'x-pace-token': s.token, 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: 'Grader audit', ageRange: '30_49', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 }),
    });
    const profile = await response.json() as { id?: string };
    if (!response.ok || !profile.id) throw new Error('Could not create the temporary audit profile.');
    const nonce = randomUUID();
    const models = new Set<string>();
    for (let run = 1; run <= options.runs; run++) {
      const judgments: AuditJudgment[] = [];
      audit.runs.push({ run, judgments });
      for (const row of rows) {
        const item = goldToGradeItem(row);
        const started = performance.now();
        const outcome = await s.tasks.run(gradeAuditTask,
          { profileId: profile.id, ref: { kind: 'grader_audit', id: `${nonce}:${run}:${row.sid}` }, params: { items: [item] } },
          { idempotencyKey: `grader-audit:${nonce}:${run}:${row.sid}` });
        const logs = s.db.select().from(aiCallLog).where(eq(aiCallLog.taskInstanceId, outcome.instanceId)).orderBy(asc(aiCallLog.createdAt)).all();
        const model = logs.findLast((call) => call.model !== null)?.model ?? null;
        if (model) models.add(model);
        const j: AuditJudgment = {
          sid: row.sid, run, status: 'failed', modelGrade: null, finalGrade: null, model,
          seconds: (performance.now() - started) / 1000,
          inputTokens: logs.reduce((n, call) => n + (call.usage?.inputTokens ?? 0), 0),
          outputTokens: logs.reduce((n, call) => n + (call.usage?.outputTokens ?? 0), 0),
          calls: logs.length, failure: null,
        };
        if (outcome.status === 'succeeded') {
          const result = outcome.output.results.find((r) => r.sid === row.sid);
          if (!result) throw new Error('Validated output is missing the audited sid.');
          const judged = judge(item.item.rubric, result);
          j.status = 'graded';
          j.modelGrade = judged.modelGrade;
          j.finalGrade = judged.grade;
        } else {
          // Raw validation errors can quote learner text, so save only the failure category.
          j.failure = outcome.status;
          if (outcome.status === 'rate_limited' || outcome.status === 'budget') audit.stopReason = outcome.status === 'rate_limited' ? 'The engine reported a rate limit.' : 'The daily usage cap was reached.';
        }
        judgments.push(j);
        if (audit.stopReason) break;
      }
      const summary = auditRun(run, judgments, audit.items);
      console.log(`Run ${run}: ${summary.final.judgments}/${rows.length} judgments; final ${summary.final.gradedUp} graded up, ${summary.final.gradedDown} down; model ${summary.modelGrade.gradedUp} up, ${summary.modelGrade.gradedDown} down; ${summary.final.ungradable} ungradable; ${summary.final.failed} failed.`);
      if (audit.stopReason) { console.log(`Stopped early: ${audit.stopReason}`); break; }
    }
    if (models.size) audit.identity.model = [...models].sort().join(', ');
  } finally {
    audit.finishedAt = new Date().toISOString();
    try { services?.close(); } finally {
      const target = resolve(home);
      if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('pace-grader-audit-')) throw new Error('Refusing to remove an unexpected temporary path.');
      rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  const summary = summarizeAudit(audit);
  const verdict = auditVerdict(summary);
  mkdirSync(options.out, { recursive: true });
  const file = join(options.out, `${audit.startedAt.replaceAll(':', '-').replace('.', '-')}.json`);
  writeFileSync(file, JSON.stringify({ ...audit, summary, verdict }, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  if (options.report) writeFileSync(join(options.out, 'REPORT.md'), renderAuditReport(audit, previous, ownerPartFor(OWNER, audit)), 'utf8');
  if (options.mock) console.log('Demo grading: this mock audit measures the harness, not the grader.');
  console.log(`${verdict.status.toUpperCase()}: ${summary.final.gradedUp} graded up out of ${summary.final.judgments} judgments; QWK ${summary.verdictFigures.final.qwk?.toFixed(3) ?? 'undefined'}; bias ${summary.verdictFigures.final.leniencyBias?.toFixed(3) ?? 'undefined'}. ${verdict.reasons.join(' ')}`);
  console.log(`Result: ${file}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(USAGE);
  process.exitCode = 1;
});
