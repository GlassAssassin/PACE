import { describe, expect, it } from 'vitest';
import {
  cleanDeviceName,
  formatCode,
  httpsPortOf,
  portsToTakeAway,
  issueCode,
  newPairingState,
  PAIRING_CODE_TRIES,
  PAIRING_CODE_TTL_MS,
  PAIRING_PAUSE_AFTER_WRONG,
  PAIRING_PAUSE_MS,
  parseRemoteAddress,
  readServeStatus,
  serveCommand,
  serveOffCommand,
  settlePairing,
  tryCode,
  withdrawCode,
} from './index';

const PORTS = { door: 5319, app: 5317, sandbox: 5318 };

describe('the address the owner may set', () => {
  it('takes a full Tailscale name, with or without https:// and a port', () => {
    expect(parseRemoteAddress('https://desk.example-net.ts.net:10000')).toEqual({ ok: true, host: 'desk.example-net.ts.net:10000' });
    expect(parseRemoteAddress('  Desk.Example-Net.TS.net:8443/ ')).toEqual({ ok: true, host: 'desk.example-net.ts.net:8443' });
    // 443 is what a browser leaves out of `Host`, so it is left out here too.
    expect(parseRemoteAddress('https://desk.example-net.ts.net')).toEqual({ ok: true, host: 'desk.example-net.ts.net' });
    expect(parseRemoteAddress('desk.example-net.ts.net:443')).toEqual({ ok: true, host: 'desk.example-net.ts.net' });
  });

  it('refuses anything wider, plainer or elsewhere', () => {
    for (const bad of [
      '',
      'http://desk.example-net.ts.net:10000', // not secure
      'https://*.example-net.ts.net', // a wildcard
      'https://example-net.ts.net', // a whole tailnet, not one machine
      'https://ts.net',
      'https://desk.example-net.ts.net:10000/path',
      'https://desk.example-net.ts.net:10000?x=1',
      'https://user@desk.example-net.ts.net',
      'https://desk.example-net.ts.net.evil.example',
      'https://evil.example',
      'https://192.168.1.20:5317',
      'https://localhost:5317',
      'https://127.0.0.1:5317',
      'https://desk.example-net.ts.net:0',
      'https://desk.example-net.ts.net:70000',
      'https://desk.example-net.ts.net:abc',
      'https://desk..ts.net',
      'https://-desk.example-net.ts.net',
      'desk.example-net.ts.net evil.example',
    ]) {
      expect(parseRemoteAddress(bad).ok, bad).toBe(false);
    }
  });

  it('reads the HTTPS port back from a host', () => {
    expect(httpsPortOf('desk.example-net.ts.net')).toBe(443);
    expect(httpsPortOf('desk.example-net.ts.net:10000')).toBe(10000);
  });
});

describe('reading what Tailscale Serve publishes', () => {
  const others = {
    TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
    Web: {
      'desk.example-net.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8719' } } },
      'desk.example-net.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4317' } } },
    },
  };

  it('finds no address for PACE and one free port when two are taken by other things', () => {
    expect(readServeStatus(others, PORTS)).toEqual({ addresses: [], portsInUse: [443, 8443], freePort: 10000, publishesLocalPort: false, funnelled: [] });
  });

  it('finds the address that forwards to the remote door', () => {
    const json = {
      TCP: { ...others.TCP, '10000': { HTTPS: true } },
      Web: { ...others.Web, 'desk.example-net.ts.net:10000': { Handlers: { '/': { Proxy: 'http://127.0.0.1:5319' } } } },
    };
    const look = readServeStatus(json, PORTS);
    expect(look.addresses).toEqual(['desk.example-net.ts.net:10000']);
    expect(look.portsInUse).toEqual([443, 8443, 10000]);
    expect(look.freePort).toBeNull();
    expect(look.funnelled).toEqual([]);
  });

  it('takes localhost and a trailing slash as the same local port, and only the root of the site', () => {
    const at = (handlers: Record<string, unknown>) => readServeStatus({ Web: { 'desk.example-net.ts.net:443': { Handlers: handlers } } }, PORTS).addresses;
    expect(at({ '/': { Proxy: 'http://localhost:5319/' } })).toEqual(['desk.example-net.ts.net']);
    expect(at({ '/': { Proxy: '127.0.0.1:5319' } })).toEqual(['desk.example-net.ts.net']);
    // PACE is a whole site: an address that forwards only a sub-path to it is not one it can be used at.
    expect(at({ '/pace': { Proxy: 'http://127.0.0.1:5319' } })).toEqual([]);
    expect(at({ '/': { Proxy: 'http://127.0.0.1:5320' } })).toEqual([]);
    expect(at({ '/': { Proxy: 'http://10.0.0.5:5319' } })).toEqual([]);
    expect(at({ '/': { Path: 'C:/somewhere' } })).toEqual([]);
  });

  it('says when the app’s own port or the sandbox is published, and when Funnel is on for PACE', () => {
    expect(readServeStatus({ Web: { 'desk.example-net.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:5317' } } } } }, PORTS).publishesLocalPort).toBe(true);
    expect(readServeStatus({ Web: { 'desk.example-net.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:5318' } } } } }, PORTS).publishesLocalPort).toBe(true);
    // A raw TCP forward of the app's own port adds no header at all: the look says so too.
    expect(readServeStatus({ TCP: { '5317': { TCPForward: '127.0.0.1:5317' } } }, PORTS).publishesLocalPort).toBe(true);
    expect(readServeStatus({ TCP: { '443': { TCPForward: 'localhost:5318', TerminateTLS: 'desk.example-net.ts.net' } } }, PORTS).publishesLocalPort).toBe(true);
    expect(readServeStatus({ TCP: { '443': { TCPForward: '127.0.0.1:9000' } } }, PORTS).publishesLocalPort).toBe(false);
    const funnel = readServeStatus(
      { AllowFunnel: { 'desk.example-net.ts.net:10000': true }, Web: { 'desk.example-net.ts.net:10000': { Handlers: { '/': { Proxy: 'http://127.0.0.1:5319' } } } } },
      PORTS,
    );
    expect(funnel.funnelled).toEqual(['desk.example-net.ts.net:10000']);
  });

  it('reads nothing from an empty answer, or from one with no shape at all', () => {
    const empty = { addresses: [], portsInUse: [], freePort: 443, publishesLocalPort: false, funnelled: [] };
    expect(readServeStatus({}, PORTS)).toEqual(empty);
    for (const odd of [null, 'text', 7, [], { Web: 'no', TCP: [] }, { Web: { 'x:443': null } }, { Web: { 'x:443': { Handlers: { '/': 'no' } } } }]) {
      expect(readServeStatus(odd, PORTS).addresses, JSON.stringify(odd)).toEqual([]);
    }
  });

  it('names a port to take away only when that port is PACE’s, or the free one just suggested', () => {
    // Nothing forwards to PACE, 443 is another program's, 8443 is free: the only command is for 8443, whatever address is saved.
    const other = readServeStatus({ TCP: { '443': { HTTPS: true } }, Web: { 'desk.example-net.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8719' } } } } }, PORTS);
    expect(portsToTakeAway(other)).toEqual([8443]);
    // PACE is published: its own port, and not the free one.
    const mine = readServeStatus({ Web: { 'desk.example-net.ts.net:10000': { Handlers: { '/': { Proxy: 'http://127.0.0.1:5319' } } } } }, PORTS);
    expect(portsToTakeAway(mine)).toEqual([10000]);
    // Tailscale could not be asked, or every port is taken by other things: no port is named at all.
    expect(portsToTakeAway(null)).toEqual([]);
    const full = readServeStatus({ TCP: { '443': {}, '8443': {}, '10000': {} } }, PORTS);
    expect(portsToTakeAway(full)).toEqual([]);
  });

  it('writes the commands for the port and the door, and nothing else', () => {
    expect(serveCommand(10000, 5319)).toBe('tailscale serve --bg --https=10000 http://127.0.0.1:5319');
    expect(serveOffCommand(10000)).toBe('tailscale serve --https=10000 off');
    // Never Funnel.
    expect(serveCommand(443, 5319)).not.toContain('funnel');
  });
});

describe('the pairing code', () => {
  const T0 = 1_000_000;

  it('pairs once with the right code, spaces or not, and is then gone', () => {
    const s = newPairingState();
    expect(issueCode(s, 'My phone', '12345678', T0).ok).toBe(true);
    expect(tryCode(s, '1234 5678', T0 + 1000)).toEqual({ outcome: 'paired', name: 'My phone' });
    expect(s.live).toBeNull();
    expect(s.lastEnd).toBe('used');
    // The same code again: one use.
    expect(tryCode(s, '12345678', T0 + 2000)).toEqual({ outcome: 'refused' });
  });

  it('lives five minutes and no longer', () => {
    const s = newPairingState();
    issueCode(s, 'Tablet', '12345678', T0);
    expect(tryCode(s, '12345678', T0 + PAIRING_CODE_TTL_MS)).toEqual({ outcome: 'refused' });
    expect(s.lastEnd).toBe('expired');
    const again = newPairingState();
    issueCode(again, 'Tablet', '12345678', T0);
    expect(tryCode(again, '12345678', T0 + PAIRING_CODE_TTL_MS - 1).outcome).toBe('paired');
  });

  it('is cancelled by the fifth wrong try, so the right code then fails too', () => {
    const s = newPairingState();
    issueCode(s, 'Phone', '12345678', T0);
    for (let i = 0; i < PAIRING_CODE_TRIES; i++) expect(tryCode(s, '00000000', T0 + i)).toEqual({ outcome: 'refused' });
    expect(s.live).toBeNull();
    expect(s.lastEnd).toBe('cancelled');
    expect(tryCode(s, '12345678', T0 + 10)).toEqual({ outcome: 'refused' });
  });

  it('counts nothing while no code is waiting', () => {
    const s = newPairingState();
    for (let i = 0; i < 100; i++) expect(tryCode(s, '12345678', T0 + i)).toEqual({ outcome: 'refused' });
    expect(s.wrongRun).toBe(0);
    expect(s.pausedUntil).toBeNull();
    expect(issueCode(s, 'Phone', '12345678', T0 + 200).ok).toBe(true);
  });

  it('pauses pairing after fifteen wrong tries in a row, and refuses even the right code and a new code until it ends', () => {
    const s = newPairingState();
    let t = T0;
    let last: ReturnType<typeof tryCode> = { outcome: 'refused' };
    for (let n = 0; n < PAIRING_PAUSE_AFTER_WRONG / PAIRING_CODE_TRIES; n++) {
      issueCode(s, 'Phone', '12345678', t);
      for (let i = 0; i < PAIRING_CODE_TRIES; i++) last = tryCode(s, '99999999', ++t);
    }
    expect(last).toEqual({ outcome: 'paused', until: t + PAIRING_PAUSE_MS });
    expect(issueCode(s, 'Phone', '12345678', t + 1)).toEqual({ ok: false, pausedUntil: t + PAIRING_PAUSE_MS });
    expect(tryCode(s, '12345678', t + 2).outcome).toBe('paused');
    // When the pause ends, a new code works.
    expect(issueCode(s, 'Phone', '12345678', t + PAIRING_PAUSE_MS).ok).toBe(true);
    expect(tryCode(s, '12345678', t + PAIRING_PAUSE_MS + 1).outcome).toBe('paired');
  });

  it('forgets earlier wrong tries once a device is paired', () => {
    const s = newPairingState();
    issueCode(s, 'Phone', '12345678', T0);
    for (let i = 0; i < 4; i++) tryCode(s, '00000000', T0 + i);
    expect(tryCode(s, '12345678', T0 + 5).outcome).toBe('paired');
    expect(s.wrongRun).toBe(0);
  });

  it('keeps one code at a time: a new one replaces the old', () => {
    const s = newPairingState();
    issueCode(s, 'Phone', '11111111', T0);
    issueCode(s, 'Tablet', '22222222', T0 + 1);
    expect(tryCode(s, '11111111', T0 + 2)).toEqual({ outcome: 'refused' });
    expect(tryCode(s, '22222222', T0 + 3)).toEqual({ outcome: 'paired', name: 'Tablet' });
  });

  it('can be withdrawn, and refuses codes of the wrong length or with other characters', () => {
    const s = newPairingState();
    issueCode(s, 'Phone', '12345678', T0);
    expect(tryCode(s, '1234567', T0 + 1).outcome).toBe('refused');
    expect(tryCode(s, '123456789', T0 + 2).outcome).toBe('refused');
    expect(tryCode(s, '', T0 + 3).outcome).toBe('refused');
    withdrawCode(s);
    expect(s.lastEnd).toBe('withdrawn');
    expect(tryCode(s, '12345678', T0 + 4).outcome).toBe('refused');
    settlePairing(s, T0 + 5);
    expect(s.live).toBeNull();
  });

  it('formats a code for reading, and cleans a device name', () => {
    expect(formatCode('12345678')).toBe('1234 5678');
    expect(cleanDeviceName('  My   phone \n')).toBe('My phone');
    expect(cleanDeviceName('x'.repeat(100))).toHaveLength(40);
    expect(cleanDeviceName('   ')).toBeNull();
    expect(cleanDeviceName(7)).toBeNull();
  });
});
