import { z } from 'zod';
import type { AiTask } from './types';

/**
 * A diagnostic task for the setup screen and the Phase 0 checks. It is not part of the product's
 * task list (DECISIONS §2.2); it only proves that the engine round trip works end to end.
 */
export const selftestOutput = z.object({
  echo: z.string(),
  ready: z.boolean(),
  note: z.string().max(200),
});
export type SelftestOutput = z.infer<typeof selftestOutput>;

export const selftestTask: AiTask<{ nonce: string }, SelftestOutput> = {
  id: 'engine.selftest',
  promptFile: 'dev_selftest.md',
  tier: 'fast',
  schemaVersion: 1,
  getRevision: () => 0,
  buildInput: (_db, ctx) => ({ nonce: String(ctx.params?.nonce ?? 'pace') }),
  outputSchema: selftestOutput,
  postValidate: (_db, ctx, out) =>
    out.echo === String(ctx.params?.nonce ?? 'pace') ? [] : [`echo: expected "${String(ctx.params?.nonce ?? 'pace')}"`],
  onResult: () => {},
  timeoutMs: 90_000,
};
