// The model and asset manager (spec/10 §10.0): the part that fetches, verifies, serves and deletes.
// The manifest and the on-disk rules are in packages/core (`assets/`); the network is only here.
//
//   - Nothing is fetched unless the request says the learner confirmed that one download.
//   - Only a pinned asset can be fetched: every file has an exact size and a SHA-256.
//   - What arrives is written to a side folder, counted and hashed as it comes. A file that is the
//     wrong size or has the wrong hash is deleted along with everything else that arrived with it.
//     Only a fully verified asset is moved into place and marked present.
//   - Present assets are served from `/models/<id>/<path>` on the app's own origin. The page never
//     fetches a model from the internet (the Content-Security-Policy's `connect-src 'self'` forbids it).
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { Hono } from 'hono';
import {
  ASSET_ID,
  ASSET_MANIFEST,
  assetBytes,
  assetDir,
  assetFilePath,
  assetPinned,
  assetState,
  assetUrl,
  checkManifest,
  ensureDirFor,
  markVerified,
  modelsDir,
  NOT_PINNED,
  removeAsset,
  type AssetDto,
  type AssetEntry,
  type AssetsDto,
} from '@pace/core';
import { isRemote } from './remote';
import type { Services } from './services';

/** Opens a source for reading. The real one speaks https; tests supply one that reads a local fixture. */
export type AssetFetcher = (url: string, signal: AbortSignal) => Promise<AsyncIterable<Uint8Array>>;

/** The only way out to the internet in this file: https, and only when a download was confirmed. */
export const httpsFetcher: AssetFetcher = async (url, signal) => {
  if (!url.startsWith('https://')) throw new Error('Only https addresses can be downloaded.');
  const res = await fetch(url, { signal, redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`The download server answered ${res.status}.`);
  return res.body as unknown as AsyncIterable<Uint8Array>;
};

/** Reads `file://` addresses from disk. Used for fixtures only: it is never the fetcher of a shipped entry. */
export const fileFetcher: AssetFetcher = async (url) => {
  if (!url.startsWith('file://')) throw new Error('Not a local fixture.');
  return createReadStream(fileURLToPath(url)) as AsyncIterable<Uint8Array>;
};

interface Running {
  controller: AbortController;
  received: number;
  total: number;
  done: Promise<void>;
}

const INCOMING = '.incoming';

export class AssetManager {
  private readonly entries = new Map<string, { entry: AssetEntry; fetcher: AssetFetcher }>();
  private readonly running = new Map<string, Running>();
  private readonly errors = new Map<string, string>();

  constructor(private readonly opts: { home: string; manifest?: readonly AssetEntry[]; fetcher?: AssetFetcher; now?: () => number }) {
    for (const entry of opts.manifest ?? ASSET_MANIFEST) this.entries.set(entry.id, { entry, fetcher: opts.fetcher ?? httpsFetcher });
  }

  /** Adds an entry with its own source. Tests use it to register a fixture; nothing else calls it. */
  register(entry: AssetEntry, fetcher: AssetFetcher): string[] {
    const issues = checkManifest([entry], { allowFileUrls: true });
    if (this.entries.has(entry.id)) issues.push(`asset "${entry.id}": the id is already in the manifest`);
    if (issues.length === 0) this.entries.set(entry.id, { entry, fetcher });
    return issues;
  }

  entry(id: string): AssetEntry | undefined {
    return this.entries.get(id)?.entry;
  }

  private dto(entry: AssetEntry): AssetDto {
    const run = this.running.get(entry.id);
    const present = assetState(this.opts.home, entry) === 'present';
    const error = this.errors.get(entry.id) ?? null;
    const pinned = assetPinned(entry);
    return {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      enables: entry.enables,
      usedBy: entry.usedBy,
      homepage: entry.homepage,
      license: { spdx: entry.license.spdx, url: entry.license.url, attribution: entry.license.attribution ?? null },
      bytes: assetBytes(entry),
      approximate: !pinned,
      state: run ? 'downloading' : present ? 'present' : error ? 'failed' : 'absent',
      canDownload: pinned && !run && !present,
      blocked: pinned ? null : NOT_PINNED,
      notUsedYet: entry.notUsedYet ?? null,
      progress: run ? { receivedBytes: run.received, totalBytes: run.total } : null,
      error: run || present ? null : error,
      served: present ? entry.files.map((f) => assetUrl(entry.id, f.path)) : [],
    };
  }

  list(): AssetsDto {
    const assets = [...this.entries.values()].map(({ entry }) => this.dto(entry));
    return { assets, folder: modelsDir(this.opts.home), bytesOnDisk: assets.filter((a) => a.state === 'present').reduce((sum, a) => sum + a.bytes, 0) };
  }

  one(id: string): AssetDto | null {
    const found = this.entries.get(id);
    return found ? this.dto(found.entry) : null;
  }

  /** Starts a download. The caller has already checked that the learner confirmed it. */
  start(id: string): { ok: true } | { ok: false; status: 404 | 409; error: string } {
    const found = this.entries.get(id);
    if (!found) return { ok: false, status: 404, error: 'There is no such download.' };
    const { entry, fetcher } = found;
    if (!assetPinned(entry)) return { ok: false, status: 409, error: NOT_PINNED };
    if (this.running.has(id)) return { ok: false, status: 409, error: 'This is already downloading.' };
    if (assetState(this.opts.home, entry) === 'present') return { ok: false, status: 409, error: 'This is already on this computer.' };
    this.errors.delete(id);
    const run: Running = { controller: new AbortController(), received: 0, total: assetBytes(entry), done: Promise.resolve() };
    this.running.set(id, run);
    run.done = this.fetchAll(entry, fetcher, run)
      .catch((error: unknown) => {
        // Nothing half-arrived is ever left behind or served.
        rmSync(assetDir(this.opts.home, id), { recursive: true, force: true });
        this.errors.set(id, run.controller.signal.aborted ? 'The download was stopped. Nothing was kept.' : `${error instanceof Error ? error.message : 'The download failed.'} Nothing was kept.`);
      })
      .finally(() => {
        this.running.delete(id);
      });
    return { ok: true };
  }

  private async fetchAll(entry: AssetEntry, fetcher: AssetFetcher, run: Running): Promise<void> {
    const dir = assetDir(this.opts.home, entry.id);
    // Start clean: an older version, or the leftovers of a download that was cut off, are removed first.
    rmSync(dir, { recursive: true, force: true });
    const incoming = join(dir, INCOMING);
    for (const pin of entry.files) {
      const target = join(incoming, pin.path);
      ensureDirFor(target);
      const hash = createHash('sha256');
      let bytes = 0;
      const source = await fetcher(pin.url, run.controller.signal);
      const out = createWriteStream(target);
      // A disk that is full, or a file that can't be opened, is reported by the stream as an event.
      // It is caught here and becomes this download's failure, like any other.
      let writeError: Error | null = null;
      const closed = new Promise<void>((resolve) => out.once('close', () => resolve()));
      out.on('error', (error) => {
        writeError = error;
      });
      const failed = (): Error | null => writeError;
      try {
        for await (const chunk of source) {
          if (run.controller.signal.aborted) throw new Error('stopped');
          if (failed()) break;
          bytes += chunk.byteLength;
          // More than was promised is refused at once, not after filling the disk.
          if (bytes > pin.bytes) throw new Error(`"${pin.path}" is larger than expected.`);
          hash.update(chunk);
          run.received += chunk.byteLength;
          if (!out.write(chunk)) await Promise.race([new Promise<void>((resolve) => out.once('drain', () => resolve())), closed]);
        }
      } finally {
        if (failed()) out.destroy();
        else out.end();
        await closed;
      }
      if (failed()) throw new Error(`"${pin.path}" could not be written to this computer’s disk.`);
      if (bytes !== pin.bytes) throw new Error(`"${pin.path}" arrived as ${bytes} bytes; ${pin.bytes} were expected.`);
      if (hash.digest('hex') !== pin.sha256) throw new Error(`"${pin.path}" does not match its checksum, so it was deleted.`);
    }
    // Every file matched. Move them into place and record that they were verified.
    for (const pin of entry.files) {
      const to = join(dir, pin.path);
      ensureDirFor(to);
      renameSync(join(incoming, pin.path), to);
    }
    rmSync(incoming, { recursive: true, force: true });
    markVerified(dir, entry, (this.opts.now ?? Date.now)());
  }

  cancel(id: string): boolean {
    const run = this.running.get(id);
    run?.controller.abort();
    return !!run;
  }

  /** Deletes an asset from this computer. A running download of it is stopped first. */
  async remove(id: string): Promise<boolean> {
    if (!this.entries.has(id)) return false;
    const run = this.running.get(id);
    if (run) {
      run.controller.abort();
      await run.done;
    }
    removeAsset(this.opts.home, id);
    this.errors.delete(id);
    return true;
  }

  /** Resolves when no download is running. For tests. */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running.values()].map((r) => r.done));
  }

  /** Stops everything, at shutdown. */
  stop(): void {
    for (const run of this.running.values()) run.controller.abort();
  }
}

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
};

export function registerAssetRoutes(app: Hono, s: Services, opts: { test?: boolean } = {}): AssetManager {
  const manager = new AssetManager({ home: s.paths.home, now: () => s.now() });

  // Where the files are kept names the Windows user, which is no paired device's business.
  app.get('/api/assets', (c) => c.json(isRemote(c) ? { ...manager.list(), folder: '' } : manager.list()));

  // A download starts only when the request says the learner confirmed this one item (spec/10 §10.0).
  app.post('/api/assets/:id/download', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { confirm?: unknown } | null;
    if (body?.confirm !== true) return c.json({ error: 'Confirm this download first.' }, 400);
    const started = manager.start(c.req.param('id'));
    if (!started.ok) return c.json({ error: started.error }, started.status);
    return c.json(manager.one(c.req.param('id')), 202);
  });

  app.post('/api/assets/:id/cancel', (c) => c.json({ ok: manager.cancel(c.req.param('id')) }));

  app.delete('/api/assets/:id', async (c) => ((await manager.remove(c.req.param('id'))) ? c.json(manager.one(c.req.param('id'))) : c.json({ error: 'There is no such download.' }, 404)));

  // Tests only: registers a fixture asset whose files are read from a local folder. Never registered in normal use.
  if (opts.test) {
    app.post('/api/test/assets', async (c) => {
      const entry = (await c.req.json().catch(() => null)) as AssetEntry | null;
      if (!entry || typeof entry.id !== 'string' || !Array.isArray(entry.files)) return c.json({ error: 'Send an asset entry.' }, 400);
      const issues = manager.register(entry, fileFetcher);
      return issues.length > 0 ? c.json({ error: 'That entry is not valid.', issues }, 400) : c.json(manager.one(entry.id), 201);
    });
  }

  // "Where is it served": a present asset's own files, from the app's own origin, and nothing else.
  app.get('/models/:id/*', (c) => {
    const id = c.req.param('id');
    const entry = ASSET_ID.test(id) ? manager.entry(id) : undefined;
    let path: string;
    try {
      path = decodeURIComponent(c.req.path.slice(`/models/${id}/`.length));
    } catch {
      return c.text('Bad request', 400);
    }
    const file = entry && assetState(s.paths.home, entry) === 'present' ? assetFilePath(s.paths.home, entry, path) : null;
    if (!file || !existsSync(file)) return c.text('Not found', 404);
    c.header('Content-Type', MIME[extname(file).toLowerCase()] ?? 'application/octet-stream');
    c.header('Content-Length', String(statSync(file).size));
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
    c.header('Cache-Control', 'no-cache');
    return c.body(Readable.toWeb(createReadStream(file)) as ReadableStream);
  });
  app.all('/models/*', (c) => c.text('Not found', 404));

  return manager;
}
