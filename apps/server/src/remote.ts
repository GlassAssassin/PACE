// PACE on the owner's other devices, through Tailscale Serve (Phase 6, Part 6b; spec/12 §12.1).
//
// The server still listens on 127.0.0.1 only. When the owner turns this on, it opens a second
// local port, the "remote door", and that port is what the owner's `tailscale serve` command
// forwards to. Which door a request came in by is a fact about the socket, not about any header:
//
//   - the app's own port (the local door) is never forwarded to, so a request there is local. A
//     request there that carries a forwarding header is refused, in case Serve was pointed at the
//     wrong port: through Serve a device can send any `Host` it likes (Serve picks the site by the
//     TLS name, not by `Host`), but it cannot stop Serve adding `X-Forwarded-For`;
//   - a request at the remote door is remote, whatever it says about itself. It must name the one
//     address the owner set, and it gets nothing but a pairing screen until its device is paired.
//
// A paired device holds its own secret in a cookie the browser keeps to that exact host. The
// database holds only the secret's hash. The computer's session token is never given to a remote
// request: a paired device gets a token of its own, made from its secret and a key that changes at
// every start, so a restart costs the device one more request and nothing else.
//
// This file never runs a Tailscale command that changes anything. It reads `tailscale serve status`.
import { execFile } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context, Hono, Next } from 'hono';
import {
  APP_NAME,
  cleanDeviceName,
  DEVICE_COOKIE,
  DEVICE_COOKIE_MAX_AGE_S,
  issueCode,
  newPairingState,
  PAIRING_CODE_DIGITS,
  PAIRING_CODE_TRIES,
  parseRemoteAddress,
  readServeStatus,
  remoteOrigin,
  settlePairing,
  tryCode,
  withdrawCode,
  type PairedDeviceDto,
  type RemoteAccessDto,
  type RemoteSelfDto,
  type TailscaleLookDto,
} from '@pace/core';
import { asc, eq, pairedDevices, remoteAccess, stamp, type Db } from '@pace/db';

export type Door = 'local' | 'remote';

/** A paired device, as the request that named it is known for the rest of its way through the app. */
export interface PairedDevice {
  id: string;
  name: string;
  secretHash: string;
}

/** Something that can be cut off: the socket of a request that is still being answered. */
interface Closable {
  destroy(): void;
}

export type ServeStatusRead = { ok: true; json: unknown } | { ok: false; problem: string };

export interface RemoteOptions {
  db: Db;
  /** The local port of the remote door: what `tailscale serve` forwards to. */
  doorPort: number;
  /** The app's own port and the sandbox's, so a look at Tailscale can say when one of them is published by mistake. */
  appPort: number;
  sandboxPort?: number | null;
  /** Real time, not the app's learning clock. Tests pass their own. */
  now?: () => number;
  /** Tests pass their own reader. The real one runs `tailscale serve status --json` and changes nothing. */
  readServe?: () => Promise<ServeStatusRead>;
  /** Tests pass their own codes. */
  newCode?: () => string;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const sameText = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** How often a device's "last seen" is written, at most. */
const SEEN_EVERY_MS = 60_000;

const COOKIE_FLAGS = 'Path=/; HttpOnly; Secure; SameSite=Strict';

/** Runs `tailscale serve status --json`. Reading only. No shell, no window, and it is given five seconds. */
function readServeFromTailscale(): Promise<ServeStatusRead> {
  const candidates = ['tailscale', ...(process.platform === 'win32' && process.env.ProgramFiles ? [join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe')] : [])];
  const run = (index: number): Promise<ServeStatusRead> =>
    new Promise((resolve) => {
      execFile(candidates[index]!, ['serve', 'status', '--json'], { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        if (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            if (index + 1 < candidates.length) return resolve(run(index + 1));
            return resolve({ ok: false, problem: 'Tailscale was not found on this computer. Install it and sign in, then look again.' });
          }
          return resolve({ ok: false, problem: 'Tailscale did not answer. Check that it is running and signed in, then look again.' });
        }
        try {
          resolve({ ok: true, json: JSON.parse(stdout.trim() || '{}') });
        } catch {
          resolve({ ok: false, problem: 'Tailscale answered in a form PACE could not read. You can type the address instead.' });
        }
      });
    });
  return run(0);
}

export class RemoteAccess {
  private readonly db: Db;
  private readonly now: () => number;
  private readServe: () => Promise<ServeStatusRead>;
  private readonly newCode: () => string;
  readonly doorPort: number;
  private readonly appPort: number;
  private readonly sandboxPort: number | null;
  private readonly pairing = newPairingState();
  /** Changes at every start, so a device's token does too. Never stored. */
  private readonly key = randomBytes(32);
  private cfg: { enabled: boolean; host: string | null } | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly inFlight = new Map<string, Set<Closable>>();
  private readonly seenWritten = new Map<string, number>();
  private doorState: { door: RemoteAccessDto['door']; error: string | null } = { door: 'closed', error: null };

  constructor(options: RemoteOptions) {
    this.db = options.db;
    this.now = options.now ?? Date.now;
    this.readServe = options.readServe ?? readServeFromTailscale;
    this.newCode = options.newCode ?? (() => String(randomInt(0, 10 ** PAIRING_CODE_DIGITS)).padStart(PAIRING_CODE_DIGITS, '0'));
    this.doorPort = options.doorPort;
    this.appPort = options.appPort;
    this.sandboxPort = options.sandboxPort ?? null;
  }

  // ---- The setting ----

  /** Off, with no address, until the owner says otherwise. */
  config(): { enabled: boolean; host: string | null } {
    if (!this.cfg) {
      const row = this.db.select().from(remoteAccess).where(eq(remoteAccess.id, 'default')).get();
      this.cfg = { enabled: row?.enabled ?? false, host: row?.host ?? null };
    }
    return this.cfg;
  }

  private save(next: { enabled: boolean; host: string | null }): void {
    const now = this.now();
    this.db
      .insert(remoteAccess)
      .values({ id: 'default', createdAt: now, updatedAt: now, ...next })
      .onConflictDoUpdate({ target: remoteAccess.id, set: { ...next, updatedAt: now } })
      .run();
    this.cfg = next;
    for (const tell of this.listeners) tell();
  }

  /**
   * Changes the setting, the address, or both, in one step: everything asked for has been checked by the
   * caller before any of it is kept, so a request that is refused changes nothing.
   */
  change(next: { enabled?: boolean; host?: string | null }): void {
    const now = this.config();
    const enabled = next.enabled ?? now.enabled;
    // Turning it off withdraws a waiting code. Paired devices stay paired: they simply cannot reach anything.
    if (!enabled) withdrawCode(this.pairing);
    this.save({ enabled, host: next.host === undefined ? now.host : next.host });
  }

  /** Called when the setting changes, so the listener for the remote door can be opened or closed. */
  onChange(tell: () => void): () => void {
    this.listeners.add(tell);
    return () => this.listeners.delete(tell);
  }

  /** The server reports whether the remote door is listening. */
  reportDoor(door: RemoteAccessDto['door'], error: string | null = null): void {
    this.doorState = { door, error };
  }

  // ---- Pairing ----

  issue(name: string) {
    return issueCode(this.pairing, name, this.newCode(), this.now());
  }

  withdraw(): void {
    withdrawCode(this.pairing);
  }

  /** One try at the code from a device at the remote door. A right code makes the device and its cookie. */
  pair(typed: string): { outcome: 'paired'; cookie: string; device: PairedDevice } | { outcome: 'refused' } | { outcome: 'paused'; until: number } {
    const result = tryCode(this.pairing, typed, this.now());
    if (result.outcome !== 'paired') return result;
    const secret = randomBytes(32).toString('base64url');
    const meta = stamp(this.now());
    const device: PairedDevice = { id: meta.id, name: result.name, secretHash: sha256(secret) };
    this.db.insert(pairedDevices).values({ ...meta, name: device.name, secretHash: device.secretHash, lastSeenAt: meta.createdAt }).run();
    return { outcome: 'paired', cookie: this.cookie(`${device.id}.${secret}`), device };
  }

  // ---- Devices ----

  private cookie(value: string): string {
    return `${DEVICE_COOKIE}=${value}; Max-Age=${DEVICE_COOKIE_MAX_AGE_S}; ${COOKIE_FLAGS}`;
  }

  /** The cookie that takes the device's secret away again. */
  readonly clearCookie = `${DEVICE_COOKIE}=; Max-Age=0; ${COOKIE_FLAGS}`;

  private cookieValue(header: string | undefined): string | null {
    if (!header) return null;
    for (const part of header.split(';')) {
      const eqAt = part.indexOf('=');
      if (eqAt !== -1 && part.slice(0, eqAt).trim() === DEVICE_COOKIE) return part.slice(eqAt + 1).trim();
    }
    return null;
  }

  /** The paired device a request's cookie names, or null. Looked up every time, so a removed device is refused on its next request. */
  authenticate(cookieHeader: string | undefined): PairedDevice | null {
    const value = this.cookieValue(cookieHeader);
    const m = value ? /^([0-9A-Z]{26})\.([A-Za-z0-9_-]{43})$/.exec(value) : null;
    if (!m) return null;
    const row = this.db.select().from(pairedDevices).where(eq(pairedDevices.id, m[1]!)).get();
    if (!row || !sameText(sha256(m[2]!), row.secretHash)) return null;
    // The server keeps the cookie's lifetime too: a device not seen for that long is refused, whatever the
    // browser kept, and must be paired again.
    const lastSeen = row.lastSeenAt ?? row.createdAt;
    if (this.now() - lastSeen >= DEVICE_COOKIE_MAX_AGE_S * 1000) return null;
    return { id: row.id, name: row.name, secretHash: row.secretHash };
  }

  /** The same cookie again with its time started over, for a device that is here now. */
  renewedCookie(cookieHeader: string | undefined): string | null {
    const value = this.cookieValue(cookieHeader);
    return value ? this.cookie(value) : null;
  }

  /** The token this device sends with every call. It is not the computer's, and it changes when the server restarts. */
  tokenFor(device: PairedDevice): string {
    return createHmac('sha256', this.key).update(`${device.id}.${device.secretHash}`).digest('hex');
  }

  tokenMatches(device: PairedDevice, token: string | undefined): boolean {
    return typeof token === 'string' && sameText(token, this.tokenFor(device));
  }

  /** Notes that the device was here, at most once a minute. */
  seen(device: PairedDevice): void {
    const now = this.now();
    if (now - (this.seenWritten.get(device.id) ?? 0) < SEEN_EVERY_MS) return;
    this.seenWritten.set(device.id, now);
    this.db.update(pairedDevices).set({ lastSeenAt: now, updatedAt: now }).where(eq(pairedDevices.id, device.id)).run();
  }

  /** Remembers the connection of a request that is being answered, so removing the device can cut it. */
  hold(deviceId: string, connection: Closable, done: (release: () => void) => void): void {
    const set = this.inFlight.get(deviceId) ?? new Set<Closable>();
    this.inFlight.set(deviceId, set);
    set.add(connection);
    done(() => {
      set.delete(connection);
      if (set.size === 0 && this.inFlight.get(deviceId) === set) this.inFlight.delete(deviceId);
    });
  }

  devices(): PairedDeviceDto[] {
    return this.db
      .select()
      .from(pairedDevices)
      .orderBy(asc(pairedDevices.createdAt), asc(pairedDevices.id))
      .all()
      .map((d) => ({ id: d.id, name: d.name, pairedAt: d.createdAt, lastSeenAt: d.lastSeenAt }));
  }

  rename(id: string, name: string): boolean {
    return this.db.update(pairedDevices).set({ name, updatedAt: this.now() }).where(eq(pairedDevices.id, id)).run().changes > 0;
  }

  /**
   * Removes a device at once: its row goes, and anything still being sent to it is cut off.
   * `except`: the connection of the request that asked, when the device is removing itself, so it can be answered.
   */
  remove(id: string, except?: Closable): boolean {
    const removed = this.db.delete(pairedDevices).where(eq(pairedDevices.id, id)).run().changes > 0;
    this.seenWritten.delete(id);
    for (const connection of this.inFlight.get(id) ?? []) if (connection !== except) connection.destroy();
    this.inFlight.delete(id);
    return removed;
  }

  // ---- What the computer's window is told ----

  dto(): RemoteAccessDto {
    const now = this.now();
    settlePairing(this.pairing, now);
    const { enabled, host } = this.config();
    const live = this.pairing.live;
    return {
      enabled,
      host,
      address: host ? remoteOrigin(host) : null,
      doorPort: this.doorPort,
      door: enabled ? this.doorState.door : 'closed',
      doorError: enabled ? this.doorState.error : null,
      devices: this.devices(),
      pairing: live ? { code: live.code, name: live.name, expiresAt: live.expiresAt, triesLeft: PAIRING_CODE_TRIES - live.wrong } : null,
      pausedUntil: this.pairing.pausedUntil,
      lastCodeEnd: this.pairing.lastEnd,
      now,
    };
  }

  /** Tests only: what a look at Tailscale finds from now on, in place of asking Tailscale. */
  readServeWith(read: () => Promise<ServeStatusRead>): void {
    this.readServe = read;
  }

  async look(): Promise<TailscaleLookDto> {
    const read = await this.readServe();
    if (!read.ok) return { ok: false, problem: read.problem, look: null };
    return { ok: true, problem: null, look: readServeStatus(read.json, { door: this.doorPort, app: this.appPort, sandbox: this.sandboxPort ?? -1 }) };
  }
}

// ---- The request boundary ----

const requests = new WeakMap<Context, { door: Door; device: PairedDevice | null }>();

/** Which door a request came in by. Decided from the listener it arrived on, never from a header. */
export const doorOf = (c: Context): Door => ((c.env as { door?: unknown } | undefined)?.door === 'remote' ? 'remote' : 'local');
export const isRemote = (c: Context): boolean => doorOf(c) === 'remote';
/** The paired device behind a request at the remote door, once the guard has let it through. */
export const deviceOf = (c: Context): PairedDevice | null => requests.get(c)?.device ?? null;

/**
 * Headers a reverse proxy adds. Tailscale Serve sets the first three on everything it forwards and
 * removes whatever the device sent under those names, so a forwarded request cannot arrive without
 * them. Nothing the app's own window sends carries any of them.
 */
const FORWARDED_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'tailscale-user-login', 'tailscale-user-name', 'tailscale-funnel-request', 'tailscale-headers-info'];
export const isForwarded = (c: Context): boolean => FORWARDED_HEADERS.some((name) => c.req.header(name) !== undefined);

/** What an unpaired device may ask of the API: whether it is paired, and one try at a code. */
const isPairingCall = (c: Context): boolean =>
  (c.req.method === 'GET' && c.req.path === '/api/remote/pairing') || (c.req.method === 'POST' && c.req.path === '/api/remote/pair');
/** Calls that need no session token: the same two, at the remote door only. */
export const needsNoToken = (c: Context): boolean => isRemote(c) && isPairingCall(c);

/**
 * What a paired device may not do, because it belongs to the computer: everything about remote
 * access itself (but leaving, and its own name), the AI engine's settings and keys (they name a
 * program to run, or a secret), the queue that runs lesson code in a sandbox this device does not have, and the test hooks.
 * A route added later that takes a folder, a file path or a program belongs in this list.
 */
export const REMOTE_LOCAL_ONLY: Array<{ method?: string; path: RegExp }> = [
  { path: /^\/api\/remote(?:\/(?!self$|forget$|pairing$|pair$).*)?$/ },
  { method: 'PUT', path: /^\/api\/engine\/(?:config|key)$/ },
  { path: /^\/api\/code-checks(?:\/.*)?$/ },
  // Backups name a folder on the computer. Their routes refuse a device by themselves too (`fromThisComputer`).
  { path: /^\/api\/backups(?:\/.*)?$/ },
  // The installed app's shell asks these of its own server; a sample reminder is shown at the computer.
  { path: /^\/api\/desktop\/(?:poll|reminder\/sample)$/ },
  { path: /^\/api\/test(?:\/.*)?$/ },
  // The prompts steer every profile's lessons and grading, and the grader check is the owner's own.
  { method: 'PUT', path: /^\/api\/prompts\// },
  { method: 'DELETE', path: /^\/api\/prompts\// },
  { method: 'POST', path: /^\/api\/owner-marks(?:\/.*)?$/ },
];
const localOnly = (c: Context): boolean => REMOTE_LOCAL_ONLY.some((rule) => (!rule.method || rule.method === c.req.method) && rule.path.test(c.req.path));

/** The few files an unpaired device is given: the pairing screen and what a home-screen icon needs. Nothing of the app itself. */
const PAIRING_FILES: Record<string, string> = {
  '/pair/pair.js': 'text/javascript; charset=utf-8',
  '/pair/pair.css': 'text/css; charset=utf-8',
  '/manifest.webmanifest': 'application/manifest+json; charset=utf-8',
  '/icon-192.png': 'image/png',
  '/icon-512.png': 'image/png',
  '/icon-maskable-512.png': 'image/png',
  '/apple-touch-icon.png': 'image/png',
};
const PAIRING_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function pairingFile(c: Context, webDist: string | undefined, pageOnly = false): Response {
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Cache-Control', 'no-store');
  if (!webDist) return c.text('The web app has not been built yet. Run "pnpm build".', 503);
  const type = pageOnly ? undefined : PAIRING_FILES[c.req.path];
  const file = type ? join(webDist, ...c.req.path.split('/').filter(Boolean)) : join(webDist, 'pair', 'pair.html');
  if (!existsSync(file)) return c.text('Not found.', 404);
  c.header('Content-Type', type ?? 'text/html; charset=utf-8');
  if (!type) c.header('Content-Security-Policy', PAIRING_CSP);
  return c.body(readFileSync(file));
}

export interface RemoteGuardOptions {
  webDist?: string;
  onActivity?: () => void;
}

/**
 * Everything that arrives at the remote door passes here first. In order: the setting must be on
 * and an address set; the request must not come from the public internet; it must name exactly
 * that address, from that origin; then it is either a paired device's, or it gets the pairing
 * screen and the two pairing calls and nothing else.
 */
export async function remoteGuard(remote: RemoteAccess, c: Context, next: Next, options: RemoteGuardOptions): Promise<Response | void> {
  const { enabled, host } = remote.config();
  if (!enabled || !host) return c.json({ error: 'This copy of PACE is not open to other devices.' }, 403);
  // Tailscale Funnel is the public internet. Serve marks such a request itself; a device cannot remove the mark.
  if (c.req.header('tailscale-funnel-request') !== undefined) return c.json({ error: 'PACE does not answer requests from the public internet.' }, 403);
  if ((c.req.header('host') ?? '').toLowerCase() !== host) return c.json({ error: 'Forbidden host.' }, 403);
  const origin = c.req.header('origin');
  if (origin && origin !== remoteOrigin(host)) return c.json({ error: 'Forbidden origin.' }, 403);
  // Another port of the same name is "same-site" to a browser, and is still not this app.
  const site = c.req.header('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') {
    // A link to a page of the app, followed from another site. The browser holds the device's cookie back on such
    // a request, so nobody is known yet. It gets the pairing screen, which any device on the tailnet may have; that
    // page then asks from its own origin whether the device is paired, and opens the app if it is.
    const followedLink = c.req.method === 'GET' && !c.req.path.startsWith('/api/') && c.req.header('sec-fetch-mode') === 'navigate' && c.req.header('sec-fetch-dest') === 'document';
    return followedLink ? pairingFile(c, options.webDist, true) : c.json({ error: 'Cross-site requests are not allowed.' }, 403);
  }

  const device = remote.authenticate(c.req.header('cookie'));
  requests.set(c, { door: 'remote', device });
  if (!device) {
    if (isPairingCall(c)) return next();
    if (c.req.path.startsWith('/api/')) return c.json({ error: 'This device is not paired with PACE.', code: 'unpaired' }, 401);
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return pairingFile(c, options.webDist);
    return c.json({ error: 'This device is not paired with PACE.', code: 'unpaired' }, 401);
  }

  options.onActivity?.();
  remote.seen(device);
  const bindings = c.env as { incoming?: { socket?: Closable }; outgoing?: { once(event: 'close', listener: () => void): unknown } } | undefined;
  const socket = bindings?.incoming?.socket;
  const outgoing = bindings?.outgoing;
  if (socket && outgoing) remote.hold(device.id, socket, (release) => outgoing.once('close', release));
  if (localOnly(c)) return c.json({ error: 'That can only be done at the computer PACE runs on.', code: 'local_only' }, 403);
  await next();
  // What a device is sent stays out of its browser's cache: the learner's data is kept on the computer only.
  if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'no-store');
}

// ---- Routes ----

export function registerRemoteRoutes(app: Hono, remote: RemoteAccess): void {
  const atComputer = (c: Context): Response | null => (isRemote(c) ? c.json({ error: 'That can only be done at the computer PACE runs on.', code: 'local_only' }, 403) : null);
  const notHere = (c: Context) => c.json({ error: 'Not found.' }, 404);

  // -- At the computer --
  app.get('/api/remote', (c) => atComputer(c) ?? c.json(remote.dto()));

  app.put('/api/remote', async (c) => {
    const refused = atComputer(c);
    if (refused) return refused;
    const body = (await c.req.json().catch(() => null)) as { enabled?: unknown; address?: unknown } | null;
    if (!body || typeof body !== 'object') return c.json({ error: 'Nothing to change.' }, 400);
    // Everything asked for is checked first. Only then is any of it kept, in one step.
    const next: { enabled?: boolean; host?: string | null } = {};
    if (body.address !== undefined) {
      if (body.address === null || body.address === '') next.host = null;
      else {
        if (typeof body.address !== 'string') return c.json({ error: 'The address must be text.' }, 400);
        const parsed = parseRemoteAddress(body.address);
        if (!parsed.ok) return c.json({ error: parsed.error }, 400);
        next.host = parsed.host;
      }
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return c.json({ error: 'On or off.' }, 400);
      next.enabled = body.enabled;
    }
    if (next.enabled === undefined && next.host === undefined) return c.json({ error: 'Nothing to change.' }, 400);
    remote.change(next);
    return c.json(remote.dto());
  });

  app.get('/api/remote/tailscale', async (c) => atComputer(c) ?? c.json(await remote.look()));

  app.post('/api/remote/code', async (c) => {
    const refused = atComputer(c);
    if (refused) return refused;
    const { enabled, host } = remote.config();
    if (!enabled || !host) return c.json({ error: 'Turn this on and set the address first.' }, 409);
    const name = cleanDeviceName(((await c.req.json().catch(() => null)) as { name?: unknown } | null)?.name);
    if (!name) return c.json({ error: 'Give the device a name first, like “My phone”.' }, 400);
    const issued = remote.issue(name);
    if (!issued.ok) return c.json({ error: 'Pairing is paused after too many wrong codes. Try again in a few minutes.', pausedUntil: issued.pausedUntil }, 429);
    return c.json(remote.dto(), 201);
  });

  app.delete('/api/remote/code', (c) => {
    const refused = atComputer(c);
    if (refused) return refused;
    remote.withdraw();
    return c.json(remote.dto());
  });

  app.patch('/api/remote/devices/:id', async (c) => {
    const refused = atComputer(c);
    if (refused) return refused;
    const name = cleanDeviceName(((await c.req.json().catch(() => null)) as { name?: unknown } | null)?.name);
    if (!name) return c.json({ error: 'Give the device a name.' }, 400);
    if (!remote.rename(c.req.param('id'), name)) return c.json({ error: 'No such device.' }, 404);
    return c.json(remote.dto());
  });

  app.delete('/api/remote/devices/:id', (c) => {
    const refused = atComputer(c);
    if (refused) return refused;
    if (!remote.remove(c.req.param('id'))) return c.json({ error: 'No such device.' }, 404);
    return c.json(remote.dto());
  });

  // -- From a device, at the remote door only --
  app.get('/api/remote/pairing', (c) => {
    if (!isRemote(c)) return notHere(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ paired: deviceOf(c) !== null, appName: APP_NAME });
  });

  app.post('/api/remote/pair', async (c) => {
    if (!isRemote(c)) return notHere(c);
    c.header('Cache-Control', 'no-store');
    // A device that is already paired has nothing to try a code for, and may not spend the tries of one.
    if (deviceOf(c)) return c.json({ ok: true });
    const typed = ((await c.req.json().catch(() => null)) as { code?: unknown } | null)?.code;
    const result = remote.pair(typeof typed === 'string' ? typed.slice(0, 64) : '');
    if (result.outcome === 'paused') return c.json({ error: 'Too many wrong codes. Pairing is paused for a few minutes.', code: 'paused' }, 429);
    // One answer for a wrong code, an old one and none at all: a device is not told which.
    if (result.outcome === 'refused') return c.json({ error: 'That code did not work.', code: 'refused' }, 403);
    c.header('Set-Cookie', result.cookie);
    return c.json({ ok: true });
  });

  app.get('/api/remote/self', (c) => {
    const device = deviceOf(c);
    if (!device) return notHere(c);
    const body: RemoteSelfDto = { deviceName: device.name };
    return c.json(body);
  });

  /** "Stop using PACE on this device": the device removes itself. */
  app.post('/api/remote/forget', (c) => {
    const device = deviceOf(c);
    if (!device) return notHere(c);
    c.header('Set-Cookie', remote.clearCookie);
    remote.remove(device.id, (c.env as { incoming?: { socket?: Closable } } | undefined)?.incoming?.socket);
    return c.json({ ok: true });
  });
}
