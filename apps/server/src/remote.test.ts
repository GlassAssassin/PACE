// The request boundary of "Use PACE on my other devices" (Phase 6, Part 6b). Every test here builds
// the real app and asks it things by one of its two doors. The door is the third argument of
// `app.request`: the same value the server's second listener attaches to what arrives on it. No test
// touches Tailscale; what it would report is handed in.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { DEVICE_COOKIE, PAIRING_CODE_TRIES, PAIRING_CODE_TTL_MS, PAIRING_PAUSE_MS, resolvePaths } from '@pace/core';
import { engineConfig, eq, pairedDevices, remoteAccess } from '@pace/db';
import { createApp } from './app';
import { RemoteAccess, type ServeStatusRead } from './remote';
import { createServices, type Services } from './services';

// Keys are sealed by Windows PowerShell, which the app gives 30 seconds to answer; on a busy computer it can need many of them.
vi.setConfig({ testTimeout: 90_000 });

const PORT = 5317;
const DOOR = 5319;
const SANDBOX = 'http://127.0.0.1:5318';
const HOST = 'desk.example-net.ts.net:10000';
const ORIGIN = `https://${HOST}`;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));

let services: Services;
let app: Hono;
let remote: RemoteAccess;
let webDist: string;
const clock = { t: 1_800_000_000_000 };
let codes: string[];
let serve: ServeStatusRead;
/** Every body the remote door has sent in this test, to look through for things that must never be in one. */
let remoteBodies: string[];

type Loose = Omit<Response, 'json'> & { json(): Promise<any> };
interface Ask extends RequestInit {
  token?: string | null;
  host?: string;
  origin?: string;
  cookie?: string | null;
}

const build = (init: Ask, defaults: { host: string; token: string | null }): Headers => {
  const headers = new Headers(init.headers);
  headers.set('host', init.host ?? defaults.host);
  if (init.origin) headers.set('origin', init.origin);
  const token = init.token === undefined ? defaults.token : init.token;
  if (token !== null) headers.set('x-pace-token', token);
  if (init.cookie) headers.set('cookie', init.cookie);
  if (init.body) headers.set('content-type', 'application/json');
  return headers;
};

/** A request at the computer: straight to the app's own port. */
const atComputer = (path: string, init: Ask = {}): Promise<Loose> =>
  Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers: build(init, { host: `127.0.0.1:${PORT}`, token: services.token }) })) as Promise<Loose>;

/** A request that came in by the remote door, with the headers Tailscale Serve puts on what it forwards. */
const throughDoor = async (path: string, init: Ask = {}, application: Hono = app): Promise<Loose> => {
  const headers = build(init, { host: HOST, token: null });
  if (!headers.has('x-forwarded-for')) headers.set('x-forwarded-for', '100.64.0.7');
  if (!headers.has('x-forwarded-host')) headers.set('x-forwarded-host', headers.get('host')!);
  if (!headers.has('x-forwarded-proto')) headers.set('x-forwarded-proto', 'https');
  const res = await application.request(`http://127.0.0.1:${DOOR}${path}`, { ...init, headers }, { door: 'remote' });
  remoteBodies.push(await res.clone().text());
  remoteBodies.push(JSON.stringify([...res.headers]));
  return res as Loose;
};

const turnOn = async (): Promise<void> => {
  expect((await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify({ enabled: true, address: ORIGIN }) })).status).toBe(200);
};

/** Shows a code at the computer and uses it from a device. Returns what the device then holds. */
const pair = async (name = 'My phone', code = '12345678'): Promise<{ cookie: string; token: string; id: string }> => {
  codes.push(code);
  expect((await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name }) })).status).toBe(201);
  const res = await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code }) });
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
  const session = await (await throughDoor('/api/session', { cookie })).json();
  return { cookie, token: session.token, id: cookie.slice(DEVICE_COOKIE.length + 1).split('.')[0]! };
};

const makeRemote = (): RemoteAccess =>
  new RemoteAccess({ db: services.db, doorPort: DOOR, appPort: PORT, sandboxPort: 5318, now: () => clock.t, newCode: () => codes.shift() ?? '00000001', readServe: () => Promise.resolve(serve) });

beforeEach(() => {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-remote-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'computer-token' });
  services.db.update(engineConfig).set({ adapter: 'mock' }).where(eq(engineConfig.id, 'default')).run();
  // A built web app that is only a few marked files, so a test can tell exactly which one it was given.
  webDist = mkdtempSync(join(tmpdir(), 'pace-remote-web-'));
  mkdirSync(join(webDist, 'pair'));
  mkdirSync(join(webDist, 'assets'));
  writeFileSync(join(webDist, 'index.html'), '<!doctype html><title>THE-APP-SHELL</title>');
  writeFileSync(join(webDist, 'assets', 'app.js'), 'console.log("THE-APP-CODE")');
  writeFileSync(join(webDist, 'pair', 'pair.html'), '<!doctype html><title>THE-PAIRING-SCREEN</title>');
  writeFileSync(join(webDist, 'pair', 'pair.js'), '// pairing script');
  writeFileSync(join(webDist, 'pair', 'pair.css'), '/* pairing style */');
  writeFileSync(join(webDist, 'manifest.webmanifest'), '{"name":"PACE"}');
  writeFileSync(join(webDist, 'icon-192.png'), 'png');
  writeFileSync(join(webDist, 'logo.png'), 'png');
  codes = [];
  serve = { ok: true, json: {} };
  remoteBodies = [];
  clock.t = 1_800_000_000_000;
  remote = makeRemote();
  app = createApp({ launchSecret: null, services, port: PORT, webDist, sandboxOrigin: SANDBOX, remote, testClock: true });
});
afterEach(() => services.close());

describe('off, which is how it starts', () => {
  it('is off, with no address, no device and no code', async () => {
    const state = await (await atComputer('/api/remote')).json();
    expect(state).toMatchObject({ enabled: false, host: null, address: null, door: 'closed', devices: [], pairing: null, doorPort: DOOR });
    expect(services.db.select().from(remoteAccess).all()).toHaveLength(0);
  });

  it('answers the computer exactly as before: its own token, its sandbox, and no word of remote', async () => {
    const session = await (await atComputer('/api/session', { token: null })).json();
    expect(session).toEqual({ token: 'computer-token', appName: 'PACE', version: 'test', sandboxOrigin: SANDBOX });
    expect((await atComputer('/api/profiles')).status).toBe(200);
    expect((await atComputer('/')).headers.get('content-security-policy')).toContain(`frame-src ${SANDBOX}`);
  });

  it('refuses everything at the remote door, whatever it names', async () => {
    for (const path of ['/', '/api/session', '/api/remote/pairing', '/health', '/pair/pair.js']) expect((await throughDoor(path)).status, path).toBe(403);
    expect((await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '12345678' }) })).status).toBe(403);
    expect((await throughDoor('/api/session', { host: `127.0.0.1:${PORT}`, token: 'computer-token' })).status).toBe(403);
  });

  it('does not take the remote address at the computer’s own port', async () => {
    expect((await atComputer('/api/session', { host: HOST, token: null })).status).toBe(403);
    expect((await atComputer('/api/session', { origin: ORIGIN, token: null })).status).toBe(403);
  });

  it('will not show a pairing code while it is off or has no address', async () => {
    expect((await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Phone' }) })).status).toBe(409);
    await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify({ enabled: true }) });
    expect((await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Phone' }) })).status).toBe(409);
    // On, but with no address set: the door still answers nothing.
    expect((await throughDoor('/')).status).toBe(403);
  });
});

describe('the one address', () => {
  it('refuses an address that is not one exact Tailscale name', async () => {
    for (const address of ['http://desk.example-net.ts.net:10000', 'https://*.example-net.ts.net', 'https://evil.example', 'https://192.168.1.20', 'https://desk.example-net.ts.net/x', 7]) {
      const res = await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify({ address }) });
      expect(res.status, String(address)).toBe(400);
    }
    expect((await (await atComputer('/api/remote')).json()).host).toBeNull();
  });

  it('answers at the address the owner set, and at no other name, port or spelling of it', async () => {
    await turnOn();
    expect((await throughDoor('/')).status).toBe(200);
    for (const host of [
      'desk.example-net.ts.net', // the same name on another port (443)
      'desk.example-net.ts.net:8443',
      'other.example-net.ts.net:10000', // another machine of the tailnet
      'desk.example-net.ts.net:10000.evil.example',
      'evil.example:10000',
      `127.0.0.1:${PORT}`,
      `127.0.0.1:${DOOR}`,
      `localhost:${DOOR}`,
      '',
    ]) {
      expect((await throughDoor('/', { host })).status, host).toBe(403);
      expect((await throughDoor('/api/session', { host })).status, host).toBe(403);
    }
  });

  it('changes nothing when any part of a change is refused', async () => {
    await turnOn();
    let told = 0;
    remote.onChange(() => told++);
    for (const body of [{ address: 'https://other.example-net.ts.net:10000', enabled: 'yes' }, { enabled: false, address: 'http://plain.example-net.ts.net' }, { enabled: false, address: 7 }, {}, { something: 'else' }]) {
      expect((await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify(body) })).status, JSON.stringify(body)).toBe(400);
    }
    expect(await (await atComputer('/api/remote')).json()).toMatchObject({ enabled: true, host: HOST });
    expect(told).toBe(0);
    expect((await throughDoor('/')).status).toBe(200);
    // A change that is accepted is kept once, and said once.
    expect((await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify({ enabled: false, address: 'https://other.example-net.ts.net:10000' }) })).status).toBe(200);
    expect(told).toBe(1);
  });

  it('stops answering at the old address when the owner changes it or clears it', async () => {
    await turnOn();
    await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify({ address: 'https://desk.example-net.ts.net:8443' }) });
    expect((await throughDoor('/')).status).toBe(403);
    expect((await throughDoor('/', { host: 'desk.example-net.ts.net:8443' })).status).toBe(200);
    await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify({ address: null }) });
    expect((await throughDoor('/', { host: 'desk.example-net.ts.net:8443' })).status).toBe(403);
  });
});

describe('before pairing', () => {
  beforeEach(turnOn);

  it('gives no token and no data', async () => {
    const session = await throughDoor('/api/session');
    expect(session.status).toBe(401);
    expect(await session.json()).toEqual({ error: 'This device is not paired with PACE.', code: 'unpaired' });
    for (const path of ['/api/profiles', '/api/ping', '/api/engine', '/api/calls', '/api/jobs', '/api/jobs/stream', '/api/skills', '/api/today?mode=standard&minutes=20', '/api/remote', '/api/remote/self', '/api/devices/abcdefgh']) {
      expect((await throughDoor(path)).status, path).toBe(401);
    }
    expect((await throughDoor('/api/profiles', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ displayName: 'X' }) })).status).toBe(401);
    expect(remoteBodies.join('\n')).not.toContain('computer-token');
  });

  it('does not take the computer’s own token, a made-up cookie, or another device’s id', async () => {
    expect((await throughDoor('/api/profiles', { token: 'computer-token' })).status).toBe(401);
    expect((await throughDoor('/api/session', { token: 'computer-token' })).status).toBe(401);
    for (const cookie of [`${DEVICE_COOKIE}=`, `${DEVICE_COOKIE}=x`, `${DEVICE_COOKIE}=01ARZ3NDEKTSV4RRFFQ69G5FAV.${'a'.repeat(43)}`, `pace-device=01ARZ3NDEKTSV4RRFFQ69G5FAV.${'a'.repeat(43)}`]) {
      expect((await throughDoor('/api/session', { cookie })).status, cookie).toBe(401);
    }
  });

  it('gives the pairing screen for every page, and never the app', async () => {
    for (const path of ['/', '/settings/devices', '/lessons/abc', '/index.html', '/assets/app.js', '/logo.png', '/health', '/models/anything', '/pair/pair.html', '/%2e%2e/index.html']) {
      const res = await throughDoor(path);
      const text = await res.text();
      expect(res.status, path).toBe(200);
      expect(text, path).toContain('THE-PAIRING-SCREEN');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    }
    expect(remoteBodies.join('\n')).not.toContain('THE-APP');
    // The few files the pairing screen itself needs, and what a home-screen icon needs.
    expect(await (await throughDoor('/pair/pair.js')).text()).toBe('// pairing script');
    expect((await throughDoor('/pair/pair.css')).headers.get('content-type')).toContain('text/css');
    expect((await throughDoor('/manifest.webmanifest')).headers.get('content-type')).toContain('application/manifest+json');
    expect((await throughDoor('/icon-192.png')).headers.get('content-type')).toBe('image/png');
    // Anything that is not a read gets nothing at all.
    expect((await throughDoor('/', { method: 'POST', origin: ORIGIN })).status).toBe(401);
  });

  it('says only that this device is not paired', async () => {
    expect(await (await throughDoor('/api/remote/pairing')).json()).toEqual({ paired: false, appName: 'PACE' });
  });
});

describe('pairing', () => {
  beforeEach(turnOn);

  it('pairs a device with the code shown at the computer, once', async () => {
    codes.push('24681357');
    const shown = await (await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: '  My   phone ' }) })).json();
    expect(shown.pairing).toMatchObject({ code: '24681357', name: 'My phone', expiresAt: clock.t + PAIRING_CODE_TTL_MS, triesLeft: PAIRING_CODE_TRIES });

    const res = await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '2468 1357' }) });
    expect(res.status).toBe(200);
    const set = res.headers.get('set-cookie')!;
    // A cookie the browser keeps to this exact host, sends over HTTPS only, hides from scripts, and never sends from another site.
    expect(set).toMatch(new RegExp(`^${DEVICE_COOKIE}=[0-9A-Z]{26}\\.[A-Za-z0-9_-]{43}; Max-Age=\\d+; Path=/; HttpOnly; Secure; SameSite=Strict$`));
    expect(set.toLowerCase()).not.toContain('domain');
    const cookie = set.split(';')[0]!;

    // The database holds the hash of the secret, never the secret.
    const row = services.db.select().from(pairedDevices).all()[0]!;
    expect(row.name).toBe('My phone');
    expect(cookie).not.toContain(row.secretHash);
    expect(JSON.stringify(row)).not.toContain(cookie.split('.')[1]!);

    // The code is gone: a second device cannot use it.
    expect((await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '24681357' }) })).status).toBe(403);
    const state = await (await atComputer('/api/remote')).json();
    expect(state.pairing).toBeNull();
    expect(state.lastCodeEnd).toBe('used');
    expect(state.devices).toHaveLength(1);
    expect(state.devices[0]).toMatchObject({ name: 'My phone', pairedAt: clock.t, lastSeenAt: clock.t });
    expect(await (await throughDoor('/api/remote/pairing', { cookie })).json()).toEqual({ paired: true, appName: 'PACE' });
  });

  it('refuses a code after five minutes', async () => {
    codes.push('11112222');
    await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Phone' }) });
    clock.t += PAIRING_CODE_TTL_MS;
    const res = await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '11112222' }) });
    expect(res.status).toBe(403);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect((await (await atComputer('/api/remote')).json()).lastCodeEnd).toBe('expired');
  });

  it('counts wrong codes, cancels the code at the fifth, and gives the same answer whether a code is waiting or not', async () => {
    const none = await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '11112222' }) });
    codes.push('11112222');
    await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Phone' }) });
    const wrong = await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '00000000' }) });
    expect([none.status, wrong.status]).toEqual([403, 403]);
    expect(await wrong.json()).toEqual(await none.json());
    expect((await (await atComputer('/api/remote')).json()).pairing.triesLeft).toBe(PAIRING_CODE_TRIES - 1);
    for (let i = 1; i < PAIRING_CODE_TRIES; i++) await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: 'nonsense' }) });
    // The right code, too late.
    expect((await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '11112222' }) })).status).toBe(403);
    const state = await (await atComputer('/api/remote')).json();
    expect(state).toMatchObject({ pairing: null, lastCodeEnd: 'cancelled', devices: [] });
  });

  it('pauses pairing after fifteen wrong codes: no code works and none can be shown until it ends', async () => {
    for (let n = 0; n < 3; n++) {
      await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Phone' }) });
      for (let i = 0; i < PAIRING_CODE_TRIES; i++) await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '99999999' }) });
    }
    expect((await (await atComputer('/api/remote')).json()).pausedUntil).toBe(clock.t + PAIRING_PAUSE_MS);
    expect((await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Phone' }) })).status).toBe(429);
    expect((await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '00000001' }) })).status).toBe(429);
    clock.t += PAIRING_PAUSE_MS;
    await pair('Phone', '31415926');
  });

  it('needs a name for the device, and takes a code only at the remote door', async () => {
    expect((await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: '   ' }) })).status).toBe(400);
    codes.push('12345678');
    await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Phone' }) });
    // At the computer's own port there is no pairing call at all.
    expect((await atComputer('/api/remote/pair', { method: 'POST', body: JSON.stringify({ code: '12345678' }) })).status).toBe(404);
    expect((await atComputer('/api/remote/pairing')).status).toBe(404);
    expect((await (await atComputer('/api/remote')).json()).pairing.triesLeft).toBe(PAIRING_CODE_TRIES);
  });

  it('lets the owner cancel a waiting code, and turning the setting off cancels it too', async () => {
    codes.push('12345678', '87654321');
    await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Phone' }) });
    expect((await (await atComputer('/api/remote/code', { method: 'DELETE' })).json()).pairing).toBeNull();
    expect((await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '12345678' }) })).status).toBe(403);
    await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Phone' }) });
    await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify({ enabled: false }) });
    await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify({ enabled: true }) });
    expect((await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '87654321' }) })).status).toBe(403);
  });

  it('never sends the pairing code, or any word of the other devices, through the remote door', async () => {
    const phone = await pair('First phone', '13572468');
    codes.push('86427531');
    await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Second tablet' }) });
    // An unpaired device, and a paired one with its own token, ask everything there is to ask about pairing.
    const asks: Array<[string, string]> = [
      ['GET', '/api/remote'],
      ['PUT', '/api/remote'],
      ['GET', '/api/remote/tailscale'],
      ['GET', '/api/remote/code'],
      ['POST', '/api/remote/code'],
      ['DELETE', '/api/remote/code'],
      ['GET', '/api/remote/devices'],
      ['PATCH', `/api/remote/devices/${phone.id}`],
      ['DELETE', `/api/remote/devices/${phone.id}`],
      ['GET', '/api/remote/pairing'],
      ['GET', '/api/remote/self'],
      ['GET', '/api/session'],
      ['GET', '/'],
      ['GET', '/settings/devices'],
    ];
    for (const [method, path] of asks) {
      const body = method === 'GET' ? undefined : JSON.stringify({ name: 'x', enabled: false, address: null });
      const unpaired = await throughDoor(path, { method, origin: ORIGIN, body });
      const paired = await throughDoor(path, { method, origin: ORIGIN, body, cookie: phone.cookie, token: phone.token });
      if (path.startsWith('/api/remote') && !/\/(pairing|self)$/.test(path)) {
        expect(unpaired.status, `${method} ${path} unpaired`).toBe(401);
        expect(paired.status, `${method} ${path} paired`).toBe(403);
      }
    }
    const everything = remoteBodies.join('\n');
    expect(everything).not.toContain('86427531');
    expect(everything).not.toContain('8642 7531');
    expect(everything).not.toContain('Second tablet');
    expect(everything).not.toContain('computer-token');
    // Nothing a device asked for changed anything: the setting is on, the code still waits, the device is still there.
    const state = await (await atComputer('/api/remote')).json();
    expect(state).toMatchObject({ enabled: true, host: HOST, pairing: { code: '86427531' } });
    expect(state.devices.map((d: { name: string }) => d.name)).toEqual(['First phone']);
  });

  it('does not let a paired device spend the tries of a waiting code', async () => {
    const phone = await pair();
    codes.push('55556666');
    await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Tablet' }) });
    for (let i = 0; i < 8; i++) expect((await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, cookie: phone.cookie, body: JSON.stringify({ code: '00000000' }) })).status).toBe(200);
    expect((await (await atComputer('/api/remote')).json()).pairing.triesLeft).toBe(PAIRING_CODE_TRIES);
  });
});

describe('a paired device', () => {
  beforeEach(turnOn);

  it('gets a token of its own, not the computer’s, and no sandbox address', async () => {
    const phone = await pair('My phone');
    const session = await (await throughDoor('/api/session', { cookie: phone.cookie })).json();
    expect(session).toEqual({ token: phone.token, appName: 'PACE', version: 'test', sandboxOrigin: null, remote: true, deviceName: 'My phone' });
    expect(session.token).not.toBe('computer-token');
    expect(session.token).toMatch(/^[0-9a-f]{64}$/);
    // The computer's token is no use at the remote door, and the device's is no use at the computer.
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie, token: 'computer-token' })).status).toBe(401);
    expect((await atComputer('/api/profiles', { token: phone.token })).status).toBe(401);
    expect((await atComputer('/api/profiles', { token: phone.token, headers: { cookie: phone.cookie } })).status).toBe(401);
  });

  it('can use the app: with its cookie and its token, and with neither alone', async () => {
    const phone = await pair();
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie, token: phone.token })).status).toBe(200);
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie })).status).toBe(401);
    expect((await throughDoor('/api/profiles', { token: phone.token })).status).toBe(401);
    const created = await throughDoor('/api/profiles', {
      method: 'POST',
      origin: ORIGIN,
      cookie: phone.cookie,
      token: phone.token,
      body: JSON.stringify({ displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'Europe/London', dailyMinutesDefault: 30 }),
    });
    expect(created.status).toBe(201);
    // What it is sent is not kept by the browser.
    expect(created.headers.get('cache-control')).toBe('no-store');
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie, token: phone.token })).headers.get('cache-control')).toBe('no-store');
  });

  it('is given the app, with no frame allowed and no local address in it', async () => {
    const phone = await pair();
    const page = await throughDoor('/', { cookie: phone.cookie });
    expect(await page.text()).toContain('THE-APP-SHELL');
    const csp = page.headers.get('content-security-policy')!;
    expect(csp).toContain("frame-src 'none'");
    expect(csp).not.toContain('127.0.0.1');
    expect(await (await throughDoor('/assets/app.js', { cookie: phone.cookie })).text()).toContain('THE-APP-CODE');
    const session = await (await throughDoor('/api/session', { cookie: phone.cookie })).text();
    expect(session).not.toContain('127.0.0.1');
    expect(session).not.toContain('localhost');
  });

  it('cannot use another device’s token', async () => {
    const phone = await pair('Phone', '11110000');
    const tablet = await pair('Tablet', '22220000');
    expect(phone.token).not.toBe(tablet.token);
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie, token: tablet.token })).status).toBe(401);
    expect(await (await throughDoor('/api/remote/self', { cookie: tablet.cookie, token: tablet.token })).json()).toEqual({ deviceName: 'Tablet' });
  });

  it('sees one profile’s rows as that profile only, like any window', async () => {
    const phone = await pair();
    const as = (profile?: string): Ask => ({ cookie: phone.cookie, token: phone.token, origin: ORIGIN, headers: profile ? { 'x-pace-profile': profile } : {} });
    const body = { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'Europe/London', dailyMinutesDefault: 30 };
    const ada = await (await throughDoor('/api/profiles', { ...as(), method: 'POST', body: JSON.stringify(body) })).json();
    const grace = await (await throughDoor('/api/profiles', { ...as(), method: 'POST', body: JSON.stringify({ ...body, displayName: 'Grace' }) })).json();
    await throughDoor('/api/engine/selftest', { ...as(ada.id), method: 'POST' });
    const adaCalls = await (await throughDoor('/api/calls', as(ada.id))).json();
    expect(adaCalls).toHaveLength(1);
    expect(await (await throughDoor('/api/calls', as(grace.id))).json()).toHaveLength(0);
    expect((await throughDoor(`/api/calls/${adaCalls[0].id}`, as(grace.id))).status).toBe(404);
    expect((await throughDoor(`/api/calls/${adaCalls[0].id}`, as(ada.id))).status).toBe(200);
    // Every profile can be opened from a paired device: profiles have no PINs (DECISIONS D5), and the page says so.
    expect(await (await throughDoor('/api/profiles', as())).json()).toHaveLength(2);
  });

  it('may not do what belongs to the computer', async () => {
    const phone = await pair();
    const mine: Ask = { cookie: phone.cookie, token: phone.token, origin: ORIGIN };
    const before = await (await atComputer('/api/engine')).json();
    const change = JSON.stringify({ ...before.config, claudePath: 'C:\\somewhere\\else.exe', adapter: 'claude_code' });
    for (const path of ['/api/engine/config', '/api/engine/confi%67', '/api/engine/config/']) {
      const res = await throughDoor(path, { ...mine, method: 'PUT', body: change });
      expect([403, 404], path).toContain(res.status);
    }
    expect((await (await atComputer('/api/engine')).json()).config).toEqual(before.config);
    const refused = await throughDoor('/api/engine/config', { ...mine, method: 'PUT', body: change });
    expect(await refused.json()).toEqual({ error: 'That can only be done at the computer PACE runs on.', code: 'local_only' });
    // Reading the engine's state is fine; so is everything a learner does. But it never says where the program
    // is on the computer, which plan it is on, or which version.
    const named = JSON.stringify({ ...before.config, claudePath: 'C:\\Users\\someone\\bin\\claude.exe' });
    expect((await atComputer('/api/engine/config', { method: 'PUT', body: named })).status).toBe(200);
    // The folder of the downloads names the Windows user, so a device is not told it.
    expect((await (await atComputer('/api/assets')).json()).folder).not.toBe('');
    expect((await (await throughDoor('/api/assets', mine)).json()).folder).toBe('');
    const seen = await throughDoor('/api/engine', mine);
    expect(seen.status).toBe(200);
    const engine = await seen.json();
    expect(engine.config.claudePath).toBeNull();
    expect(engine.status.plan).toBeUndefined();
    expect(engine.status.version).toBeUndefined();
    expect(JSON.stringify(engine)).not.toContain('someone');
    // API keys and the service address stay at the computer too: a device can neither set a key nor learn that one exists.
    const keyBody = JSON.stringify({ engine: 'openai_compatible', key: 'sk-device-should-never-see-0123456789', address: 'https://api.example.com/v1' });
    expect((await throughDoor('/api/engine/key', { ...mine, method: 'PUT', body: keyBody })).status).toBe(403);
    expect((await atComputer('/api/engine/key', { method: 'PUT', body: keyBody })).status).toBe(200);
    const withService = JSON.stringify({ ...before.config, apiEngines: { ...before.config.apiEngines, openaiBaseUrl: 'https://llm.home.internal/v1' } });
    expect((await atComputer('/api/engine/config', { method: 'PUT', body: withService })).status).toBe(200);
    const afterKey = await (await throughDoor('/api/engine', mine)).json();
    expect(afterKey.keys).toBeUndefined();
    expect(afterKey.config.apiEngines.openaiBaseUrl).toBeNull();
    expect(JSON.stringify(afterKey)).not.toContain('sk-device');
    expect(JSON.stringify(afterKey)).not.toContain('home.internal');
    // The prompts steer every profile, and the grader check is the owner's: both stay at the computer.
    expect((await throughDoor('/api/prompts/13_tutor.md', { ...mine, method: 'PUT', body: JSON.stringify({ content: 'x' }) })).status).toBe(403);
    expect((await throughDoor('/api/prompts/13_tutor.md', { ...mine, method: 'DELETE' })).status).toBe(403);
    expect((await throughDoor('/api/owner-marks/sample', { ...mine, method: 'POST', body: '{}' })).status).toBe(403);
    // The queue that runs lesson code needs a sandbox, which this device does not have.
    expect((await throughDoor('/api/code-checks/claim', { ...mine, method: 'POST', body: JSON.stringify({ windowId: 'w' }) })).status).toBe(403);
    // Backups name a folder on the computer: a device may neither read where they go nor change it.
    expect((await throughDoor('/api/backups', mine)).status).toBe(403);
    expect((await throughDoor('/api/backups', { ...mine, method: 'PUT', body: JSON.stringify({ enabled: true, folder: 'C:\\somewhere', every: 'daily', keep: 3 }) })).status).toBe(403);
    expect((await throughDoor('/api/backups/run', { ...mine, method: 'POST', body: '{}' })).status).toBe(403);
    // A sample reminder is shown at the computer, and the installed app's own question is not a device's to ask.
    expect((await throughDoor('/api/desktop/reminder/sample', { ...mine, method: 'POST', body: '{}' })).status).toBe(403);
    expect((await throughDoor('/api/desktop/poll', { ...mine, method: 'POST', body: '{}' })).status).toBe(403);
    // The test hooks, which this app instance has, are the computer's too.
    expect((await throughDoor('/api/test/clock', { ...mine, method: 'POST', body: JSON.stringify({ advanceDays: 1 }) })).status).toBe(403);
    expect((await atComputer('/api/test/clock', { method: 'POST', body: JSON.stringify({ advanceDays: 0 }) })).status).toBe(200);
  });

  it('is refused on its next request once the owner removes it, and the cookie is then worth nothing', async () => {
    const phone = await pair();
    const tablet = await pair('Tablet', '22223333');
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie, token: phone.token })).status).toBe(200);
    expect((await atComputer(`/api/remote/devices/${phone.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie, token: phone.token })).status).toBe(401);
    const session = await throughDoor('/api/session', { cookie: phone.cookie });
    expect(session.status).toBe(401);
    expect((await session.json()).code).toBe('unpaired');
    expect(await (await throughDoor('/', { cookie: phone.cookie })).text()).toContain('THE-PAIRING-SCREEN');
    // The other device is untouched.
    expect((await throughDoor('/api/profiles', { cookie: tablet.cookie, token: tablet.token })).status).toBe(200);
    expect((await atComputer(`/api/remote/devices/${phone.id}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('can remove itself, and only itself', async () => {
    const phone = await pair();
    const tablet = await pair('Tablet', '22223333');
    expect((await throughDoor('/api/remote/forget', { method: 'POST', origin: ORIGIN, cookie: phone.cookie })).status).toBe(401);
    const res = await throughDoor('/api/remote/forget', { method: 'POST', origin: ORIGIN, cookie: phone.cookie, token: phone.token, body: '{}' });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await throughDoor('/api/session', { cookie: phone.cookie })).status).toBe(401);
    expect((await (await atComputer('/api/remote')).json()).devices.map((d: { name: string }) => d.name)).toEqual(['Tablet']);
    expect((await throughDoor('/api/session', { cookie: tablet.cookie })).status).toBe(200);
  });

  it('is listed by the name the owner gave, can be renamed, and shows when it was last seen', async () => {
    const phone = await pair('My phone');
    clock.t += 5 * 60_000;
    await throughDoor('/api/ping', { cookie: phone.cookie, token: phone.token });
    const seen = clock.t;
    // Seen again within the minute: not written again.
    clock.t += 20_000;
    await throughDoor('/api/ping', { cookie: phone.cookie, token: phone.token });
    const listed = (await (await atComputer('/api/remote')).json()).devices;
    expect(listed).toEqual([{ id: phone.id, name: 'My phone', pairedAt: seen - 5 * 60_000, lastSeenAt: seen }]);
    const renamed = await (await atComputer(`/api/remote/devices/${phone.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Kitchen tablet' }) })).json();
    expect(renamed.devices[0].name).toBe('Kitchen tablet');
    expect((await atComputer(`/api/remote/devices/${phone.id}`, { method: 'PATCH', body: JSON.stringify({ name: '' }) })).status).toBe(400);
    expect((await atComputer('/api/remote/devices/nope', { method: 'PATCH', body: JSON.stringify({ name: 'x' }) })).status).toBe(404);
    expect((await (await throughDoor('/api/session', { cookie: phone.cookie })).json()).deviceName).toBe('Kitchen tablet');
  });

  it('is cut off when the setting is turned off, and is still paired when it is turned on again', async () => {
    const phone = await pair();
    await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify({ enabled: false }) });
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie, token: phone.token })).status).toBe(403);
    expect((await throughDoor('/', { cookie: phone.cookie })).status).toBe(403);
    await atComputer('/api/remote', { method: 'PUT', body: JSON.stringify({ enabled: true }) });
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie, token: phone.token })).status).toBe(200);
  });

  it('gets its cookie again with its time started over each time it opens the app', async () => {
    const phone = await pair();
    const res = await throughDoor('/api/session', { cookie: phone.cookie });
    expect(res.headers.get('set-cookie')).toBe(`${phone.cookie}; Max-Age=34560000; Path=/; HttpOnly; Secure; SameSite=Strict`);
  });

  it('is refused once it has not been seen for the cookie’s whole lifetime, whatever the browser kept', async () => {
    const phone = await pair();
    expect((await throughDoor('/api/session', { cookie: phone.cookie })).status).toBe(200);
    clock.t += 399 * 86_400_000;
    expect((await throughDoor('/api/session', { cookie: phone.cookie })).status).toBe(200);
    // Exactly 400 days after that visit, the time is up.
    clock.t += 400 * 86_400_000;
    expect((await throughDoor('/api/session', { cookie: phone.cookie })).status).toBe(401);
  });
});

describe('a restart of the server', () => {
  beforeEach(turnOn);

  it('keeps the setting and the paired devices, forgets the waiting code, and changes every token', async () => {
    const phone = await pair('My phone');
    codes.push('77778888');
    await atComputer('/api/remote/code', { method: 'POST', body: JSON.stringify({ name: 'Tablet' }) });

    // The same database, a new process: nothing held in memory comes along.
    remote = makeRemote();
    app = createApp({ launchSecret: null, services, port: PORT, webDist, sandboxOrigin: SANDBOX, remote });

    const state = await (await atComputer('/api/remote')).json();
    expect(state).toMatchObject({ enabled: true, host: HOST, pairing: null });
    expect(state.devices.map((d: { name: string }) => d.name)).toEqual(['My phone']);
    // The code that was waiting is gone.
    expect((await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, body: JSON.stringify({ code: '77778888' }) })).status).toBe(403);
    // The device's old token is refused once; its cookie gets it a new one, and it carries on.
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie, token: phone.token })).status).toBe(401);
    const again = await (await throughDoor('/api/session', { cookie: phone.cookie })).json();
    expect(again.token).not.toBe(phone.token);
    expect((await throughDoor('/api/profiles', { cookie: phone.cookie, token: again.token })).status).toBe(200);
  });
});

describe('forgeries', () => {
  beforeEach(turnOn);

  it('a device cannot pass for the computer by naming it in Host', async () => {
    const phone = await pair();
    for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `127.0.0.1:${DOOR}`]) {
      expect((await throughDoor('/api/session', { host })).status, host).toBe(403);
      expect((await throughDoor('/api/session', { host, cookie: phone.cookie })).status, host).toBe(403);
      expect((await throughDoor('/api/profiles', { host, token: 'computer-token' })).status, host).toBe(403);
    }
    expect(remoteBodies.join('\n')).not.toContain('computer-token');
  });

  it('a request at the computer’s port that a proxy forwarded is refused, even with everything else right', async () => {
    // What a device would produce by sending "Host: 127.0.0.1:5317" through a proxy pointed at the wrong port.
    for (const header of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'tailscale-user-login', 'tailscale-funnel-request']) {
      expect((await atComputer('/api/session', { token: null, headers: { [header]: 'x' } })).status, header).toBe(403);
      expect((await atComputer('/api/profiles', { headers: { [header]: 'x' } })).status, header).toBe(403);
      expect((await atComputer('/', { headers: { [header]: 'x' } })).status, header).toBe(403);
    }
    // And with none of them, the computer is answered as ever.
    expect((await atComputer('/api/session', { token: null })).status).toBe(200);
  });

  it('a page at the computer cannot become remote, or reach the door’s pairing calls, by adding headers', async () => {
    // Headers alone never change the door: this is still the computer's port, and the forwarding header gets it refused.
    const res = await atComputer('/api/remote/pair', { method: 'POST', host: HOST, origin: ORIGIN, headers: { 'x-forwarded-host': HOST, 'x-forwarded-for': '100.64.0.7' }, body: JSON.stringify({ code: '12345678' }) });
    expect(res.status).toBe(403);
    expect((await atComputer('/api/remote/pair', { method: 'POST', host: HOST, body: JSON.stringify({ code: '12345678' }) })).status).toBe(403);
  });

  it('a device cannot become local by sending forwarding headers of its own choosing', async () => {
    const phone = await pair();
    const lies = { 'x-forwarded-for': '127.0.0.1', 'x-forwarded-host': `127.0.0.1:${PORT}`, 'x-forwarded-proto': 'http', forwarded: 'for=127.0.0.1;host=127.0.0.1:5317', 'x-real-ip': '127.0.0.1', door: 'local', 'x-pace-door': 'local' };
    // Unpaired: still nothing.
    expect((await throughDoor('/api/session', { headers: lies })).status).toBe(401);
    expect((await throughDoor('/api/profiles', { headers: lies, token: 'computer-token' })).status).toBe(401);
    // Paired: still a device. What belongs to the computer is still refused, and the token is still its own.
    const session = await (await throughDoor('/api/session', { headers: lies, cookie: phone.cookie })).json();
    expect(session).toMatchObject({ remote: true, sandboxOrigin: null, token: phone.token });
    expect((await throughDoor('/api/remote', { headers: lies, cookie: phone.cookie, token: phone.token })).status).toBe(403);
    expect((await throughDoor('/api/remote/code', { method: 'POST', origin: ORIGIN, headers: lies, cookie: phone.cookie, token: phone.token, body: JSON.stringify({ name: 'x' }) })).status).toBe(403);
  });

  it('another origin is refused at the door: another site, another port of the same name, and the computer’s own', async () => {
    const phone = await pair();
    const mine = { cookie: phone.cookie, token: phone.token };
    for (const origin of ['https://evil.example', 'https://desk.example-net.ts.net', 'https://desk.example-net.ts.net:8443', `http://${HOST}`, `http://127.0.0.1:${PORT}`, 'null']) {
      expect((await throughDoor('/api/profiles', { ...mine, origin })).status, origin).toBe(403);
      expect((await throughDoor('/api/remote/pair', { method: 'POST', origin, body: JSON.stringify({ code: '12345678' }) })).status, origin).toBe(403);
    }
    for (const site of ['cross-site', 'same-site']) {
      expect((await throughDoor('/api/profiles', { ...mine, headers: { 'sec-fetch-site': site } })).status, site).toBe(403);
      expect((await throughDoor('/', { ...mine, headers: { 'sec-fetch-site': site } })).status, site).toBe(403);
    }
    for (const site of ['same-origin', 'none']) expect((await throughDoor('/api/profiles', { ...mine, origin: ORIGIN, headers: { 'sec-fetch-site': site } })).status, site).toBe(200);
  });

  it('a link followed from another site gets the pairing screen and nothing else, even on a paired device', async () => {
    const phone = await pair();
    const link = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    // The browser holds the cookie back on such a request. Even if one came with it, the app is not what is sent.
    for (const cookie of [null, phone.cookie]) {
      for (const path of ['/', '/lessons/abc', '/assets/app.js', '/pair/pair.js']) {
        const res = await throughDoor(path, { cookie, headers: link });
        expect(res.status, path).toBe(200);
        expect(await res.text(), path).toContain('THE-PAIRING-SCREEN');
      }
      // Not for data, not for anything but a page being opened, and not in a frame.
      expect((await throughDoor('/api/session', { cookie, headers: link })).status).toBe(403);
      expect((await throughDoor('/api/remote/pairing', { cookie, headers: link })).status).toBe(403);
      expect((await throughDoor('/', { cookie, method: 'POST', headers: link })).status).toBe(403);
      expect((await throughDoor('/', { cookie, headers: { ...link, 'sec-fetch-dest': 'iframe' } })).status).toBe(403);
      expect((await throughDoor('/', { cookie, headers: { ...link, 'sec-fetch-mode': 'no-cors' } })).status).toBe(403);
    }
    expect(remoteBodies.join('\n')).not.toContain('THE-APP');
    // The pairing page then asks from its own origin, where the cookie is sent, and is told the device is paired.
    expect(await (await throughDoor('/api/remote/pairing', { cookie: phone.cookie, headers: { 'sec-fetch-site': 'same-origin' } })).json()).toEqual({ paired: true, appName: 'PACE' });
  });

  it('a request that came from the public internet (Tailscale Funnel) is refused, paired or not', async () => {
    const phone = await pair();
    const funnel = { 'tailscale-funnel-request': '?1' };
    expect((await throughDoor('/', { headers: funnel })).status).toBe(403);
    expect((await throughDoor('/api/remote/pair', { method: 'POST', origin: ORIGIN, headers: funnel, body: JSON.stringify({ code: '12345678' }) })).status).toBe(403);
    expect((await throughDoor('/api/profiles', { headers: funnel, cookie: phone.cookie, token: phone.token })).status).toBe(403);
  });
});

describe('looking at Tailscale', () => {
  it('reports a free port and no address, then the address once the owner has run the command', async () => {
    serve = { ok: true, json: { TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } }, Web: { 'desk.example-net.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8719' } } } } } };
    expect(await (await atComputer('/api/remote/tailscale')).json()).toEqual({ ok: true, problem: null, look: { addresses: [], portsInUse: [443, 8443], freePort: 10000, publishesLocalPort: false, funnelled: [] } });
    serve = { ok: true, json: { TCP: { '10000': { HTTPS: true } }, Web: { [HOST]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${DOOR}` } } } } } };
    expect((await (await atComputer('/api/remote/tailscale')).json()).look.addresses).toEqual([HOST]);
    // Finding it sets nothing: the owner chooses to use it.
    expect((await (await atComputer('/api/remote')).json()).host).toBeNull();
  });

  it('says so plainly when Tailscale cannot be asked', async () => {
    serve = { ok: false, problem: 'Tailscale was not found on this computer. Install it and sign in, then look again.' };
    expect(await (await atComputer('/api/remote/tailscale')).json()).toEqual({ ok: false, problem: serve.problem, look: null });
  });
});
