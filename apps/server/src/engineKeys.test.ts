import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { checkKey, dpapiSealer, EngineKeys, plainSealer, type KeySealer } from './engineKeys';

// Keys are sealed by Windows PowerShell, which the app gives 30 seconds to answer; on a busy computer it can need many of them.
vi.setConfig({ testTimeout: 90_000 });

const KEY = 'sk-test-a-key-that-must-not-show-0123456789';

describe('API key storage', () => {
  it('keeps keys in their own file, opens them again, and removes the file with the last one', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pace-keys-'));
    const keys = new EngineKeys(home, plainSealer);
    expect(keys.has('anthropic_api')).toBe(false);
    expect(await keys.get('anthropic_api')).toBeNull();
    await keys.set('anthropic_api', `  ${KEY}  `);
    expect(keys.has('anthropic_api')).toBe(true);
    // A fresh store reads the file, not the memory of the first one.
    expect(await new EngineKeys(home, plainSealer).get('anthropic_api')).toBe(KEY);
    expect(await new EngineKeys(home, plainSealer).get('openai_compatible')).toBeNull();
    keys.clear('anthropic_api');
    expect(existsSync(join(home, 'engine-keys.json'))).toBe(false);
  });

  it('treats a damaged or foreign key file as no key', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pace-keys-'));
    writeFileSync(join(home, 'engine-keys.json'), '{not json');
    expect(await new EngineKeys(home, plainSealer).get('anthropic_api')).toBeNull();
    writeFileSync(join(home, 'engine-keys.json'), JSON.stringify({ anthropic_api: { protection: 'dpapi', data: 'AAAA' } }));
    expect(await new EngineKeys(home, plainSealer).get('anthropic_api')).toBeNull();
  });

  it('gives a service key only to the service it was saved for', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pace-keys-'));
    const keys = new EngineKeys(home, plainSealer);
    await keys.set('openai_compatible', KEY, 'https://api.example.com');
    expect(await keys.get('openai_compatible', 'https://api.example.com')).toBe(KEY);
    // The address now names another service: the key is not handed out, from memory or from the file.
    expect(await keys.get('openai_compatible', 'https://other.example.net')).toBeNull();
    expect(await new EngineKeys(home, plainSealer).get('openai_compatible', 'https://other.example.net')).toBeNull();
    expect(await keys.get('openai_compatible', null)).toBeNull();
    expect(keys.has('openai_compatible', 'https://other.example.net')).toBe(false);
    expect(keys.storedElsewhere('openai_compatible', 'https://other.example.net')).toBe(true);
  });

  it('never answers from memory once the stored key is gone or changed', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pace-keys-'));
    const keys = new EngineKeys(home, plainSealer);
    await keys.set('openai_compatible', KEY, 'https://api.example.com');
    expect(await keys.get('openai_compatible', 'https://api.example.com')).toBe(KEY);
    // The file is removed behind the store's back: the key it holds in memory is not handed out.
    rmSync(join(home, 'engine-keys.json'));
    expect(await keys.get('openai_compatible', 'https://api.example.com')).toBeNull();
    // Another store writes a key for another service: the first one's memory of the old key does not count.
    await keys.set('openai_compatible', KEY, 'https://api.example.com');
    await new EngineKeys(home, plainSealer).set('openai_compatible', 'sk-other-service-key-0123456789', 'https://other.example.net');
    expect(await keys.get('openai_compatible', 'https://api.example.com')).toBeNull();
    expect(await keys.get('openai_compatible', 'https://other.example.net')).toBe('sk-other-service-key-0123456789');
  });

  it('will not keep a service key that is bound to no service, nor hand one out', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pace-keys-'));
    await expect(new EngineKeys(home, plainSealer).set('openai_compatible', KEY)).rejects.toThrow();
    writeFileSync(join(home, 'engine-keys.json'), JSON.stringify({ openai_compatible: { protection: 'plain', data: Buffer.from(KEY).toString('base64') } }));
    expect(await new EngineKeys(home, plainSealer).get('openai_compatible', 'https://api.example.com')).toBeNull();
  });

  it('never lets a slow read put back a key that was removed or replaced meanwhile', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pace-keys-'));
    await new EngineKeys(home, plainSealer).set('anthropic_api', KEY);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: KeySealer = { protection: 'plain', seal: plainSealer.seal, open: async (d) => { await gate; return plainSealer.open(d); } };
    const keys = new EngineKeys(home, slow);
    const reading = keys.get('anthropic_api');
    keys.clear('anthropic_api');
    release();
    expect(await reading).toBeNull();
    expect(await keys.get('anthropic_api')).toBeNull();
  });

  it('refuses what is not a key', () => {
    expect(checkKey('short')).not.toBeNull();
    expect(checkKey('has a space in the middle')).not.toBeNull();
    expect(checkKey('line\nbreak-0123456789')).not.toBeNull();
    expect(checkKey('x'.repeat(501))).not.toBeNull();
    // Quotes and backslashes change when written into JSON, so a key could slip past being hidden.
    expect(checkKey('sk-abc"def\\0123456789')).not.toBeNull();
    expect(checkKey(KEY)).toBeNull();
  });

  it.runIf(process.platform === 'win32')('seals a key with Windows for this user, so the file never holds it in the clear', { timeout: 60_000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'pace-keys-'));
    const keys = new EngineKeys(home, dpapiSealer);
    expect(keys.protection).toBe('dpapi');
    await keys.set('openai_compatible', KEY, 'https://api.example.com');
    const file = readFileSync(join(home, 'engine-keys.json'), 'utf8');
    expect(file).not.toContain(KEY);
    expect(file).not.toContain(Buffer.from(KEY).toString('base64'));
    expect(JSON.parse(file).openai_compatible.protection).toBe('dpapi');
    expect(await new EngineKeys(home, dpapiSealer).get('openai_compatible', 'https://api.example.com')).toBe(KEY);
  });
});
