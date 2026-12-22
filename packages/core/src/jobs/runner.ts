import { and, asc, eq, generationJobs, stamp, type Db } from '@pace/db';
import type { Budget } from '../budget';

export type JobRow = typeof generationJobs.$inferSelect;

export class JobCancelled extends Error {
  constructor() {
    super('Job cancelled');
    this.name = 'JobCancelled';
  }
}

/** Thrown by a handler when it must stop for now (a plan limit or the daily cap) and resume later. */
export class JobPaused extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'JobPaused';
  }
}

export interface JobHandlerCtx {
  job: JobRow;
  signal: AbortSignal;
  /** Records the named stage and a 0–100 progress figure, and tells listeners. */
  setStage(stage: string, progress: number): void;
  /** Call between AI calls. Throws JobCancelled when the job was cancelled. */
  checkpoint(): void;
  /** Counts one AI call against the job's reservation. */
  countCall(): void;
}

export type JobHandler = (ctx: JobHandlerCtx) => Promise<void>;

export interface EnqueueInput {
  kind: string;
  profileId: string | null;
  ref: { kind: string; id: string };
  params?: Record<string, unknown>;
  /** Lower runs first: 0 the learner is waiting, 1 next lesson, 2 verification, 3 everything else. */
  priority?: number;
  /**
   * Expected AI calls, including verification and repair allowance. Zero says the job makes no AI
   * call at all (a hand-in that code grades by itself): such a job is started at once, whatever
   * else is running, and is never held back by a plan-limit pause or by the day's cap.
   */
  reservedCalls?: number;
}

export interface JobRunnerDeps {
  db: Db;
  concurrency: () => number;
  budget?: Budget;
  /** Returns a reason while no job may start (for example until a plan limit resets), otherwise null. */
  gate?: () => string | null;
  now?: () => number;
}

/**
 * Background jobs (spec/04 §4.6): named stages, progress events, a concurrency limit, priorities,
 * cancellation checkpoints, a usage-budget check, and resume after a restart.
 */
export class JobRunner {
  private readonly handlers = new Map<string, JobHandler>();
  private readonly running = new Map<string, AbortController>();
  private readonly listeners = new Set<(job: JobRow) => void>();
  private idleWaiters: Array<() => void> = [];
  private stopped = false;
  private readonly now: () => number;

  constructor(private readonly deps: JobRunnerDeps) {
    this.now = deps.now ?? Date.now;
  }

  register(kind: string, handler: JobHandler): void {
    this.handlers.set(kind, handler);
  }

  onChange(listener: (job: JobRow) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  enqueue(input: EnqueueInput): JobRow {
    const meta = stamp(this.now());
    this.deps.db
      .insert(generationJobs)
      .values({
        ...meta,
        profileId: input.profileId,
        kind: input.kind,
        refKind: input.ref.kind,
        refId: input.ref.id,
        params: input.params ?? {},
        priority: input.priority ?? 3,
        stage: 'Queued',
        progress: 0,
        status: 'queued',
        reservedCalls: input.reservedCalls ?? 1,
        usedCalls: 0,
      })
      .run();
    const job = this.get(meta.id)!;
    this.emit(job);
    this.pump();
    return job;
  }

  get(id: string): JobRow | undefined {
    return this.deps.db.select().from(generationJobs).where(eq(generationJobs.id, id)).get();
  }

  /** Cancels a job. A queued job stops at once; a running job stops at its next checkpoint. */
  cancel(id: string): boolean {
    const job = this.get(id);
    if (!job) return false;
    if (job.status === 'queued' || job.status === 'paused') {
      this.update(id, { status: 'cancelled', stage: 'Cancelled' });
      return true;
    }
    if (job.status === 'running') {
      this.update(id, { cancelRequested: true });
      this.running.get(id)?.abort();
      return true;
    }
    return false;
  }

  /** After a restart: jobs that were running go back to the queue, then the queue starts. */
  resumePending(): number {
    const res = this.deps.db
      .update(generationJobs)
      .set({ status: 'queued', stage: 'Resuming after restart', updatedAt: this.now() })
      .where(eq(generationJobs.status, 'running'))
      .run();
    this.pump();
    return res.changes;
  }

  /** Puts jobs paused by the usage budget or a plan limit back in the queue. */
  resumePaused(): number {
    const res = this.deps.db
      .update(generationJobs)
      .set({ status: 'queued', stage: 'Queued', error: null, updatedAt: this.now() })
      .where(eq(generationJobs.status, 'paused'))
      .run();
    this.pump();
    return res.changes;
  }

  /** Pauses everything still queued, for example when the plan's usage limit is hit. */
  pauseQueued(reason: string): number {
    const res = this.deps.db
      .update(generationJobs)
      .set({ status: 'paused', stage: 'Paused', error: reason, updatedAt: this.now() })
      .where(eq(generationJobs.status, 'queued'))
      .run();
    return res.changes;
  }

  /**
   * Stops the runner for good, for shutdown: nothing new starts, running jobs are told to stop,
   * and the runner no longer touches the database (which is about to close). Jobs left "running"
   * are picked up again by `resumePending()` the next time the app starts.
   */
  stop(): void {
    this.stopped = true;
    for (const controller of this.running.values()) controller.abort();
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const w of waiters) w();
  }

  /** Resolves when nothing is running or queued. For tests and clean shutdown. */
  idle(): Promise<void> {
    if (this.running.size === 0 && !this.nextQueued()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  activeCount(): number {
    return this.running.size;
  }

  private nextQueued(): JobRow | undefined {
    return this.deps.db
      .select()
      .from(generationJobs)
      .where(eq(generationJobs.status, 'queued'))
      .orderBy(asc(generationJobs.priority), asc(generationJobs.createdAt), asc(generationJobs.id))
      .limit(1)
      .get();
  }

  /** Queued jobs that make no AI call. They are started without waiting for a free place, the gate or the budget. */
  private queuedWithoutCalls(): JobRow[] {
    return this.deps.db
      .select()
      .from(generationJobs)
      .where(and(eq(generationJobs.status, 'queued'), eq(generationJobs.reservedCalls, 0)))
      .orderBy(asc(generationJobs.priority), asc(generationJobs.createdAt), asc(generationJobs.id))
      .all();
  }

  private pump(): void {
    if (this.stopped) return;
    // Work that asks nothing of the AI engine has nothing to wait for. (`start` marks the job as running before it returns.)
    for (const job of this.queuedWithoutCalls()) void this.startSafely(job);
    while (this.running.size < Math.max(1, this.deps.concurrency())) {
      const job = this.nextQueued();
      if (!job) break;
      // While dispatch is gated, nothing starts, including jobs queued after the gate closed.
      const blocked = this.deps.gate?.() ?? null;
      if (blocked) {
        this.update(job.id, { status: 'paused', stage: 'Paused', error: blocked });
        continue;
      }
      // Hold the calls the job still expects to make, so two jobs can't both claim the same
      // remaining allowance. A resumed job has already made some of its calls.
      const outstanding = Math.max(1, job.reservedCalls - job.usedCalls);
      if (this.deps.budget && !this.deps.budget.hold(job.id, outstanding)) {
        const reason = this.deps.budget.check(outstanding).reason ?? 'Daily usage cap reached.';
        this.update(job.id, { status: 'paused', stage: 'Paused', error: reason });
        continue;
      }
      void this.startSafely(job);
    }
    if (this.running.size === 0 && !this.nextQueued()) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const w of waiters) w();
    }
  }

  private async start(job: JobRow): Promise<void> {
    const controller = new AbortController();
    this.running.set(job.id, controller);
    this.update(job.id, { status: 'running', stage: 'Starting' });
    const handler = this.handlers.get(job.kind);
    try {
      if (!handler) throw new Error(`No handler registered for job kind "${job.kind}".`);
      await handler({
        job: this.get(job.id)!,
        signal: controller.signal,
        setStage: (stage, progress) => this.update(job.id, { stage, progress: Math.max(0, Math.min(100, Math.round(progress))) }),
        checkpoint: () => {
          if (controller.signal.aborted || this.get(job.id)?.cancelRequested) throw new JobCancelled();
        },
        countCall: () => {
          const current = this.get(job.id);
          if (current) this.update(job.id, { usedCalls: current.usedCalls + 1 });
        },
      });
      if (this.get(job.id)?.cancelRequested) throw new JobCancelled();
      this.update(job.id, { status: 'succeeded', stage: 'Done', progress: 100 });
    } catch (e) {
      if (e instanceof JobCancelled || controller.signal.aborted) {
        this.update(job.id, { status: 'cancelled', stage: 'Cancelled' });
      } else if (e instanceof JobPaused) {
        // Not a failure: the job goes back in the queue when resumePaused() is called.
        this.update(job.id, { status: 'paused', stage: 'Paused', error: e.message });
      } else {
        this.update(job.id, { status: 'failed', stage: 'Failed', error: e instanceof Error ? e.message : String(e) });
      }
    } finally {
      this.deps.budget?.drop(job.id);
      this.running.delete(job.id);
      this.pump();
    }
  }

  /** A handler's own clean-up may fail once the database has closed; that must not surface as an unhandled error. */
  private async startSafely(job: JobRow): Promise<void> {
    try {
      await this.start(job);
    } catch (e) {
      if (!this.stopped) throw e;
    }
  }

  private update(id: string, patch: Partial<typeof generationJobs.$inferInsert>): void {
    if (this.stopped) return;
    this.deps.db
      .update(generationJobs)
      .set({ ...patch, updatedAt: this.now() })
      .where(eq(generationJobs.id, id))
      .run();
    const job = this.get(id);
    if (job) this.emit(job);
  }

  private emit(job: JobRow): void {
    for (const listener of this.listeners) listener(job);
  }

  /** Recent jobs, newest first. Pass a profile to see only its jobs. */
  list(profileId: string | null, limit = 30): JobRow[] {
    const query = this.deps.db.select().from(generationJobs);
    const rows = profileId ? query.where(eq(generationJobs.profileId, profileId)).all() : query.all();
    return rows.sort((x, y) => y.createdAt - x.createdAt).slice(0, limit);
  }
}
