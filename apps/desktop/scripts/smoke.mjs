// A check of the packaged app that shows nothing on screen (Phase 6, Part 6a).
//
//   pnpm --filter @pace/desktop smoke [--exe <path to PACE.exe>] [--port 5817]
//
// It runs the app that "pnpm package" left in dist/release/win-unpacked, which holds the same files the
// installer puts on disk, with a throwaway data folder, its own ports, no window (PACE_DESKTOP_HIDDEN)
// and Demo mode forced, so it never touches the learner's data and never calls the AI engine.
// It does not run the installer or the uninstaller, and it shows no reminder: the app writes what it
// would have shown to a report file, and this script reads that.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const exe = arg('--exe', fileURLToPath(new URL('../dist/release/win-unpacked/PACE.exe', import.meta.url)));
const PORT = Number(arg('--port', '5817'));
const SANDBOX_PORT = PORT + 1;
const ORIGIN = `http://127.0.0.1:${PORT}`;

if (!existsSync(exe)) {
  console.error(`There is no packaged app at ${exe}. Run "pnpm package" first.`);
  process.exit(1);
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, ms, test) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await sleep(200);
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const readReport = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** A request with full control of the headers (fetch will not send a made-up Host). */
function raw(path, { method = 'GET', headers = {}, body, host = '127.0.0.1', port = PORT } = {}) {
  return new Promise((resolve) => {
    const req = httpRequest({ host, port, path, method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, timeout: 4000 }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (error) => resolve({ status: 0, headers: {}, text: '', json: null, error: error.code ?? error.message }));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function start(home, report, extraEnv = {}, extraArgs = []) {
  const env = { ...process.env, PACE_HOME: home, PACE_PORT: String(PORT), PACE_SANDBOX_PORT: String(SANDBOX_PORT), PACE_DESKTOP_HIDDEN: '1', PACE_DESKTOP_REPORT: report, ...extraEnv };
  // What a developer's shell may hold must not leak into the check.
  for (const name of ['PACE_DEV', 'PACE_TEST_CLOCK', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[name];
  const child = spawn(exe, extraArgs, { env, stdio: 'ignore', windowsHide: true });
  const done = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  return { child, done };
}

const home = mkdtempSync(join(tmpdir(), 'pace-desktop-smoke-'));
const report = join(home, 'shell-report.json');
let failed = false;

try {
  // ---- 0. The compiled modules load on the Node runtime that ships in the package ----
  console.log(`\nThe packaged app: ${exe}\nA throwaway data folder: ${home}\n\n0. The package's own Node runtime and compiled modules`);
  const pace = join(dirname(exe), 'resources', 'pace');
  // Run from the server's folder with the package's own Node, so modules are found exactly as the server finds them.
  const probe = spawnSync(join(pace, 'node', 'node.exe'), [join(here, 'smoke-natives.mjs')], { cwd: join(pace, 'server'), encoding: 'utf8', env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', PACE_SERVER_DIR: join(pace, 'server') }, windowsHide: true, timeout: 60_000 });
  let natives = null;
  try {
    natives = JSON.parse(probe.stdout);
  } catch {
    /* reported below */
  }
  check('the bundled Node runs', natives?.node?.startsWith('v24.'), natives?.node ?? (probe.stderr || String(probe.error ?? '')).slice(0, 300));
  check('the database module loads and works', natives?.sqlite === 'ok', String(natives?.sqlite));
  check('the picture module loads and re-encodes a picture', natives?.sharp === 'ok', String(natives?.sharp));
  check('the review-timing module loads', natives?.fsrs === 'ok', String(natives?.fsrs));
  check('the stroke data is there with its license files', natives?.strokes === 'ok', String(natives?.strokes));
  check('the PDF reader loads and reads the text of a page', natives?.pdf === 'ok', String(natives?.pdf));

  // ---- 1. It starts, in Demo mode, and the window loads the app ----
  console.log('\n1. Start');
  // A path that does not exist: if anything asked for the real engine, it would be "not found", never run.
  const first = start(home, report, { PACE_FORCE_ADAPTER: 'mock', PACE_CLAUDE_PATH: join(home, 'no-claude-here.exe') });
  const loaded = await until('the window to load', 90_000, () => {
    const r = readReport(report);
    return r && (r.events.includes('loaded') || r.events.includes('failed') || r.events.includes('load-check-failed')) ? r : null;
  });
  check('the app started its own server', loaded?.server === 'started', loaded ? `server: ${loaded.server}${loaded.error ? `, ${loaded.error}` : ''}` : 'no report was written');
  check('the window loaded the app’s own address and nothing else', loaded?.url?.startsWith(`${ORIGIN}/`), loaded?.url ?? '');
  check('the interface drew', loaded?.page?.drawn === true, loaded?.page?.title ?? '');
  check('the page has no Node or shell API', loaded?.page && ['require', 'process', 'module', 'electron'].every((k) => loaded.page[k] === 'undefined'), JSON.stringify(loaded?.page ? { require: loaded.page.require, process: loaded.page.process, module: loaded.page.module, electron: loaded.page.electron } : null));
  check('no window was shown', loaded?.visible === false);
  const serverPid = loaded?.serverPid;

  // ---- 2. The safety boundaries, from outside ----
  console.log('\n2. Boundaries');
  const health = await raw('/health');
  check('the server answers on 127.0.0.1', health.status === 200 && health.json?.app === 'PACE', `version ${health.json?.version}`);
  const lan = Object.values(networkInterfaces()).flat().find((n) => n && n.family === 'IPv4' && !n.internal)?.address;
  if (lan) {
    const outside = await raw('/health', { host: lan, headers: { host: `127.0.0.1:${PORT}` } });
    // The address itself is not printed: it says something about this computer's network.
    check('it does not answer on the network address', outside.status === 0, String(outside.error ?? outside.status));
  } else console.log('  --   no network address on this computer to try');
  check('a wrong Host is refused', (await raw('/health', { headers: { host: `evil.example:${PORT}` } })).status === 403);
  check('another site’s Origin is refused', (await raw('/api/session', { headers: { origin: 'https://evil.example' } })).status === 403);
  check('the API needs the session token', (await raw('/api/profiles')).status === 401);
  // The token goes only to a window PACE opened, or to whoever shows this run's launch secret (M1).
  check('the session token needs this run’s launch secret', (await raw('/api/session')).status === 401);
  const launchKey = () => readFileSync(join(home, 'launch-key'), 'utf8').trim();
  check('the server wrote a launch secret for the window', /^[a-f0-9]{64}$/.test(launchKey()));
  const session = await raw('/api/session', { headers: { 'x-pace-launch': launchKey() } });
  const token = session.json?.token;
  check('the session names the sandbox on its own origin', session.json?.sandboxOrigin === `http://127.0.0.1:${SANDBOX_PORT}`, String(session.json?.sandboxOrigin));
  const page = await raw('/');
  const csp = String(page.headers['content-security-policy'] ?? '');
  check('pages carry the content security policy', csp.includes("script-src 'self'") && csp.includes("connect-src 'self'") && csp.includes(`frame-src http://127.0.0.1:${SANDBOX_PORT}`) && csp.includes("object-src 'none'"), csp.slice(0, 80));
  check('the sandbox is served', (await raw('/runner.html', { port: SANDBOX_PORT })).status === 200);
  check('the shell’s reminder route is closed without its key', (await raw('/api/desktop/poll', { method: 'POST', headers: { 'x-pace-token': token }, body: { windowFront: false } })).status === 404);

  // ---- 3. It works in Demo mode ----
  console.log('\n3. Demo mode');
  const auth = { 'x-pace-token': token };
  const engine = await raw('/api/engine', { headers: auth });
  check('the engine is the bundled demo', engine.json?.status?.ready === true && /demo|mock|sample/i.test(JSON.stringify(engine.json?.status ?? {})), engine.json?.status?.detail ?? '');
  const profile = await raw('/api/profiles', { method: 'POST', headers: auth, body: { displayName: 'Smoke', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 20 } });
  check('a profile can be made (the database and its migrations work)', profile.status === 201 && !!profile.json?.id, String(profile.status));
  const as = { ...auth, 'x-pace-profile': profile.json?.id ?? '' };
  const selftest = await raw('/api/engine/selftest', { method: 'POST', headers: as, body: {} });
  check('a task runs end to end with the demo engine (the prompts are in the package)', selftest.json?.status === 'succeeded', `${selftest.json?.status ?? selftest.status}`);
  const exported = await raw(`/api/profiles/${profile.json?.id}/export`, { headers: as });
  check('a profile can be exported (the part of the database library that is looked up by name is in the package)', exported.status === 200 && exported.text.includes('Smoke'), String(exported.status));
  const today = await raw('/api/today', { headers: as });
  check('Today answers', today.status === 200);
  const marks = await raw('/api/owner-marks', { headers: auth });
  check('the grader page says in one line that this copy has no evals folder', marks.json?.available === false && marks.json?.reason === 'no_gold', marks.json?.message ?? '');
  const prompts = await raw('/api/prompts', { headers: auth });
  check('the prompts are listed', prompts.status === 200 && Array.isArray(prompts.json) && prompts.json.length > 0, `${Array.isArray(prompts.json) ? prompts.json.length : 0} prompts`);

  // ---- 4. Reminders ----
  console.log('\n4. Reminders');
  const settings = await raw('/api/desktop/settings', { headers: as });
  check('the setting knows it is in the installed app, and is off', settings.json?.installed === true && settings.json?.reminder?.enabled === false && settings.json?.keepRunning === false, JSON.stringify(settings.json));
  const saved = await raw('/api/desktop/settings', { method: 'PUT', headers: as, body: { reminder: { enabled: true, time: '00:00' }, keepRunning: false } });
  check('the setting is saved', saved.json?.reminder?.enabled === true && saved.json?.reminder?.time === '00:00');
  await raw('/api/desktop/reminder/sample', { method: 'POST', headers: as, body: {} });
  const sample = await until('the sample reminder', 45_000, () => {
    const r = readReport(report);
    return r?.events.includes('notice:sample') ? r : null;
  });
  check('the shell picks up a sample reminder (written to the report, not shown)', !!sample, sample?.lastNotice?.body ?? 'nothing arrived in 45 seconds');
  const realOne = readReport(report)?.events.includes('notice:reminder');
  check('no real reminder is shown to a profile with nothing due', !realOne);

  // ---- 5. A second start ----
  console.log('\n5. A second start');
  const second = start(home, join(home, 'second-report.json'), { PACE_FORCE_ADAPTER: 'mock' });
  const secondCode = await Promise.race([second.done, sleep(20_000).then(() => 'still running')]);
  check('the second copy exits at once', secondCode === 0, `exit ${secondCode}`);
  check('the first copy noticed and showed nothing', readReport(report)?.events.includes('second-start:none'));
  check('the second copy started no server', !existsSync(join(home, 'second-report.json')) && alive(serverPid) && (await raw('/api/ping', { headers: auth })).status === 200, `server process ${serverPid}`);

  // ---- 6. A clean stop ----
  console.log('\n6. Stop');
  start(home, join(home, 'quit-report.json'), {}, ['--quit']);
  const code = await Promise.race([first.done, sleep(30_000).then(() => 'still running')]);
  check('the app closes when asked', code === 0, `exit ${code}`);
  check('the server was stopped cleanly, not by force', readReport(report)?.stop === 'clean', `stop: ${readReport(report)?.stop}`);
  check('no server process is left', await until('the server to go', 5000, () => !alive(serverPid)), `process ${serverPid}`);
  check('nothing answers on the port any more', (await raw('/health')).status === 0);
  const leftovers = readdirSync(home).filter((name) => /-wal$|-shm$/.test(name));
  check('the database was closed (no journal files left beside it)', existsSync(join(home, 'pace.db')) && leftovers.length === 0, leftovers.join(', '));

  // ---- 7. Claude Code missing, said in plain words (no engine is run: the path does not exist) ----
  console.log('\n7. With no Claude Code');
  const report2 = join(home, 'shell-report-2.json');
  const again = start(home, report2, { PACE_CLAUDE_PATH: join(home, 'no-claude-here.exe'), PACE_FORCE_ADAPTER: '' });
  const up = await until('the second run', 90_000, () => {
    const r = readReport(report2);
    return r && (r.events.includes('loaded') || r.events.includes('failed')) ? r : null;
  });
  check('it starts again on the same data', up?.server === 'started');
  const token2 = (await raw('/api/session', { headers: { 'x-pace-launch': launchKey() } })).json?.token;
  const unset = await raw('/api/engine?refresh=1', { headers: { 'x-pace-token': token2 } });
  check('a new installation has no AI engine until the owner chooses one', unset.json?.config?.adapter === 'none' && unset.json?.status?.state === 'not_chosen', unset.json?.status?.detail ?? '');
  await raw('/api/engine/config', { method: 'PUT', headers: { 'x-pace-token': token2, 'content-type': 'application/json' }, body: { ...unset.json?.config, adapter: 'claude_code' } });
  const engine2 = await raw('/api/engine?refresh=1', { headers: { 'x-pace-token': token2 } });
  check('the app says plainly that Claude Code was not found', engine2.json?.status?.state === 'not_installed' && /not found/i.test(engine2.json?.status?.detail ?? ''), engine2.json?.status?.detail ?? '');
  const kept = await raw('/api/profiles', { headers: { 'x-pace-token': token2 } });
  check('the profile from the first run is still there', Array.isArray(kept.json) && kept.json.some((p) => p.displayName === 'Smoke'));

  // ---- 8. The shell ended from outside: the server must not be left behind ----
  console.log('\n8. The shell is ended by force');
  const serverPid2 = up?.serverPid;
  again.child.kill();
  await again.done;
  check('the server stops by itself when its shell is gone', await until('the server to go', 15_000, () => !alive(serverPid2)), `process ${serverPid2}`);
  check('nothing answers on the port', await until('the port to close', 5000, async () => (await raw('/health')).status === 0));

  // ---- 9. Another program has the port: the app says so and leaves nothing behind ----
  console.log('\n9. The port is taken by another program');
  // The journal files of the run that was just ended by force are folded in by the next opening of the database.
  const squatter = createServer((_req, res) => res.end('not PACE')).listen(PORT, '127.0.0.1');
  await new Promise((resolve) => squatter.once('listening', resolve));
  const report3 = join(home, 'shell-report-3.json');
  const blocked = start(home, report3, { PACE_FORCE_ADAPTER: 'mock' });
  const blockedCode = await Promise.race([blocked.done, sleep(60_000).then(() => 'still running')]);
  const told = readReport(report3);
  check('the app stops and says which port it needs', blockedCode === 1 && told?.events.includes('failed') && String(told?.error).includes(`port ${PORT}`), `exit ${blockedCode}: ${told?.error ?? ''}`);
  check('no server was left behind', !told?.serverPid || !alive(told.serverPid));
  const journals = readdirSync(home).filter((name) => /-wal$|-shm$/.test(name));
  check('the server that could not start closed the database on its way out', journals.length === 0, journals.join(', '));
  await new Promise((resolve) => squatter.close(resolve));
} catch (error) {
  failed = true;
  console.error(`\nThe check itself broke: ${error?.stack ?? error}`);
} finally {
  // Whatever happened, leave nothing running and nothing on disk.
  for (const file of ['shell-report.json', 'shell-report-2.json', 'shell-report-3.json']) {
    const r = readReport(join(home, file));
    for (const pid of [r?.pid, r?.serverPid]) {
      if (pid && alive(pid)) {
        try {
          process.kill(pid);
        } catch {
          /* gone */
        }
      }
    }
  }
  await sleep(1500);
  let removed = false;
  for (let i = 0; i < 10 && !removed; i++) {
    try {
      rmSync(home, { recursive: true, force: true });
      removed = !existsSync(home);
    } catch {
      await sleep(500);
    }
  }
  check('the data folder could be deleted afterwards (nothing still holds the database)', removed, home);
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length} of ${results.length} checks passed.`);
if (bad.length > 0 || failed) {
  for (const r of bad) console.log(`  failed: ${r.name}${r.detail ? ` (${r.detail})` : ''}`);
  process.exit(1);
}
