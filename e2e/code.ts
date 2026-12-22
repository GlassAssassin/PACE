// Helpers for the code sandbox's browser tests. They talk to the sandbox the way the app does:
// from a page on the app's origin, through a frame on the sandbox's origin, by postMessage.
import { expect, type Frame, type Page } from '@playwright/test';
import type { RunRequest, RunResult } from '@pace/core/code';

export const APP_PORT = Number(process.env.PACE_E2E_PORT ?? 5399);
export const SANDBOX_PORT = Number(process.env.PACE_E2E_SANDBOX_PORT ?? APP_PORT + 10);
export const APP = `http://127.0.0.1:${APP_PORT}`;
export const SANDBOX = `http://127.0.0.1:${SANDBOX_PORT}`;

export const LIMITS = { timeMs: 5000, outputBytes: 64 * 1024, memoryMb: 256 };

/** Opens the app, then puts a sandbox frame of the test's own in the page and waits until it answers. */
export async function openSandbox(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).not.toBeEmpty({ timeout: 30_000 });
  await page.evaluate(
    ({ origin }) =>
      new Promise<void>((resolve, reject) => {
        const frame = document.createElement('iframe');
        frame.id = 'probe';
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0';
        let hello: ReturnType<typeof setInterval> | undefined;
        const timer = setTimeout(() => {
          clearInterval(hello);
          reject(new Error('The sandbox frame never said it was ready.'));
        }, 20_000);
        window.addEventListener('message', function ready(event) {
          if (event.origin !== origin || event.source !== frame.contentWindow || event.data?.type !== 'ready') return;
          window.removeEventListener('message', ready);
          clearTimeout(timer);
          clearInterval(hello);
          resolve();
        });
        // The frame only answers, so it is greeted until it does.
        frame.addEventListener('load', () => {
          hello = setInterval(() => frame.contentWindow?.postMessage({ type: 'hello' }, origin), 200);
        });
        frame.src = `${origin}/runner.html`;
        document.body.appendChild(frame);
      }),
    { origin: SANDBOX },
  );
}

let seq = 0;

/** Sends one run to the test's sandbox frame and returns what comes back. */
export function run(page: Page, request: Partial<RunRequest> & Pick<RunRequest, 'language' | 'tests'> & { code: string }, waitMs = 120_000): Promise<RunResult> {
  const { code, ...rest } = request;
  const full: RunRequest = { type: 'run', id: `run-${++seq}`, files: [{ name: 'solution', content: code }], limits: LIMITS, sql: null, ...rest };
  return page.evaluate(
    ({ origin, full, waitMs }) =>
      new Promise<RunResult>((resolve, reject) => {
        const frame = document.getElementById('probe') as HTMLIFrameElement;
        const timer = setTimeout(() => reject(new Error(`No result for ${full.id} within ${waitMs} ms.`)), waitMs);
        window.addEventListener('message', function result(event) {
          if (event.origin !== origin || event.source !== frame.contentWindow || event.data?.type !== 'result' || event.data.id !== full.id) return;
          window.removeEventListener('message', result);
          clearTimeout(timer);
          resolve(event.data as RunResult);
        });
        frame.contentWindow!.postMessage(full, origin);
      }),
    { origin: SANDBOX, full, waitMs },
  );
}

/** The sandbox frame the test opened, for running script inside the sandbox itself. */
export function sandboxFrame(page: Page): Frame {
  const frame = page.frames().find((f) => f.url().startsWith(`${SANDBOX}/runner.html`) && f.parentFrame() === page.mainFrame());
  if (!frame) throw new Error('The sandbox frame is not in the page.');
  return frame;
}

/** One expression test, for probing what code can reach. */
export const expr = (id: string, expression: string, expect: string) => ({ id, kind: 'expression' as const, expr: expression, expect });
