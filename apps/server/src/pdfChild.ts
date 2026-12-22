// Reading a PDF's text, in a process of its own (`pdfText.ts` starts it). Only the text is read: no page is drawn,
// no script in the file is run, no font or picture is used, and nothing is fetched.
//
// The reader is PDF.js (`pdfjs-dist`, Apache-2.0). It works in long steps that nothing in the same thread can
// interrupt, and a file of a few kilobytes can be built to unpack into hundreds of megabytes. So it runs here, where
// the server can end it: the file comes in on standard input, the answer goes out on standard output, and a second
// thread ends the whole process when it has used too much memory or time.
//
// Node runs this file as it is, so it may import nothing of the project's own and use only types that can be left out.
// `stage.mjs` builds it into `server/pdfChild.mjs` for the installed app.
import { Worker } from 'node:worker_threads';

export type PdfRefusal = 'pdf_unavailable' | 'pdf_too_slow' | 'pdf_locked' | 'pdf_damaged' | 'pdf_too_many_pages' | 'too_long';
export type PdfRead = { ok: true; pages: string[] } | { ok: false; refusal: PdfRefusal };
export interface PdfLimits {
  timeMs: number;
  pages: number;
  /** Characters of text over all pages. */
  chars: number;
}

/** The argument that tells this file it was started to read a PDF. Imported, it does nothing by itself. */
export const PDF_CHILD_MARK = '--pace-read-pdf';
/** How long the reader is given to let go of a file once the reading is over or given up. It is not waited for beyond this. */
const LET_GO_MS = 1_000;

class TooSlow extends Error {}

/** `work`, or a `TooSlow` failure once the time that is left has run out. */
function within<T>(work: Promise<T>, leftMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TooSlow()), Math.max(0, leftMs));
  });
  // A result that arrives after the time ran out is dropped, not left as an unhandled failure.
  work.catch(() => undefined);
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

interface TextItem {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  height?: number;
}
interface PdfPage {
  getTextContent(): Promise<{ items: TextItem[] }>;
  cleanup(): void;
}
interface PdfDocument {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
}
/** The part of the PDF reader this file uses. A test hands in a stand-in that never answers. */
export interface PdfJs {
  getDocument(src: Record<string, unknown>): { promise: Promise<PdfDocument>; destroy(): Promise<void> };
}

/**
 * One page's text items as paragraphs. A PDF has no paragraphs, only pieces of text at places on the page: lines
 * are joined into running text, a word split over a line end is put together, and a gap of more than a line and
 * a half starts a new paragraph.
 */
export function pageText(items: readonly TextItem[]): string {
  let out = '';
  let lastY: number | null = null;
  let lastHeight = 0;
  for (const item of items) {
    const str = item.str ?? '';
    const y = item.transform?.[5];
    const height = item.height || lastHeight || 10;
    if (str.trim() && typeof y === 'number') {
      if (lastY !== null && Math.abs(lastY - y) > height * 1.8 && !out.endsWith('\n\n')) out = `${out.trimEnd()}\n\n`;
      lastY = y;
      lastHeight = height;
    }
    out += str;
    if (item.hasEOL) out += '\n';
  }
  return out
    .split(/\n{2,}/)
    .map((para) =>
      para
        .replace(/(\p{L})-\n(\p{Ll})/gu, '$1$2')
        .replace(/\s*\n\s*/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .join('\n\n');
}

/** The text of each page of a PDF, in order. A page with no text gives an empty string. */
export async function readPages(bytes: Uint8Array, limits: PdfLimits, lib: PdfJs): Promise<PdfRead> {
  const started = Date.now();
  const left = () => limits.timeMs - (Date.now() - started);
  // The reader takes the bytes for itself, so it is given its own copy.
  const task = lib.getDocument({
    data: new Uint8Array(bytes),
    // Nothing in the file is run, and nothing is fetched or drawn for it.
    isEvalSupported: false,
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  try {
    let doc: PdfDocument;
    try {
      doc = await within(task.promise, left());
    } catch (error) {
      if (error instanceof TooSlow) return { ok: false, refusal: 'pdf_too_slow' };
      return { ok: false, refusal: (error as { name?: string } | null)?.name === 'PasswordException' ? 'pdf_locked' : 'pdf_damaged' };
    }
    if (!(doc.numPages >= 1)) return { ok: false, refusal: 'pdf_damaged' };
    if (doc.numPages > limits.pages) return { ok: false, refusal: 'pdf_too_many_pages' };
    const pages: string[] = [];
    let chars = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      if (left() <= 0) return { ok: false, refusal: 'pdf_too_slow' };
      try {
        const page = await within(doc.getPage(n), left());
        const text = pageText((await within(page.getTextContent(), left())).items);
        page.cleanup();
        pages.push(text);
        chars += text.length;
      } catch (error) {
        if (error instanceof TooSlow) return { ok: false, refusal: 'pdf_too_slow' };
        // One page that cannot be read is a page without text; the rest is still read.
        pages.push('');
      }
      // Far more text than can be taken: stop reading, and say it is too long.
      if (chars > limits.chars) return { ok: false, refusal: 'too_long' };
    }
    // The last page counts against the time like every other.
    if (left() < 0) return { ok: false, refusal: 'pdf_too_slow' };
    return { ok: true, pages };
  } finally {
    // Letting go of the file is asked for and waited on briefly. A reader that never answers does not hold the refusal back.
    await within(Promise.resolve().then(() => task.destroy()), LET_GO_MS).catch(() => undefined);
  }
}

async function main(limits: PdfLimits, maxBytes: number): Promise<void> {
  // The reader's remarks (it cannot draw pages here, for one) would otherwise mix with the answer.
  console.log = console.warn = console.info = () => undefined;
  // This thread cannot look at the clock while the reader is busy, so another one does.
  new Worker(
    `const { maxBytes, timeMs } = require('node:worker_threads').workerData;
     const end = Date.now() + timeMs;
     setInterval(() => { if (process.memoryUsage.rss() > maxBytes || Date.now() > end) process.kill(process.pid, 'SIGKILL'); }, 50);`,
    { eval: true, workerData: { maxBytes, timeMs: limits.timeMs + LET_GO_MS } },
  ).unref();
  const parts: Buffer[] = [];
  for await (const part of process.stdin) parts.push(part as Buffer);
  const lib = (await import('pdfjs-dist/legacy/build/pdf.mjs').catch(() => null)) as unknown as PdfJs | null;
  const read: PdfRead = lib ? await readPages(Buffer.concat(parts), limits, lib) : { ok: false, refusal: 'pdf_unavailable' };
  process.stdout.write(JSON.stringify(read), () => process.exit(0));
}

if (process.argv[2] === PDF_CHILD_MARK) {
  const [timeMs, pages, chars, maxBytes] = process.argv.slice(3).map(Number) as [number, number, number, number];
  void main({ timeMs, pages, chars }, maxBytes);
}
