import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { backgroundAction, closeAction, secondStartAction } from './instance';
import { missingParts, readShellConfig, resolveShellLayout, serverEnv } from './layout';
import { decideNavigation, externalUrl, isAppUrl, permissionAllowed, requestAllowed } from './navigation';
import { ReminderLoop, ReminderPoller, readPollReply, type PollOutcome } from './reminderPoll';
import { healthCheck, startServer, stopServer, type ServerChild } from './serverProcess';
import { restoreBounds } from './windowBounds';

const APP = 'http://127.0.0.1:5317';
const SANDBOX = 'http://127.0.0.1:5318';

describe('the shell’s settings', () => {
  it('uses the app’s usual ports and data folder', () => {
    const c = readShellConfig({}, 'C:\\Users\\someone');
    expect(c).toMatchObject({ port: 5317, sandboxPort: 5318, appOrigin: APP, hidden: false, reportFile: null });
    expect(c.home).toBe(join('C:\\Users\\someone', '.pace'));
  });

  it('takes other ports and another data folder from the environment, and ignores nonsense', () => {
    expect(readShellConfig({ PACE_PORT: '5811', PACE_SANDBOX_PORT: '5812', PACE_HOME: 'D:\\data\\pace' }, 'C:\\u')).toMatchObject({ port: 5811, sandboxPort: 5812, home: 'D:\\data\\pace', appOrigin: 'http://127.0.0.1:5811' });
    expect(readShellConfig({ PACE_PORT: '80', PACE_SANDBOX_PORT: 'abc' }, 'C:\\u')).toMatchObject({ port: 5317, sandboxPort: 5318 });
    expect(readShellConfig({ PACE_PORT: '70000' }, 'C:\\u').port).toBe(5317);
    // A relative data folder would depend on where the app was started from: it is not used.
    expect(readShellConfig({ PACE_HOME: 'data' }, 'C:\\u').home).toBe(join('C:\\u', '.pace'));
    expect(readShellConfig({ PACE_DESKTOP_REPORT: 'report.json' }, 'C:\\u').reportFile).toBeNull();
  });

  it('never puts the sandbox on the app’s own port', () => {
    expect(readShellConfig({ PACE_PORT: '6000', PACE_SANDBOX_PORT: '6000' }, 'C:\\u').sandboxPort).toBe(6001);
    expect(readShellConfig({ PACE_PORT: '65535', PACE_SANDBOX_PORT: '65535' }, 'C:\\u').sandboxPort).toBe(65534);
  });

  it('shows no window only when a check asks for that', () => {
    expect(readShellConfig({ PACE_DESKTOP_HIDDEN: '1' }, 'C:\\u').hidden).toBe(true);
    expect(readShellConfig({ PACE_DESKTOP_HIDDEN: 'true' }, 'C:\\u').hidden).toBe(false);
  });
});

describe('where the package keeps things', () => {
  const installed = resolveShellLayout({ isPackaged: true, resourcesPath: 'C:\\Program\\PACE\\resources', appPath: 'C:\\Program\\PACE\\resources\\app.asar', platform: 'win32' });

  it('finds everything under the resources folder when installed', () => {
    const res = join('C:\\Program\\PACE\\resources', 'pace');
    expect(installed).toEqual({ resources: res, node: join(res, 'node', 'node.exe'), serverEntry: join(res, 'server', 'main.mjs'), icon: join(res, 'pace.ico') });
  });

  it('uses the staged copy, laid out the same way, when run from the source folder', () => {
    const dev = resolveShellLayout({ isPackaged: false, resourcesPath: 'C:\\somewhere\\electron\\resources', appPath: 'C:\\repo\\apps\\desktop', platform: 'win32' });
    expect(dev.resources).toBe(join('C:\\repo\\apps\\desktop', 'dist', 'stage', 'pace'));
    expect(dev.serverEntry).toBe(join(dev.resources, 'server', 'main.mjs'));
    expect(resolveShellLayout({ isPackaged: false, resourcesPath: '', appPath: '/repo/apps/desktop', platform: 'linux' }).node.endsWith('node')).toBe(true);
  });

  it('names what is missing from an incomplete copy', () => {
    expect(missingParts(installed, () => true)).toEqual([]);
    expect(missingParts(installed, (p) => !p.endsWith('node.exe'))).toEqual(['the Node runtime']);
    expect(missingParts(installed, () => false)).toEqual(['the Node runtime', 'the server', 'the web app', 'the database migrations', 'the prompts']);
  });
});

describe('the server’s environment', () => {
  const layout = resolveShellLayout({ isPackaged: true, resourcesPath: 'C:\\P\\resources', appPath: '', platform: 'win32' });
  const config = readShellConfig({ PACE_PORT: '5811' }, 'C:\\Users\\someone');

  it('names the ports, the data folder, the package folder and the shell’s key', () => {
    const env = serverEnv({ PATH: 'C:\\bin' }, layout, config, 'k'.repeat(64));
    expect(env).toMatchObject({ PACE_PORT: '5811', PACE_SANDBOX_PORT: '5318', PACE_HOME: config.home, PACE_RESOURCES: layout.resources, PACE_DESKTOP_KEY: 'k'.repeat(64) });
  });

  it('passes the owner’s own environment through, so Claude Code is found as it is today', () => {
    const env = serverEnv({ PATH: 'C:\\bin;C:\\Users\\someone\\.local\\bin', APPDATA: 'C:\\Users\\someone\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\someone', PACE_CLAUDE_PATH: 'D:\\claude.exe' }, layout, config, 'k');
    expect(env.PATH).toBe('C:\\bin;C:\\Users\\someone\\.local\\bin');
    expect(env.APPDATA).toBe('C:\\Users\\someone\\AppData\\Roaming');
    expect(env.PACE_CLAUDE_PATH).toBe('D:\\claude.exe');
  });

  it('never passes on a switch that would loosen the server or point it at other files', () => {
    const env = serverEnv(
      { PACE_DEV: '1', PACE_TEST_CLOCK: '1', pace_test_clock: '1', PACE_MIGRATIONS_DIR: 'C:\\x', PACE_EVALS_DIR: 'C:\\y', PACE_OWNER_MARKS_DIR: 'C:\\z', PACE_IDLE_MS: '5', PACE_EXAM_SWEEP_MS: '5', NODE_OPTIONS: '--require C:\\evil.js', ELECTRON_RUN_AS_NODE: '1', PACE_PORT: '9999', PACE_RESOURCES: 'C:\\elsewhere', PACE_DESKTOP_KEY: 'stale' },
      layout,
      config,
      'fresh',
    );
    for (const name of ['PACE_DEV', 'PACE_TEST_CLOCK', 'pace_test_clock', 'PACE_MIGRATIONS_DIR', 'PACE_EVALS_DIR', 'PACE_OWNER_MARKS_DIR', 'PACE_IDLE_MS', 'PACE_EXAM_SWEEP_MS', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE']) expect(env[name]).toBeUndefined();
    // What the shell sets wins over what was there.
    expect(env.PACE_PORT).toBe('5811');
    expect(env.PACE_RESOURCES).toBe(layout.resources);
    expect(env.PACE_DESKTOP_KEY).toBe('fresh');
  });
});

describe('a second start', () => {
  const open = { exists: true, visible: true, minimized: false };

  it('shows a window that is hidden or gone, and only flashes one that is already there', () => {
    expect(secondStartAction(['PACE.exe'], { exists: false, visible: false, minimized: false }, false)).toBe('show');
    expect(secondStartAction(['PACE.exe'], { exists: true, visible: false, minimized: false }, false)).toBe('show');
    expect(secondStartAction(['PACE.exe'], open, false)).toBe('flash');
    expect(secondStartAction(['PACE.exe'], { ...open, minimized: true }, false)).toBe('flash');
  });

  it('closes the app when asked to with --quit, whatever the window is doing', () => {
    expect(secondStartAction(['PACE.exe', '--quit'], open, false)).toBe('quit');
    expect(secondStartAction(['PACE.exe', '--quit'], open, true)).toBe('quit');
  });

  it('shows nothing while running hidden for a check', () => {
    expect(secondStartAction(['PACE.exe'], { exists: true, visible: false, minimized: false }, true)).toBe('none');
  });
});

describe('closing the window', () => {
  it('quits the app unless it was asked to keep running', () => {
    expect(closeAction({ keepRunning: false, quitting: false, hidden: false })).toBe('quit');
    expect(closeAction({ keepRunning: true, quitting: false, hidden: false })).toBe('hide');
    expect(closeAction({ keepRunning: true, quitting: true, hidden: false })).toBe('quit');
    expect(closeAction({ keepRunning: true, quitting: false, hidden: true })).toBe('quit');
  });
});

describe('when "keep running" is read', () => {
  const base = { inTray: false, quitting: false, hidden: false };

  it('shows the tray icon exactly while the setting is on', () => {
    expect(backgroundAction({ ...base, keepRunning: true })).toBe('tray');
    expect(backgroundAction({ ...base, keepRunning: true, inTray: true })).toBe('tray');
    expect(backgroundAction({ ...base, keepRunning: false })).toBe('no-tray');
  });

  it('closes an app that would be left with nothing on screen', () => {
    // The window was closed into the tray, and the setting was then turned off from somewhere else.
    expect(backgroundAction({ ...base, keepRunning: false, inTray: true })).toBe('quit');
  });

  it('never closes an app whose window is open, or one that is starting', () => {
    // At start-up the window exists but has not been shown yet. That is not "in the tray".
    expect(backgroundAction({ ...base, keepRunning: false, inTray: false })).toBe('no-tray');
  });

  it('does nothing while the app is closing or running hidden for a check', () => {
    expect(backgroundAction({ keepRunning: false, inTray: true, quitting: true, hidden: false })).toBe('no-tray');
    expect(backgroundAction({ keepRunning: true, inTray: false, quitting: false, hidden: true })).toBe('no-tray');
    expect(backgroundAction({ keepRunning: false, inTray: true, quitting: false, hidden: true })).toBe('no-tray');
  });
});

describe('what the window may show', () => {
  it('knows the app’s own address from look-alikes', () => {
    expect(isAppUrl(`${APP}/`, APP)).toBe(true);
    expect(isAppUrl(`${APP}/settings/reminders?x=1#top`, APP)).toBe(true);
    for (const other of ['http://127.0.0.1:5318/', 'http://localhost:5317/', 'https://127.0.0.1:5317/', 'http://127.0.0.1:5317.evil.example/', 'http://127.0.0.1:5317@evil.example/', 'http://evil.example/?http://127.0.0.1:5317/', 'file:///C:/x.html', 'javascript:alert(1)', 'not a url', '']) {
      expect(isAppUrl(other, APP)).toBe(false);
    }
  });

  it('lets the window move only within the app', () => {
    expect(decideNavigation(`${APP}/lesson/1`, APP, 'navigate')).toEqual({ allow: true });
    expect(decideNavigation('https://example.org/page', APP, 'navigate')).toEqual({ allow: false, open: 'https://example.org/page' });
    expect(decideNavigation('file:///C:/Windows/win.ini', APP, 'navigate')).toEqual({ allow: false, open: null });
    expect(decideNavigation(`${SANDBOX}/`, APP, 'navigate')).toEqual({ allow: false, open: `${SANDBOX}/` });
  });

  it('never opens a second window, and hands ordinary web links to the system’s browser', () => {
    expect(decideNavigation('https://en.wikipedia.org/wiki/Spaced_repetition', APP, 'new-window')).toEqual({ allow: false, open: 'https://en.wikipedia.org/wiki/Spaced_repetition' });
    expect(decideNavigation(`${APP}/progress`, APP, 'new-window')).toEqual({ allow: false, open: null });
  });

  it('hands over nothing that is not an ordinary web link', () => {
    for (const bad of ['javascript:alert(1)', 'file:///C:/x', 'ms-settings:privacy', 'mailto:user@example.com', 'data:text/html,<script>1</script>', 'vbscript:x', 'https://user:pw@example.org/', 'https://', 'smb://server/share', `https://example.org/${'a'.repeat(2100)}`]) {
      expect(externalUrl(bad)).toBeNull();
    }
    expect(externalUrl('http://example.org')).toBe('http://example.org/');
  });

  it('refuses every request that would leave this computer', () => {
    expect(requestAllowed(`${APP}/api/session`, APP, SANDBOX)).toBe(true);
    expect(requestAllowed(`${SANDBOX}/runner.js`, APP, SANDBOX)).toBe(true);
    expect(requestAllowed('data:image/svg+xml,%3Csvg/%3E', APP, SANDBOX)).toBe(true);
    expect(requestAllowed(`blob:${APP}/0b0b`, APP, SANDBOX)).toBe(true);
    for (const out of ['https://example.org/', 'http://example.org/', 'http://127.0.0.1:9999/', 'http://localhost:5317/', 'https://127.0.0.1:5317/', 'ws://127.0.0.1:5317/', 'wss://example.org/', 'file:///C:/x', 'ftp://example.org/x', 'nonsense']) {
      expect(requestAllowed(out, APP, SANDBOX)).toBe(false);
    }
  });
});

describe('what the page may be granted', () => {
  it('grants the app’s own page the microphone, MIDI, copying and full screen', () => {
    expect(permissionAllowed('media', `${APP}/lesson/1`, APP, ['audio'])).toBe(true);
    expect(permissionAllowed('media', `${APP}/`, APP)).toBe(true);
    for (const p of ['midi', 'midiSysex', 'clipboard-sanitized-write', 'fullscreen']) expect(permissionAllowed(p, `${APP}/`, APP)).toBe(true);
  });

  it('refuses the camera and everything the app does not use', () => {
    expect(permissionAllowed('media', `${APP}/`, APP, ['video'])).toBe(false);
    expect(permissionAllowed('media', `${APP}/`, APP, ['audio', 'video'])).toBe(false);
    for (const p of ['geolocation', 'notifications', 'clipboard-read', 'display-capture', 'hid', 'serial', 'usb', 'openExternal', 'pointerLock', 'window-management', 'fileSystem', 'unknown']) expect(permissionAllowed(p, `${APP}/`, APP)).toBe(false);
  });

  it('grants nothing to any other origin, the code sandbox included', () => {
    for (const from of [`${SANDBOX}/`, 'https://example.org/', 'http://localhost:5317/', '', 'null']) {
      expect(permissionAllowed('media', from, APP, ['audio'])).toBe(false);
      expect(permissionAllowed('midi', from, APP)).toBe(false);
    }
  });
});

// ---- The server process ----
class FakeChild extends EventEmitter implements ServerChild {
  exitCode: number | null = null;
  signalCode: string | null = null;
  connected = true;
  sent: string[] = [];
  killed = 0;
  /** What the process does when asked to stop. */
  onShutdown: (() => void) | null = () => this.exit(0);
  send(message: string): boolean {
    this.sent.push(message);
    if (message === 'shutdown') this.onShutdown?.();
    return true;
  }
  kill(): boolean {
    this.killed++;
    this.signalCode = 'SIGTERM';
    queueMicrotask(() => this.emit('exit', null));
    return true;
  }
  exit(code: number): void {
    this.exitCode = code;
    queueMicrotask(() => this.emit('exit', code));
  }
}

const instant = () => Promise.resolve();

describe('starting the server', () => {
  const base = { logFile: 'C:\\log', port: 5317, sleep: instant };

  it('uses a server that is already running and starts no second one', async () => {
    const spawn = vi.fn();
    const result = await startServer({ ...base, health: async () => ({ ok: true, app: 'PACE' }), spawn });
    expect(result).toEqual({ outcome: { kind: 'already_running' }, child: null });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('starts one and waits until it answers', async () => {
    const child = new FakeChild();
    let asked = 0;
    const spawn = vi.fn(() => child);
    const result = await startServer({ ...base, health: async () => (++asked >= 4 ? { ok: true, app: 'PACE' } : null), spawn });
    expect(result.outcome).toEqual({ kind: 'started' });
    expect(result.child).toBe(child);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('says that the port is taken when the server stops with that code', async () => {
    const child = new FakeChild();
    child.exitCode = 2;
    const result = await startServer({ ...base, health: async () => null, spawn: () => child });
    expect(result.child).toBeNull();
    expect(result.outcome.kind).toBe('failed');
    expect(result.outcome).toMatchObject({ reason: expect.stringContaining('port 5317') });
  });

  it('points at the log when the server stops for another reason', async () => {
    const child = new FakeChild();
    child.exitCode = 1;
    const result = await startServer({ ...base, health: async () => null, spawn: () => child });
    expect(result.outcome).toMatchObject({ kind: 'failed', reason: expect.stringContaining('C:\\log') });
  });

  it('says so at once when the process could not be started at all', async () => {
    const child = new FakeChild();
    let asked = 0;
    const result = await startServer({ ...base, health: async () => (asked++, null), spawn: () => child, spawnFailed: () => 'EACCES' });
    expect(result.outcome).toMatchObject({ kind: 'failed', reason: expect.stringContaining('EACCES') });
    expect(result.child).toBeNull();
    // It did not wait for the time allowed: one look for a server already there, and no more.
    expect(asked).toBe(1);
  });

  it('gives up after the time allowed and leaves no process behind', async () => {
    const child = new FakeChild();
    let t = 0;
    const result = await startServer({ ...base, health: async () => null, spawn: () => child, now: () => (t += 1000), timeoutMs: 5000 });
    expect(result.outcome.kind).toBe('failed');
    expect(result.child).toBeNull();
    // It was asked to stop, and it did.
    expect(child.sent).toEqual(['shutdown']);
    expect(child.exitCode).toBe(0);
  });
});

describe('reading the server’s health', () => {
  it('accepts only this app', async () => {
    const reply = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
    expect(await healthCheck(APP, reply({ ok: true, app: 'PACE', version: '0.1.0' }))()).toMatchObject({ app: 'PACE' });
    expect(await healthCheck(APP, reply({ ok: true, app: 'Something else' }))()).toBeNull();
    expect(await healthCheck(APP, reply({ ok: true, app: 'PACE' }, false))()).toBeNull();
    expect(await healthCheck(APP, (async () => Promise.reject(new Error('refused'))) as unknown as typeof fetch)()).toBeNull();
  });
});

describe('stopping the server', () => {
  it('asks it to stop and waits until it is gone', async () => {
    const child = new FakeChild();
    expect(await stopServer(child, { sleep: () => new Promise(() => {}) })).toBe('clean');
    expect(child.sent).toEqual(['shutdown']);
    expect(child.killed).toBe(0);
  });

  it('ends it by force only when it does not stop in time, and still waits until it is gone', async () => {
    const child = new FakeChild();
    child.onShutdown = null; // it ignores the request
    expect(await stopServer(child, { sleep: instant })).toBe('forced');
    expect(child.sent).toEqual(['shutdown']);
    expect(child.killed).toBe(1);
  });

  it('ends it by force when the channel is gone', async () => {
    const child = new FakeChild();
    child.connected = false;
    expect(await stopServer(child, { sleep: instant })).toBe('forced');
    expect(child.sent).toEqual([]);
    expect(child.killed).toBe(1);
  });

  it('copes with a channel that breaks while asking', async () => {
    const child = new FakeChild();
    child.send = () => {
      throw new Error('channel closed');
    };
    expect(await stopServer(child, { sleep: instant })).toBe('forced');
    expect(child.killed).toBe(1);
  });

  it('does nothing when there is no server, or it has already ended', async () => {
    expect(await stopServer(null)).toBe('not_running');
    const child = new FakeChild();
    child.exitCode = 0;
    expect(await stopServer(child)).toBe('not_running');
    expect(child.sent).toEqual([]);
    expect(child.killed).toBe(0);
  });

  it('does not signal a process that ended on its own just as the wait ran out', async () => {
    const child = new FakeChild();
    child.onShutdown = () => {
      child.exitCode = 0; // ended, but the exit has not been announced yet
    };
    expect(await stopServer(child, { sleep: instant })).toBe('clean');
    expect(child.killed).toBe(0);
  });
});

// ---- Reminders ----
describe('reading the server’s answer', () => {
  it('reads a reminder and the keep-running setting', () => {
    expect(readPollReply({ keepRunning: true, notify: { kind: 'reminder', title: 'PACE', body: 'Your reviews are ready when you are.' } })).toEqual({ keepRunning: true, notify: { kind: 'reminder', title: 'PACE', body: 'Your reviews are ready when you are.' } });
    expect(readPollReply({ keepRunning: false, notify: null })).toEqual({ keepRunning: false, notify: null });
  });

  it('treats anything unexpected as nothing to do', () => {
    for (const odd of [null, 'yes', 3, [], { keepRunning: 'true' }, { notify: 'now' }, { notify: { kind: 'advert', title: 'x', body: 'y' } }, { notify: { kind: 'reminder', title: '', body: 'y' } }, { notify: { kind: 'reminder', title: 'x' } }]) {
      expect(readPollReply(odd)).toEqual({ keepRunning: false, notify: null });
    }
  });

  it('shows one line of plain text, cut to a sensible length', () => {
    const reply = readPollReply({ notify: { kind: 'reminder', title: `PACE\n\u0007${'x'.repeat(200)}`, body: `one\r\ntwo\t${'y'.repeat(400)}` } });
    expect(reply.notify!.title).toHaveLength(60);
    expect(reply.notify!.title.startsWith('PACE xxx')).toBe(true);
    expect(reply.notify!.title).not.toMatch(/[\n\u0007]/);
    expect(reply.notify!.body.startsWith('one two y')).toBe(true);
    expect(reply.notify!.body).toHaveLength(200);
  });
});

describe('asking the server', () => {
  const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

  it('sends the session token, the shell’s key and whether the window is in front', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.endsWith('/api/session') ? json(200, { token: 'tok' }) : json(200, { keepRunning: true, notify: null });
    }) as unknown as typeof fetch;
    const poller = new ReminderPoller({ origin: APP, key: 'shell-key', fetcher, windowFront: () => true });
    expect(await poller.poll()).toEqual({ status: 'ok', reply: { keepRunning: true, notify: null } });
    expect(calls.map((c) => c.url)).toEqual([`${APP}/api/session`, `${APP}/api/desktop/poll`]);
    const headers = calls[1]!.init!.headers as Record<string, string>;
    expect(headers['x-pace-token']).toBe('tok');
    expect(headers['x-pace-desktop']).toBe('shell-key');
    expect(JSON.parse(calls[1]!.init!.body as string)).toEqual({ windowFront: true });
    // The token is kept for the next question.
    await poller.poll();
    expect(calls.filter((c) => c.url.endsWith('/api/session'))).toHaveLength(1);
  });

  it('fetches a new token once when the server has restarted', async () => {
    let tokens = 0;
    const fetcher = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/session')) return json(200, { token: `tok${++tokens}` });
      return (init!.headers as Record<string, string>)['x-pace-token'] === 'tok2' ? json(200, { keepRunning: false, notify: null }) : json(401, { error: 'x' });
    }) as unknown as typeof fetch;
    expect((await new ReminderPoller({ origin: APP, key: 'k', fetcher, windowFront: () => false }).poll()).status).toBe('ok');
    expect(tokens).toBe(2);
  });

  it('does not ask for ever when the token is never accepted', async () => {
    let asked = 0;
    const fetcher = (async (url: string) => {
      asked++;
      return url.endsWith('/api/session') ? json(200, { token: 't' }) : json(401, {});
    }) as unknown as typeof fetch;
    expect(await new ReminderPoller({ origin: APP, key: 'k', fetcher, windowFront: () => false }).poll()).toEqual({ status: 'unavailable' });
    expect(asked).toBe(4);
  });

  it('knows a server that is not its own, and one that does not answer', async () => {
    const notOurs = (async (url: string) => (url.endsWith('/api/session') ? json(200, { token: 't' }) : json(404, {}))) as unknown as typeof fetch;
    expect(await new ReminderPoller({ origin: APP, key: 'k', fetcher: notOurs, windowFront: () => false }).poll()).toEqual({ status: 'not_ours' });
    const down = (async () => Promise.reject(new Error('refused'))) as unknown as typeof fetch;
    expect(await new ReminderPoller({ origin: APP, key: 'k', fetcher: down, windowFront: () => false }).poll()).toEqual({ status: 'unavailable' });
  });
});

describe('the reminder loop', () => {
  const setup = (outcomes: PollOutcome[]) => {
    const shown: string[] = [];
    const keep: boolean[] = [];
    const timers: Array<() => void> = [];
    let polls = 0;
    const loop = new ReminderLoop({
      poller: { poll: async () => outcomes[Math.min(polls++, outcomes.length - 1)]! },
      notify: (n) => shown.push(n.body),
      onKeepRunning: (k) => keep.push(k),
      setTimer: (fn) => timers.push(fn),
      clearTimer: () => {
        timers.length = 0;
      },
    });
    return { loop, shown, keep, timers, polls: () => polls };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('asks at once, shows what it is handed, and asks again on its timer', async () => {
    const t = setup([
      { status: 'ok', reply: { keepRunning: true, notify: null } },
      { status: 'ok', reply: { keepRunning: true, notify: { kind: 'reminder', title: 'PACE', body: 'Your reviews are ready when you are.' } } },
      { status: 'ok', reply: { keepRunning: false, notify: null } },
    ]);
    t.loop.start();
    await settle();
    expect(t.polls()).toBe(1);
    expect(t.shown).toEqual([]);
    expect(t.loop.keepRunning).toBe(true);
    t.timers.shift()!();
    await settle();
    expect(t.shown).toEqual(['Your reviews are ready when you are.']);
    t.timers.shift()!();
    await settle();
    expect(t.loop.keepRunning).toBe(false);
    expect(t.keep).toEqual([true, true, false]);
  });

  it('keeps going when the server does not answer, and keeps the last setting it read', async () => {
    const t = setup([{ status: 'ok', reply: { keepRunning: true, notify: null } }, { status: 'unavailable' }]);
    t.loop.start();
    await settle();
    t.timers.shift()!();
    await settle();
    expect(t.loop.keepRunning).toBe(true);
    expect(t.timers).toHaveLength(1);
  });

  it('stops for good when the server is not its own', async () => {
    const t = setup([{ status: 'not_ours' }]);
    t.loop.start();
    await settle();
    expect(t.timers).toHaveLength(0);
    expect(t.loop.keepRunning).toBe(false);
  });

  it('does not ask again once stopped', async () => {
    const t = setup([{ status: 'ok', reply: { keepRunning: false, notify: null } }]);
    t.loop.start();
    t.loop.stop();
    await settle();
    expect(t.timers).toHaveLength(0);
  });

  it('does not show a reminder if the window came to the front while the question was on its way', async () => {
    const reminder = { kind: 'reminder' as const, title: 'PACE', body: 'Your reviews are ready when you are.' };
    const sample = { kind: 'sample' as const, title: 'PACE', body: 'This is what a reminder looks like.' };
    const shown: string[] = [];
    let front = false;
    let next: PollOutcome = { status: 'ok', reply: { keepRunning: false, notify: reminder } };
    const loop = new ReminderLoop({
      poller: {
        poll: async () => {
          // The learner opens the window while the server is answering.
          await new Promise((resolve) => setTimeout(resolve, 2));
          return next;
        },
      },
      notify: (n) => shown.push(n.kind),
      onKeepRunning: () => {},
      inFront: () => front,
      setTimer: () => 0,
    });
    const asked = loop.now();
    front = true;
    await asked;
    expect(shown).toEqual([]);
    // A sample was asked for from the window itself: it is shown with the window in front.
    next = { status: 'ok', reply: { keepRunning: false, notify: sample } };
    await loop.now();
    expect(shown).toEqual(['sample']);
    // With the window away again, a reminder is shown as usual.
    front = false;
    next = { status: 'ok', reply: { keepRunning: false, notify: reminder } };
    await loop.now();
    expect(shown).toEqual(['sample', 'reminder']);
  });

  it('never has two questions in the air at once', async () => {
    let inFlight = 0;
    let most = 0;
    let polls = 0;
    const loop = new ReminderLoop({
      poller: {
        poll: async () => {
          polls++;
          most = Math.max(most, ++inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          inFlight--;
          return { status: 'ok', reply: { keepRunning: true, notify: null } };
        },
      },
      notify: () => {},
      onKeepRunning: () => {},
      setTimer: () => 0,
    });
    const answers = await Promise.all([loop.now(), loop.now(), loop.now()]);
    expect(most).toBe(1);
    expect(polls).toBe(1);
    expect(answers.every((a) => a?.keepRunning === true)).toBe(true);
  });
});

describe('where the window opens', () => {
  const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: -2560, y: 0, width: 2560, height: 1400 }];

  it('opens where it was, on either screen', () => {
    expect(restoreBounds({ x: 100, y: 80, width: 1280, height: 860 }, screens)).toEqual({ x: 100, y: 80, width: 1280, height: 860 });
    expect(restoreBounds({ x: -2000, y: 200, width: 1400, height: 900 }, screens)).toEqual({ x: -2000, y: 200, width: 1400, height: 900 });
  });

  it('lets the system choose when that place is gone or the numbers are nonsense', () => {
    // The second screen was unplugged.
    expect(restoreBounds({ x: -2000, y: 200, width: 1400, height: 900 }, [screens[0]!])).toBeNull();
    // Off the bottom, too small, too large, not numbers.
    expect(restoreBounds({ x: 100, y: 5000, width: 1280, height: 860 }, screens)).toBeNull();
    expect(restoreBounds({ x: 100, y: 80, width: 200, height: 100 }, screens)).toBeNull();
    expect(restoreBounds({ x: 0, y: 0, width: 9000, height: 5000 }, screens)).toBeNull();
    expect(restoreBounds({ x: '100', y: 80, width: 1280, height: 860 }, screens)).toBeNull();
    expect(restoreBounds({ x: Number.NaN, y: 80, width: 1280, height: 860 }, screens)).toBeNull();
    expect(restoreBounds(null, screens)).toBeNull();
    expect(restoreBounds({ x: 100, y: 80, width: 1280, height: 860 }, [])).toBeNull();
  });
});
