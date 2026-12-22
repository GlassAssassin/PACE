// The owner's API keys for the web-API engines. Kept apart from the database, in one small file in
// the app's data folder, so no backup, export or call log ever carries them.
//
// On Windows each key is sealed with DPAPI for the current user account: the file is useless on
// another computer or to another Windows user. The sealing runs in Windows PowerShell, started by its
// full path with an argument array (never through a shell), and the key travels only on its stdin,
// never on a command line. On other systems the file is written readable by its owner only, and the
// Settings page says the key is not sealed.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type KeyedEngine = 'anthropic_api' | 'openai_compatible';
export const KEYED_ENGINES: readonly KeyedEngine[] = ['anthropic_api', 'openai_compatible'];

interface StoredKey {
  /** "dpapi": sealed for this Windows user. "plain": base64 only, on a system without DPAPI. */
  protection: 'dpapi' | 'plain';
  data: string;
  /**
   * The service the key was saved for (its origin, `https://host[:port]`). A key with one is given only to
   * that service: if the engine's address is changed to another, the key stays here unused until the owner
   * saves a key for the new one. So a key can never follow an address change to a different service.
   */
  for?: string;
}
type KeyFile = Partial<Record<KeyedEngine, StoredKey>>;

export interface KeySealer {
  readonly protection: StoredKey['protection'];
  seal(plain: string): Promise<string>;
  open(sealed: string): Promise<string>;
}

const POWERSHELL = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function runPowerShell(script: string, input: string): Promise<string> {
  // -EncodedCommand carries only the script, which holds no secret; the key is the stdin.
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((done, fail) => {
    const child = execFile(
      POWERSHELL,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 },
      (err, stdout) => (err ? fail(new Error('Windows could not protect the key.')) : done(String(stdout).trim())),
    );
    child.stdin?.end(input, 'utf8');
  });
}

const READ_STDIN = '$in = [Console]::In.ReadToEnd().Trim(); Add-Type -AssemblyName System.Security;';

export const dpapiSealer: KeySealer = {
  protection: 'dpapi',
  seal: (plain) =>
    runPowerShell(
      `${READ_STDIN} $b = [Text.Encoding]::UTF8.GetBytes($in); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser'))`,
      plain,
    ),
  open: (sealed) =>
    runPowerShell(
      `${READ_STDIN} $b = [Convert]::FromBase64String($in); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser'))`,
      sealed,
    ).then((b64) => Buffer.from(b64, 'base64').toString('utf8')),
};

export const plainSealer: KeySealer = {
  protection: 'plain',
  seal: async (plain) => Buffer.from(plain, 'utf8').toString('base64'),
  open: async (sealed) => Buffer.from(sealed, 'base64').toString('utf8'),
};

/** Keys are one line of printable characters; anything else is refused before it is stored. */
export function checkKey(key: string): string | null {
  const k = key.trim();
  if (k.length < 8) return 'That key is too short.';
  if (k.length > 500) return 'That key is too long.';
  // Real keys use letters, digits and a few marks. Nothing that changes when written into JSON or a header (quotes, backslashes).
  if (!/^[A-Za-z0-9._~+/=:-]+$/.test(k)) return 'A key is letters, digits and - _ . ~ + / = : only. Paste it again.';
  return null;
}

/**
 * Whether a stored key may go to `origin`. An OpenAI-compatible key must have been saved for exactly that
 * service; one saved without a service (none ever is) goes nowhere. An Anthropic key has one place to go,
 * fixed in code, so it carries no origin.
 */
function fits(engine: KeyedEngine, stored: StoredKey, origin: string | null | undefined): boolean {
  if (engine === 'anthropic_api') return true;
  return Boolean(stored.for) && stored.for === origin;
}

/** The origin of a service address (`https://host[:port]`), or null when there is none or it is not valid. */
export function serviceOrigin(address: string | null | undefined): string | null {
  if (!address) return null;
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

export class EngineKeys {
  private readonly file: string;
  /** Opened keys, each kept with the sealed record it came from, so a changed or removed record is never answered from memory. */
  private readonly cache = new Map<KeyedEngine, { data: string; key: string | null }>();
  /** Bumped by every set and clear, so a slow read that started before one never puts an old key back. */
  private readonly version = new Map<KeyedEngine, number>();
  private bump(engine: KeyedEngine): void {
    this.version.set(engine, (this.version.get(engine) ?? 0) + 1);
  }

  constructor(
    home: string,
    private readonly sealer: KeySealer = process.platform === 'win32' ? dpapiSealer : plainSealer,
  ) {
    this.file = join(home, 'engine-keys.json');
  }

  get protection(): KeySealer['protection'] {
    return this.sealer.protection;
  }

  private read(): KeyFile {
    if (!existsSync(this.file)) return {};
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as KeyFile;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private write(data: KeyFile): void {
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, this.file);
  }

  /** Whether a key is stored that may go to `origin` (any, for a key saved without one), without opening it. */
  has(engine: KeyedEngine, origin?: string | null): boolean {
    const stored = this.read()[engine];
    return stored !== undefined && Boolean(stored.data) && fits(engine, stored, origin);
  }

  /** Whether a key is stored for some other service than `origin`. */
  storedElsewhere(engine: KeyedEngine, origin: string | null): boolean {
    const stored = this.read()[engine];
    return stored !== undefined && Boolean(stored.data) && !fits(engine, stored, origin);
  }

  /** The key, opened once and then held in memory. Null when none is stored or it cannot be opened. */
  async get(engine: KeyedEngine, origin?: string | null): Promise<string | null> {
    // Checked on every call, from the file, so a key bound to another service is never handed out.
    const stored = this.read()[engine];
    // No record (removed, or a file that will not open): no key, whatever was opened before.
    if (!stored?.data || !fits(engine, stored, origin)) return null;
    const cached = this.cache.get(engine);
    if (cached && cached.data === stored.data) return cached.key;
    const startedAt = this.version.get(engine) ?? 0;
    let key: string | null = null;
    {
      try {
        const opener = stored.protection === this.sealer.protection ? this.sealer : stored.protection === 'dpapi' ? dpapiSealer : plainSealer;
        key = await opener.open(stored.data);
      } catch {
        // A file brought from another computer or user cannot be opened here: treat it as no key.
        key = null;
      }
    }
    // A key was set or removed while this one was being opened: the newer state wins.
    if ((this.version.get(engine) ?? 0) !== startedAt) return this.get(engine, origin);
    this.cache.set(engine, { data: stored.data, key });
    return key;
  }

  async set(engine: KeyedEngine, key: string, origin: string | null = null): Promise<void> {
    const clean = key.trim();
    if (engine === 'openai_compatible' && !origin) throw new Error('A service key must be saved for one service.');
    this.bump(engine);
    const sealed = await this.sealer.seal(clean);
    this.bump(engine);
    const data = this.read();
    data[engine] = { protection: this.sealer.protection, data: sealed, ...(origin ? { for: origin } : {}) };
    this.write(data);
    this.cache.set(engine, { data: sealed, key: clean });
  }

  clear(engine: KeyedEngine): void {
    this.bump(engine);
    const data = this.read();
    delete data[engine];
    if (Object.keys(data).length === 0) rmSync(this.file, { force: true });
    else this.write(data);
    this.cache.delete(engine);
  }
}
