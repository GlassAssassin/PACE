// One copy of the app at a time, and what a second start does.
//
// Electron hands the first copy the second copy's command line and the second copy exits at once, so a
// second start can never start a second server. What the first copy then does with its window is
// decided here. It never takes the keyboard focus, never puts the window above others and never moves
// it: a window that is already there, on screen or minimized, only flashes its taskbar button.

export interface WindowState {
  exists: boolean;
  visible: boolean;
  minimized: boolean;
}

export type SecondStart =
  /** `--quit` was given: close the app cleanly. Used by checks, and by anything that needs the app closed. */
  | 'quit'
  /** No window, or a hidden one (the app is running in the background): show it, without making it the active window. */
  | 'show'
  /** The window is already there, on screen or minimized: flash its taskbar button and leave everything where it is. */
  | 'flash'
  /** Running hidden for a check: nothing is ever shown. */
  | 'none';

export function secondStartAction(argv: readonly string[], window: WindowState, hidden: boolean): SecondStart {
  if (argv.includes('--quit')) return 'quit';
  if (hidden) return 'none';
  if (!window.exists || !window.visible) return 'show';
  return 'flash';
}

/**
 * What a reading of "keep running in the background" does to a running app. The tray icon is there
 * exactly while the setting is on. If the setting is turned off while the window is closed into the tray
 * (from a phone, say), nothing on screen would lead back to the app: it closes, as it would have done
 * when its window was closed.
 */
export function backgroundAction(opts: { keepRunning: boolean; inTray: boolean; quitting: boolean; hidden: boolean }): 'tray' | 'no-tray' | 'quit' {
  if (opts.hidden || opts.quitting) return 'no-tray';
  if (opts.keepRunning) return 'tray';
  return opts.inTray ? 'quit' : 'no-tray';
}

/** What closing the window does: the app quits, unless it was asked to keep running in the background. */
export function closeAction(opts: { keepRunning: boolean; quitting: boolean; hidden: boolean }): 'quit' | 'hide' {
  if (opts.quitting || opts.hidden) return 'quit';
  return opts.keepRunning ? 'hide' : 'quit';
}
