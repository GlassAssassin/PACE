// Builds the long-lived objects the server shares: database, engine adapters, task and job runners.
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AnthropicApiAdapter, ClaudeCodeAdapter, MockAdapter, NotChosenAdapter, OpenAiCompatibleAdapter, sweepStaleTempDirs } from '@pace/ai';
import {
  APP_NAME,
  Budget,
  nextLocalDay,
  JobRunner,
  refusedAfter,
  selftestTask,
  TaskRunner,
  type AppPaths,
  type ProviderAdapter,
  type RateLimitInfo,
} from '@pace/core';
import { aiCallLog, DEFAULT_API_ENGINES, engineConfig, eq, lt, openDb, type ApiEngineSettings, type Db, type TierMap } from '@pace/db';
import { EngineKeys, serviceOrigin } from './engineKeys';
import { createBackups, type Backups } from './backups';
import { LIMIT_MESSAGE } from './dto';
import { createExamSweep, registerExamJobs, type ExamSweep } from './exams';
import { registerLearningProfileJobs } from './learningProfile';
import { registerProbeJobs } from './probes';
import { registerPlacementJobs } from './placement';
import { profilePortabilityTables } from './portability';
import { registerReplanJobs } from './replan';
import { registerSkillJobs, runJobTask } from './skills';
import { registerTransferJobs } from './transfer';
import { registerTutorJobs } from './tutor';
import { registerGapJobs } from './levelGaps';
import { registerUnitCheckJobs } from './unitChecks';
import { TutorSessions } from './tutorSessions';

export const DEFAULT_TIER_MAP: TierMap = { deep: 'opus', standard: 'sonnet', fast: 'haiku' };
export const CALL_BODY_RETENTION_DAYS = 30;
const RETENTION_SWEEP_MS = 6 * 60 * 60_000;

/** Has this call's full text passed the retention window? Checked when a body is read, not only when files are swept. */
export function callBodyExpired(createdAt: number, now = Date.now()): boolean {
  return now - createdAt > CALL_BODY_RETENTION_DAYS * 86_400_000;
}

export interface EngineState {
  /** The provider's latest plan-limit report. Kept in memory only. */
  rateLimit: RateLimitInfo | null;
  /** Epoch ms until which background work is paused by a plan limit. */
  pausedUntil: number | null;
  /** When Claude Code last refused a call outright, if no later call was taken (`refusedAfter`). Kept in memory only. */
  lastCallRefused: number | null;
}

export interface Services {
  db: Db;
  paths: AppPaths;
  promptsDir: string;
  token: string;
  version: string;
  claude: ClaudeCodeAdapter;
  anthropic: AnthropicApiAdapter;
  openai: OpenAiCompatibleAdapter;
  /** The owner's API keys, kept outside the database. */
  keys: EngineKeys;
  mock: MockAdapter;
  budget: Budget;
  tasks: TaskRunner;
  jobs: JobRunner;
  engine: EngineState;
  getAdapter(): ProviderAdapter;
  config(): typeof engineConfig.$inferSelect;
  /** The open conversations with the tutor. */
  tutor: TutorSessions;
  /** The current time. Tests move it forward to make reviews come due. */
  now(): number;
  /** How far `now()` runs ahead of the real clock, in milliseconds. Only tests change it. */
  clock: { offsetMs: number };
  /** Pauses background work until a plan limit resets (epoch seconds), and remembers it across restarts. */
  pauseForRateLimit(resetsAtSeconds?: number): void;
  /** The timer that hands in exam sittings whose time ran out with nobody looking. Started by the server once it is listening. */
  examSweep: ExamSweep;
  /** Automatic backups of every profile to a folder the owner named. Off until they set one. Started by the server once it is listening. */
  backups: Backups;
  close(): void;
}

export function readConfig(db: Db) {
  let row = db.select().from(engineConfig).where(eq(engineConfig.id, 'default')).get();
  if (!row) {
    const now = Date.now();
    db.insert(engineConfig)
      .values({
        id: 'default',
        createdAt: now,
        updatedAt: now,
        // PACE never picks an engine for the owner: the welcome page asks.
        adapter: 'none',
        claudePath: null,
        tierMap: DEFAULT_TIER_MAP,
        concurrency: 2,
        dailyCallCap: 150,
        dailyOutputTokenCap: 1_500_000,
      })
      .run();
    row = db.select().from(engineConfig).where(eq(engineConfig.id, 'default')).get()!;
  }
  return row;
}

/** The web-API engines' settings, with defaults for a row written before they existed. */
export function apiEngines(row: { apiEngines: ApiEngineSettings | null }): ApiEngineSettings {
  const saved = row.apiEngines;
  if (!saved) return DEFAULT_API_ENGINES;
  return {
    anthropicModels: { ...DEFAULT_API_ENGINES.anthropicModels, ...saved.anthropicModels },
    openaiBaseUrl: saved.openaiBaseUrl ?? null,
    openaiModels: { ...DEFAULT_API_ENGINES.openaiModels, ...saved.openaiModels },
    openaiImages: saved.openaiImages === true,
  };
}

/** Removes request and response bodies older than the retention window. Metadata rows stay (spec/12 §12.3). */
export function purgeOldCallBodies(db: Db, dir: string, days: number, now = Date.now()): number {
  const cutoff = now - days * 86_400_000;
  db.update(aiCallLog).set({ requestRef: null, responseRef: null }).where(lt(aiCallLog.createdAt, cutoff)).run();
  if (!existsSync(dir)) return 0;
  const live = new Set<string>();
  for (const row of db.select({ a: aiCallLog.requestRef, b: aiCallLog.responseRef }).from(aiCallLog).all()) {
    if (row.a) live.add(row.a);
    if (row.b) live.add(row.b);
  }
  let removed = 0;
  for (const file of readdirSync(dir)) {
    if (file.endsWith('.json') && !live.has(file.slice(0, -5))) {
      rmSync(join(dir, file), { force: true });
      removed++;
    }
  }
  return removed;
}

export function readCallBody(dir: string, ref: string | null): unknown {
  if (!ref || !/^[a-f0-9]{8,64}$/.test(ref)) return null;
  const file = join(dir, `${ref}.json`);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export interface ServiceOptions {
  paths: AppPaths;
  promptsDir: string;
  version: string;
  /** ":memory:" in tests. */
  dbFile?: string;
  /** Tests pass their own mock. */
  mock?: MockAdapter;
  /** How often the exam sweep looks, in milliseconds. The browser tests make it short. */
  examSweepMs?: number;
  token?: string;
  /** Tests pass a key store that does not call Windows. */
  keys?: EngineKeys;
}

export function createServices(options: ServiceOptions): Services {
  const opened = openDb(options.dbFile ?? options.paths.dbFile);
  const db = opened.db;
  const config = () => readConfig(db);
  config();

  const claude = new ClaudeCodeAdapter({
    claudePath: () => config().claudePath,
    tierMap: () => config().tierMap,
  });
  const keys = options.keys ?? new EngineKeys(options.paths.home);
  const anthropic = new AnthropicApiAdapter({
    apiKey: () => keys.get('anthropic_api'),
    models: () => apiEngines(config()).anthropicModels,
  });
  const openai = new OpenAiCompatibleAdapter({
    baseUrl: () => apiEngines(config()).openaiBaseUrl,
    // The key goes only to the service it was saved for (`engineKeys.ts`, `for`).
    apiKey: () => keys.get('openai_compatible', serviceOrigin(apiEngines(config()).openaiBaseUrl)),
    models: () => apiEngines(config()).openaiModels,
    images: () => apiEngines(config()).openaiImages,
  });
  const mock = options.mock ?? new MockAdapter({ delayMs: 250 });
  const notChosen = new NotChosenAdapter();
  const forced = process.env.PACE_FORCE_ADAPTER;
  const getAdapter = (): ProviderAdapter => {
    switch (forced || config().adapter) {
      case 'mock':
        return mock;
      case 'anthropic_api':
        return anthropic;
      case 'openai_compatible':
        return openai;
      case 'claude_code':
        return claude;
      default:
        return notChosen;
    }
  };

  const engine: EngineState = { rateLimit: null, pausedUntil: null, lastCallRefused: null };
  const clock = { offsetMs: 0 };
  const tutor = new TutorSessions();
  const budget = new Budget(db, () => {
    const c = config();
    return { dailyCalls: c.dailyCallCap, dailyOutputTokens: c.dailyOutputTokenCap };
  });
  const tasks = new TaskRunner({
    db,
    callLogsDir: options.paths.callLogs,
    prompts: { dir: options.promptsDir, overridesDir: options.paths.promptOverrides },
    appName: APP_NAME,
    getAdapter,
    budget,
    onRateLimit: (info) => {
      engine.rateLimit = info;
    },
    onCallEnded: (adapterId, status, at) => {
      engine.lastCallRefused = refusedAfter(engine.lastCallRefused, adapterId, status, at);
    },
  });
  // The plan-limit pause survives a restart: it is kept in a small state file.
  const stateFile = join(options.paths.home, 'engine-state.json');
  try {
    const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as { pausedUntil?: number };
    if (typeof saved.pausedUntil === 'number' && saved.pausedUntil > Date.now()) engine.pausedUntil = saved.pausedUntil;
  } catch {
    /* no saved state */
  }
  const gate = () => (engine.pausedUntil && engine.pausedUntil > Date.now() ? LIMIT_MESSAGE : null);
  const jobs = new JobRunner({ db, concurrency: () => config().concurrency, budget, gate });

  // A small diagnostic job: several engine self-tests in a row, with stages, progress and cancellation.
  jobs.register('engine.check', async (ctx) => {
    const rounds = Math.max(1, Math.min(5, Number(ctx.job.params.rounds ?? 3)));
    for (let i = 0; i < rounds; i++) {
      ctx.checkpoint();
      ctx.setStage(`Engine check ${i + 1} of ${rounds}`, (i / rounds) * 100);
      // The idempotency key makes a resumed job replay finished rounds and retry only the unfinished one.
      await runJobTask(
        { tasks, pauseForRateLimit },
        ctx,
        selftestTask,
        { profileId: ctx.job.profileId, ref: { kind: 'job', id: ctx.job.id }, params: { nonce: `${ctx.job.id}-${i}` } },
        `${ctx.job.id}:${i}`,
      );
    }
  });
  registerSkillJobs({ db, jobs, tasks, pauseForRateLimit });
  registerPlacementJobs({ db, jobs, tasks, pauseForRateLimit });
  registerUnitCheckJobs({ db, jobs, tasks, pauseForRateLimit });
  registerGapJobs({ db, jobs, tasks, pauseForRateLimit });
  registerReplanJobs({ db, jobs, tasks, pauseForRateLimit });
  registerLearningProfileJobs({ db, jobs, tasks, pauseForRateLimit, now: () => clockRef.now() });
  registerProbeJobs({ db, jobs, tasks, pauseForRateLimit, now: () => clockRef.now() });
  // Exam grading stamps its receipts with the app's clock: the one on the object returned below, which tests may replace.
  const clockRef = { now: () => Date.now() + clock.offsetMs };
  // A picture answer in an exam is graded where its file is kept, by an engine that can be shown it.
  registerExamJobs({ db, jobs, tasks, pauseForRateLimit, now: () => clockRef.now(), paths: options.paths, getAdapter });
  const examSweep = createExamSweep({ db, jobs, now: () => clockRef.now(), paths: options.paths, getAdapter }, options.examSweepMs);
  registerTransferJobs({ db, jobs, tasks, pauseForRateLimit });
  registerTutorJobs({ db, jobs, tasks, pauseForRateLimit });

  let resumeTimer: NodeJS.Timeout | null = null;
  function scheduleResume(until: number): void {
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
      engine.pausedUntil = null;
      rmSync(stateFile, { force: true });
      jobs.resumePaused();
    }, Math.min(Math.max(until - Date.now(), 1000), 2 ** 31 - 1));
    resumeTimer.unref();
  }
  function pauseForRateLimit(resetsAtSeconds?: number): void {
    const until = resetsAtSeconds ? resetsAtSeconds * 1000 : Date.now() + 60 * 60_000;
    engine.pausedUntil = until;
    try {
      writeFileSync(stateFile, JSON.stringify({ pausedUntil: until }), 'utf8');
    } catch {
      /* the pause still holds for this run */
    }
    jobs.pauseQueued(LIMIT_MESSAGE);
    scheduleResume(until);
  }
  if (engine.pausedUntil) scheduleResume(engine.pausedUntil);

  // The daily budget resets at local midnight. Jobs paused by it are put back in the queue then.
  let dayTimer: NodeJS.Timeout | null = null;
  const scheduleDayReset = () => {
    dayTimer = setTimeout(
      () => {
        jobs.resumePaused();
        scheduleDayReset();
      },
      Math.max(nextLocalDay(Date.now()) - Date.now() + 2000, 1000),
    );
    dayTimer.unref();
  };
  scheduleDayReset();

  tasks.recoverInterrupted();
  sweepStaleTempDirs();
  purgeOldCallBodies(db, options.paths.callLogs, CALL_BODY_RETENTION_DAYS);
  // Retention also runs while the app stays open, not only at startup.
  const retentionTimer = setInterval(() => purgeOldCallBodies(db, options.paths.callLogs, CALL_BODY_RETENTION_DAYS), RETENTION_SWEEP_MS);
  retentionTimer.unref();

  const services: Services = {
    db,
    paths: options.paths,
    promptsDir: options.promptsDir,
    token: options.token ?? randomBytes(24).toString('hex'),
    version: options.version,
    claude,
    anthropic,
    openai,
    keys,
    mock,
    budget,
    tasks,
    jobs,
    engine,
    getAdapter,
    config,
    tutor,
    now: () => Date.now() + clock.offsetMs,
    clock,
    pauseForRateLimit,
    examSweep,
    backups: createBackups({ db, paths: options.paths, version: options.version, now: () => clockRef.now(), tables: () => profilePortabilityTables }),
    close: () => {
      examSweep.stop();
      services.backups.stop();
      if (resumeTimer) clearTimeout(resumeTimer);
      if (dayTimer) clearTimeout(dayTimer);
      clearInterval(retentionTimer);
      tutor.closeAll();
      // Stop background work before the database goes away; unfinished jobs resume at the next start.
      jobs.stop();
      opened.close();
    },
  };
  clockRef.now = () => services.now();
  return services;
}
