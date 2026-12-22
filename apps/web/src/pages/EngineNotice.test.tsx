// The line on Today about the AI engine, drawn from what the server sent. Nothing is fetched.
import { afterAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import type { EngineStatusDto } from '@pace/core';
import { EngineNoticeView } from './EngineNotice';

vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: () => null }); });
afterAll(() => vi.unstubAllGlobals());

const NOW = Date.UTC(2030, 0, 1, 12, 0, 0);
const engine = (over: { adapter?: 'none' | 'claude_code' | 'mock'; state?: EngineStatusDto['status']['state']; pausedUntil?: number | null; lastCallRefused?: number | null } = {}): EngineStatusDto =>
  ({
    config: { adapter: over.adapter ?? 'claude_code' },
    status: { ready: (over.state ?? 'ready') === 'ready', state: over.state ?? 'ready', detail: 'Claude Code did not start.' },
    rateLimit: null,
    usageToday: { calls: 0, inputTokens: 0, outputTokens: 0 },
    pausedUntil: over.pausedUntil ?? null,
    lastCallRefused: over.lastCallRefused ?? null,
  }) as EngineStatusDto;
const drawn = (e: EngineStatusDto): string =>
  renderToStaticMarkup(
    <MemoryRouter>
      <EngineNoticeView engine={e} now={NOW} onRecheck={() => undefined} checking={false} />
    </MemoryRouter>,
  );

describe('the line on Today about the AI engine', () => {
  it('is not there when the engine is ready, or in Demo mode whatever the status says', () => {
    expect(drawn(engine())).toBe('');
    expect(drawn(engine({ adapter: 'mock', state: 'not_signed_in', lastCallRefused: NOW }))).toBe('');
  });

  it('asks for a choice when no engine is chosen yet, and says where', () => {
    const page = drawn(engine({ adapter: 'none', state: 'not_chosen' }));
    expect(page).toContain('Choose an AI engine');
    expect(page).toContain('href="/settings/engine"');
    expect(page).not.toContain('Claude Code');
    expect(page).not.toContain('Check again');
  });

  it('says to sign in, how, what waits meanwhile, and that the app never keeps a sign-in', () => {
    const page = drawn(engine({ state: 'not_signed_in' }));
    expect(page).toContain('Claude Code isn’t signed in');
    expect(page).toContain('run “claude”, and sign in');
    expect(page).toContain('nothing is lost');
    expect(page).toContain('never asks for or stores your sign-in');
    expect(page).toContain('Check again');
    expect(page).toContain('href="/settings/engine"');
  });

  it('believes a refused call over a status that says "ready", and offers no check that would say "ready" again', () => {
    const page = drawn(engine({ lastCallRefused: NOW - 60_000 }));
    expect(page).toContain('would not take the last piece of work');
    expect(page).toContain('sign in again');
    expect(page).not.toContain('Check again');
  });

  it('says when work carries on by itself after the plan limit, with nothing to do', () => {
    const page = drawn(engine({ pausedUntil: NOW + 30 * 60_000 }));
    expect(page).toContain('Your Claude plan’s limit has been reached');
    expect(page).toContain('carry on by themselves at');
    expect(page).toContain('nothing you need to do');
    expect(page).not.toContain('Check again');
  });

  it('never shows a count, a score or blame', () => {
    for (const e of [engine({ state: 'not_installed' }), engine({ state: 'not_signed_in' }), engine({ state: 'error' }), engine({ lastCallRefused: NOW }), engine({ pausedUntil: NOW + 1000 })]) {
      expect(drawn(e)).not.toMatch(/\bfailed\b|\byou (forgot|missed|must)\b|\d+ (calls|lessons|reviews)/i);
    }
  });
});
