// What every runner worker does before it lets untrusted code run (spec/10 §10.5).
//
// The real boundary is outside this file: the sandbox is its own origin with a strict
// Content-Security-Policy, it holds no app data, and a run that misbehaves is killed from the page.
// This file adds two things inside the worker: a hard cap on the runtime's heap, and the removal of
// every way out that the worker's own globals offer, so code that escapes its language still finds
// no network, no storage and no way to start more workers.
import type { TestResult } from '@pace/core/code';

/** What a worker tells the runner page. The page treats every one of these as untrusted. */
export type WorkerMessage =
  | { type: 'ready' }
  | { type: 'started' }
  | { type: 'out'; stream: 'stdout' | 'stderr'; text: string }
  | { type: 'truncated' }
  | { type: 'test'; result: TestResult }
  | { type: 'memory' }
  | { type: 'timeout' }
  | { type: 'done' }
  | { type: 'fatal'; message: string };

/**
 * The files of a level's project of several files, sent to a worker beside its run request: every
 * file, and the one the run starts in. Absent for every other run, which is one file as it always was.
 */
export interface ProjectRun {
  files: { name: string; content: string }[];
  entry: string;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;
const postRaw = scope.postMessage.bind(scope);
export const post = (message: WorkerMessage): void => postRaw(message);

const PAGE = 65_536;
let limitBytes = Number.POSITIVE_INFINITY;
let onLimit: (() => void) | null = null;

/**
 * Caps the heap of every WebAssembly runtime in this worker. The runtimes used here (Pyodide,
 * sql.js, QuickJS) are Emscripten builds, which grow their memory by calling `Memory.grow` and
 * treat a refusal as "out of memory": Python raises MemoryError, SQLite reports SQLITE_NOMEM.
 * So refusing growth past the cap stops a memory bomb before the memory is ever handed over.
 * Must be called before the runtime is loaded.
 */
export function installMemoryCap(): void {
  const grow = WebAssembly.Memory.prototype.grow;
  WebAssembly.Memory.prototype.grow = function (this: WebAssembly.Memory, delta: number): number {
    if (this.buffer.byteLength + delta * PAGE > limitBytes) {
      onLimit?.();
      throw new RangeError('The memory limit for this run was reached.');
    }
    return grow.call(this, delta);
  };
}

/** Sets the cap for the run that is about to start. `hit` is called the first time the cap refuses a request. */
export function setMemoryLimit(megabytes: number, hit: () => void): void {
  limitBytes = megabytes * 1024 * 1024;
  let told = false;
  onLimit = () => {
    if (told) return;
    told = true;
    hit();
  };
}

/** Every global that reaches the network, storage, other workers or the page. */
const WAYS_OUT = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebSocketStream',
  'WebTransport',
  'EventSource',
  'RTCPeerConnection',
  'RTCDataChannel',
  'importScripts',
  'indexedDB',
  'caches',
  'cookieStore',
  'BroadcastChannel',
  'MessageChannel',
  'Worker',
  'SharedWorker',
  'Request',
  'Notification',
  'navigator',
  'location',
  // The page believes what this worker posts, so untrusted code must not hold the function itself. `post` keeps its own.
  'postMessage',
];

/**
 * Removes the worker's ways out. Called once the runtime has loaded (which needs `fetch`) and
 * before any untrusted code runs. A property that can't be redefined is left; the page's policy
 * still applies to it.
 */
export function lockDown(): void {
  for (const name of WAYS_OUT) {
    for (const target of [scope, Object.getPrototypeOf(scope) as object | null]) {
      if (!target) continue;
      try {
        Object.defineProperty(target, name, { value: undefined, writable: false, configurable: false });
      } catch {
        // Not redefinable here. The Content-Security-Policy is what actually stops it.
      }
    }
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });
/** What a decoder puts where a character was cut in half. */
const REPLACEMENT = String.fromCharCode(0xfffd);

/**
 * Collects one output stream up to a cap in bytes. Text past the cap is dropped, and the page is
 * told once that output was cut short. Text is sent on in pieces, so a run that is stopped part
 * way still shows what it printed.
 */
export class CappedStream {
  private left: number;
  private pending = '';
  private cut = false;

  constructor(
    private readonly stream: 'stdout' | 'stderr',
    capBytes: number,
  ) {
    this.left = capBytes;
  }

  write(text: string): void {
    if (!text) return;
    if (this.left <= 0) return this.truncate();
    // A character is at least one byte, so anything past `left` characters cannot fit: cut it before measuring.
    let piece = text.length > this.left ? text.slice(0, this.left) : text;
    let bytes = encoder.encode(piece);
    if (bytes.length > this.left) {
      piece = decoder.decode(bytes.slice(0, this.left)).replace(new RegExp(`${REPLACEMENT}+$`), '');
      bytes = encoder.encode(piece);
    }
    this.left -= bytes.length;
    this.pending += piece;
    if (piece.length < text.length) this.truncate();
    if (this.pending.length >= 4096) this.flush();
  }

  flush(): void {
    if (!this.pending) return;
    post({ type: 'out', stream: this.stream, text: this.pending });
    this.pending = '';
  }

  private truncate(): void {
    if (this.cut) return;
    this.cut = true;
    post({ type: 'truncated' });
  }
}

export const clip = (text: unknown, max = 600): string => {
  const s = typeof text === 'string' ? text : String(text);
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

export const verdict = (id: string, fields: Partial<Omit<TestResult, 'id'>>): TestResult => ({
  id,
  passed: fields.reason === 'pass',
  reason: 'error',
  expected: null,
  actual: null,
  message: null,
  rows: null,
  ...fields,
});

/** Printed text compared the forgiving way: line endings, trailing spaces and trailing blank lines don't count. */
export const normalOutput = (text: string): string =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');
