// Reading a learner's own material as text and cutting it into passages (Phase 6, part 6c). All of it is plain
// code over strings: nothing in a file is run, followed or obeyed, and what comes out is what the page shows
// under "what was read" and what a call is later given, piece by piece.
import { MATERIAL_LIMITS, PASSAGE_MAX_CHARS, PASSAGE_TARGET_CHARS } from './limits';

export interface Passage {
  /** Where the passage is in the material: its headings, its page, or a part number. */
  label: string;
  text: string;
}

/**
 * The text of a file's bytes, or null when they are not text. UTF-8 (with or without a mark at the start), or
 * UTF-16 with its mark. A file with bytes no text has (a document format, a picture) is refused, not guessed at.
 */
export function decodeText(bytes: Uint8Array): string | null {
  const utf16 = bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
  let text: string;
  try {
    text = new TextDecoder(utf16 ? (bytes[0] === 0xff ? 'utf-16le' : 'utf-16be') : 'utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  // Text has line ends and tabs among its control characters, and next to nothing else.
  let odd = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0) return null;
    if (c < 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12) odd++;
  }
  return odd > text.length / 200 ? null : text;
}

/**
 * Characters that are not seen and can carry something a reader would not notice: zero-width marks, direction
 * overrides, and the "tag" letters. They are removed, so what the learner is shown is all there is.
 */
const UNSEEN = /[\u200B\u2060\uFEFF\u00AD\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]/gu;
// Control characters other than the line feed and the tab.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/** Text as it is kept: one kind of line end, no control or unseen characters, no trailing spaces, no long runs of blank lines. */
export function cleanText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(UNSEEN, '')
    .replace(CONTROL, '')
    .normalize('NFC')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** A name for display and for a call's data field: one line, no control characters, not too long. */
export function cleanTitle(raw: string): string {
  const one = cleanText(raw).replace(/\s+/g, ' ').trim();
  return one.length > MATERIAL_LIMITS.titleChars ? `${one.slice(0, MATERIAL_LIMITS.titleChars - 1).trimEnd()}…` : one;
}

/** A file's name without its folder or its ending, as a title. */
export function titleFromFileName(name: string): string {
  const base = name.replace(/^.*[\\/]/, '').replace(/\.[A-Za-z0-9]{1,8}$/, '');
  return cleanTitle(base.replace(/[_]+/g, ' '));
}

const ATX = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^ {0,3}(```|~~~)/;
const short = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const headingText = (s: string): string => short(s.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim(), 80);

/** A line that reads as a heading in text with no Markdown marks: short, alone between blank lines, and numbered, in capitals or named as a part. */
function plainHeading(line: string, before: string | undefined, after: string | undefined): boolean {
  const t = line.trim();
  if (!t || t.length > 80 || (before ?? '').trim() || (after ?? '').trim()) return false;
  if (/[.,;:!?]$/.test(t) || t.split(/\s+/).length > 12) return false;
  return /^(\d+(\.\d+)*[.)]?\s+\S|(chapter|section|part|unit|lesson|week|module|topic)\b)/i.test(t) || (/\p{Lu}/u.test(t) && !/\p{Ll}/u.test(t));
}

interface Block {
  label: string;
  text: string;
}

/** The paragraphs of a text, each with the headings it sits under. Fenced code is kept whole, and a `#` inside it is not a heading. */
function blocksOf(text: string): Block[] {
  const lines = text.split('\n');
  const marked = lines.some((l) => ATX.test(l));
  const path: { level: number; text: string }[] = [];
  const blocks: Block[] = [];
  let para: string[] = [];
  let fenced: string | null = null;
  /** The heading that was opened last, until something is written under it or a heading beneath it opens. */
  let bare: { level: number; text: string; under: string } | null = null;
  const labelOf = (parts: { text: string }[]) => short(parts.map((p) => p.text).join(' › '), 160);
  const label = () => labelOf(path);
  /**
   * A heading with nothing under it (a line of a syllabus, a list of topics) is kept as text, under the heading
   * above it, so a material that is all headings is still read and its lines stay together.
   */
  const keepBare = () => {
    if (bare) blocks.push({ label: bare.under, text: bare.text });
    bare = null;
  };
  const flush = () => {
    const body = para.join('\n').trim();
    if (body) {
      bare = null;
      blocks.push({ label: label(), text: body });
    }
    para = [];
  };
  const open = (level: number, title: string) => {
    flush();
    // A heading that opens beneath the last one gives it something under it; any other leaves it bare.
    if (bare && level > bare.level) bare = null;
    keepBare();
    while (path.length > 0 && path[path.length - 1]!.level >= level) path.pop();
    const text = headingText(title);
    if (!text) return;
    bare = { level, text, under: label() };
    path.push({ level, text });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fenced) {
      para.push(line);
      if (fence && fence[1] === fenced) fenced = null;
      continue;
    }
    if (fence) {
      fenced = fence[1]!;
      para.push(line);
      continue;
    }
    const atx = ATX.exec(line);
    if (atx) {
      open(atx[1]!.length, atx[2]!);
      continue;
    }
    // A line underlined with === or --- is a heading too.
    const under = lines[i + 1] ?? '';
    if (line.trim() && para.length === 0 && /^ {0,3}(=+|-{3,})\s*$/.test(under) && !/^ {0,3}[-*+>]/.test(line)) {
      open(under.trim().startsWith('=') ? 1 : 2, line);
      i++;
      continue;
    }
    if (!marked && plainHeading(line, lines[i - 1], lines[i + 1])) {
      open(/^\d+\.\d+/.test(line.trim()) ? 2 : 1, line);
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  keepBare();
  return blocks;
}

/** Cuts one long paragraph at sentence ends, then at spaces, so no piece is over the limit. */
function splitLong(text: string): string[] {
  if (text.length <= PASSAGE_MAX_CHARS) return [text];
  const out: string[] = [];
  let current = '';
  const push = (piece: string) => {
    if (current && current.length + piece.length + 1 > PASSAGE_TARGET_CHARS) {
      out.push(current);
      current = '';
    }
    current = current ? `${current} ${piece}` : piece;
  };
  for (const sentence of text.split(/(?<=[.!?。！？])\s+|\n+/)) {
    let rest = sentence.trim();
    while (rest.length > PASSAGE_MAX_CHARS) {
      const at = rest.lastIndexOf(' ', PASSAGE_TARGET_CHARS);
      const cut = at > PASSAGE_TARGET_CHARS / 2 ? at : PASSAGE_TARGET_CHARS;
      push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) push(rest);
  }
  if (current) out.push(current);
  return out;
}

/** Packs paragraphs into passages of about the target length, never across a change of heading or page. */
function pack(blocks: Block[]): Passage[] {
  const out: Passage[] = [];
  let current: Passage | null = null;
  const flush = () => {
    if (current) out.push(current);
    current = null;
  };
  for (const block of blocks) {
    for (const piece of splitLong(block.text)) {
      if (current && (current.label !== block.label || current.text.length + piece.length + 2 > PASSAGE_TARGET_CHARS)) {
        // A short tail joins what came before it under the same heading, if the two fit.
        if (current.label === block.label && piece.length < 200 && current.text.length + piece.length + 2 <= PASSAGE_MAX_CHARS) {
          current.text = `${current.text}\n\n${piece}`;
          continue;
        }
        flush();
      }
      if (current) current.text = `${current.text}\n\n${piece}`;
      else current = { label: block.label, text: piece };
    }
  }
  flush();
  // A passage under no heading is named by its place.
  return out.map((p, i) => (p.label ? p : { ...p, label: `part ${i + 1} of ${out.length}` }));
}

/** The passages of pasted text or of a text or Markdown file, in reading order. `text` is already clean. */
export function cutPassages(text: string): Passage[] {
  return pack(blocksOf(text));
}

/** The passages of a PDF, page by page. Each page's text is already clean; a page with none is passed over. */
export function cutPdfPassages(pages: readonly string[]): Passage[] {
  const blocks: Block[] = [];
  pages.forEach((page, i) => {
    for (const para of page.split(/\n\s*\n/)) if (para.trim()) blocks.push({ label: `page ${i + 1}`, text: para.trim() });
  });
  return pack(blocks);
}

/** True when a text has Markdown headings, which is what makes it Markdown for this purpose. */
export const looksLikeMarkdown = (text: string): boolean => text.split('\n').some((l) => ATX.test(l));
