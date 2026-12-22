// One line on Today when the AI engine cannot do its work, with what to do about it. With Claude Code, the app runs
// the learner's own copy in the background, and that program has its own sign-in, which can run out. Without this, the only
// sign was a lesson that "couldn't be written". What is said is decided by `engineProblem` (@pace/core); nothing
// here spends plan usage, and nothing is shown in Demo mode or while the engine is fine.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { EngineStatusDto } from '@pace/core';
// Running code for the browser comes through its own entry: the package's main one also holds server-only code.
import { engineProblem, type EngineProblem } from '@pace/core/engine-notice';
import { Link } from 'react-router';
import { api } from '../api';
import { Button, Notice } from '../ui';
import { ENGINE_NAME } from './EngineChoice';

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** What still works, said the same way under every sign-in problem. */
const MEANWHILE = 'Until then, new lessons and the checking of answers you write in your own words wait. What you have already been given still opens, and nothing is lost.';

/** The words for an engine that uses an API key: what its status check said, and where to fix it. */
function apiWords(problem: EngineProblem, engine: EngineStatusDto): { title: string; body: string; canRecheck: boolean } {
  if (problem.kind === 'not_chosen') {
    return { title: 'Choose an AI engine', body: `PACE has no AI of its own, and none is chosen yet. Choose one, or turn on Demo mode to look around, under AI engine settings. ${MEANWHILE}`, canRecheck: false };
  }
  const name = ENGINE_NAME[engine.config.adapter];
  if (problem.kind === 'limit') {
    return { title: `${name}: rate limit reached`, body: `New lessons and the checking of answers you write in your own words carry on by themselves at ${clock(problem.until)}. Nothing is lost.`, canRecheck: false };
  }
  const detail = problem.kind === 'no_reply' ? problem.detail : engine.status.detail;
  return { title: `${name} isn’t ready`, body: `${detail} Fix it under AI engine settings. ${MEANWHILE}`, canRecheck: true };
}

function words(problem: EngineProblem, engine: EngineStatusDto): { title: string; body: string; canRecheck: boolean } {
  if (engine.config.adapter !== 'claude_code' || problem.kind === 'not_chosen') return apiWords(problem, engine);
  switch (problem.kind) {
    case 'not_installed':
      return { title: 'Claude Code isn’t installed', body: `This app does its AI work through Claude Code on this computer, and it was not found. Install it from the official page, claude.com/claude-code, then press “Check again”. ${MEANWHILE}`, canRecheck: true };
    case 'not_signed_in':
      return { title: 'Claude Code isn’t signed in', body: `Open a terminal, run “claude”, and sign in. Then press “Check again”. ${MEANWHILE} This app never asks for or stores your sign-in.`, canRecheck: true };
    case 'refused':
      return {
        title: 'Claude Code would not take the last piece of work',
        body: `Its sign-in has most likely run out. Open a terminal, run “claude”, and sign in again. Anything that could not be written says so where it stands, with a button to try again. ${MEANWHILE} This app never asks for or stores your sign-in.`,
        canRecheck: false,
      };
    case 'no_reply':
      return { title: 'Claude Code didn’t respond', body: `${problem.detail} ${MEANWHILE}`, canRecheck: true };
    case 'limit':
      return { title: 'Your Claude plan’s limit has been reached', body: `New lessons and the checking of answers you write in your own words carry on by themselves at ${clock(problem.until)}. Nothing is lost, and there is nothing you need to do.`, canRecheck: false };
  }
}

/** The notice itself, from what the server sent. Drawn by the test without fetching anything. */
export function EngineNoticeView({ engine, now, onRecheck, checking }: { engine: EngineStatusDto; now: number; onRecheck: () => void; checking: boolean }) {
  const problem = engineProblem(engine, now);
  if (!problem) return null;
  const w = words(problem, engine);
  return (
    <div data-testid="engine-notice" data-kind={problem.kind}>
      <Notice tone="warn" title={w.title}>
        <p>{w.body}</p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {w.canRecheck && (
            <Button size="sm" onClick={onRecheck} disabled={checking} data-testid="engine-recheck">
              {checking ? 'Checking…' : 'Check again'}
            </Button>
          )}
          <Link to="/settings/engine" className="text-sm font-semibold underline underline-offset-2">
            AI engine settings
          </Link>
        </div>
      </Notice>
    </div>
  );
}

export function EngineNotice() {
  const qc = useQueryClient();
  // The server keeps its own answer for a minute; this page asks again every five while it is open.
  const engine = useQuery({ queryKey: ['engine'], queryFn: () => api.engine(), staleTime: 60_000, refetchInterval: 5 * 60_000 });
  const recheck = useMutation({ mutationFn: () => api.engine(true), onSuccess: (data) => qc.setQueryData(['engine'], data) });
  // The line about the plan's limit names a time. At that time the page asks again and draws itself again, so the
  // line does not outstay the limit until the next five-minute look.
  const [, redraw] = useState(0);
  const until = engine.data?.pausedUntil ?? null;
  useEffect(() => {
    if (until === null) return undefined;
    const wait = until - Date.now();
    if (wait <= 0) return undefined;
    const timer = setTimeout(() => {
      redraw((n) => n + 1);
      void qc.invalidateQueries({ queryKey: ['engine'] });
    }, Math.min(wait + 1000, 2_000_000_000));
    return () => clearTimeout(timer);
  }, [until, qc]);
  if (!engine.data) return null;
  return <EngineNoticeView engine={engine.data} now={Date.now()} onRecheck={() => recheck.mutate()} checking={recheck.isPending} />;
}
