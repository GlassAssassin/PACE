// Reading the text of a PDF a learner gave as material (Phase 6, part 6c). Only its text is read. What is lost is said
// plainly on the skill's page: layout, tables, formulas set as pictures, pictures, and scanned pages, which hold
// no text at all.
//
// The reading is done by `pdfChild.ts` in a process of its own, one file at a time, inside fixed limits: the file's size
// (checked before this is called), a page count, the amount of text, memory, and a time limit. A file built to keep the
// reader busy or to fill the memory costs that process its life, and the server goes on answering meanwhile.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MATERIAL_LIMITS } from '@pace/core';
import { PDF_CHILD_MARK, type PdfRead } from './pdfChild';

export type { PdfRead } from './pdfChild';

/** The longest a PDF may take to read, from start to finish. */
export const PDF_TIME_LIMIT_MS = 30_000;
/** The most memory the reading process may use in all. */
const PDF_MEMORY_BYTES = 1024 * 1024 * 1024;

/** From source this is the TypeScript file, which Node runs as it is; in the installed app, the built file beside the server. */
const childFile = (): string => fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './pdfChild.ts' : './pdfChild.mjs', import.meta.url));

function readInChild(bytes: Uint8Array, timeLimitMs: number): Promise<PdfRead> {
  return new Promise((resolve) => {
    const { SystemRoot, TEMP, TMP } = process.env;
    const args = ['--max-old-space-size=512', childFile(), PDF_CHILD_MARK, timeLimitMs, MATERIAL_LIMITS.pdfPages, MATERIAL_LIMITS.charsEach * 1.5, PDF_MEMORY_BYTES];
    const child = spawn(process.execPath, args.map(String), { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: { SystemRoot, TEMP, TMP } });
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill('SIGKILL');
    }, timeLimitMs);
    const parts: Buffer[] = [];
    child.stdout.on('data', (part: Buffer) => parts.push(part));
    // A process that is ended while the file is still being handed to it closes the pipe; `close` below says what came of it.
    child.stdin.on('error', () => undefined);
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ ok: false, refusal: 'pdf_unavailable' });
    });
    child.on('close', () => {
      clearTimeout(timer);
      if (late) return resolve({ ok: false, refusal: 'pdf_too_slow' });
      try {
        resolve(JSON.parse(Buffer.concat(parts).toString('utf8')) as PdfRead);
      } catch {
        // It ended without an answer: the file took all the memory it may have, or broke the reader.
        resolve({ ok: false, refusal: 'pdf_damaged' });
      }
    });
    child.stdin.end(bytes);
  });
}

let last: Promise<unknown> = Promise.resolve();
/** The text of each page of a PDF, in order. A page with no text gives an empty string. Files wait for one another. */
export function readPdf(bytes: Uint8Array, timeLimitMs: number = PDF_TIME_LIMIT_MS): Promise<PdfRead> {
  const mine = last.then(() => readInChild(bytes, timeLimitMs));
  last = mine;
  return mine;
}
