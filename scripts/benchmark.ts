// Run the app's own routes in isolation, without opening a server or touching owner profiles.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolvePaths, type PlacementDto, type SkillDetailDto } from '../packages/core/src/index';
import {
  renderReport, scoreSubject, subjectUsage, summarize,
  type BenchmarkRun, type BenchmarkSubject, type Stage, type StopStage, type SubjectResult, type TaskMetrics,
} from '../packages/core/src/evals/benchmark';
import { aiCallLog, asc, contentVersions, desc, engineConfig, eq, generationJobs, lessons, taskInstances } from '../packages/db/src/index';
import { createApp } from '../apps/server/src/app';
import { createServices, type Services } from '../apps/server/src/services';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 5397;
const usage = 'Usage: tsx scripts/benchmark.ts [--mock] [--yes] [--only "request"]... [--group "group"]... [--limit n] [--stop check|outline|placement|lesson] [--out dir] [--no-report]';

type Options = BenchmarkRun['options'] & {
  mock: boolean;
  yes: boolean;
};

function parseArgs(args: string[]): Options {
  const options: Options = { mock: false, yes: false, only: [], groups: [], limit: null, stop: 'lesson', out: join(ROOT, 'evals/results'), report: true };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--mock') options.mock = true;
    else if (arg === '--yes') options.yes = true;
    else if (arg === '--no-report') options.report = false;
    else if (arg === '--only' || arg === '--group' || arg === '--limit' || arg === '--stop' || arg === '--out') {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}.`);
      if (arg === '--only') options.only.push(value);
      if (arg === '--group') options.groups.push(value);
      if (arg === '--out') options.out = resolve(value);
      if (arg === '--limit') {
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw new Error('--limit must be a positive integer.');
        options.limit = Number(value);
      }
      if (arg === '--stop') {
        if (!['check', 'outline', 'placement', 'lesson'].includes(value)) throw new Error('Invalid --stop stage.');
        options.stop = value as StopStage;
      }
    } else throw new Error(`Unknown argument: ${arg ?? ''}.`);
  }
  return options;
}

function readSubjects(): BenchmarkSubject[] {
  const data = JSON.parse(readFileSync(join(ROOT, 'evals/benchmark.json'), 'utf8')) as { subjects?: BenchmarkSubject[] };
  if (!Array.isArray(data.subjects) || !data.subjects.every((s) => s && typeof s.group === 'string' && typeof s.request === 'string' && typeof s.goal === 'string' && s.expect && ['full', 'partial', 'not_suitable', 'teachable'].includes(s.expect.tier) && (s.expect.framework === undefined || typeof s.expect.framework === 'string'))) throw new Error('Invalid benchmark subject list.');
  return data.subjects;
}

function taskStage(kind: string | undefined, taskId: string): Stage {
  if (kind === 'skill.teachability' || taskId === 'skill.teachability') return 'check';
  if (kind === 'course.outline') return 'outline';
  if (kind === 'course.levels') return 'level_map';
  if (kind?.startsWith('placement.')) return 'placement';
  if (kind === 'lesson.generate') return 'lesson';
  throw new Error(`Cannot attribute task ${taskId} to a benchmark stage (${kind ?? 'no job'}).`);
}

function readTasks(services: Services): TaskMetrics[] {
  const instances = new Map(services.db.select().from(taskInstances).all().map((t) => [t.id, t]));
  const jobs = new Map(services.db.select().from(generationJobs).all().map((j) => [j.id, j]));
  const tasks = new Map<string, TaskMetrics>();
  for (const call of services.db.select().from(aiCallLog).orderBy(asc(aiCallLog.createdAt)).all()) {
    const instance = call.taskInstanceId ? instances.get(call.taskInstanceId) : undefined;
    const stage = taskStage(instance?.jobId ? jobs.get(instance.jobId)?.kind : undefined, call.taskId);
    const key = `${stage}:${call.taskId}`;
    const task = tasks.get(key) ?? { taskId: call.taskId, stage, models: [], statuses: {}, promptVersions: [], calls: 0, repairs: 0, failures: 0, inputTokens: 0, outputTokens: 0, seconds: 0 };
    task.calls++;
    task.statuses[call.status] = (task.statuses[call.status] ?? 0) + 1;
    if (call.attempt > 0) task.repairs++;
    // The benchmark skips placement once questions are ready, which cancels calls still in flight: not a failure.
    if (call.status !== 'ok' && call.status !== 'cancelled') {
      task.failures++;
      // The reason is the app's own check message, not the model's text.
      if (call.error && (task.problems ??= []).length < 4) task.problems.push(call.error.slice(0, 400));
    }
    if (call.model && !task.models.includes(call.model)) task.models.push(call.model);
    if (!task.promptVersions.includes(call.promptVersion)) task.promptVersions.push(call.promptVersion);
    task.inputTokens += call.usage?.inputTokens ?? 0;
    task.outputTokens += call.usage?.outputTokens ?? 0;
    task.seconds += (call.durationMs ?? 0) / 1000;
    tasks.set(key, task);
  }
  return [...tasks.values()];
}

async function runSubject(subject: BenchmarkSubject, options: Options): Promise<SubjectResult> {
  const result: SubjectResult = { subject, startedAt: new Date().toISOString(), finishedAt: '', reached: ['check'], check: null, outline: null, placement: null, levelMap: null, lesson: null, tasks: [], error: null };
  let stage: Stage = 'check';
  let services: Services | undefined;
  let home: string | undefined;
  const reach = (next: Stage) => {
    stage = next;
    if (!result.reached.includes(next)) result.reached.push(next);
  };
  try {
    home = mkdtempSync(join(tmpdir(), 'pace-benchmark-'));
    services = createServices({ paths: resolvePaths(home), promptsDir: join(ROOT, 'runtime-prompts'), version: 'benchmark' });
    const s = services;
    s.db.update(engineConfig).set({ adapter: options.mock ? 'mock' : 'claude_code' }).where(eq(engineConfig.id, 'default')).run();
    const app = createApp({ launchSecret: null /* in-process only: no port is opened */, services: s, port: PORT });
    let profileId = '';
    async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
      const headers: Record<string, string> = { host: `127.0.0.1:${PORT}`, 'x-pace-token': s.token, 'content-type': 'application/json' };
      if (profileId) headers['x-pace-profile'] = profileId;
      const response = await app.request(`http://127.0.0.1:${PORT}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const json = await response.json() as T & { error?: string; issues?: string[] };
      if (!response.ok) throw new Error(`${method} ${path}: ${json.error ?? response.status} ${(json.issues ?? []).join(' ')}`);
      return json;
    }
    const settled = async (id: string): Promise<SkillDetailDto> => {
      await s.jobs.idle();
      return call<SkillDetailDto>('GET', `/api/skills/${id}`);
    };
    profileId = (await call<{ id: string }>('POST', '/api/profiles', { displayName: 'Benchmark', ageRange: '30_49', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).id;
    const created = await call<SkillDetailDto>('POST', '/api/skills', { requestText: subject.request, goal: subject.goal, targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '' });
    const path = `/api/skills/${created.id}`;
    let skill = await settled(created.id);
    result.check = { tier: skill.teachability?.tier ?? null, modelTier: skill.teachability?.modelTier ?? null, step: skill.step };
    if (!skill.teachability) throw new Error(skill.job?.error ?? 'Teachability check produced no report.');
    if (skill.teachability.tier === 'not_suitable' || options.stop === 'check') return result;
    if (skill.step !== 'confirm_scope') throw new Error(`Expected confirm_scope; got ${skill.step}.`);

    reach('outline');
    await call('POST', `${path}/confirm`);
    skill = await settled(skill.id);
    if (skill.map) result.outline = { framework: skill.map.framework.name, official: skill.map.framework.is_official, levels: skill.map.levels.length, strands: skill.map.strands.length, hours: skill.map.estimate.hours };
    if (!skill.map || skill.step !== 'review_outline') throw new Error(skill.job?.error ?? `Outline not ready (${skill.step}).`);
    if (options.stop === 'outline') return result;

    const approved = await call<SkillDetailDto>('POST', `${path}/outline/approve`, { placement: true });
    // The app deliberately omits placement for a single-level course.
    if (approved.step === 'placement') {
      reach('placement');
      await call('POST', `${path}/placement/ratings`, { ratings: {} });
      const deadline = Date.now() + 30 * 60_000;
      while (true) {
        const placement = await call<PlacementDto>('GET', `${path}/placement`);
        const versions = s.db.select().from(contentVersions).where(eq(contentVersions.kind, 'placement')).all();
        result.placement = {
          status: placement.status,
          published: versions.filter((v) => v.status === 'published').reduce((n, v) => n + (v.body as { items: unknown[] }).items.length, 0),
          dropped: versions.reduce((n, v) => n + (v.verification.solve?.comparison.filter((c) => c.agreement === 'mismatch').length ?? 0), 0),
          comparison: versions.flatMap((v) => v.verification.solve?.comparison ?? []),
        };
        if (placement.status === 'walking') break;
        if (placement.job && ['failed', 'cancelled', 'paused', 'succeeded'].includes(placement.job.status)) throw new Error(placement.job.error ?? `Placement ended without questions (${placement.job.status}).`);
        if (Date.now() > deadline) throw new Error('Timed out waiting for placement questions.');
        await delay(25);
      }
      await call('POST', `${path}/placement/skip`);
    }
    // Skipping starts the app's mapping and first-lesson jobs, even with --stop placement.
    if (options.stop === 'lesson') reach('level_map');
    skill = await settled(skill.id);
    if (options.stop === 'placement') return result;
    result.levelMap = { mappedLevels: skill.map?.levels.filter((l) => l.mapState === 'mapped').length ?? 0, conceptNodes: skill.nodeCount };
    const mapFailure = s.db.select().from(generationJobs).all().find((j) => j.kind === 'course.levels' && j.status !== 'succeeded');
    if (mapFailure || !result.levelMap.mappedLevels || !result.levelMap.conceptNodes) throw new Error(mapFailure?.error ?? 'No level map written.');
    reach('lesson');
    const first = skill.lessons[0];
    if (first) {
      const row = s.db.select().from(lessons).where(eq(lessons.id, first.id)).get();
      const versions = s.db.select().from(contentVersions).where(eq(contentVersions.ownerId, first.id)).orderBy(desc(contentVersions.version)).all();
      const current = versions.find((v) => v.id === row?.currentVersionId) ?? versions[0];
      result.lesson = { id: first.id, status: first.status, versionStatus: current?.status ?? null, contents: first.contents, comparison: current?.verification.solve?.comparison ?? null };
    }
    if (!first || first.status !== 'ready') throw new Error(first?.failure ?? first?.job?.error ?? 'First lesson not published.');
  } catch (error) {
    result.error = { stage, message: error instanceof Error ? error.message : String(error) };
  } finally {
    const recordFailure = (error: unknown) => {
      result.error ??= { stage, message: error instanceof Error ? error.message : String(error) };
    };
    if (services) {
      // Drain aborted calls before closing their database, including failures halfway through a stage.
      try {
        for (const job of services.db.select().from(generationJobs).all()) if (['queued', 'running', 'paused'].includes(job.status)) services.jobs.cancel(job.id);
        await services.jobs.idle();
        result.tasks = readTasks(services);
      } catch (error) {
        recordFailure(error);
      } finally {
        try { services.close(); } catch (error) { recordFailure(error); }
      }
    }
    if (home) {
      try {
        const target = resolve(home);
        if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('pace-benchmark-')) throw new Error('Refusing to remove an unexpected temporary path.');
        rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (error) {
        recordFailure(error);
      }
    }
    result.finishedAt = new Date().toISOString();
  }
  return result;
}

function previousRun(out: string): BenchmarkRun | null {
  if (!existsSync(out)) return null;
  const files = readdirSync(out).filter((f) => /^\d{4}-\d{2}-\d{2}T[\d-]+Z\.json$/.test(f)).sort().reverse();
  for (const file of files) {
    const run = JSON.parse(readFileSync(join(out, file), 'utf8')) as BenchmarkRun;
    if (run.schemaVersion === 1 && Array.isArray(run.subjects)) return run;
  }
  return null;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const all = readSubjects();
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  for (const request of options.only) if (!all.some((s) => same(s.request, request))) throw new Error(`Unknown subject: ${request}.`);
  for (const group of options.groups) if (!all.some((s) => same(s.group, group))) throw new Error(`Unknown group: ${group}.`);
  const subjects = all.filter((s) => (!options.only.length || options.only.some((r) => same(s.request, r))) && (!options.groups.length || options.groups.some((g) => same(s.group, g)))).slice(0, options.limit ?? all.length);
  if (!subjects.length) throw new Error('No subjects matched the filters.');
  if (!options.mock && !options.yes) {
    const callsPerSubject = { check: 1, outline: 2, placement: 12, lesson: 12 }[options.stop];
    console.log(`Would run ${subjects.length} subjects through ${options.stop}, roughly ${subjects.length * callsPerSubject} calls, using the owner's Claude plan (about 12 calls per subject through the lesson).`);
    console.log('No calls made; run again with --yes to go ahead.');
    return;
  }
  // Honor --mock even if the caller's environment normally forces another adapter.
  process.env.PACE_FORCE_ADAPTER = options.mock ? 'mock' : 'claude_code';
  const previous = options.report ? previousRun(options.out) : null;
  const { mock: _mock, yes: _yes, ...recordedOptions } = options;
  const run: BenchmarkRun = { schemaVersion: 1, startedAt: new Date().toISOString(), finishedAt: '', engine: options.mock ? 'mock' : 'claude_code', promptVersions: {}, options: recordedOptions, subjects: [] };
  for (const subject of subjects) {
    const result = await runSubject(subject, options);
    run.subjects.push(result);
    for (const task of result.tasks) run.promptVersions[task.taskId] = [...new Set([...(run.promptVersions[task.taskId] ?? []), ...task.promptVersions])];
    const totals = subjectUsage(result);
    const failed = scoreSubject(result).filter((c) => c.status === 'fail');
    console.log(`${!result.error && !failed.length ? 'PASS' : 'FAIL'} | ${subject.group} | ${subject.request} | ${result.check?.tier ?? 'no tier'} | ${totals.calls} calls | ${totals.outputTokens} output tokens | ${totals.seconds.toFixed(3)} s${result.error ? ` | ${result.error.stage}: ${result.error.message}` : failed.length ? ` | ${failed.map((c) => c.id).join(', ')}` : ''}`);
  }
  run.finishedAt = new Date().toISOString();
  mkdirSync(options.out, { recursive: true });
  const file = join(options.out, `${run.startedAt.replaceAll(':', '-').replace('.', '-')}.json`);
  writeFileSync(file, JSON.stringify(run, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  if (options.report) {
    mkdirSync(join(ROOT, 'docs'), { recursive: true });
    writeFileSync(join(ROOT, 'docs/BENCHMARK.md'), renderReport(run, previous), 'utf8');
  }
  const totals = summarize(run);
  console.log(`Totals: ${totals.passed}/${totals.subjects} passed; ${totals.calls} calls; ${totals.repairs} repairs; ${totals.failures} non-ok calls; ${totals.inputTokens} input / ${totals.outputTokens} output tokens; ${totals.seconds.toFixed(3)} s; key disagreements ${totals.keyMismatches}/${totals.keyMatches + totals.keyMismatches}.`);
  console.log(`Result: ${file}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(usage);
  process.exitCode = 1;
});
