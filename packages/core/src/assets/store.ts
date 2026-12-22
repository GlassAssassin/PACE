// Where downloaded assets live and how they are checked (spec/10 §10.0). Files and hashes only:
// the fetching itself is in the server (`apps/server/src/assets.ts`), because the core has no
// network code. An asset is "present" only once every file has been checked against its pinned
// size and SHA-256 and a small record of that has been written next to them.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, sep } from 'node:path';
import { ASSET_ID, ASSET_MANIFEST, ASSET_PATH, assetById, type AssetEntry, type AssetFile } from './manifest';

/** The folder every asset is kept under: `%USERPROFILE%\.pace\models` (spec/10 §10.0). */
export const modelsDir = (home: string): string => join(home, 'models');
export const assetDir = (home: string, id: string): string => {
  if (!ASSET_ID.test(id)) throw new Error('That is not an asset id.');
  return join(modelsDir(home), id);
};

const RECORD = 'asset.json';

export interface AssetRecord {
  id: string;
  version: string;
  /** Each file as it was when verified: its pins, and when it was last written. */
  files: { path: string; bytes: number; sha256: string; mtimeMs?: number }[];
  verifiedAt: number;
}

/** A file's SHA-256 and size, read in pieces so a large model never has to fit in memory. */
export function hashFile(file: string): { sha256: string; bytes: number } {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(file, 'r');
  let bytes = 0;
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
      bytes += read;
    }
  } finally {
    closeSync(fd);
  }
  return { sha256: hash.digest('hex'), bytes };
}

/** One file against its pin. Null when it matches; otherwise what is wrong, in a sentence. */
export function checkFile(file: string, pin: Pick<AssetFile, 'path' | 'bytes' | 'sha256'>): string | null {
  if (!existsSync(file)) return `"${pin.path}" is missing.`;
  const size = statSync(file).size;
  if (size !== pin.bytes) return `"${pin.path}" is ${size} bytes; ${pin.bytes} were expected.`;
  return hashFile(file).sha256 === pin.sha256 ? null : `"${pin.path}" does not match its checksum.`;
}

/** Checks every file of an asset in a folder against its pins. Empty when all match. */
export function verifyFiles(dir: string, entry: AssetEntry): string[] {
  if (entry.files.length === 0) return ['This asset has no pinned files, so nothing can be verified.'];
  return entry.files.map((f) => checkFile(join(dir, f.path), f)).filter((p): p is string => p !== null);
}

function readRecord(dir: string): AssetRecord | null {
  try {
    return JSON.parse(readFileSync(join(dir, RECORD), 'utf8')) as AssetRecord;
  } catch {
    return null;
  }
}

/** Writes the record that makes an asset "present". Call only after `verifyFiles` came back empty. */
export function markVerified(dir: string, entry: AssetEntry, now: number): void {
  const record: AssetRecord = { id: entry.id, version: entry.version, files: entry.files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256, mtimeMs: Math.round(statSync(join(dir, path)).mtimeMs) })), verifiedAt: now };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, RECORD), JSON.stringify(record, null, 2));
}

export type AssetState = 'present' | 'absent';

/**
 * Is this exact version of the asset here, verified? A quick check: the record, and that each file
 * is still the size it was and has not been written to since it was verified. The full hash is
 * taken when the download finishes, not on every question. A file that was touched afterwards,
 * even to the same length, makes the asset absent until it is downloaded again.
 */
export function assetState(home: string, entry: AssetEntry): AssetState {
  if (entry.files.length === 0) return 'absent';
  const dir = assetDir(home, entry.id);
  const record = readRecord(dir);
  if (!record || record.id !== entry.id || record.version !== entry.version || !Array.isArray(record.files)) return 'absent';
  const pinned = new Map(record.files.map((f) => [f.path, f]));
  const ok = entry.files.every((f) => {
    const had = pinned.get(f.path);
    const file = join(dir, f.path);
    if (!had || had.sha256 !== f.sha256 || had.bytes !== f.bytes || typeof had.mtimeMs !== 'number' || !existsSync(file)) return false;
    const stat = statSync(file);
    return stat.size === f.bytes && Math.round(stat.mtimeMs) === had.mtimeMs;
  });
  return ok ? 'present' : 'absent';
}

/** "Is it present?" for any part of the app, by asset id. An id the manifest does not know is never present. */
export function assetPresent(home: string, id: string, manifest: readonly AssetEntry[] = ASSET_MANIFEST): boolean {
  const entry = assetById(id, manifest);
  return !!entry && assetState(home, entry) === 'present';
}

/** The ids of every asset that is present. */
export const presentAssets = (home: string, manifest: readonly AssetEntry[] = ASSET_MANIFEST): string[] => manifest.filter((a) => assetState(home, a) === 'present').map((a) => a.id);

/** Deletes an asset's folder and everything in it. */
export function removeAsset(home: string, id: string): void {
  rmSync(assetDir(home, id), { recursive: true, force: true });
}

/** The file on disk for a served path, or null when the path is not one of the asset's own files. Never leaves the asset's folder. */
export function assetFilePath(home: string, entry: AssetEntry, path: string): string | null {
  if (!ASSET_PATH.test(path) || !entry.files.some((f) => f.path === path)) return null;
  const dir = normalize(assetDir(home, entry.id));
  const file = normalize(join(dir, path));
  return file.startsWith(dir + sep) ? file : null;
}

/** Makes the folder a file will be written into. */
export const ensureDirFor = (file: string): void => {
  mkdirSync(dirname(file), { recursive: true });
};
