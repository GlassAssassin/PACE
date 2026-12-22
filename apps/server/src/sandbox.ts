// The code sandbox's own origin (spec/10 §10.5; DECISIONS D12): a second HTTP server on its own
// port, next to the app's. Generated code and learner code run only in pages and workers served
// from here, never on the server and never on the app's origin.
//
// It serves static files and nothing else: the runner page, its workers and the language runtimes,
// all built into `apps/sandbox/dist`. It has no API, sets no cookie, accepts no writes, and knows
// nothing about profiles, tokens or the database. Every response carries the sandbox's full
// Content-Security-Policy, including worker scripts (a worker takes its policy from the response
// that delivered its script).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { Hono } from 'hono';

export interface SandboxOptions {
  /** The built sandbox (`apps/sandbox/dist`). */
  root: string;
  port: number;
  /** The app's own origins: the only pages that may frame the runner, and the only senders it listens to. */
  appOrigins: string[];
}

export const sandboxOrigin = (port: number): string => `http://127.0.0.1:${port}`;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * The policy of spec/10 §10.5, word for word, with the app's origins as the only allowed framers.
 * `connect-src 'self'` lets a runtime fetch its own files from this server, which accepts no
 * writes; nothing else can be reached, so code here has no network and no way to the app's API.
 */
export function sandboxCsp(appOrigins: string[]): string {
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "connect-src 'self'",
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "form-action 'none'",
    `frame-ancestors ${appOrigins.join(' ')}`,
    "base-uri 'none'",
  ].join('; ');
}

export function createSandboxApp(options: SandboxOptions): Hono {
  const app = new Hono();
  const root = normalize(options.root);
  const host = `127.0.0.1:${options.port}`;
  const csp = sandboxCsp(options.appOrigins);

  app.use('*', async (c, next) => {
    c.header('Content-Security-Policy', csp);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    // No other origin may read these files as its own resources, and none is ever granted CORS.
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
    // One name only, so a page reached through another name for this machine (DNS rebinding) is refused.
    if ((c.req.header('host') ?? '') !== host) return c.text('Forbidden host.', 403);
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      c.header('Allow', 'GET, HEAD');
      return c.text('The sandbox serves files only.', 405);
    }
    await next();
  });

  app.get('*', (c) => {
    let rel: string;
    try {
      rel = decodeURIComponent(c.req.path).replace(/^\/+/, '');
    } catch {
      return c.text('Bad request', 400);
    }
    const file = normalize(join(root, rel));
    if (!file.startsWith(root + sep)) return c.text('Not found', 404);
    if (!existsSync(file) || statSync(file).isDirectory()) return c.text('Not found', 404);
    const type = MIME[extname(file).toLowerCase()];
    // Only the kinds of file the sandbox is built from are served.
    if (!type) return c.text('Not found', 404);
    c.header('Content-Type', type);
    if (type.startsWith('text/html')) {
      c.header('Cache-Control', 'no-store');
      // The runner page is told which origins it may take messages from. It trusts no other sender.
      return c.body(readFileSync(file, 'utf8').replace('__PACE_APP_ORIGINS__', options.appOrigins.join(' ')));
    }
    // Built files carry a hash in their name, and runtime files a version in their path: both can be kept.
    c.header('Cache-Control', rel.startsWith('assets/') || rel.startsWith('pyodide/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    return c.body(readFileSync(file));
  });

  return app;
}
