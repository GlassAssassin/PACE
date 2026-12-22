import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { aiCallLog, and, eq, inArray, profiles, stamp, taskInstances, type CallStatus, type Db, type TaskStatus } from '@pace/db';
import type { Budget } from '../budget';
import { localDate, renderPrompt, type PromptSource } from '../prompts';
import { AdapterError, type ProviderAdapter, type RateLimitInfo, type StructuredResult, type Tier, type Usage } from '../provider';
import { jsonFault } from './jsonFault';
import type { AiTask, RunOptions, TaskContext, TaskOutcome } from './types';

/** A validation failure gets up to this many repair retries (DECISIONS §2.3). */
export const MAX_REPAIRS = 2;

const DEFAULT_TIMEOUT_MS: Record<Tier, number> = { fast: 120_000, standard: 120_000, deep: 600_000 };

export interface TaskRunnerDeps {
  db: Db;
  callLogsDir: string;
  prompts: PromptSource;
  appName: string;
  getAdapter(): ProviderAdapter;
  budget?: Budget;
  now?: () => number;
  /** Called with the provider's latest plan-limit report, for the Usage screen. */
  onRateLimit?: (info: RateLimitInfo) => void;
  /** Called when a call this runner made has ended, with the engine it went to and how it ended. */
  onCallEnded?: (adapterId: string, status: CallStatus, at: number) => void;
}

function describeIssues(error: z.ZodError): string[] {
  return error.issues.map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`);
}

function toAdapterError(e: unknown): AdapterError {
  if (e instanceof AdapterError) return e;
  return new AdapterError('process', e instanceof Error ? e.message : String(e));
}

/**
 * Runs AI tasks with the rules in spec/04 §4.5: a task instance per run, an input envelope,
 * validate-and-repair, and one commit transaction that rejects stale, cancelled and duplicate results.
 */
export class TaskRunner {
  private readonly controllers = new Map<string, AbortController>();
  private readonly now: () => number;

  constructor(private readonly deps: TaskRunnerDeps) {
    this.now = deps.now ?? Date.now;
  }

  async run<I extends object, O>(task: AiTask<I, O>, ctx: TaskContext, opts: RunOptions = {}): Promise<TaskOutcome<O>> {
    const { db } = this.deps;
    const startedAt = this.now();
    const meta = stamp(startedAt);
    const key = opts.idempotencyKey ?? meta.id;

    const existing = db.select().from(taskInstances).where(eq(taskInstances.idempotencyKey, key)).get();
    if (existing) {
      if (existing.status === 'succeeded') {
        return { status: 'succeeded', instanceId: existing.id, output: existing.output as O, replayed: true };
      }
      if (existing.status === 'running' || existing.status === 'queued') {
        return { status: 'in_progress', instanceId: existing.id, errors: ['A run with this key is already in progress.'] };
      }
      // A cancelled attempt may still be waiting for its call to stop. Retrying before it has
      // settled would let the two attempts trample each other.
      if (this.controllers.has(existing.id)) {
        return { status: 'in_progress', instanceId: existing.id, errors: ['The previous attempt is still stopping.'] };
      }
      // A run that failed, went stale or was cancelled applied nothing, so trying again under the
      // same key is safe. This is what lets a job resume after a restart or a plan limit.
    }
    if (ctx.profileId && !this.profileExists(ctx.profileId)) {
      return { status: 'failed', instanceId: existing?.id ?? '', errors: ['That profile no longer exists.'] };
    }
    const instanceId = existing?.id ?? meta.id;

    const inputRevision = task.getRevision(db, ctx);
    const today = localDate(startedAt);
    const instructionLanguage = this.languageFor(ctx.profileId);
    const rendered = renderPrompt(this.deps.prompts, task.promptFile, { appName: this.deps.appName, instructionLanguage, today });

    const fields = {
      taskId: task.id,
      profileId: ctx.profileId,
      refKind: ctx.ref.kind,
      refId: ctx.ref.id,
      inputRevision,
      promptVersion: rendered.version,
      schemaVersion: task.schemaVersion,
      status: 'running' as const,
      jobId: opts.jobId ?? null,
    };
    if (existing) {
      db.update(taskInstances).set({ ...fields, errors: null, updatedAt: startedAt }).where(eq(taskInstances.id, instanceId)).run();
    } else {
      db.insert(taskInstances).values({ ...meta, ...fields, idempotencyKey: key }).run();
    }

    const controller = new AbortController();
    this.controllers.set(instanceId, controller);
    const onOuterAbort = () => {
      this.cancel(instanceId);
    };
    if (opts.signal?.aborted) onOuterAbort();
    else opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
    try {
      const envelope = {
        task_id: task.id,
        task_instance_id: instanceId,
        input_revision: inputRevision,
        prompt_version: rendered.version,
        schema_version: task.schemaVersion,
        today,
        instruction_language: instructionLanguage,
        app_name: this.deps.appName,
      };
      const baseInput = task.buildInput(db, ctx);
      // Pictures the task wants the model to see. The log keeps a reference to each, never the bytes (spec/12 §12.3).
      const images = task.images?.(db, ctx) ?? [];
      const imageRefs = images.map((i) => ({ media_id: i.mediaId, mime: i.mime, bytes: i.data.byteLength, sha256: createHash('sha256').update(i.data).digest('hex') }));
      const jsonSchema = z.toJSONSchema(task.outputSchema) as object;
      let errors: string[] = [];
      let previous: unknown;

      for (let attempt = 0; attempt <= MAX_REPAIRS; attempt++) {
        if (controller.signal.aborted) return this.finish(instanceId, 'cancelled', ['Cancelled before the call started.']);
        // Reserve the call before sending it, so concurrent runs can't all pass the same check.
        const slot = this.deps.budget?.acquire(opts.jobId) ?? { release: () => {} };
        if ('refused' in slot) {
          this.setStatus(instanceId, 'failed', [slot.refused]);
          return { status: 'budget', instanceId, errors: [slot.refused] };
        }

        const input =
          attempt === 0
            ? { ...baseInput, envelope }
            : { ...baseInput, envelope, repair: { validation_errors: errors, previous_output: previous } };
        const inputJson = JSON.stringify(input);
        const adapter = this.deps.getAdapter();
        if (images.length > 0 && !adapter.supportsImages) {
          slot.release();
          return this.finish(instanceId, 'failed', ['This AI engine cannot be sent pictures.']);
        }
        const callStarted = this.now();
        // The call's row is written before the call is sent, so its request body always has an owner.
        const callId = this.startCall({
          taskInstanceId: instanceId,
          profileId: ctx.profileId,
          taskId: task.id,
          adapter: adapter.id,
          promptVersion: rendered.version,
          attempt,
          requestRef: this.writeBody(ctx.profileId, imageRefs.length > 0 ? { system: rendered.system, input, images: imageRefs } : { system: rendered.system, input }),
          status: 'sending',
        });

        let result: StructuredResult;
        try {
          result = await adapter.runStructured({
            taskId: task.id,
            tier: task.tier,
            systemPrompt: rendered.system,
            inputJson,
            jsonSchema,
            timeoutMs: task.timeoutMs ?? DEFAULT_TIMEOUT_MS[task.tier],
            signal: controller.signal,
            ...(images.length > 0 ? { images } : {}),
          });
        } catch (e) {
          const err = toAdapterError(e);
          const status: CallStatus =
            err.kind === 'rate_limited'
              ? 'rate_limited'
              : err.kind === 'cancelled'
                ? 'cancelled'
                : err.kind === 'not_installed' || err.kind === 'not_signed_in'
                  ? 'not_started'
                  : 'adapter_error';
          this.finishCall(callId, adapter.id, { status, error: err.message, durationMs: this.now() - callStarted, usage: err.usage ?? null });
          slot.release();
          if (err.kind === 'cancelled') return this.finish(instanceId, 'cancelled', ['Cancelled during the call.']);
          this.setStatus(instanceId, 'failed', [err.message]);
          if (err.kind === 'rate_limited') {
            return { status: 'rate_limited', instanceId, errors: [err.message], resetsAt: err.resetsAt };
          }
          return { status: 'failed', instanceId, errors: [err.message] };
        }

        if (result.rateLimit) this.deps.onRateLimit?.(result.rateLimit);
        const parsed = task.outputSchema.safeParse(result.output);
        let issues: string[];
        let checkFault: string | null = null;
        try {
          // A reply that came back as text is told why it could not be read; a list of schema errors would say only "not an object".
          issues = parsed.success ? (task.postValidate?.(db, ctx, parsed.data, baseInput) ?? []) : typeof result.output === 'string' ? [jsonFault(result.output)] : describeIssues(parsed.error);
        } catch (e) {
          // A check of ours that throws is a fault in the app, not in the reply. The call and its reply are
          // still recorded, and no repair is asked for: the model could do nothing about it.
          checkFault = `A check inside the app failed on this reply: ${e instanceof Error ? e.message : String(e)}`;
          issues = [checkFault];
        }
        this.finishCall(callId, adapter.id, {
          status: issues.length ? 'invalid_output' : 'ok',
          error: issues.length ? issues.join('; ').slice(0, 2000) : null,
          model: result.model,
          usage: result.usage,
          durationMs: result.durationMs,
          responseRef: this.writeBody(ctx.profileId, result.output),
        });
        slot.release();
        db.update(taskInstances).set({ attempts: attempt + 1, updatedAt: this.now() }).where(eq(taskInstances.id, instanceId)).run();

        if (checkFault) return this.finish(instanceId, 'failed', [checkFault]);
        if (parsed.success && issues.length === 0) return this.commit(task, ctx, instanceId, inputRevision, parsed.data);
        errors = issues;
        previous = result.output;
      }
      return this.finish(instanceId, 'failed', errors);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return this.finish(instanceId, 'failed', [message]);
    } finally {
      opts.signal?.removeEventListener('abort', onOuterAbort);
      this.controllers.delete(instanceId);
    }
  }

  /**
   * Records one turn of a conversation (the tutor) the way a task's call is recorded, so it shows
   * under "What was sent" and counts toward the daily cap. Returns `refused` when the cap is used up.
   */
  beginChatTurn(turn: { profileId: string | null; taskId: string; promptVersion: string; request: unknown }):
    | { refused: string }
    | { finish(end: { status: CallStatus; model?: string | null; usage?: Usage | null; response?: unknown; error?: string | null }): void } {
    const slot = this.deps.budget?.acquire() ?? { release: () => {} };
    if ('refused' in slot) return { refused: slot.refused };
    const started = this.now();
    const adapterId = this.deps.getAdapter().id;
    const callId = this.startCall({
      taskInstanceId: null,
      profileId: turn.profileId,
      taskId: turn.taskId,
      adapter: adapterId,
      promptVersion: turn.promptVersion,
      attempt: 0,
      requestRef: this.writeBody(turn.profileId, turn.request),
      status: 'sending',
    });
    return {
      finish: (end) => {
        this.finishCall(callId, adapterId, {
          status: end.status,
          error: end.error ?? null,
          model: end.model ?? null,
          usage: end.usage ?? null,
          durationMs: this.now() - started,
          responseRef: end.response === undefined ? null : this.writeBody(turn.profileId, end.response),
        });
        slot.release();
      },
    };
  }

  /** Cancels a queued or running instance. A call already sent finishes, but its result is discarded. */
  cancel(instanceId: string): boolean {
    const changed = this.deps.db
      .update(taskInstances)
      .set({ status: 'cancelled', updatedAt: this.now() })
      .where(and(eq(taskInstances.id, instanceId), inArray(taskInstances.status, ['queued', 'running'])))
      .run();
    if (changed.changes > 0) this.controllers.get(instanceId)?.abort();
    return changed.changes > 0;
  }

  /** Marks every instance left "running" by a previous process as failed. Call once at startup. */
  recoverInterrupted(): number {
    this.deps.db
      .update(aiCallLog)
      .set({ status: 'adapter_error', error: 'Interrupted by an app restart.', updatedAt: this.now() })
      .where(eq(aiCallLog.status, 'sending'))
      .run();
    const res = this.deps.db
      .update(taskInstances)
      .set({ status: 'failed', errors: ['Interrupted by an app restart.'], updatedAt: this.now() })
      .where(inArray(taskInstances.status, ['running', 'queued']))
      .run();
    return res.changes;
  }

  /** The single commit transaction: stale, cancelled and duplicate results never persist. */
  private commit<I extends object, O>(
    task: AiTask<I, O>,
    ctx: TaskContext,
    instanceId: string,
    inputRevision: number,
    output: O,
  ): TaskOutcome<O> {
    const now = this.now();
    const verdict = this.deps.db.transaction((tx): TaskStatus => {
      const current = tx.select({ status: taskInstances.status }).from(taskInstances).where(eq(taskInstances.id, instanceId)).get();
      if (!current) return 'cancelled';
      if (current.status !== 'running') return current.status;
      if (task.getRevision(tx, ctx) !== inputRevision) {
        tx.update(taskInstances)
          .set({ status: 'stale', errors: ['The resource changed while this result was being generated.'], updatedAt: now })
          .where(eq(taskInstances.id, instanceId))
          .run();
        return 'stale';
      }
      task.onResult(tx, ctx, output, { instanceId, now });
      tx.update(taskInstances).set({ status: 'succeeded', output, updatedAt: now }).where(eq(taskInstances.id, instanceId)).run();
      return 'succeeded';
    });
    if (verdict === 'succeeded') return { status: 'succeeded', instanceId, output, replayed: false };
    if (verdict === 'stale') return { status: 'stale', instanceId, errors: ['The resource changed while this result was being generated.'] };
    if (verdict === 'cancelled') return { status: 'cancelled', instanceId, errors: ['Cancelled; the result was discarded.'] };
    return { status: 'failed', instanceId, errors: [`The run was already ${verdict}.`] };
  }

  private finish<O>(instanceId: string, status: 'failed' | 'cancelled', errors: string[]): TaskOutcome<O> {
    this.setStatus(instanceId, status, errors);
    return { status, instanceId, errors };
  }

  private setStatus(instanceId: string, status: TaskStatus, errors: string[]): void {
    this.deps.db
      .update(taskInstances)
      .set({ status, errors, updatedAt: this.now() })
      .where(eq(taskInstances.id, instanceId))
      .run();
  }

  private languageFor(profileId: string | null): string {
    if (!profileId) return 'English';
    const row = this.deps.db
      .select({ lang: profiles.instructionLanguage })
      .from(profiles)
      .where(eq(profiles.id, profileId))
      .get();
    return row?.lang ?? 'English';
  }

  private profileExists(profileId: string): boolean {
    return !!this.deps.db.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, profileId)).get();
  }

  /**
   * Stores a request or response body as a file named by its hash, and returns the hash.
   * Nothing is written for a profile that was deleted while its call was in flight.
   */
  private writeBody(profileId: string | null, body: unknown): string | null {
    if (profileId && !this.profileExists(profileId)) return null;
    const text = JSON.stringify(body, null, 2);
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 32);
    const file = join(this.deps.callLogsDir, `${hash}.json`);
    if (!existsSync(file)) {
      mkdirSync(this.deps.callLogsDir, { recursive: true });
      writeFileSync(file, text, 'utf8');
    }
    return hash;
  }

  /** Records a call as it is sent. Returns its row ID, or null for a profile that no longer exists. */
  private startCall(row: Omit<typeof aiCallLog.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>): string | null {
    if (row.profileId && !this.profileExists(row.profileId)) return null;
    const meta = stamp(this.now());
    this.deps.db.insert(aiCallLog).values({ ...meta, ...row }).run();
    return meta.id;
  }

  /**
   * Records how a call ended. If its row is gone, because the profile was deleted while the call
   * was in flight, nothing is written (spec/12 §12.3).
   */
  private finishCall(callId: string | null, adapterId: string, patch: Partial<typeof aiCallLog.$inferInsert>): void {
    if (patch.status) this.deps.onCallEnded?.(adapterId, patch.status, this.now());
    if (!callId) return;
    this.deps.db
      .update(aiCallLog)
      .set({ ...patch, updatedAt: this.now() })
      .where(eq(aiCallLog.id, callId))
      .run();
  }
}
