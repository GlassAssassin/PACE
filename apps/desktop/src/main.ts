// The installed app's shell (Phase 6, Part 6a).
//
// It does four things and no more:
//   1. starts the app's local server on the Node runtime that ships inside the package, and stops it
//      cleanly when the app closes;
//   2. shows the app's own local address in one window, with no way for the page to reach Node, the
//      shell or the file system, and no way for the window to show any other site;
//   3. makes sure only one copy runs;
//   4. shows a reminder when the server says one is due, and can stay in the tray if asked to.
//
// The decisions are in the small files beside this one, which are tested without a window. This file
// only wires them to Electron.
import { app, BrowserWindow, dialog, Menu, nativeImage, Notification, screen, session, shell, Tray, type Event as ElectronEvent } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { backgroundAction, closeAction, secondStartAction } from './instance';
import { HOST, launchAddress, missingParts, readLaunchKey, readShellConfig, resolveShellLayout, serverEnv } from './layout';
import { decideNavigation, permissionAllowed, requestAllowed } from './navigation';
import { ReminderLoop, ReminderPoller, type ShellNotice } from './reminderPoll';
import { healthCheck, startServer, stopServer, type ServerChild, type StopResult } from './serverProcess';
import { DEFAULT_SIZE, MIN_SIZE, restoreBounds } from './windowBounds';

const APP_NAME = 'PACE';
/** Also the installer's `appId`: Windows ties notifications to the Start-menu entry through it. */
const APP_ID = 'app.pace.desktop';

const config = readShellConfig(process.env, homedir());
const layout = resolveShellLayout({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() });
const sandboxOrigin = `http://${HOST}:${config.sandboxPort}`;

mkdirSync(join(config.home, 'logs'), { recursive: true });

// The window's own storage (its browser profile) lives in the data folder with everything else, so
// there is one folder to back up and one folder the uninstaller leaves alone.
app.setName(APP_NAME);
app.setPath('userData', join(config.home, 'desktop-window'));
app.setAppUserModelId(APP_ID);

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let child: ChildProcess | null = null;
let loop: ReminderLoop | null = null;
let quitting = false;
/** True once the first window has been made. Until then a second start has nothing to show. */
let windowMade = false;
/** True while the window is closed into the tray: nothing of the app is on screen but its tray icon. */
let inTray = false;
let stopped: StopResult | null = null;
/** Kept so a reminder is not thrown away before it is clicked. */
const notices = new Set<Notification>();

/** Checks only: what the shell did, for the check that started it to read. */
const report: Record<string, unknown> = { pid: process.pid, events: [] as string[] };
function note(event: string, extra: Record<string, unknown> = {}): void {
  if (!config.reportFile) return;
  (report.events as string[]).push(event);
  Object.assign(report, extra);
  try {
    writeFileSync(config.reportFile, JSON.stringify(report, null, 2), 'utf8');
  } catch {
    /* a check that cannot be written to is the check's problem */
  }
}

function fail(message: string): void {
  note('failed', { error: message });
  if (!config.hidden) dialog.showErrorBox(APP_NAME, message);
}

// ---- One copy at a time ----
// A copy started with `--quit` only ever closes the copy that is running (which gets this command line
// below); it never starts anything itself. Any other second copy exits at once.
if (!app.requestSingleInstanceLock() || process.argv.includes('--quit')) {
  app.exit(0);
} else {
  app.on('second-instance', (_event, argv) => onSecondStart(argv));
  // Closing the window is handled below. Without this, Electron would quit before the server has been stopped.
  app.on('window-all-closed', () => {});
  app.on('before-quit', (event) => {
    if (stopped) return;
    event.preventDefault();
    void quit();
  });
  void app.whenReady().then(main);
}

async function main(): Promise<void> {
  Menu.setApplicationMenu(menu());
  lockDown();

  const missing = missingParts(layout, existsSync);
  if (missing.length > 0) {
    fail(`This copy of PACE is incomplete: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing. Install PACE again.`);
    app.exit(1);
    return;
  }

  const key = randomBytes(32).toString('hex');
  let spawnError: string | null = null;
  const logFile = join(config.home, 'logs', 'server.log');
  const started = await startServer({
    health: healthCheck(config.appOrigin),
    logFile,
    port: config.port,
    spawnFailed: () => spawnError,
    spawn: () => {
      const log = openSync(logFile, 'a');
      // The fourth channel is how the server is asked to stop, and how it learns that the shell has gone.
      child = spawn(layout.node, [layout.serverEntry], { cwd: layout.resources, env: serverEnv(process.env, layout, config, key), stdio: ['ignore', log, log, 'ipc'], windowsHide: true });
      // The process could not be started at all (blocked, or not allowed to run).
      child.on('error', (error: NodeJS.ErrnoException) => {
        spawnError = error.code ?? error.message;
      });
      return child as unknown as ServerChild;
    },
  });
  // The app was asked to close while the server was still starting: `quit` is already stopping it.
  if (quitting) return;
  if (started.outcome.kind === 'failed') {
    child = null;
    fail(started.outcome.reason);
    app.exit(1);
    return;
  }
  note('server', { server: started.outcome.kind, serverPid: child?.pid ?? null });

  if (started.outcome.kind === 'started' && child) {
    child.once('exit', () => {
      if (quitting) return;
      // The server went away under a running app. There is nothing to show without it.
      child = null;
      fail(`PACE's server stopped unexpectedly. The reason is in ${logFile}. Open PACE again to carry on.`);
      void quit(1);
    });
    loop = new ReminderLoop({
      poller: new ReminderPoller({ origin: config.appOrigin, key, windowFront, launchKey: () => readLaunchKey(config.home) }),
      notify: showNotice,
      onKeepRunning,
      inFront: windowFront,
    });
    loop.start();
  }
  const first = createWindow();
  windowMade = true;
  if (started.outcome.kind === 'already_running' && !config.hidden) {
    // A copy started from the source folder was already answering. The window works, but this shell did not
    // start that server and cannot ask it anything: say so, once, instead of leaving reminders quietly off.
    first.once('show', () => {
      void dialog.showMessageBox(first, {
        type: 'info',
        title: APP_NAME,
        buttons: ['OK'],
        message: 'PACE was already running on this computer, started from its source folder.',
        detail:
          'This window is using that copy, and everything you do is saved as usual. Reminders and "keep running in the background" only work when PACE is started from here on its own. The other copy stops by itself two hours after it was last used. To use this one sooner, close this window, end the other copy in Task Manager (it is listed as Node.js), and open PACE again.',
      });
    });
  }
}

// ---- The window ----
function windowFront(): boolean {
  return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused();
}

const boundsFile = () => join(app.getPath('userData'), 'window.json');

function savedBounds() {
  try {
    return restoreBounds(JSON.parse(readFileSync(boundsFile(), 'utf8')), screen.getAllDisplays().map((d) => d.workArea));
  } catch {
    return null;
  }
}

function saveBounds(): void {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
  try {
    writeFileSync(boundsFile(), JSON.stringify(win.getNormalBounds()), 'utf8');
  } catch {
    /* the window opens at the default place next time */
  }
}

/** `front`: open in front, as a program does when its owner starts it. A second start passes false. */
function createWindow(front = true): BrowserWindow {
  const bounds = config.hidden ? null : savedBounds();
  win = new BrowserWindow({
    ...(bounds ?? DEFAULT_SIZE),
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title: APP_NAME,
    icon: nativeImage.createFromPath(layout.icon),
    autoHideMenuBar: true,
    webPreferences: {
      // The page is a web page and nothing more: no Node, no preload script, its own sandboxed process.
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      // Spell-checking can fetch word lists from the internet. The window makes no request off this computer.
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  const created = win;
  created.once('ready-to-show', () => {
    if (config.hidden) return;
    // The first opening is the learner's own doing, so the window opens in front as any program does.
    if (front) created.show();
    else {
      created.showInactive();
      created.flashFrame(true);
    }
  });
  created.on('focus', () => created.flashFrame(false));
  created.on('show', () => {
    inTray = false;
  });
  created.on('close', (event) => {
    saveBounds();
    if (quitting) return;
    // Decide with the freshest setting: the learner may have changed it a moment ago.
    event.preventDefault();
    void onWindowClose();
  });
  created.on('closed', () => {
    if (win === created) win = null;
  });
  created.webContents.on('did-finish-load', () => void noteLoaded(created));
  void created.loadURL(launchAddress(config.appOrigin, readLaunchKey(config.home)));
  return created;
}

async function onWindowClose(): Promise<void> {
  const reply = loop ? await loop.now() : null;
  const keepRunning = reply?.keepRunning ?? loop?.keepRunning ?? false;
  if (closeAction({ keepRunning, quitting, hidden: config.hidden }) === 'hide' && win && !win.isDestroyed()) {
    setTray(true);
    inTray = true;
    win.hide();
    return;
  }
  await quit();
}

/** The learner asked for the window (the tray, or a click on a reminder): show it in front. */
function showWindow(path?: string): void {
  if (config.hidden) return;
  if (!win || win.isDestroyed()) createWindow();
  else {
    if (path !== undefined) {
      const target = `${config.appOrigin}${path}`;
      if (win.webContents.getURL() !== target) void win.loadURL(target);
    }
    if (win.isMinimized()) win.restore();
    win.show();
  }
}

/**
 * A second start. It never takes the focus and never moves the window above others: a hidden window is
 * shown without being made active, and one that is already there only flashes its taskbar button.
 */
function onSecondStart(argv: readonly string[]): void {
  const action = secondStartAction(argv, { exists: !!win && !win.isDestroyed(), visible: !!win && !win.isDestroyed() && win.isVisible(), minimized: !!win && !win.isDestroyed() && win.isMinimized() }, config.hidden);
  note(`second-start:${action}`);
  if (action === 'quit') void quit();
  // Still starting: the first window is about to open by itself. Making one here would make two.
  else if (!windowMade) return;
  else if (action === 'show') {
    if (!win || win.isDestroyed()) createWindow(false);
    else {
      win.showInactive();
      win.flashFrame(true);
    }
  } else if (action === 'flash') win?.flashFrame(true);
}

// ---- Nothing but the app's own address ----
function lockDown(): void {
  const ses = session.defaultSession;
  // No request leaves this computer from the window, whatever a page asks for.
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !requestAllowed(details.url, config.appOrigin, sandboxOrigin) }));
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const types = 'mediaTypes' in details ? (details.mediaTypes as string[] | undefined) : undefined;
    callback(permissionAllowed(permission, details.requestingUrl || contents.getURL(), config.appOrigin, types));
  });
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) =>
    permissionAllowed(permission, requestingOrigin || details.requestingUrl || '', config.appOrigin, details.mediaType ? [details.mediaType] : undefined),
  );
  ses.setDevicePermissionHandler(() => false);

  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      const decision = decideNavigation(url, config.appOrigin, 'new-window');
      if (!decision.allow && decision.open) void shell.openExternal(decision.open);
      return { action: 'deny' };
    });
    const guard = (event: ElectronEvent<{ url: string; isMainFrame: boolean }>) => {
      // Frames inside the page are held by the page's own content security policy (the one frame it may hold is the code sandbox).
      if (!event.isMainFrame) return;
      const decision = decideNavigation(event.url, config.appOrigin, 'navigate');
      if (decision.allow) return;
      event.preventDefault();
      if (decision.open) void shell.openExternal(decision.open);
    };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

function menu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: APP_NAME,
      submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { type: 'separator' }, { label: `Quit ${APP_NAME}`, accelerator: 'Ctrl+Q', click: () => void quit() }],
    },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  ]);
}

// ---- The tray, and reminders ----
/** Each time the setting is read: the tray icon follows it, and an app left with nothing on screen closes. */
function onKeepRunning(keepRunning: boolean): void {
  const action = backgroundAction({ keepRunning, inTray, quitting, hidden: config.hidden });
  if (action === 'quit') {
    void quit();
    return;
  }
  setTray(action === 'tray');
}

/** The tray icon is there exactly while "keep running in the background" is on. */
function setTray(on: boolean): void {
  if (config.hidden) return;
  if (!on) {
    tray?.destroy();
    tray = null;
    return;
  }
  if (tray) return;
  tray = new Tray(nativeImage.createFromPath(layout.icon));
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([{ label: `Open ${APP_NAME}`, click: () => showWindow() }, { type: 'separator' }, { label: `Quit ${APP_NAME}`, click: () => void quit() }]));
  tray.on('click', () => showWindow());
}

function showNotice(notice: ShellNotice): void {
  note(`notice:${notice.kind}`, { lastNotice: notice });
  if (config.hidden || !Notification.isSupported()) return;
  const toast = new Notification({ title: notice.title, body: notice.body, icon: nativeImage.createFromPath(layout.icon) });
  notices.add(toast);
  // A click opens the app on Today. Nothing else about the reminder does anything.
  toast.on('click', () => showWindow('/'));
  toast.on('close', () => notices.delete(toast));
  toast.show();
}

// ---- Closing ----
/** Stops asking, stops the server and waits until it is gone, then exits. Safe to call more than once. */
async function quit(code = 0): Promise<void> {
  if (quitting) return;
  quitting = true;
  loop?.stop();
  tray?.destroy();
  tray = null;
  if (win && !win.isDestroyed()) {
    saveBounds();
    win.destroy();
  }
  stopped = await stopServer(child as unknown as ServerChild | null);
  note('stopped', { stop: stopped });
  app.exit(code);
}

/** Checks only: what the window ended up showing, and whether the page can reach anything it should not. */
async function noteLoaded(target: BrowserWindow): Promise<void> {
  if (!config.reportFile) return;
  try {
    // Give the interface a moment to draw, then look.
    let page: Record<string, unknown> = {};
    for (let i = 0; i < 40; i++) {
      page = (await target.webContents.executeJavaScript(
        `({ title: document.title, drawn: (document.getElementById('root')?.childElementCount ?? 0) > 0, text: (document.body.innerText || '').slice(0, 200), require: typeof require, process: typeof process, module: typeof module, electron: typeof window.electron })`,
      )) as Record<string, unknown>;
      if (page.drawn) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    note('loaded', { url: target.webContents.getURL(), page, visible: target.isVisible() });
  } catch (err) {
    note('load-check-failed', { error: String(err) });
  }
}
