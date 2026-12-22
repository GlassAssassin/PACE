// Opens the app in its own window (spec/06 §6.1):
//   1. start the local server if it isn't running, and wait until it is healthy;
//   2. open an Edge or Chrome app window on it (no tabs, no address bar, its own taskbar icon);
//   3. exit. The server keeps running and stops itself after 2 idle hours.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PACE_PORT ?? 5317);
const APP_URL = `http://127.0.0.1:${PORT}`;
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const home = process.env.PACE_HOME ?? join(homedir(), '.pace');
const noWindow = process.argv.includes('--no-window');

async function healthy() {
  try {
    const res = await fetch(`${APP_URL}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok && (await res.json()).app === 'PACE';
  } catch {
    return false;
  }
}

/** The app started from the shortcut is never a test or development server, whatever the environment says. */
// Windows names are not case-sensitive, so `pace_dev` would reach the server as PACE_DEV: compare in capitals.
const NEVER_PASSED = new Set(['PACE_TEST_CLOCK', 'PACE_DEV', 'PACE_FORCE_ADAPTER', 'PACE_LAUNCH_KEY', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE']);
function withoutTestSwitches(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !NEVER_PASSED.has(name.toUpperCase())));
}

function startServer() {
  mkdirSync(join(home, 'logs'), { recursive: true });
  const log = openSync(join(home, 'logs', 'server.log'), 'a');
  const child = spawn(process.execPath, ['--import', 'tsx', join(root, 'apps', 'server', 'src', 'main.ts')], {
    cwd: root,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
    env: { ...withoutTestSwitches(process.env), PACE_PORT: String(PORT) },
  });
  child.unref();
}

function browserPath() {
  const pf = process.env['ProgramFiles'] ?? 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA ?? '';
  const candidates = [
    join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

/**
 * The address the window opens: `/launch` with this run's secret, which the server wrote to the data folder
 * when it started (apps/server/src/launchKey.ts). Only a window opened with it is given the session token.
 */
function launchUrl() {
  let secret = '';
  try {
    secret = readFileSync(join(home, 'launch-key'), 'utf8').trim();
  } catch {
    /* no secret written: the server will say the window was not opened by PACE */
  }
  return /^[a-f0-9]{32,128}$/.test(secret) ? `${APP_URL}/launch?k=${secret}` : APP_URL;
}

function openWindow() {
  const url = launchUrl();
  const browser = browserPath();
  if (browser) {
    // A dedicated browser profile keeps the app's site permissions and storage apart from normal browsing.
    const args = [`--app=${url}`, `--user-data-dir=${join(home, 'browser')}`, '--no-first-run', '--no-default-browser-check'];
    spawn(browser, args, { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  // No Edge or Chrome: fall back to the default browser, as a normal tab. The address holds only letters and digits after `?k=`.
  spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

if (!existsSync(join(root, 'apps', 'web', 'dist', 'index.html'))) {
  console.error('The app has not been built yet. Run "pnpm build" in the PACE folder first.');
  process.exit(1);
}

if (!(await healthy())) {
  startServer();
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !(await healthy())) await new Promise((r) => setTimeout(r, 250));
  if (!(await healthy())) {
    console.error(`PACE's server did not start. See ${join(home, 'logs', 'server.log')}.`);
    process.exit(1);
  }
}

if (!noWindow) openWindow();
console.log(`PACE is running at ${APP_URL}`);
