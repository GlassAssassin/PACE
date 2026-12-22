import { existsSync } from 'node:fs';
import { serve, type ServerType } from '@hono/node-server';
import { APP_NAME, resolvePaths } from '@pace/core';
import { createApp } from './app';
import { readVersion, resolveLayout } from './layout';
import { RemoteAccess } from './remote';
import { createSandboxApp, sandboxOrigin } from './sandbox';
import { createServices } from './services';
import { createLaunchKey } from './launchKey';

const PORT = Number(process.env.PACE_PORT ?? 5317);
const HOST = '127.0.0.1';
/** With no open window and no running job for this long, the server stops itself (spec/06 §6.1). */
const IDLE_SHUTDOWN_MS = Number(process.env.PACE_IDLE_MS ?? 2 * 60 * 60_000);

/** From the source folder, or from inside the installed app: `layout.ts` says where everything is. */
const layout = resolveLayout(process.env, import.meta.url);
// The database package reads this when it opens the database. Only the installed app needs it.
if (layout.migrationsDir && !process.env.PACE_MIGRATIONS_DIR) process.env.PACE_MIGRATIONS_DIR = layout.migrationsDir;
/**
 * The installed app's shell hands over a key when it starts this server (Phase 6, Part 6a). With it, the
 * shell owns the server's life: there is no idle timer, and the server stops when the shell says so or
 * goes away. The key is taken out of the environment at once, so no child process (Claude Code) inherits it.
 */
const desktopKey = process.env.PACE_DESKTOP_KEY || null;
delete process.env.PACE_DESKTOP_KEY;

/** The code sandbox is a second origin on its own port (spec/10 §10.5). */
const SANDBOX_PORT = Number(process.env.PACE_SANDBOX_PORT ?? 5318);
/**
 * The remote door (Phase 6, Part 6b): a third local port, opened only while the owner has turned on
 * "Use PACE on my other devices". It is what their `tailscale serve` command forwards to. It listens
 * on 127.0.0.1 like everything else: nothing here is ever opened to the home network or the internet.
 */
const REMOTE_PORT = Number(process.env.PACE_REMOTE_PORT ?? PORT + 2);
const sandboxBuilt = existsSync(layout.sandboxDist);
const devOrigins = process.env.PACE_DEV ? ['http://127.0.0.1:5173', 'http://localhost:5173'] : [];
const version = readVersion(layout.versionFile);
/** How often the server looks for exam sittings whose time has run out. The browser tests shorten it. */
const EXAM_SWEEP = Number(process.env.PACE_EXAM_SWEEP_MS);

const services = createServices({
  paths: resolvePaths(),
  promptsDir: layout.promptsDir,
  version,
  examSweepMs: Number.isFinite(EXAM_SWEEP) && EXAM_SWEEP > 0 ? EXAM_SWEEP : undefined,
});

const remote = new RemoteAccess({
  db: services.db,
  doorPort: REMOTE_PORT,
  appPort: PORT,
  sandboxPort: SANDBOX_PORT,
  // Under the browser tests Tailscale is never asked: a test says what a look finds (POST /api/test/serve-status).
  ...(process.env.PACE_TEST_CLOCK === '1' ? { readServe: () => Promise.resolve({ ok: false as const, problem: 'Tailscale was not found on this computer. Install it and sign in, then look again.' }) } : {}),
});

/** This run's launch secret (M1), written for the launcher before the port opens. */
const launchSecret = createLaunchKey(services.paths.home);

let lastActivity = Date.now();
const app = createApp({
  launchSecret,
  services,
  port: PORT,
  remote,
  webDist: existsSync(layout.webDist) ? layout.webDist : undefined,
  devOrigins,
  sandboxOrigin: sandboxBuilt ? sandboxOrigin(SANDBOX_PORT) : null,
  testClock: process.env.PACE_TEST_CLOCK === '1',
  // The installed app has no `evals` folder. It is looked for inside the package and nowhere else.
  ownerMarks: layout.packaged ? { evalsDir: layout.evalsDir } : undefined,
  desktop: { key: desktopKey },
  onActivity: () => {
    lastActivity = Date.now();
  },
});

const server = serve({ fetch: app.fetch, hostname: HOST, port: PORT }, () => {
  console.log(`${APP_NAME} is running at http://${HOST}:${PORT} (data: ${services.paths.home}, ${layout.packaged ? 'installed app' : 'repo'}: ${layout.root})`);
  // Development only: the Vite window has no launcher to open it, so its way in is printed here.
  if (devOrigins.length) console.log(`Development window: ${devOrigins[0]}/launch?k=${launchSecret}`);
  services.jobs.resumePending();
  // Jobs paused by yesterday's budget, or by a plan limit that has since reset, get another chance.
  services.jobs.resumePaused();
  // After the queue is back in order: a sitting whose time ran out while the app was closed is
  // handed in now, and from here on the timer looks again every few seconds.
  services.examSweep.start();
  // A backup that is due is written now, in the background, and looked for again every few minutes while the app is open.
  services.backups.start();
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. ${APP_NAME} may already be running.`);
    // The database was opened before the port was asked for. Close it properly on the way out.
    try {
      sandbox?.close();
      services.close();
    } catch {
      /* leaving anyway */
    }
    process.exit(2);
  }
  throw err;
});

// The sandbox serves files only. If it can't start, the app still runs; code exercises then say they can't be checked.
const sandbox = sandboxBuilt
  ? serve({
      fetch: createSandboxApp({ root: layout.sandboxDist, port: SANDBOX_PORT, appOrigins: [`http://${HOST}:${PORT}`, `http://localhost:${PORT}`, ...devOrigins] }).fetch,
      hostname: HOST,
      port: SANDBOX_PORT,
    })
  : null;
sandbox?.on('error', (err: NodeJS.ErrnoException) => {
  console.error(`The code sandbox could not start on port ${SANDBOX_PORT} (${err.code ?? err.message}). Code exercises will not run.`);
});
if (!sandboxBuilt) console.error(layout.packaged ? 'The code sandbox is missing from this copy of the app. Code exercises will not run.' : 'The code sandbox has not been built yet. Run "pnpm build". Code exercises will not run.');

// The remote door follows the setting: open while it is on, closed (with every connection cut) the moment it is off.
// A request that arrives here is marked as remote by the listener itself; no header can say otherwise.
let remoteDoor: ServerType | null = null;
function syncRemoteDoor(): void {
  const wanted = remote.config().enabled;
  if (wanted && !remoteDoor) {
    const door = serve({ fetch: (request, env) => app.fetch(request, { ...env, door: 'remote' }), hostname: HOST, port: REMOTE_PORT }, () => remote.reportDoor('open'));
    remoteDoor = door;
    door.on('error', (err: NodeJS.ErrnoException) => {
      const why = err.code === 'EADDRINUSE' ? `Port ${REMOTE_PORT} is already in use by another program.` : `Port ${REMOTE_PORT} could not be opened (${err.code ?? err.message}).`;
      console.error(`The door for other devices could not open. ${why}`);
      remote.reportDoor('failed', why);
      if (remoteDoor === door) remoteDoor = null;
    });
  } else if (!wanted && remoteDoor) {
    const door = remoteDoor;
    remoteDoor = null;
    door.close();
    (door as { closeAllConnections?: () => void }).closeAllConnections?.();
    remote.reportDoor('closed');
  }
}
remote.onChange(syncRemoteDoor);
syncRemoteDoor();

// Started by hand or by the launcher, the server stops itself when nobody has used it for a while.
// Started by the installed app, it lives exactly as long as the app does.
const idleTimer = desktopKey
  ? null
  : setInterval(() => {
      if (services.jobs.activeCount() === 0 && Date.now() - lastActivity > IDLE_SHUTDOWN_MS) shutdown();
    }, 60_000);
idleTimer?.unref();

let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  if (idleTimer) clearInterval(idleTimer);
  server.close();
  remoteDoor?.close();
  sandbox?.close();
  // Closes the database last, after background work has been stopped: nothing is left holding the file.
  services.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
if (desktopKey && process.send) {
  // Windows has no signal a parent can send that a child may catch, so the shell asks over the channel
  // it opened when it started this process. If the shell is gone (it crashed, or was ended from Task
  // Manager), the channel closes and the server stops too: it is never left running on its own.
  process.on('message', (message) => {
    if (message === 'shutdown') shutdown();
  });
  process.on('disconnect', shutdown);
}
