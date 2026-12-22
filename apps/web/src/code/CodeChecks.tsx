// This window's part in the verification queue (spec/10 §10.5; DECISIONS D12).
//
// A lesson that holds code is not published until its own solution has been run against its own
// tests. The server never runs code, so an open app window does: it asks the server for a waiting
// check, makes each run in its sandbox frame, and sends back what the sandbox found. The server
// decides from that.
//
// The code handed over is never shown and never run on this page: it goes straight to the sandbox.
// Nothing is polled. The window looks for work when it opens, when it comes back into view, and
// whenever a lesson job reports that it is waiting.
import { useEffect } from 'react';
import type { RunResult } from '@pace/core/code';
import { api, watchJobs } from '../api';
import { runInSandbox } from './sandbox';

const windowId = crypto.randomUUID().replace(/-/g, '');
/** A lease is 60 seconds; it is renewed well inside that. */
const RENEW_MS = 20_000;
/** After this window's sandbox would not start, it leaves the queue alone for a while. */
const BACK_OFF_MS = 5 * 60_000;

let working = false;
let again = false;
let blockedUntil = 0;

/** The server needs the verdicts, not what was printed. */
const slim = (run: RunResult): RunResult => ({ ...run, stdout: run.stdout.slice(0, 2000), stderr: run.stderr.slice(0, 2000) });

async function drain(): Promise<void> {
  if (working) {
    again = true;
    return;
  }
  if (Date.now() < blockedUntil) return;
  working = true;
  try {
    for (;;) {
      again = false;
      const { check } = await api.claimCodeCheck(windowId);
      if (!check) {
        if (again) continue;
        break;
      }
      const renew = setInterval(() => void api.renewCodeCheck(check.id, windowId).catch(() => undefined), RENEW_MS);
      try {
        const items: { exerciseId: string; runs: { role: 'reference' | 'starter' | 'mutant'; id: string; result: RunResult }[] }[] = [];
        let unavailable = false;
        for (const item of check.items) {
          const runs: (typeof items)[number]['runs'] = [];
          for (const r of item.runs) {
            const result = await runInSandbox(item.plan, r.code);
            if (result.status === 'unavailable') {
              unavailable = true;
              break;
            }
            runs.push({ role: r.role, id: r.id, result: slim(result) });
          }
          if (unavailable) break;
          items.push({ exerciseId: item.exerciseId, runs });
        }
        if (unavailable) {
          // Nothing was learned about the lesson. Give the check back for another window, and stop asking for a while.
          await api.releaseCodeCheck(check.id, windowId);
          blockedUntil = Date.now() + BACK_OFF_MS;
          break;
        }
        await api.reportCodeCheck(check.id, windowId, { items });
      } finally {
        clearInterval(renew);
      }
    }
  } catch {
    // The server was unreachable or refused. The lease runs out by itself and the check returns to the queue.
  } finally {
    working = false;
  }
}

/** Looks for waiting checks now. For a course taken from a file: its lessons with code wait for no job, so no job event announces them. */
export const runCodeChecksNow = (): Promise<void> => drain();

/** Mounted once while a profile is open. It shows nothing. */
export function CodeChecks() {
  useEffect(() => {
    void drain();
    const stop = watchJobs((job) => {
      if (job.kind.startsWith('lesson.') && job.status === 'paused') void drain();
    });
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void drain();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return null;
}
