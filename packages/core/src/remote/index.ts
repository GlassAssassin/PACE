// PACE on the owner's other devices (Phase 6, Part 6b): the rules that need no network and no clock
// of their own. The server (`apps/server/src/remote.ts`) holds the state and does the asking.
//
// The owner publishes one HTTPS address with Tailscale Serve, which forwards it to a second local
// port of the app (its "remote door"). The app never runs a Tailscale command that changes
// anything: it shows the command, and the owner runs it. What is here:
//   - what counts as an address the owner may set (one exact name and port, nothing wider);
//   - how to read `tailscale serve status --json` (reading only) for that address and a free port;
//   - the pairing code: how long it lives, how wrong tries are counted, and that it works once.

/** The HTTPS ports the app will suggest. It never suggests one that is already in use. */
export const REMOTE_HTTPS_PORTS = [443, 8443, 10000] as const;

/** A pairing code is shown at the computer and lives this long. */
export const PAIRING_CODE_TTL_MS = 5 * 60_000;
/** Wrong tries a code survives. The next one cancels it. */
export const PAIRING_CODE_TRIES = 5;
/** After this many wrong tries in a row (across codes, with no pairing in between), pairing pauses. */
export const PAIRING_PAUSE_AFTER_WRONG = 15;
export const PAIRING_PAUSE_MS = 15 * 60_000;
export const PAIRING_CODE_DIGITS = 8;
export const DEVICE_NAME_MAX = 40;

/** The cookie a paired device holds. `__Host-`: the browser keeps it to this exact host, over HTTPS only. */
export const DEVICE_COOKIE = '__Host-pace-device';
/** How long the device's cookie lasts with no visit. Each visit starts the count again. */
export const DEVICE_COOKIE_MAX_AGE_S = 400 * 86_400;

// ---- The address ----

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export type RemoteAddress = { ok: true; host: string } | { ok: false; error: string };

/**
 * Turns what the owner typed (or what Tailscale reported) into the one `Host` value the remote door
 * accepts: a full name under `ts.net`, lower case, with its port unless that is 443. Anything
 * else is refused: another scheme, a path, a wildcard, a bare number address, a name on another domain.
 */
export function parseRemoteAddress(input: string): RemoteAddress {
  let text = input.trim().toLowerCase();
  if (!text) return { ok: false, error: 'Type the address Tailscale gave this computer.' };
  if (text.startsWith('http://')) return { ok: false, error: 'The address must start with https://. Tailscale Serve gives a secure address.' };
  if (text.startsWith('https://')) text = text.slice('https://'.length);
  if (text.endsWith('/')) text = text.slice(0, -1);
  if (/[/?#@\s*]/.test(text)) return { ok: false, error: 'Give the name and port only, like https://computer.example.ts.net:10000, with nothing after it.' };
  const colon = text.lastIndexOf(':');
  const name = colon === -1 ? text : text.slice(0, colon);
  const portText = colon === -1 ? '443' : text.slice(colon + 1);
  if (!/^[0-9]{1,5}$/.test(portText)) return { ok: false, error: 'The port after the colon must be a number.' };
  const port = Number(portText);
  if (port < 1 || port > 65_535) return { ok: false, error: 'That port number does not exist.' };
  const labels = name.split('.');
  if (name.length > 253 || labels.length < 4 || !labels.every((l) => LABEL.test(l)) || labels.at(-2) !== 'ts' || labels.at(-1) !== 'net') {
    return { ok: false, error: 'That is not a Tailscale address. It looks like https://computer.example.ts.net:10000, and its name ends in .ts.net.' };
  }
  return { ok: true, host: port === 443 ? name : `${name}:${port}` };
}

/** The origin a browser reports for pages opened at the remote address. */
export const remoteOrigin = (host: string): string => `https://${host}`;

// ---- Reading `tailscale serve status --json` ----

export interface ServeLook {
  /** Published addresses that forward to PACE's remote door, as `Host` values. Normally none or one. */
  addresses: string[];
  /** HTTPS ports Tailscale Serve already publishes on this computer, for anything. */
  portsInUse: number[];
  /** A port from `REMOTE_HTTPS_PORTS` that nothing uses, or null when all three are taken. */
  freePort: number | null;
  /**
   * True when Tailscale forwards anything to the app's own local port or its sandbox, which is never right. A plain
   * TCP forward of the app's own port is the worst case: it adds no header, so the app cannot tell it from this computer.
   */
  publishesLocalPort: boolean;
  /** Addresses for PACE that are open to the public internet (Tailscale Funnel). PACE refuses those requests. */
  funnelled: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `http://127.0.0.1:5319`, `http://localhost:5319/` and a bare `127.0.0.1:5319` all mean local port 5319. So does `tcp://localhost:5319`. */
function localPortOf(target: unknown): number | null {
  if (typeof target !== 'string') return null;
  const m = /^(?:(?:https?|https\+insecure|tcp):\/\/)?(?:127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})\/?$/.exec(target.trim().toLowerCase());
  return m ? Number(m[1]) : null;
}

/**
 * What Tailscale Serve publishes on this computer, as far as PACE needs to know: whether one of the
 * addresses forwards to the remote door, which HTTPS ports are taken, and one that is free.
 * The input is whatever the command printed; nothing in it is trusted to have a shape.
 */
export function readServeStatus(json: unknown, ports: { door: number; app: number; sandbox: number }): ServeLook {
  const inUse = new Set<number>();
  const addresses: string[] = [];
  const funnelled: string[] = [];
  let publishesLocalPort = false;
  const root = isRecord(json) ? json : {};
  if (isRecord(root.TCP)) {
    for (const [key, entry] of Object.entries(root.TCP)) {
      if (/^[0-9]{1,5}$/.test(key)) inUse.add(Number(key));
      // A raw TCP forward (no HTTPS site of Tailscale's in front of it).
      const target = isRecord(entry) ? localPortOf(entry.TCPForward) : null;
      if (target === ports.app || target === ports.sandbox) publishesLocalPort = true;
    }
  }
  const funnel = isRecord(root.AllowFunnel) ? root.AllowFunnel : {};
  if (isRecord(root.Web)) {
    for (const [hostPort, site] of Object.entries(root.Web)) {
      const port = /:([0-9]{1,5})$/.exec(hostPort);
      if (port) inUse.add(Number(port[1]));
      const handlers = isRecord(site) && isRecord(site.Handlers) ? site.Handlers : {};
      for (const [mount, handler] of Object.entries(handlers)) {
        const target = isRecord(handler) ? localPortOf(handler.Proxy) : null;
        if (target === ports.app || target === ports.sandbox) publishesLocalPort = true;
        if (target !== ports.door || mount !== '/' || !isRecord(handler) || typeof handler.Proxy !== 'string' || /^https/i.test(handler.Proxy.trim())) continue;
        const parsed = parseRemoteAddress(hostPort);
        if (!parsed.ok || addresses.includes(parsed.host)) continue;
        addresses.push(parsed.host);
        if (funnel[hostPort] === true) funnelled.push(parsed.host);
      }
    }
  }
  return {
    addresses,
    portsInUse: [...inUse].sort((a, b) => a - b),
    freePort: REMOTE_HTTPS_PORTS.find((p) => !inUse.has(p)) ?? null,
    publishesLocalPort,
    funnelled,
  };
}

/** The commands the owner is shown. The app never runs them. */
export const serveCommand = (httpsPort: number, doorPort: number): string => `tailscale serve --bg --https=${httpsPort} http://127.0.0.1:${doorPort}`;
export const serveOffCommand = (httpsPort: number): string => `tailscale serve --https=${httpsPort} off`;
export const SERVE_STATUS_COMMAND = 'tailscale serve status';

/** The HTTPS port in a `Host` value: 443 when none is written. */
export const httpsPortOf = (host: string): number => Number(/:([0-9]{1,5})$/.exec(host)?.[1] ?? 443);

/**
 * The HTTPS ports a "take it away" command on the page may name: the ports Tailscale shows forwarding to PACE, or,
 * when it shows none, the free port the page has just suggested. Never a port taken from anywhere else (a saved
 * address, say): something else of the owner's may be published there, and that command would remove it.
 */
export function portsToTakeAway(look: ServeLook | null): number[] {
  if (!look) return [];
  if (look.addresses.length > 0) return [...new Set(look.addresses.map(httpsPortOf))];
  return look.freePort === null ? [] : [look.freePort];
}

// ---- The pairing code ----

export interface LiveCode {
  code: string;
  /** The name the owner gave the device this code is for. */
  name: string;
  expiresAt: number;
  wrong: number;
}

export type CodeEnd = 'used' | 'expired' | 'cancelled' | 'withdrawn';

export interface PairingState {
  live: LiveCode | null;
  /** Wrong tries against live codes since the last pairing. */
  wrongRun: number;
  pausedUntil: number | null;
  /** What became of the last code, for the page at the computer to say. */
  lastEnd: CodeEnd | null;
}

export const newPairingState = (): PairingState => ({ live: null, wrongRun: 0, pausedUntil: null, lastEnd: null });

/** Brings the state up to `now`: an old code is dropped and a finished pause is lifted. */
export function settlePairing(state: PairingState, now: number): void {
  if (state.live && now >= state.live.expiresAt) {
    state.live = null;
    state.lastEnd = 'expired';
  }
  if (state.pausedUntil !== null && now >= state.pausedUntil) state.pausedUntil = null;
}

export type IssueResult = { ok: true; live: LiveCode } | { ok: false; pausedUntil: number };

/** A new code for a named device. It replaces any code still waiting: only one is ever live. */
export function issueCode(state: PairingState, name: string, code: string, now: number): IssueResult {
  settlePairing(state, now);
  if (state.pausedUntil !== null) return { ok: false, pausedUntil: state.pausedUntil };
  state.live = { code, name, expiresAt: now + PAIRING_CODE_TTL_MS, wrong: 0 };
  state.lastEnd = null;
  return { ok: true, live: state.live };
}

export function withdrawCode(state: PairingState): void {
  if (state.live) state.lastEnd = 'withdrawn';
  state.live = null;
}

/** Digits only, so "1234 5678" and "1234-5678" are the same code. */
export const normalizeCode = (typed: string): string => typed.replace(/[^0-9]/g, '');

/** Compares every character whatever the first difference is, so the time taken says nothing about where it was. */
function sameCode(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (i < a.length ? a.charCodeAt(i) : 0) ^ b.charCodeAt(i);
  return diff === 0;
}

export type TryResult = { outcome: 'paired'; name: string } | { outcome: 'refused' } | { outcome: 'paused'; until: number };

/**
 * One try at the code from a device. A right code pairs and is gone: it works once. A wrong one is
 * counted against the live code, which is cancelled after `PAIRING_CODE_TRIES` of them. With no
 * live code every try is refused and nothing is counted. While pairing is paused, even the right
 * code is refused.
 */
export function tryCode(state: PairingState, typed: string, now: number): TryResult {
  settlePairing(state, now);
  if (state.pausedUntil !== null) return { outcome: 'paused', until: state.pausedUntil };
  const live = state.live;
  if (!live) return { outcome: 'refused' };
  if (sameCode(normalizeCode(typed), live.code)) {
    state.live = null;
    state.lastEnd = 'used';
    state.wrongRun = 0;
    return { outcome: 'paired', name: live.name };
  }
  live.wrong++;
  state.wrongRun++;
  if (live.wrong >= PAIRING_CODE_TRIES) {
    state.live = null;
    state.lastEnd = 'cancelled';
  }
  if (state.wrongRun >= PAIRING_PAUSE_AFTER_WRONG) {
    state.wrongRun = 0;
    state.pausedUntil = now + PAIRING_PAUSE_MS;
    if (state.live) state.lastEnd = 'cancelled';
    state.live = null;
    return { outcome: 'paused', until: state.pausedUntil };
  }
  return { outcome: 'refused' };
}

/** "1234 5678": how the code is shown and read aloud. */
export const formatCode = (code: string): string => `${code.slice(0, 4)} ${code.slice(4)}`;

/** A device's name as the owner typed it, trimmed to one short line. Null when nothing is left. */
export function cleanDeviceName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const name = input.replace(/\s+/g, ' ').trim().slice(0, DEVICE_NAME_MAX).trim();
  return name || null;
}

// ---- What the window is told ----

export interface PairedDeviceDto {
  id: string;
  name: string;
  pairedAt: number;
  /** Null until the device has made a request after pairing. */
  lastSeenAt: number | null;
}

export interface PairingDto {
  code: string;
  name: string;
  expiresAt: number;
  triesLeft: number;
}

/** Settings → Other devices, at the computer. Never sent through the remote address. */
export interface RemoteAccessDto {
  enabled: boolean;
  /** The one `Host` value the remote door accepts, or null while none is set. */
  host: string | null;
  /** The same as an address to open on the device. */
  address: string | null;
  /** The local port Tailscale Serve is to forward to. */
  doorPort: number;
  /** Whether that port is listening: only while the setting is on. */
  door: 'closed' | 'open' | 'failed';
  doorError: string | null;
  devices: PairedDeviceDto[];
  pairing: PairingDto | null;
  pausedUntil: number | null;
  lastCodeEnd: CodeEnd | null;
  now: number;
}

/** What reading `tailscale serve status` found. Read only: the app changes nothing in Tailscale. */
export interface TailscaleLookDto {
  /** False when the command could not be run or its answer could not be read. */
  ok: boolean;
  problem: string | null;
  look: ServeLook | null;
}

/** What a paired device's own window may know about remote access: its name, and nothing about any other device. */
export interface RemoteSelfDto {
  deviceName: string;
}
