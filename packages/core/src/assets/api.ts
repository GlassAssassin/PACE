// What the download manager screen is sent (spec/10 §10.0): for each asset, its name, size, license,
// what it enables and where it stands. Plain data, built field by field on the server.
export interface AssetDto {
  id: string;
  name: string;
  version: string;
  enables: string;
  usedBy: string;
  homepage: string;
  license: { spdx: string; url: string; attribution: string | null };
  /** Size in bytes: exact for a pinned asset, an estimate otherwise. */
  bytes: number;
  approximate: boolean;
  state: 'present' | 'absent' | 'downloading' | 'failed';
  /** False when it cannot be fetched: it is not pinned, or it is already here or on its way. */
  canDownload: boolean;
  /** Why it cannot be downloaded, when that is not obvious from its state. */
  blocked: string | null;
  /** Set when this build could not use the asset even if it were here. */
  notUsedYet: string | null;
  progress: { receivedBytes: number; totalBytes: number } | null;
  /** What went wrong with the last download, in a sentence. */
  error: string | null;
  /** Where each file is served once the asset is present: same-origin paths under /models/. */
  served: string[];
}

export interface AssetsDto {
  assets: AssetDto[];
  /** The folder on this computer the files are kept in. */
  folder: string;
  /** Bytes used by everything that is present. */
  bytesOnDisk: number;
}

/** The wording of the one thing that stops an unpinned asset from being fetched. */
export const NOT_PINNED = 'This download has not been checked and pinned for this version yet, so it can’t be fetched.';
