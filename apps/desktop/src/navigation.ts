// What the window may show, and what happens to every other address.
//
// The window shows the app's own local address and nothing else. A link to anywhere else is never
// opened inside the window: an ordinary web link goes to the system's browser, and anything that is
// not an ordinary web link goes nowhere.

/** Is this address on the app's own origin? Compared as parsed origins, so look-alikes do not pass. */
export function isAppUrl(url: string, appOrigin: string): boolean {
  try {
    return new URL(url).origin === new URL(appOrigin).origin;
  } catch {
    return false;
  }
}

/**
 * The address to hand to the system's browser, or null when it must not be opened at all. Only `https`
 * and `http` are ever handed over: never `file:`, `javascript:`, a custom protocol that would start
 * another program, or an address with a user name in it.
 */
export function externalUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  if (!parsed.hostname) return null;
  const href = parsed.href;
  return href.length <= 2000 ? href : null;
}

export type NavigationDecision = { allow: true } | { allow: false; open: string | null };

/** A navigation of the window itself, or a request for a new window. */
export function decideNavigation(url: string, appOrigin: string, kind: 'navigate' | 'new-window'): NavigationDecision {
  // A new window is never made, not even for the app's own pages: the app is one window.
  if (kind === 'navigate' && isAppUrl(url, appOrigin)) return { allow: true };
  if (isAppUrl(url, appOrigin)) return { allow: false, open: null };
  return { allow: false, open: externalUrl(url) };
}

/**
 * What the page may be granted. Only the app's own origin is ever granted anything, and only what the
 * app uses: the microphone (sound answers), a MIDI keyboard, copying text, and full screen. The camera
 * is not built, so video is refused. The page asks only when the learner starts something that needs
 * it, after its own explanation (spec/10); the shell adds no second prompt.
 */
export function permissionAllowed(permission: string, requestingUrl: string, appOrigin: string, mediaTypes?: readonly string[]): boolean {
  if (!isAppUrl(requestingUrl, appOrigin)) return false;
  switch (permission) {
    case 'media':
      // Sound only. A request that names no kind is a question about devices in general, and is treated as sound.
      return !(mediaTypes ?? []).includes('video');
    case 'midi':
    case 'midiSysex':
    case 'clipboard-sanitized-write':
    case 'fullscreen':
      return true;
    default:
      return false;
  }
}

/**
 * May the window make this request at all? Only to the app's own server and to the code sandbox beside
 * it, both on this computer. Addresses that are not on any network (`data:`, `blob:`, `about:`) pass.
 * Everything else is refused before it is sent, so nothing a page asks for can leave the computer.
 */
export function requestAllowed(url: string, appOrigin: string, sandboxOrigin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  switch (parsed.protocol) {
    case 'data:':
    case 'blob:':
    case 'about:':
    case 'devtools:':
      return true;
    case 'http:':
      return parsed.origin === new URL(appOrigin).origin || parsed.origin === new URL(sandboxOrigin).origin;
    default:
      return false;
  }
}
