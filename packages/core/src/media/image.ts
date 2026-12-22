// What an uploaded file is, decided from its bytes and never from its name or the type the browser
// claims (spec/10 §10.8). Only PNG, JPEG and WebP are taken, 15 MB at most. This file reads the
// first bytes and the size the header declares; it decodes nothing, so a file that would unpack into
// an enormous picture is refused before any decoder sees it. The server re-encodes what passes.

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
/** Width times height. A 50-megapixel phone photo fits; a decompression bomb does not. */
export const MAX_IMAGE_PIXELS = 64_000_000;
export const MAX_IMAGE_SIDE = 20_000;
/** Smaller than this on either side and there is nothing for a grader to make out. */
export const MIN_READABLE_SIDE = 32;

export const IMAGE_TYPES = ['png', 'jpeg', 'webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
export const IMAGE_MIME: Record<ImageType, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
export const IMAGE_EXT: Record<ImageType, string> = { png: 'png', jpeg: 'jpg', webp: 'webp' };
export const imageTypeOfMime = (mime: string): ImageType | null => IMAGE_TYPES.find((t) => IMAGE_MIME[t] === mime) ?? null;

export type UploadRefusal = 'empty' | 'too_large' | 'svg' | 'not_an_image' | 'too_many_pixels' | 'damaged';

/** What the learner is told, and what to do about it. Plain and short. */
export const UPLOAD_REFUSALS: Record<UploadRefusal, { error: string; fix: string }> = {
  empty: { error: 'That file is empty.', fix: 'Choose a PNG, JPEG or WebP picture.' },
  too_large: { error: 'That file is too large. The limit is 15 MB.', fix: 'Save it smaller, or take a screenshot of it, and upload that.' },
  svg: { error: 'SVG files can’t be uploaded.', fix: 'Export it as a PNG, or take a screenshot, and upload that.' },
  not_an_image: { error: 'That file is not a PNG, JPEG or WebP picture.', fix: 'Save or export it as PNG or JPEG, or take a screenshot, and upload that.' },
  too_many_pixels: { error: 'That picture has too many pixels to open safely.', fix: 'Make it smaller (64 megapixels at most), or take a screenshot of it, and upload that.' },
  damaged: { error: 'That picture could not be opened. The file may be damaged.', fix: 'Save it again, or take a screenshot, and upload that.' },
};

const ascii = (bytes: Uint8Array, at: number, length: number): string => String.fromCharCode(...bytes.subarray(at, at + length));
const u16be = (b: Uint8Array, at: number): number => (b[at]! << 8) | b[at + 1]!;
const u16le = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8);
const u24le = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const u32be = (b: Uint8Array, at: number): number => ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Does the file open like an SVG? It is refused either way (it is not one of the three kinds);
 * this only lets the refusal say what to do instead.
 */
function looksLikeSvg(bytes: Uint8Array): boolean {
  let head = '';
  // UTF-8 with or without a byte-order mark, or UTF-16: keep the plain letters of the first 4 KB.
  for (let i = 0; i < Math.min(bytes.length, 4096); i++) {
    const c = bytes[i]!;
    if (c >= 0x20 && c < 0x7f) head += String.fromCharCode(c);
  }
  return /<svg[\s>]/i.test(head);
}

export type Sniffed = { ok: true; type: ImageType; width: number; height: number } | { ok: false; refusal: UploadRefusal };

function pngSize(b: Uint8Array): { width: number; height: number } | null {
  // The header chunk comes first: length 13, "IHDR", then width and height.
  if (b.length < 24 || u32be(b, 8) !== 13 || ascii(b, 12, 4) !== 'IHDR') return null;
  return { width: u32be(b, 16), height: u32be(b, 20) };
}

function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1]!;
    // Fill bytes before a marker, and markers that carry no length.
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    const length = u16be(b, at + 2);
    if (length < 2) return null;
    // A start-of-frame marker holds the size. C4, C8 and CC are tables, not frames.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: u16be(b, at + 5), width: u16be(b, at + 7) };
    }
    // Scan data or the end before any frame: nothing to read a size from.
    if (marker === 0xda || marker === 0xd9) return null;
    at += 2 + length;
  }
  return null;
}

function webpSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 30) return null;
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8X') return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const bits = (b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24)) >>> 0;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ') {
    // A key frame starts with a 3-byte tag and the start code 9D 01 2A.
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  return null;
}

/**
 * Reads what a file is from its content. A file whose bytes are not PNG, JPEG or WebP is refused
 * whatever it is called; so is one that is too large, or whose header declares more pixels than
 * the app will ever unpack.
 */
export function sniffImage(bytes: Uint8Array): Sniffed {
  if (bytes.length === 0) return { ok: false, refusal: 'empty' };
  if (bytes.length > MAX_UPLOAD_BYTES) return { ok: false, refusal: 'too_large' };
  let type: ImageType | null = null;
  if (PNG_SIGNATURE.every((v, i) => bytes[i] === v)) type = 'png';
  else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) type = 'jpeg';
  else if (bytes.length >= 16 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') type = 'webp';
  if (!type) return { ok: false, refusal: looksLikeSvg(bytes) ? 'svg' : 'not_an_image' };
  const size = type === 'png' ? pngSize(bytes) : type === 'jpeg' ? jpegSize(bytes) : webpSize(bytes);
  if (!size || size.width < 1 || size.height < 1) return { ok: false, refusal: 'damaged' };
  if (size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE || size.width * size.height > MAX_IMAGE_PIXELS) return { ok: false, refusal: 'too_many_pixels' };
  return { ok: true, type, width: size.width, height: size.height };
}
