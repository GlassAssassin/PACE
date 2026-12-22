// Where a stored picture is, and reading one back. A file's place follows from its row's own id,
// profile and type and from nothing else: no row, request or learner ever supplies a path, so a
// forged or imported row cannot point the app at another file. What is read is checked again by
// its content before anything is done with it.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { mediaAssets } from '@pace/db';
import { IMAGE_EXT, IMAGE_MIME, imageTypeOfMime, MAX_UPLOAD_BYTES, sniffImage, type ImageType } from './image';

export type MediaRow = typeof mediaAssets.$inferSelect;

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The folder that holds one profile's pictures, or null for an id that is not an id. */
export const profileMediaDir = (mediaDir: string, profileId: string): string | null => (ULID.test(profileId) ? join(mediaDir, profileId) : null);

/** The file a row's picture is kept in, or null when the row's id, profile or type is not what the app writes. */
export function mediaFile(mediaDir: string, row: Pick<MediaRow, 'id' | 'profileId' | 'mime'>): string | null {
  const type = imageTypeOfMime(row.mime);
  const dir = profileMediaDir(mediaDir, row.profileId);
  if (!type || !dir || !ULID.test(row.id)) return null;
  return join(dir, `${row.id}.${IMAGE_EXT[type]}`);
}

export interface StoredImage {
  type: ImageType;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  data: Buffer;
}

/**
 * Reads a row's picture. Null when the file is not there (a restored profile has the rows but not
 * the files), is not a file, is too large, or is not the kind of picture its row says it is.
 */
export function readMediaFile(mediaDir: string, row: Pick<MediaRow, 'id' | 'profileId' | 'mime'>): StoredImage | null {
  const file = mediaFile(mediaDir, row);
  if (!file) return null;
  try {
    if (!existsSync(file)) return null;
    const stat = statSync(file);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_UPLOAD_BYTES) return null;
    const data = readFileSync(file);
    const sniffed = sniffImage(data);
    if (!sniffed.ok || IMAGE_MIME[sniffed.type] !== row.mime) return null;
    return { type: sniffed.type, mime: row.mime as StoredImage['mime'], data };
  } catch {
    return null;
  }
}
