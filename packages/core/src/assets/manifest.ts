// The model and asset manager's manifest (spec/10 §10.0). Every large file the app can use but does
// not ship with (speech models, pose models, instrument samples, stroke data) is one entry here.
// Nothing is fetched until the learner has seen its name, size, license and what it enables, and
// has confirmed that one download. Files are kept in the app's own data folder and served by the
// local server; a page never fetches them from the internet.
//
// THE INTERFACE, for any track that needs a large asset:
//   1. Add your entries in a file of your own under `assets/entries/`, and spread them into
//      `ASSET_MANIFEST` below (one import, one line).
//   2. "Is it present?"  → `assetPresent(home, id)` on the server (`assets/store.ts`), or the
//      `present` flag of `GET /api/assets` in the browser.
//   3. "Where is it served?" → `assetUrl(id, path)`: a same-origin URL under `/models/`.
//   4. An activity that needs it declares the requirement `model:<id>` (`audio/capabilities.ts`).
//
// An entry can only be downloaded when every one of its files is pinned: an exact size and a
// SHA-256. What arrives is checked against both and deleted if it differs. An entry without pins is
// listed, so the learner can see what is planned, but it cannot be fetched.
import { AUDIO_ASSETS } from './entries/audio';

export interface AssetFile {
  /** Where the file is kept under the asset's folder: "onnx/encoder.onnx". Letters, digits, dot, dash, underscore and "/" only. */
  path: string;
  /** Where it is fetched from, over https. */
  url: string;
  /** Its exact size in bytes. */
  bytes: number;
  /** Its SHA-256, in hex. */
  sha256: string;
}

export interface AssetLicense {
  /** An SPDX identifier where one exists: "MIT", "Apache-2.0", "CC0-1.0". */
  spdx: string;
  /** Where the license text or the project's statement of it can be read. */
  url: string;
  /** A line that must be shown with the asset, when its license asks for one. */
  attribution?: string;
}

export interface AssetEntry {
  /** A short id used in URLs and folder names: lower-case letters, digits and dashes. */
  id: string;
  name: string;
  version: string;
  /** What it makes possible, in one plain sentence a learner reads before deciding. */
  enables: string;
  license: AssetLicense;
  /** The project it comes from. */
  homepage: string;
  /** The files, each pinned. Empty while the entry is not pinned yet. */
  files: AssetFile[];
  /** A size to show while the entry is not pinned. Ignored once `files` is filled in. */
  approxBytes?: number;
  /** Which part of the app uses it. */
  usedBy: string;
  /** Set when this build cannot use the asset even if it were downloaded, in a sentence. */
  notUsedYet?: string;
}

export const ASSET_ID = /^[a-z0-9][a-z0-9-]{1,48}$/;
export const ASSET_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const SHA256 = /^[a-f0-9]{64}$/;
/** No single file may be larger than this (4 GiB). */
export const MAX_ASSET_BYTES = 4 * 1024 ** 3;

/** Every asset the app knows about. New entries are added here. */
export const ASSET_MANIFEST: readonly AssetEntry[] = [...AUDIO_ASSETS];

export const assetById = (id: string, manifest: readonly AssetEntry[] = ASSET_MANIFEST): AssetEntry | undefined => manifest.find((a) => a.id === id);

/** The size to show: exact when pinned, otherwise the stated estimate. */
export const assetBytes = (a: AssetEntry): number => (a.files.length > 0 ? a.files.reduce((sum, f) => sum + f.bytes, 0) : (a.approxBytes ?? 0));

/** True when every file has an exact size and hash, so what arrives can be verified. */
export const assetPinned = (a: AssetEntry): boolean => a.files.length > 0;

/** Where a file of an asset is served by the local server. Same origin as the app; never the internet. */
export const assetUrl = (id: string, path: string): string => `/models/${id}/${path}`;

/** Problems with a manifest, as sentences. Empty when it is sound. A test runs this on the shipped one. */
export function checkManifest(manifest: readonly AssetEntry[], opts: { allowFileUrls?: boolean } = {}): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const a of manifest) {
    const at = `asset "${a.id}"`;
    if (!ASSET_ID.test(a.id)) issues.push(`${at}: the id must be lower-case letters, digits and dashes`);
    if (seen.has(a.id)) issues.push(`${at}: the id is used twice`);
    seen.add(a.id);
    const required = [
      ['name', a.name],
      ['version', a.version],
      ['enables', a.enables],
      ['usedBy', a.usedBy],
    ] as const;
    for (const [field, value] of required) if (!value.trim()) issues.push(`${at}: ${field} is empty`);
    if (!a.license.spdx.trim()) issues.push(`${at}: it has no license`);
    // The license policy of spec/12 §12.5: nothing copyleft or non-commercial is offered through the manifest.
    if (/(GPL|\bNC\b|NonCommercial)/i.test(a.license.spdx)) issues.push(`${at}: license "${a.license.spdx}" is not allowed in the manifest (spec/12 §12.5)`);
    for (const url of [a.license.url, a.homepage]) if (!/^https:\/\//.test(url)) issues.push(`${at}: "${url}" must be an https address`);
    if (a.files.length === 0 && !(a.approxBytes && a.approxBytes > 0)) issues.push(`${at}: it has neither pinned files nor an approximate size`);
    const paths = new Set<string>();
    for (const f of a.files) {
      if (!ASSET_PATH.test(f.path) || f.path.split('/').some((part) => part === '..' || part === '.')) issues.push(`${at}: "${f.path}" is not a safe file path`);
      if (f.path === 'asset.json') issues.push(`${at}: "asset.json" is the manager's own file name`);
      if (paths.has(f.path)) issues.push(`${at}: "${f.path}" is listed twice`);
      paths.add(f.path);
      if (!(opts.allowFileUrls ? /^(https|file):\/\//.test(f.url) : /^https:\/\//.test(f.url))) issues.push(`${at}: "${f.path}" must be fetched over https`);
      if (!Number.isInteger(f.bytes) || f.bytes <= 0 || f.bytes > MAX_ASSET_BYTES) issues.push(`${at}: "${f.path}" needs its exact size in bytes`);
      if (!SHA256.test(f.sha256)) issues.push(`${at}: "${f.path}" needs its SHA-256 in lower-case hex`);
    }
  }
  return issues;
}
