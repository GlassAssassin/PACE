// What Today says when the AI engine cannot do its work: not installed, not signed in, not answering, or held
// up by the plan's own limit. Decided here, by code, from what the server already knows; the page only words it.
// Nothing here spends plan usage: the status comes from `claude --version` and `claude auth status`, and from
// whether the last piece of work could be started at all.
import type { EngineStatusDto } from './api';

export type EngineProblem =
  /** The owner has not chosen an engine yet. */
  | { kind: 'not_chosen' }
  /** Claude Code is not on this computer. */
  | { kind: 'not_installed' }
  /** Claude Code says it is not signed in. */
  | { kind: 'not_signed_in' }
  /** Claude Code says it is signed in, and still would not take the last piece of work: the sign-in has most likely run out. */
  | { kind: 'refused'; at: number }
  /** Claude Code did not start or did not answer the status check. */
  | { kind: 'no_reply'; detail: string }
  /** The plan's own usage limit: work carries on by itself at `until`. */
  | { kind: 'limit'; until: number };

/**
 * The one thing to tell the learner, or null when the engine is fine. Demo mode makes no call, so it has nothing
 * to warn about. A sign-in problem comes before a limit: until the learner signs in, the limit's end changes nothing.
 */
/**
 * When Claude Code last refused a call outright, after one more call has ended; `null` when the latest call it was
 * handed was taken. The server keeps this in memory, from the calls it makes itself, and never reads it from the
 * call log: the log also holds the history a restored profile brought with it, which says nothing about this
 * computer's Claude Code today. A Demo call and a cancelled call say nothing either way.
 */
export function refusedAfter(before: number | null, adapterId: string, status: string, at: number): number | null {
  if (adapterId !== 'claude_code' || status === 'cancelled' || status === 'sending') return before;
  return status === 'not_started' ? at : null;
}

export function engineProblem(engine: Pick<EngineStatusDto, 'config' | 'status' | 'pausedUntil' | 'lastCallRefused'>, now: number): EngineProblem | null {
  if (engine.config.adapter === 'mock') return null;
  if (engine.status.state === 'not_chosen') return { kind: 'not_chosen' };
  if (engine.status.state === 'not_installed') return { kind: 'not_installed' };
  if (engine.status.state === 'not_signed_in') return { kind: 'not_signed_in' };
  if (engine.status.state === 'error') return { kind: 'no_reply', detail: engine.status.detail };
  if (engine.lastCallRefused !== null) return { kind: 'refused', at: engine.lastCallRefused };
  if (engine.pausedUntil !== null && engine.pausedUntil > now) return { kind: 'limit', until: engine.pausedUntil };
  return null;
}
