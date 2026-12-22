// The two doors, for real: two listeners on 127.0.0.1, as `main.ts` opens them, and requests made
// over real sockets with whatever `Host` the test likes. This is what shows that the door is a fact
// about the socket a request arrived on, and that removing a device cuts what is still being sent to it.
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serve, type ServerType } from '@hono/node-server';
import type { Hono } from 'hono';
import { MockAdapter } from '@pace/ai';
import { resolvePaths } from '@pace/core';
import { createApp } from './app';
import { RemoteAccess } from './remote';
import { createServices, type Services } from './services';

const HOST = 'desk.example-net.ts.net:10000';
const ORIGIN = `https://${HOST}`;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));

let services: Services;
let app: Hono;
let local: ServerType;
let door: ServerType;
let localPort: number;
let doorPort: number;

const listening = (server: ServerType): Promise<number> =>
  new Promise((resolve) => {
    const port = (): number => (server.address() as AddressInfo).port;
    if (server.listening) resolve(port());
    else server.once('listening', () => resolve(port()));
  });

interface Answer {
  status: number;
  headers: IncomingMessage['headers'];
  body: string;
}
interface Ask {
  method?: string;
  host: string;
  headers?: Record<string, string>;
  body?: unknown;
}

/** One request over a real socket, with exactly the `Host` given. */
const ask = (port: number, path: string, { method = 'GET', host, headers = {}, body }: Ask): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const req = httpRequest({ host: '127.0.0.1', port, path, method, agent: false, headers: { host, ...(text ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) } : {}), ...headers } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (data += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.end(text);
  });

beforeEach(async () => {
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-door-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock: new MockAdapter(), token: 'computer-token' });
  // Both listeners are on 127.0.0.1, on ports the system picks. The second one marks what arrives on it, as in main.ts.
  local = serve({ fetch: (request, env) => app.fetch(request, env), hostname: '127.0.0.1', port: 0 });
  door = serve({ fetch: (request, env) => app.fetch(request, { ...env, door: 'remote' }), hostname: '127.0.0.1', port: 0 });
  localPort = await listening(local);
  doorPort = await listening(door);
  const remote = new RemoteAccess({ db: services.db, doorPort, appPort: localPort, newCode: () => '12345678', readServe: () => Promise.resolve({ ok: true, json: {} }) });
  app = createApp({ launchSecret: null, services, port: localPort, remote });
  const on = await ask(localPort, '/api/remote', { method: 'PUT', host: `127.0.0.1:${localPort}`, headers: { 'x-pace-token': 'computer-token' }, body: { enabled: true, address: ORIGIN } });
  expect(on.status).toBe(200);
});

afterEach(async () => {
  for (const server of [local, door]) {
    (server as { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  services.close();
});

const pairDevice = async (): Promise<{ cookie: string; token: string; id: string }> => {
  const shown = await ask(localPort, '/api/remote/code', { method: 'POST', host: `127.0.0.1:${localPort}`, headers: { 'x-pace-token': 'computer-token' }, body: { name: 'My phone' } });
  expect(shown.status).toBe(201);
  const paired = await ask(doorPort, '/api/remote/pair', { method: 'POST', host: HOST, headers: { origin: ORIGIN, 'x-forwarded-for': '100.64.0.7' }, body: { code: '12345678' } });
  expect(paired.status).toBe(200);
  const cookie = String(paired.headers['set-cookie']?.[0]).split(';')[0]!;
  const session = JSON.parse((await ask(doorPort, '/api/session', { host: HOST, headers: { cookie } })).body) as { token: string };
  return { cookie, token: session.token, id: cookie.split('=')[1]!.split('.')[0]! };
};

describe('two doors on one computer', () => {
  it('decides local or remote by the port a request arrived on, never by the name it gives', async () => {
    // The computer's own port: the computer's name gets the computer's token; the remote name gets nothing.
    const mine = await ask(localPort, '/api/session', { host: `127.0.0.1:${localPort}` });
    expect(JSON.parse(mine.body).token).toBe('computer-token');
    expect((await ask(localPort, '/api/session', { host: HOST })).status).toBe(403);

    // The remote door: the computer's name is refused, and the remote name gets a device's welcome, which is nothing yet.
    for (const host of [`127.0.0.1:${localPort}`, `localhost:${localPort}`, `127.0.0.1:${doorPort}`]) {
      const forged = await ask(doorPort, '/api/session', { host, headers: { 'x-pace-token': 'computer-token' } });
      expect(forged.status, host).toBe(403);
      expect(forged.body).not.toContain('computer-token');
    }
    const unpaired = await ask(doorPort, '/api/session', { host: HOST });
    expect(unpaired.status).toBe(401);
    expect(JSON.parse(unpaired.body).code).toBe('unpaired');
    expect((await ask(doorPort, '/api/profiles', { host: HOST, headers: { 'x-pace-token': 'computer-token' } })).status).toBe(401);
  });

  it('refuses a forwarded request at the computer’s own port, as a proxy pointed at the wrong port would send', async () => {
    const forwarded = await ask(localPort, '/api/session', { host: `127.0.0.1:${localPort}`, headers: { 'x-forwarded-for': '100.64.0.7', 'x-forwarded-host': `127.0.0.1:${localPort}`, 'x-forwarded-proto': 'https' } });
    expect(forwarded.status).toBe(403);
    expect(forwarded.body).not.toContain('computer-token');
  });

  it('cuts a removed device off in the middle of what it is being sent', async () => {
    const phone = await pairDevice();
    const events: string[] = [];
    let closed = false;
    const stream = httpRequest({ host: '127.0.0.1', port: doorPort, path: '/api/jobs/stream', agent: false, headers: { host: HOST, cookie: phone.cookie, 'x-pace-token': phone.token } });
    const ended = new Promise<void>((resolve) => {
      stream.on('response', (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => events.push(chunk));
        res.on('close', () => {
          closed = true;
          resolve();
        });
        res.on('error', () => undefined);
      });
      stream.on('error', () => {
        closed = true;
        resolve();
      });
    });
    stream.end();
    // The stream is open and has said so.
    await expect.poll(() => events.join(''), { timeout: 5000 }).toContain('event: ready');
    expect(closed).toBe(false);

    const removed = await ask(localPort, `/api/remote/devices/${phone.id}`, { method: 'DELETE', host: `127.0.0.1:${localPort}`, headers: { 'x-pace-token': 'computer-token' } });
    expect(removed.status).toBe(200);
    await Promise.race([ended, new Promise((_, reject) => setTimeout(() => reject(new Error('the stream stayed open after the device was removed')), 5000))]);
    expect(closed).toBe(true);
    // And its next request is refused.
    expect((await ask(doorPort, '/api/profiles', { host: HOST, headers: { cookie: phone.cookie, 'x-pace-token': phone.token } })).status).toBe(401);
  });

  it('answers a device that removes itself before letting go of it', async () => {
    const phone = await pairDevice();
    const gone = await ask(doorPort, '/api/remote/forget', { method: 'POST', host: HOST, headers: { origin: ORIGIN, cookie: phone.cookie, 'x-pace-token': phone.token }, body: {} });
    expect(gone.status).toBe(200);
    expect(JSON.parse(gone.body)).toEqual({ ok: true });
    expect(String(gone.headers['set-cookie']?.[0])).toContain('Max-Age=0');
    expect((await ask(doorPort, '/api/session', { host: HOST, headers: { cookie: phone.cookie } })).status).toBe(401);
  });
});
