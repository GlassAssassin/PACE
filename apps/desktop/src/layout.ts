// Where the installed app keeps what it needs, and the environment its server is started with.
// No Electron import here: everything is worked out from plain values, so it can be tested without a window.
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export const DEFAULT_PORT = 5317;
export const DEFAULT_SANDBOX_PORT = 5318;
export const HOST = '127.0.0.1';

export interface ShellConfig {
  port: number;
  sandboxPort: number;
  /** The data folder: `%USERPROFILE%\.pace` unless `PACE_HOME` says otherwise. */
  home: string;
  /** The one address the window may show. */
  appOrigin: string;
  /** Checks only: no window is shown, no tray icon, and a reminder is written to the log, not shown. */
  hidden: boolean;
  /** Checks only: a file the shell writes what it did to. */
  reportFile: string | null;
}

function port(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : fallback;
}

export function readShellConfig(env: Record<string, string | undefined>, homeDir: string): ShellConfig {
  const p = port(env.PACE_PORT, DEFAULT_PORT);
  let sandboxPort = port(env.PACE_SANDBOX_PORT, DEFAULT_SANDBOX_PORT);
  // The sandbox must be another origin than the app, or it would not be a sandbox.
  if (sandboxPort === p) sandboxPort = p === 65535 ? p - 1 : p + 1;
  const home = env.PACE_HOME && isAbsolute(env.PACE_HOME) ? env.PACE_HOME : join(homeDir, '.pace');
  const report = env.PACE_DESKTOP_REPORT;
  return {
    port: p,
    sandboxPort,
    home,
    appOrigin: `http://${HOST}:${p}`,
    hidden: env.PACE_DESKTOP_HIDDEN === '1',
    reportFile: report && isAbsolute(report) ? report : null,
  };
}

export interface ShellLayout {
  /** The folder that holds everything the server needs (`layout.ts` in apps/server describes it). */
  resources: string;
  /** The bundled Node runtime the server runs on. */
  node: string;
  /** The server, as one file. */
  serverEntry: string;
  /** The app's icon, for the window and the tray. */
  icon: string;
}

/**
 * Installed, everything is under Electron's resources folder. Run from the source folder (`pnpm
 * --filter @pace/desktop start`), it is the staged copy that `scripts/stage.mjs` makes: the same files
 * in the same places, so both ways of running take one path through this code.
 */
export function resolveShellLayout(opts: { isPackaged: boolean; resourcesPath: string; appPath: string; platform?: string }): ShellLayout {
  const resources = opts.isPackaged ? join(opts.resourcesPath, 'pace') : join(opts.appPath, 'dist', 'stage', 'pace');
  return {
    resources,
    node: join(resources, 'node', (opts.platform ?? process.platform) === 'win32' ? 'node.exe' : 'node'),
    serverEntry: join(resources, 'server', 'main.mjs'),
    icon: join(resources, 'pace.ico'),
  };
}

/** The parts of the package the app cannot start without, in plain words, that are not there. */
export function missingParts(layout: ShellLayout, exists: (path: string) => boolean): string[] {
  const needed: Array<[string, string]> = [
    [layout.node, 'the Node runtime'],
    [layout.serverEntry, 'the server'],
    [join(layout.resources, 'web', 'index.html'), 'the web app'],
    [join(layout.resources, 'migrations', 'meta', '_journal.json'), 'the database migrations'],
    [join(layout.resources, 'runtime-prompts'), 'the prompts'],
  ];
  return needed.filter(([path]) => !exists(path)).map(([, name]) => name);
}

/**
 * Settings that change how the server behaves in ways the installed app must never allow, whatever the
 * computer's environment holds: extra allowed origins, test-only routes, other folders for the files it
 * ships with, and switches that would make the bundled Node load other code.
 */
const NEVER_PASSED = ['PACE_DEV', 'PACE_TEST_CLOCK', 'PACE_LAUNCH_KEY', 'PACE_MIGRATIONS_DIR', 'PACE_EVALS_DIR', 'PACE_OWNER_MARKS_DIR', 'PACE_IDLE_MS', 'PACE_EXAM_SWEEP_MS', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'];

/**
 * The server's environment. The rest of the owner's environment passes through untouched: the server
 * finds Claude Code on the `PATH` exactly as it does when started from the source folder, and
 * `PACE_CLAUDE_PATH` still names a copy by hand.
 */
export function serverEnv(base: Record<string, string | undefined>, layout: ShellLayout, config: ShellConfig, key: string): Record<string, string> {
  const env: Record<string, string> = {};
  const dropped = new Set(NEVER_PASSED);
  for (const [name, value] of Object.entries(base)) {
    // Windows treats names without regard to case.
    if (value !== undefined && !dropped.has(name.toUpperCase())) env[name] = value;
  }
  env.PACE_PORT = String(config.port);
  env.PACE_SANDBOX_PORT = String(config.sandboxPort);
  env.PACE_HOME = config.home;
  env.PACE_RESOURCES = layout.resources;
  env.PACE_DESKTOP_KEY = key;
  return env;
}

/**
 * This run's launch secret, which the server writes to the data folder when it starts (apps/server/src/launchKey.ts).
 * The window opens `/launch?k=<secret>` with it; only a window opened that way is given the session token.
 */
export function readLaunchKey(home: string): string | null {
  try {
    const secret = readFileSync(join(home, 'launch-key'), 'utf8').trim();
    return /^[a-f0-9]{32,128}$/.test(secret) ? secret : null;
  } catch {
    return null;
  }
}

/** Where a new window opens: through `/launch` when the secret is known. */
export function launchAddress(origin: string, secret: string | null): string {
  return secret ? `${origin}/launch?k=${secret}` : `${origin}/`;
}
