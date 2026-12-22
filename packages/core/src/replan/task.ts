// `course.replan` (prompt 10): one standard-tier call that proposes typed changes. Nothing is
// applied here; the proposal waits for the learner.
import { eq, replans } from '@pace/db';
import type { AiTask, DbLike } from '../tasks/types';
import { checkReplan, courseShape, replanInput, type ReplanInput } from './plan';
import { replanOutput, type ReplanOutput } from './schema';

export type ReplanRow = typeof replans.$inferSelect;

export function getReplan(db: DbLike, id: string): ReplanRow {
  const row = db.select().from(replans).where(eq(replans.id, id)).get();
  if (!row) throw new Error('That plan check no longer exists.');
  return row;
}

export const courseReplanTask: AiTask<ReplanInput, ReplanOutput> = {
  id: 'course.replan',
  promptFile: '10_replanner.md',
  tier: 'standard',
  schemaVersion: 1,
  // A result is only wanted while the check is still waiting for one.
  getRevision: (db, ctx) => (db.select({ status: replans.status }).from(replans).where(eq(replans.id, ctx.ref.id)).get()?.status === 'thinking' ? 0 : -1),
  buildInput(db, ctx) {
    const row = getReplan(db, ctx.ref.id);
    return replanInput(db, row.skillId, row.learnerRequest, row.createdAt);
  },
  outputSchema: replanOutput,
  postValidate: (db, ctx, out) => checkReplan(out, courseShape(db, getReplan(db, ctx.ref.id).skillId)),
  onResult(tx, ctx, out, meta) {
    tx.update(replans)
      .set({
        proposal: out,
        decisions: out.actions.map(() => ({ state: 'pending' as const, decidedAt: null, proof: null })),
        status: out.actions.length > 0 ? 'proposed' : 'nothing',
        updatedAt: meta.now,
      })
      .where(eq(replans.id, ctx.ref.id))
      .run();
  },
};
