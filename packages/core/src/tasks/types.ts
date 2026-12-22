import type { Db, Tx } from '@pace/db';
import type { z } from 'zod';
import type { RequestImage, Tier } from '../provider';

/** Read access that works both outside and inside a transaction. */
export type DbLike = Db | Tx;

export interface TaskRef {
  kind: string;
  id: string;
}

export interface TaskContext {
  profileId: string | null;
  /** The resource this run acts on. Its revision decides whether a result is stale. */
  ref: TaskRef;
  params?: Record<string, unknown>;
}

/** One typed AI operation (spec/04 §4.3). The tutor is a conversation, not an AiTask. */
export interface AiTask<I extends object, O> {
  id: string;
  promptFile: string;
  tier: Tier;
  schemaVersion: number;
  /** The current revision of `ctx.ref`. Read when input is built and again at commit. */
  getRevision(db: DbLike, ctx: TaskContext): number;
  /** Gathers the task-specific input. The runner adds the envelope. */
  buildInput(db: DbLike, ctx: TaskContext): I;
  outputSchema: z.ZodType<O>;
  /**
   * Pictures the model is to look at, for a task that judges one. The input refers to each by its
   * media id; the runner logs them by reference (id, type, size, hash), never inline (spec/12 §12.3).
   */
  images?(db: DbLike, ctx: TaskContext): RequestImage[];
  /**
   * Checks Zod can't express: references, graph cycles, catalog membership. Returns problems.
   * `input` is what this very call was sent. A check on what the model was given (the passages of the learner's
   * material, say) reads it from there, so something that changed during the call cannot make a good reply look wrong.
   */
  postValidate?(db: DbLike, ctx: TaskContext, out: O, input?: I): string[];
  /** Persists the result. Runs inside the commit transaction and must be synchronous. */
  onResult(tx: Tx, ctx: TaskContext, out: O, meta: { instanceId: string; now: number }): void;
  timeoutMs?: number;
}

export type TaskOutcome<O> =
  | { status: 'succeeded'; instanceId: string; output: O; replayed: boolean }
  | {
      status: 'failed' | 'stale' | 'cancelled' | 'rate_limited' | 'budget' | 'in_progress';
      instanceId: string;
      errors: string[];
      /** Epoch seconds when a rate limit resets, when the provider said. */
      resetsAt?: number;
    };

export interface RunOptions {
  /** Re-running with the same key never applies a result twice. */
  idempotencyKey?: string;
  jobId?: string;
  /** Aborting this cancels the run, for example when its job is cancelled. */
  signal?: AbortSignal;
}
