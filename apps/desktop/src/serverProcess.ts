// Starting the server, knowing when it is ready, and stopping it cleanly.
// The child process, the clock and the network are handed in, so the sequence can be tested without any of them.

/** The parts of a child process this file uses. Node's `ChildProcess` fits. */
export interface ServerChild {
  /** Null once the process has ended. */
  exitCode: number | null;
  signalCode: string | null;
  connected: boolean;
  send(message: string): boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
  once(event: 'exit', listener: (code: number | null) => void): unknown;
}

export interface HealthReply {
  ok: boolean;
  app?: string;
  version?: string;
}

export type HealthCheck = () => Promise<HealthReply | null>;

/** Asks the server's `/health`. Null when nothing answers, or when what answers is not this app. */
export function healthCheck(origin: string, fetcher: typeof fetch = fetch): HealthCheck {
  return async () => {
    try {
      const res = await fetcher(`${origin}/health`, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) return null;
      const body = (await res.json()) as HealthReply;
      return body.app === 'PACE' && body.ok === true ? body : null;
    } catch {
      return null;
    }
  };
}

export type StartOutcome =
  /** This shell started the server and owns it: it stops it when the app closes. */
  | { kind: 'started' }
  /** A PACE server was already running (started from the source folder, say). The window uses it; closing the app leaves it alone. */
  | { kind: 'already_running' }
  /** The server did not come up. `reason` is for the owner. */
  | { kind: 'failed'; reason: string };

export interface StartOptions {
  health: HealthCheck;
  /** Starts the server process. Called at most once. */
  spawn: () => ServerChild;
  /** Why the process could not be started at all, once that is known; null otherwise. */
  spawnFailed?: () => string | null;
  /** How long to wait for the server to answer. */
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  logFile: string;
  port: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Starts the server unless one is already answering, and waits until it is healthy. A server that is
 * already there is never started a second time: two servers on one database is the thing to avoid.
 */
export async function startServer(options: StartOptions): Promise<{ outcome: StartOutcome; child: ServerChild | null }> {
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  if (await options.health()) return { outcome: { kind: 'already_running' }, child: null };
  const child = options.spawn();
  const deadline = now() + (options.timeoutMs ?? 30_000);
  while (now() < deadline) {
    const notStarted = options.spawnFailed?.() ?? null;
    if (notStarted) return { outcome: { kind: 'failed', reason: `PACE's server could not be started (${notStarted}). Install PACE again; if that does not help, something on this computer is stopping it from running.` }, child: null };
    if (child.exitCode !== null || child.signalCode !== null) {
      const reason =
        child.exitCode === 2
          ? `Another program is using port ${options.port}, which PACE needs. Close that program, or restart the computer, and open PACE again.`
          : `PACE's server stopped as soon as it started. The reason is in ${options.logFile}.`;
      return { outcome: { kind: 'failed', reason }, child: null };
    }
    if (await options.health()) return { outcome: { kind: 'started' }, child };
    await sleep(200);
  }
  // It never answered. Do not leave it behind.
  await stopServer(child, { graceMs: 2000, sleep });
  return { outcome: { kind: 'failed', reason: `PACE's server did not start in time. The reason may be in ${options.logFile}.` }, child: null };
}

export type StopResult = 'not_running' | 'clean' | 'forced';

export interface StopOptions {
  /** How long the server gets to finish and close its database before it is ended by force. */
  graceMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Stops the server this shell started:
 *   1. ask it to stop over the channel it was started with (it closes its listeners, stops background
 *      work and closes the database, then exits);
 *   2. wait for the process to end;
 *   3. only if it has not ended after the grace period, end it by force.
 * It resolves only when the process is gone, so nothing is left running and nothing holds the database.
 */
export async function stopServer(child: ServerChild | null, options: StopOptions = {}): Promise<StopResult> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return 'not_running';
  const sleep = options.sleep ?? defaultSleep;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  let asked = false;
  try {
    asked = child.connected && child.send('shutdown');
  } catch {
    asked = false;
  }
  if (asked) {
    const result = await Promise.race([exited.then(() => 'clean' as const), sleep(options.graceMs ?? 8000).then(() => 'slow' as const)]);
    if (result === 'clean') return 'clean';
  }
  // No channel, or no answer in time. A process that has just ended on its own is not signaled again.
  if (child.exitCode !== null || child.signalCode !== null) return 'clean';
  try {
    child.kill();
  } catch {
    /* already gone */
  }
  await exited;
  return 'forced';
}
