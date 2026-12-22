// What Today is told about the AI engine: one problem at most, and none in Demo mode.
import { describe, expect, it } from 'vitest';
import type { EngineStatusDto } from './api';
import { engineProblem, refusedAfter } from './engineNotice';

type Part = Pick<EngineStatusDto, 'config' | 'status' | 'pausedUntil' | 'lastCallRefused'>;
const NOW = 1_800_000_000_000;
const engine = (over: { adapter?: 'none' | 'claude_code' | 'mock'; state?: EngineStatusDto['status']['state']; pausedUntil?: number | null; lastCallRefused?: number | null } = {}): Part => ({
  config: { adapter: over.adapter ?? 'claude_code' } as EngineStatusDto['config'],
  status: { ready: (over.state ?? 'ready') === 'ready', state: over.state ?? 'ready', detail: 'Claude Code did not start: spawn failed' },
  pausedUntil: over.pausedUntil ?? null,
  lastCallRefused: over.lastCallRefused ?? null,
});

describe('what Today says about the AI engine', () => {
  it('says nothing when the engine is ready, and nothing at all in Demo mode', () => {
    expect(engineProblem(engine(), NOW)).toBeNull();
    for (const state of ['not_installed', 'not_signed_in', 'error'] as const) {
      expect(engineProblem(engine({ adapter: 'mock', state, pausedUntil: NOW + 1, lastCallRefused: NOW }), NOW)).toBeNull();
    }
  });

  it('says that no engine is chosen yet, before anything else', () => {
    expect(engineProblem(engine({ adapter: 'none', state: 'not_chosen', pausedUntil: NOW + 1, lastCallRefused: NOW }), NOW)).toEqual({ kind: 'not_chosen' });
  });

  it('names what is wrong with Claude Code', () => {
    expect(engineProblem(engine({ state: 'not_installed' }), NOW)).toEqual({ kind: 'not_installed' });
    expect(engineProblem(engine({ state: 'not_signed_in' }), NOW)).toEqual({ kind: 'not_signed_in' });
    expect(engineProblem(engine({ state: 'error' }), NOW)).toEqual({ kind: 'no_reply', detail: 'Claude Code did not start: spawn failed' });
  });

  it('believes a refused call over a status check that says "signed in"', () => {
    expect(engineProblem(engine({ lastCallRefused: NOW - 5000 }), NOW)).toEqual({ kind: 'refused', at: NOW - 5000 });
  });

  it('tells of the plan limit only while it lasts, and only when nothing worse is the matter', () => {
    expect(engineProblem(engine({ pausedUntil: NOW + 60_000 }), NOW)).toEqual({ kind: 'limit', until: NOW + 60_000 });
    expect(engineProblem(engine({ pausedUntil: NOW - 1 }), NOW)).toBeNull();
    expect(engineProblem(engine({ pausedUntil: NOW }), NOW)).toBeNull();
    // Signing in comes first: until then the end of the limit changes nothing.
    expect(engineProblem(engine({ state: 'not_signed_in', pausedUntil: NOW + 60_000 }), NOW)).toEqual({ kind: 'not_signed_in' });
    expect(engineProblem(engine({ lastCallRefused: NOW - 1, pausedUntil: NOW + 60_000 }), NOW)).toEqual({ kind: 'refused', at: NOW - 1 });
  });
});

describe('when Claude Code last refused a call', () => {
  it('is set by a call that could not be started, and cleared by the next call Claude Code took', () => {
    expect(refusedAfter(null, 'claude_code', 'ok', 1000)).toBeNull();
    expect(refusedAfter(null, 'claude_code', 'not_started', 2000)).toBe(2000);
    // A call that failed for another reason was sent: the engine took it.
    expect(refusedAfter(2000, 'claude_code', 'adapter_error', 3000)).toBeNull();
    expect(refusedAfter(2000, 'claude_code', 'invalid_output', 3000)).toBeNull();
    expect(refusedAfter(2000, 'claude_code', 'rate_limited', 3000)).toBeNull();
    expect(refusedAfter(2000, 'claude_code', 'ok', 3000)).toBeNull();
  });

  it('is left as it was by a Demo call and by a call that was cancelled', () => {
    expect(refusedAfter(2000, 'mock', 'ok', 3000)).toBe(2000);
    expect(refusedAfter(null, 'mock', 'not_started', 3000)).toBeNull();
    expect(refusedAfter(2000, 'claude_code', 'cancelled', 3000)).toBe(2000);
    expect(refusedAfter(null, 'claude_code', 'cancelled', 3000)).toBeNull();
  });
});
