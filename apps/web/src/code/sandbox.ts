// The app window's side of the code sandbox (spec/10 §10.5).
//
// Code is never run here. It is handed to a frame on the sandbox's own origin, which can reach
// neither this page nor the app's server. The frame and this page talk by `postMessage` only:
//   - what is sent is a run request and nothing else. No token, no profile, no app state: the
//     request type has no field that could carry one;
//   - what is sent goes to the sandbox's exact origin, never "*";
//   - what comes back is taken only from that origin and that frame, and only if it passes the
//     schema. Anything else is ignored.
// If the frame never answers, the run is reported as `unavailable`. That is never a failed test.
import {
  fromSandboxSchema,
  PROJECT_RUN_TEST,
  RUNTIME_START_MS,
  runRequest,
  unavailableResult,
  type RunLanguage,
  type RunLimits,
  type RunPlan,
  type RunProjectLanguage,
  type RunProjectRequest,
  type RunResult,
  type ToSandbox,
} from '@pace/core/code';
import { api } from '../api';

/** How long the frame may take to say it is there. */
const FRAME_READY_MS = 20_000;
/** Slack on top of a run's own limits before this page gives up on an answer. */
const ANSWER_GRACE_MS = 10_000;

const FRAME_STYLE = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;visibility:hidden;pointer-events:none';

interface Pending {
  /** The tests the answer must cover before it is taken: every test of the run that was asked for. */
  request: { tests: readonly { id: string }[] };
  resolve: (result: RunResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Channel {
  origin: string;
  frame: HTMLIFrameElement;
}

let channel: Promise<Channel | null> | null = null;
const pending = new Map<string, Pending>();

function settle(id: string, result: RunResult): void {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  p.resolve(result);
}

function onMessage(origin: string, frame: HTMLIFrameElement, event: MessageEvent): FromFrame | null {
  // Only the sandbox frame, on the sandbox origin, is listened to. A message from any other window or origin is dropped.
  if (event.origin !== origin || event.source !== frame.contentWindow) return null;
  const parsed = fromSandboxSchema.safeParse(event.data);
  return parsed.success ? parsed.data : null;
}
type FromFrame = ReturnType<typeof fromSandboxSchema.parse>;

async function open(): Promise<Channel | null> {
  const origin = (await api.session().catch(() => null))?.sandboxOrigin ?? null;
  if (!origin) return null;
  const frame = document.createElement('iframe');
  // Scripts, and its own origin so it can start its workers. No forms, popups or navigation of this window.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('tabindex', '-1');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('data-testid', 'code-sandbox');
  frame.title = 'Code runner';
  frame.style.cssText = FRAME_STYLE;

  return new Promise<Channel | null>((resolve) => {
    let done = false;
    let hello: ReturnType<typeof setInterval> | null = null;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      if (hello) clearInterval(hello);
      if (ok) return resolve({ origin, frame });
      window.removeEventListener('message', listener);
      frame.remove();
      resolve(null);
    };
    const listener = (event: MessageEvent): void => {
      const message = onMessage(origin, frame, event);
      if (!message) return;
      if (message.type === 'ready') finish(true);
      else if (pending.get(message.id)?.request.tests.every((t) => message.tests.some((r) => r.id === t.id))) settle(message.id, message);
    };
    window.addEventListener('message', listener);
    const timeout = setTimeout(() => finish(false), FRAME_READY_MS);
    frame.addEventListener('load', () => {
      // The frame only answers; say hello until it does.
      const say = (): void => frame.contentWindow?.postMessage({ type: 'hello' } satisfies ToSandbox, origin);
      say();
      hello = setInterval(say, 500);
    });
    frame.addEventListener('error', () => finish(false));
    frame.src = `${origin}/runner.html`;
    document.body.appendChild(frame);
  });
}

/** The channel to the sandbox frame, opened once. Null when the sandbox can't be reached; the next call tries again. */
function connect(): Promise<Channel | null> {
  channel ??= open().then((c) => {
    if (!c) channel = null;
    return c;
  });
  return channel;
}

const send = (c: Channel, message: ToSandbox): void => c.frame.contentWindow?.postMessage(message, c.origin);

/** Starts a language's runtime now, so the learner's first run does not wait for it. */
export function warmSandbox(language: RunLanguage): void {
  void connect().then((c) => c && send(c, { type: 'warm', language }));
}

/**
 * Runs code against a plan's tests in the sandbox. Always resolves: with what the sandbox found,
 * or with an `unavailable` result when the sandbox could not be reached or never answered.
 * `only` limits the run to some of the tests (the visible ones, for a learner's own try-out).
 */
/**
 * Runs a level's project of several files in the sandbox: the run starts in `entry`, with the
 * other files beside it. Always resolves, like `runInSandbox`. What comes back has one test
 * (`PROJECT_RUN_TEST`), which says how the run ended; what the program printed is in the result.
 */
export async function runProjectInSandbox(language: RunProjectLanguage, files: readonly { name: string; content: string }[], entry: string, limits: RunLimits): Promise<RunResult> {
  const request: RunProjectRequest = { type: 'run_project', id: crypto.randomUUID(), language, files: files.map((f) => ({ name: f.name, content: f.content })), entry, limits };
  const tests = [{ id: PROJECT_RUN_TEST }];
  const c = await connect();
  if (!c) return unavailableResult(request.id, tests);
  return new Promise<RunResult>((resolve) => {
    const timer = setTimeout(() => settle(request.id, unavailableResult(request.id, tests)), request.limits.timeMs + RUNTIME_START_MS + ANSWER_GRACE_MS);
    pending.set(request.id, { request: { tests }, resolve, timer });
    send(c, request);
  });
}

export async function runInSandbox(plan: RunPlan, code: string, only?: readonly string[]): Promise<RunResult> {
  const request = runRequest(plan, code, crypto.randomUUID(), only);
  const c = await connect();
  if (!c) return unavailableResult(request.id, request.tests);
  return new Promise<RunResult>((resolve) => {
    const timer = setTimeout(() => settle(request.id, unavailableResult(request.id, request.tests)), request.limits.timeMs + RUNTIME_START_MS + ANSWER_GRACE_MS);
    pending.set(request.id, { request, resolve, timer });
    send(c, request);
  });
}
