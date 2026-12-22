// The sandbox's runner page (spec/10 §10.5). It is loaded in a frame by the app window and does
// three things:
//   1. takes messages from the app, and only from the app: the sender's origin is checked against
//      the origins the sandbox server wrote into this page, and every message is checked against
//      its schema before anything is done with it;
//   2. runs code in a fresh worker per run, stops a run at its limits by terminating the worker,
//      and keeps one spare worker warm per language so the next run starts at once;
//   3. renders an HTML exercise in an inner frame that can run no script, and reads the result.
// It holds no token, no profile and no app data, and it has no way to ask for any.
//
// A level's project of several files comes as a message of its own (`run_project`): its files are
// handed to the same fresh worker, which runs the entry file with the others beside it, under the
// same limits. A project that is a page with style sheets is drawn, not run (`preview_project`).
import {
  PROJECT_RUN_TEST,
  RUNTIME_START_MS,
  toSandboxSchema,
  type FromSandbox,
  type RunLanguage,
  type RunProjectRequest,
  type RunRequest,
  type RunResult,
  type RunStatus,
  type TestResult,
} from '@pace/core/code';
import { runHtml, showPreview, showProjectPreview } from './html';
import type { ProjectRun, WorkerMessage } from './workers/guard';

const APP_ORIGINS = new Set(
  (document.querySelector('meta[name="pace-app-origins"]')?.getAttribute('content') ?? '')
    .split(/\s+/)
    .filter((o) => /^https?:\/\/[^/\s]+$/.test(o)),
);

/** How long a loaded runtime may take to begin a run it has been handed. */
const START_RUN_MS = 15_000;

type WorkerLanguage = Exclude<RunLanguage, 'html'>;
const WORKERS: Record<WorkerLanguage, () => Worker> = {
  python: () => new Worker(new URL('./workers/python.worker.ts', import.meta.url), { type: 'module', name: 'pace-python' }),
  javascript: () => new Worker(new URL('./workers/js.worker.ts', import.meta.url), { type: 'module', name: 'pace-js' }),
  typescript: () => new Worker(new URL('./workers/js.worker.ts', import.meta.url), { type: 'module', name: 'pace-js' }),
  sql: () => new Worker(new URL('./workers/sql.worker.ts', import.meta.url), { type: 'module', name: 'pace-sql' }),
};
/** JavaScript and TypeScript share a runner. */
const poolKey = (language: WorkerLanguage): WorkerLanguage => (language === 'typescript' ? 'javascript' : language);

interface Warm {
  worker: Worker;
  /** Resolves when the runtime has loaded; rejects if it could not. */
  ready: Promise<void>;
}
const spares = new Map<WorkerLanguage, Warm>();

function start(language: WorkerLanguage): Warm {
  const worker = WORKERS[language]();
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The runtime took too long to start.')), RUNTIME_START_MS);
    const settle = (fn: () => void) => {
      clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      fn();
    };
    const onMessage = (e: MessageEvent<WorkerMessage>) => {
      if (e.data?.type === 'ready') settle(resolve);
      else if (e.data?.type === 'fatal') settle(() => reject(new Error(String(e.data.type === 'fatal' ? e.data.message : ''))));
    };
    const onError = () => settle(() => reject(new Error('The runtime could not be loaded.')));
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
  });
  // A failed start is dealt with by whoever takes the worker; it must not become an unhandled rejection meanwhile.
  ready.catch(() => undefined);
  return { worker, ready };
}

/** Makes sure a runtime is loading, so the next run of this language does not wait for it. */
function warm(language: WorkerLanguage): void {
  const key = poolKey(language);
  if (!spares.has(key)) spares.set(key, start(key));
}

function take(language: WorkerLanguage): Warm {
  const key = poolKey(language);
  const spare = spares.get(key) ?? start(key);
  spares.delete(key);
  return spare;
}

const clipText = (value: unknown, max: number): string | null => (typeof value === 'string' ? (value.length > max ? value.slice(0, max) : value) : null);

/** True for rows the message channel can carry: at most 500 rows of at most 40 short strings, finite numbers or nulls. */
function validRows(value: unknown): value is NonNullable<TestResult['rows']> {
  return (
    Array.isArray(value) &&
    value.length <= 500 &&
    value.every((row) => Array.isArray(row) && row.length <= 40 && row.every((v) => v === null || (typeof v === 'string' && v.length <= 4000) || (typeof v === 'number' && Number.isFinite(v))))
  );
}

/** A worker's test result, rebuilt field by field. The worker ran untrusted code, so nothing it says is taken as it comes. */
function cleanTest(raw: unknown, request: RunRequest): TestResult | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const test = request.tests.find((t) => t.id === r.id);
  if (!test) return null;
  const reason = ['pass', 'wrong', 'error', 'timeout', 'memory', 'not_run'].includes(String(r.reason)) ? (r.reason as TestResult['reason']) : 'error';
  let rows: TestResult['rows'] = null;
  if (test.kind === 'rows' && test.expect === null && reason === 'pass') {
    // Rows asked for are part of the answer. Rows that are not what the channel carries make the test an error, never a pass.
    if (!validRows(r.rows)) return { id: test.id, passed: false, reason: 'error', expected: null, actual: null, message: 'The query returned something that could not be read back.', rows: null };
    rows = r.rows;
  }
  return { id: test.id, passed: reason === 'pass', reason, expected: clipText(r.expected, 2000), actual: clipText(r.actual, 2000), message: clipText(r.message, 2000), rows };
}

function runInWorker(request: RunRequest, language: WorkerLanguage, project?: ProjectRun): Promise<RunResult> {
  return new Promise((resolve) => {
    const { worker, ready } = take(language);
    const began = performance.now();
    const cap = request.limits.outputBytes;
    const streams = { stdout: '', stderr: '' };
    const tests = new Map<string, TestResult>();
    let truncated = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    let settled = false;

    const finish = (status: RunStatus): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      // Always: the worker that ran untrusted code is never used again.
      worker.terminate();
      warm(language);
      // Tests with no verdict: the first is the one the run was stopped in; the rest were never reached.
      let first = true;
      const results = request.tests.map((t): TestResult => {
        const done = tests.get(t.id);
        if (done) return done;
        const reason: TestResult['reason'] = first && (status === 'timeout' || status === 'memory') ? status : 'not_run';
        first = false;
        return { id: t.id, passed: false, reason, expected: null, actual: null, message: null, rows: null };
      });
      resolve({
        type: 'result',
        id: request.id,
        status,
        stdout: streams.stdout,
        stderr: streams.stderr,
        truncated,
        timedOut: status === 'timeout',
        durationMs: Math.round(performance.now() - began),
        tests: results,
      });
    };

    worker.addEventListener('error', () => finish('crashed'));
    worker.addEventListener('messageerror', () => finish('crashed'));
    worker.addEventListener('message', (e: MessageEvent<WorkerMessage>) => {
      const m = e.data;
      if (settled || typeof m !== 'object' || m === null) return;
      switch (m.type) {
        case 'started':
          // The clock starts when the code does. Loading the runtime is not the code's time.
          if (!running) {
            running = true;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => finish('timeout'), request.limits.timeMs + 150);
          }
          break;
        case 'out': {
          const stream = m.stream === 'stderr' ? 'stderr' : 'stdout';
          const text = typeof m.text === 'string' ? m.text : '';
          // The worker caps its own output; this is the page's own cap, in case the worker was subverted.
          const room = cap - streams[stream].length;
          if (text.length > room) truncated = true;
          if (room > 0) streams[stream] += text.slice(0, room);
          break;
        }
        case 'truncated':
          truncated = true;
          break;
        case 'test': {
          const clean = cleanTest(m.result, request);
          if (!clean) break;
          // One verdict per test. A second one means something other than the harness is reporting, so the test is failed:
          // code that tries to announce its own pass ends up with a fail.
          if (tests.has(clean.id)) tests.set(clean.id, { id: clean.id, passed: false, reason: 'error', expected: null, actual: null, message: 'This test was reported more than once, so its result cannot be trusted.', rows: null });
          else tests.set(clean.id, clean);
          break;
        }
        case 'memory':
          finish('memory');
          break;
        case 'timeout':
          finish('timeout');
          break;
        case 'done':
          finish('ok');
          break;
        case 'fatal':
          finish('crashed');
          break;
        default:
          break;
      }
    });

    ready.then(
      () => {
        if (settled) return;
        // A worker that has its runtime but never says it has begun is not waited on for ever.
        timer = setTimeout(() => finish('crashed'), START_RUN_MS);
        worker.postMessage(project ? { type: 'run', request, project } : { type: 'run', request });
      },
      () => {
        // The runtime never started, so nothing was run.
        if (settled) return;
        settled = true;
        worker.terminate();
        resolve({ type: 'result', id: request.id, status: 'unavailable', stdout: '', stderr: '', truncated: false, timedOut: false, durationMs: 0, tests: request.tests.map((t) => ({ id: t.id, passed: false, reason: 'not_run', expected: null, actual: null, message: null, rows: null })) });
      },
    );
  });
}

// One run at a time, in the order asked for.
let queue: Promise<unknown> = Promise.resolve();
function enqueue(request: RunRequest): Promise<RunResult> {
  const next = queue.then(() => (request.language === 'html' ? runHtml(request) : runInWorker(request, request.language)));
  queue = next.catch(() => undefined);
  return next;
}

/**
 * A project of several files, run in the same queue and the same kind of fresh worker as every
 * other run. The worker is given the run as it knows one (the entry file, and one test that only
 * asks what was printed) and, beside it, every file of the project.
 */
function enqueueProject(message: RunProjectRequest): Promise<RunResult> {
  const entry = message.files.find((f) => f.name === message.entry)!;
  const request: RunRequest = {
    type: 'run',
    id: message.id,
    language: message.language,
    files: [{ name: entry.name, content: entry.content }],
    tests: [{ id: PROJECT_RUN_TEST, kind: 'output', stdin: '', expect_stdout: '' }],
    limits: message.limits,
    sql: null,
  };
  const next = queue.then(() => runInWorker(request, message.language, { files: message.files, entry: message.entry }));
  queue = next.catch(() => undefined);
  return next;
}

function reply(target: MessageEventSource, origin: string, message: FromSandbox): void {
  // An exact target origin, never "*": the answer can only be delivered to the app that asked.
  (target as WindowProxy).postMessage(message, origin);
}

window.addEventListener('message', (event: MessageEvent) => {
  // Only the app window that framed this page may speak to it.
  if (!APP_ORIGINS.has(event.origin) || event.source !== window.parent || window.parent === window) return;
  const parsed = toSandboxSchema.safeParse(event.data);
  if (!parsed.success) return;
  const message = parsed.data;
  const source = event.source;
  if (message.type === 'hello') reply(source, event.origin, { type: 'ready', protocol: 1 });
  else if (message.type === 'warm') {
    if (message.language !== 'html') warm(message.language);
  } else if (message.type === 'preview') showPreview(message.html);
  else if (message.type === 'preview_project') showProjectPreview(message.files, message.entry);
  else if (message.type === 'run_project') void enqueueProject(message).then((result) => reply(source, event.origin, result));
  else void enqueue(message).then((result) => reply(source, event.origin, result));
});

// The page never speaks first: the app says hello once the frame has loaded, and is answered above.
