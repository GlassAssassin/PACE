import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ASSET_MANIFEST, assetById, assetBytes, assetPinned, assetUrl, checkManifest, type AssetEntry } from './manifest';
import { assetDir, assetFilePath, assetPresent, assetState, checkFile, hashFile, markVerified, modelsDir, presentAssets, removeAsset, verifyFiles } from './store';

const sha = (data: string): string => createHash('sha256').update(data).digest('hex');
const entry = (over: Partial<AssetEntry> = {}): AssetEntry => ({
  id: 'fixture-model',
  name: 'Fixture model',
  version: '1.0.0',
  enables: 'Nothing real.',
  license: { spdx: 'MIT', url: 'https://example.org/licence' },
  homepage: 'https://example.org/',
  usedBy: 'Tests',
  files: [
    { path: 'config.json', url: 'https://example.org/config.json', bytes: 13, sha256: sha('{"a":"hello"}') },
    { path: 'onnx/model.bin', url: 'https://example.org/model.bin', bytes: 5, sha256: sha('12345') },
  ],
  ...over,
});
/** A data folder holding the fixture's files, written but not yet marked as verified. */
function placed(e: AssetEntry): string {
  const home = mkdtempSync(join(tmpdir(), 'pace-assets-'));
  const dir = assetDir(home, e.id);
  mkdirSync(join(dir, 'onnx'), { recursive: true });
  writeFileSync(join(dir, 'config.json'), '{"a":"hello"}');
  writeFileSync(join(dir, 'onnx', 'model.bin'), '12345');
  return home;
}

describe('the shipped manifest', () => {
  it('is sound: unique ids, a license, https addresses, a size, and nothing copyleft or non-commercial', () => {
    expect(checkManifest(ASSET_MANIFEST)).toEqual([]);
    expect(ASSET_MANIFEST.length).toBeGreaterThan(0);
  });

  it('holds no pinned entry yet, so nothing in it can be fetched', () => {
    // Pinning needs a file's exact size and hash, which only a download can give. See assets/entries/audio.ts.
    for (const a of ASSET_MANIFEST) {
      expect(assetPinned(a), a.id).toBe(false);
      expect(assetBytes(a), a.id).toBeGreaterThan(0);
      expect(a.notUsedYet, a.id).toBeTruthy();
    }
  });

  it('finds an entry by id and says where its files are served', () => {
    expect(assetById('whisper-base')?.license.spdx).toBe('MIT');
    expect(assetById('nope')).toBeUndefined();
    expect(assetUrl('whisper-base', 'onnx/encoder.onnx')).toBe('/models/whisper-base/onnx/encoder.onnx');
  });
});

describe('checking a manifest', () => {
  const problems = (over: Partial<AssetEntry>): string => checkManifest([entry(over)]).join(' | ');

  it('accepts a pinned entry and sizes it exactly', () => {
    expect(checkManifest([entry()])).toEqual([]);
    expect(assetBytes(entry())).toBe(18);
    expect(assetPinned(entry())).toBe(true);
  });

  it('refuses a bad id, a repeated id and missing words', () => {
    expect(problems({ id: 'Bad Id' })).toContain('lower-case letters, digits and dashes');
    expect(checkManifest([entry(), entry()]).join(' ')).toContain('used twice');
    expect(problems({ enables: ' ' })).toContain('enables is empty');
  });

  it('refuses a license the policy forbids, and an entry with none', () => {
    for (const spdx of ['GPL-3.0-only', 'AGPL-3.0', 'LGPL-2.1', 'CC-BY-NC-4.0', 'CC-BY-NC-SA-4.0']) expect(problems({ license: { spdx, url: 'https://example.org/l' } }), spdx).toContain('not allowed in the manifest');
    expect(problems({ license: { spdx: '', url: 'https://example.org/l' } })).toContain('no license');
    for (const spdx of ['MIT', 'Apache-2.0', 'CC0-1.0', 'BSD-2-Clause', 'CC-BY-4.0']) expect(problems({ license: { spdx, url: 'https://example.org/l' } }), spdx).toBe('');
  });

  it('refuses anything but https, an unsafe path, and a file without an exact size and hash', () => {
    const file = entry().files[0]!;
    expect(problems({ homepage: 'http://example.org/' })).toContain('must be an https address');
    expect(problems({ files: [{ ...file, url: 'http://example.org/x' }] })).toContain('must be fetched over https');
    expect(problems({ files: [{ ...file, url: 'file:///c:/x' }] })).toContain('must be fetched over https');
    expect(checkManifest([entry({ files: [{ ...file, url: 'file:///c:/x' }] })], { allowFileUrls: true })).toEqual([]);
    for (const path of ['../escape.bin', '/abs.bin', 'a/../b', 'a\\b', 'has space.bin', 'asset.json']) expect(problems({ files: [{ ...file, path }] }), path).not.toBe('');
    expect(problems({ files: [{ ...file, bytes: 0 }] })).toContain('exact size');
    expect(problems({ files: [{ ...file, sha256: 'ABC' }] })).toContain('SHA-256');
    expect(problems({ files: [file, file] })).toContain('listed twice');
    expect(problems({ files: [], approxBytes: undefined })).toContain('neither pinned files nor an approximate size');
  });
});

describe('the store', () => {
  it('hashes a file and checks it against its pin', () => {
    const home = placed(entry());
    const file = join(assetDir(home, 'fixture-model'), 'config.json');
    expect(hashFile(file)).toEqual({ sha256: sha('{"a":"hello"}'), bytes: 13 });
    expect(checkFile(file, entry().files[0]!)).toBeNull();
    expect(checkFile(file, { ...entry().files[0]!, bytes: 14 })).toContain('14 were expected');
    expect(checkFile(file, { ...entry().files[0]!, sha256: '0'.repeat(64) })).toContain('does not match its checksum');
    expect(checkFile(join(home, 'missing'), entry().files[0]!)).toContain('is missing');
    rmSync(home, { recursive: true, force: true });
  });

  it('is present only once every file matched and that was recorded', () => {
    const e = entry();
    const home = placed(e);
    expect(modelsDir(home)).toBe(join(home, 'models'));
    // The files are there, but nothing has verified them.
    expect(assetState(home, e)).toBe('absent');
    expect(verifyFiles(assetDir(home, e.id), e)).toEqual([]);
    markVerified(assetDir(home, e.id), e, 1);
    expect(assetState(home, e)).toBe('present');
    expect(assetPresent(home, e.id, [e])).toBe(true);
    expect(presentAssets(home, [e])).toEqual([e.id]);
    // The shipped manifest does not know this id, so it is not present as far as the app is concerned.
    expect(assetPresent(home, e.id)).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });

  it('is absent again when a file changes size, a pin changes, or the version moves on', () => {
    const e = entry();
    const home = placed(e);
    markVerified(assetDir(home, e.id), e, 1);
    expect(assetState(home, { ...e, version: '1.0.1' })).toBe('absent');
    expect(assetState(home, { ...e, files: [{ ...e.files[0]!, sha256: '1'.repeat(64) }, e.files[1]!] })).toBe('absent');
    writeFileSync(join(assetDir(home, e.id), 'onnx', 'model.bin'), '123456');
    expect(assetState(home, e)).toBe('absent');
    expect(verifyFiles(assetDir(home, e.id), e)).toEqual(['"onnx/model.bin" is 6 bytes; 5 were expected.']);
    // An unpinned entry is never present, whatever is on disk.
    expect(assetState(home, { ...e, files: [], approxBytes: 10 })).toBe('absent');
    expect(verifyFiles(assetDir(home, e.id), { ...e, files: [] })[0]).toContain('no pinned files');
    rmSync(home, { recursive: true, force: true });
  });

  it('is absent when a file is rewritten after it was verified, even to the same length', () => {
    const e = entry();
    const home = placed(e);
    const file = join(assetDir(home, e.id), 'onnx', 'model.bin');
    markVerified(assetDir(home, e.id), e, 1);
    expect(assetState(home, e)).toBe('present');
    // Same five bytes long, different bytes, written a moment later.
    writeFileSync(file, '54321');
    const later = new Date(statSync(file).mtimeMs + 5000);
    utimesSync(file, later, later);
    expect(statSync(file).size).toBe(5);
    expect(assetState(home, e)).toBe('absent');
    expect(verifyFiles(assetDir(home, e.id), e)).toEqual(['"onnx/model.bin" does not match its checksum.']);
    rmSync(home, { recursive: true, force: true });
  });

  it('serves only an asset’s own files and never leaves its folder', () => {
    const e = entry();
    const home = placed(e);
    expect(assetFilePath(home, e, 'onnx/model.bin')).toBe(join(assetDir(home, e.id), 'onnx', 'model.bin'));
    for (const path of ['asset.json', '../../pace.db', 'onnx/../config.json', 'onnx', '', 'other.bin']) expect(assetFilePath(home, e, path), path).toBeNull();
    expect(() => assetDir(home, '../outside')).toThrow();
    removeAsset(home, e.id);
    expect(assetState(home, e)).toBe('absent');
    rmSync(home, { recursive: true, force: true });
  });
});
