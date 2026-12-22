// The Claude Code adapter (DECISIONS §2.1, spec/04 §4.2): runs the owner's own installed,
// unmodified `claude` in the background. Hard rules:
//   - never read, copy or store Claude credentials;
//   - never put prompt or learner text on a command line (stdin and temp files only);
//   - spawn with an argument array, never through a shell;
//   - never use --bare (it disables subscription login).
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import {
  AdapterError,
  type ChatEvent,
  type ChatSession,
  type ProviderAdapter,
  type ProviderStatus,
  type RateLimitInfo,
  type RequestImage,
  type StructuredRequest,
  type StructuredResult,
  type Tier,
  type Usage,
} from '@pace/core';

export interface ClaudeCodeOptions {
  /** A path the owner configured, or null to search for it. */
  claudePath?: () => string | null | undefined;
  /** Tier → `--model` alias. "default" (or empty) lets Claude Code use its own default model. */
  tierMap: () => Record<Tier, string>;
}

/** Windows limits a command line to 32,767 characters. Larger schemas are not sent as a flag. */
const MAX_SCHEMA_ARG_CHARS = 24_000;
const ISOLATION_ARGS = ['--safe-mode', '--tools', '', '--disable-slash-commands', '--no-session-persistence'];

/**
 * The command line for one structured call. It carries only flags, a temp-file path, the output
 * schema and a model alias. Prompt text and learner text never appear here: they travel in the
 * prompt file and on stdin.
 */
export function structuredArgs(promptFile: string, schemaJson: string | null, modelArgs: string[], withImages = false): string[] {
  return [
    '-p',
    ...ISOLATION_ARGS,
    // With a picture, the one message on stdin is a stream-json user message (see `imageMessage`).
    // The flag is the only thing a picture adds to the command line: never its bytes, never a path.
    ...(withImages ? ['--input-format', 'stream-json'] : []),
    '--output-format', 'stream-json',
    '--verbose',
    '--system-prompt-file', promptFile,
    ...(schemaJson ? ['--json-schema', schemaJson] : []),
    ...modelArgs,
  ];
}

/**
 * The one line written to stdin for a call that carries pictures: a stream-json user message whose
 * content is each picture as a base64 image block, then the task's input JSON as text. This is how
 * an image reaches the model with every tool still switched off: nothing is written to disk, and
 * the model is given no way to read a file.
 *
 * The shape follows the tutor's stream-json input plus the Messages API's image block. It has been
 * run with the real engine for a project handed in as pictures (docs/STATUS.md).
 */
export function imageMessage(inputJson: string, images: readonly RequestImage[]): string {
  const content = [
    ...images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.mime, data: Buffer.from(image.data).toString('base64') } })),
    { type: 'text', text: inputJson },
  ];
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
}

/** The command line for a tutor conversation: stream-json in both directions. */
export function chatArgs(promptFile: string, modelArgs: string[]): string[] {
  return [
    '-p',
    ...ISOLATION_ARGS,
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--system-prompt-file', promptFile,
    ...modelArgs,
  ];
}

/**
 * A network path (\\\\host\\share or //host/share). The app never looks at one when it looks for Claude Code:
 * even checking that a file is there would send the user's Windows sign-in to that host.
 */
export const isNetworkPath = (path: string): boolean => /^[\\/]{2}/.test(path);

/** An npm `.cmd` shim is resolved to the exe it runs. Anything else is returned as is. */
function resolveShim(file: string): string | null {
  if (isNetworkPath(file)) return null;
  if (!file.toLowerCase().endsWith('.cmd')) return file;
  const target = /"%dp0%\\([^"]+claude\.exe)"/i.exec(readFileSync(file, 'utf8'));
  if (!target) return null;
  const exe = resolve(dirname(file), target[1]!);
  if (isNetworkPath(exe)) return null;
  return existsSync(exe) ? exe : null;
}

/** Finds the real claude executable. A `.cmd` shim can't be spawned without a shell, so it is resolved to the exe it runs. */
export function findClaude(configured?: string | null): string | null {
  // A path the owner set is authoritative: if it is wrong, say so rather than quietly using another copy.
  const explicit = configured || process.env.PACE_CLAUDE_PATH;
  if (explicit && isNetworkPath(explicit)) return null;
  if (explicit) return existsSync(explicit) ? resolveShim(explicit) : null;
  const candidates: string[] = [];
  const isWindows = process.platform === 'win32';
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    candidates.push(join(dir, isWindows ? 'claude.exe' : 'claude'));
    if (isWindows) candidates.push(join(dir, 'claude.cmd'));
  }
  if (isWindows) {
    if (process.env.APPDATA) {
      candidates.push(join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
    }
    if (process.env.USERPROFILE) candidates.push(join(process.env.USERPROFILE, '.local', 'bin', 'claude.exe'));
  }
  for (const candidate of candidates) {
    if (isNetworkPath(candidate) || !existsSync(candidate)) continue;
    const exe = resolveShim(candidate);
    if (exe) return exe;
  }
  return null;
}

/**
 * Removes a per-call temp folder. On Windows a folder can't be removed while a process still has it
 * as its working directory, so this retries briefly and never throws.
 */
function removeDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  } catch {
    /* Left for the OS temp cleaner. It holds only the system prompt. */
  }
}

/**
 * Removes temp folders left behind by calls that were interrupted (a crash or a forced exit). Only a real folder
 * whose name is ours and that holds nothing but one plain `system.md` file is touched, and it is taken apart by
 * name, never removed recursively: anything else with a similar name is not ours and stays.
 */
export function sweepStaleTempDirs(olderThanMs = 60 * 60_000, now = Date.now(), root = tmpdir()): number {
  let removed = 0;
  try {
    for (const name of readdirSync(root)) {
      if (!name.startsWith('pace-call-') && !name.startsWith('pace-chat-')) continue;
      const dir = join(root, name);
      try {
        const info = lstatSync(dir);
        if (!info.isDirectory() || info.isSymbolicLink()) continue;
        if (now - info.mtimeMs < olderThanMs) continue;
        const entries = readdirSync(dir);
        if (entries.some((entry) => entry !== 'system.md')) continue;
        if (entries.length === 1) {
          const prompt = lstatSync(join(dir, 'system.md'));
          if (!prompt.isFile()) continue;
          unlinkSync(join(dir, 'system.md'));
        }
        rmdirSync(dir);
        removed++;
      } catch {
        /* still in use, or already gone */
      }
    }
  } catch {
    /* the temp folder could not be listed */
  }
  return removed;
}

function run(file: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolvePromise({ stdout, stderr });
    });
  });
}

function toUsage(u: any): Usage {
  return {
    inputTokens: Number(u?.input_tokens ?? 0),
    outputTokens: Number(u?.output_tokens ?? 0),
    cacheReadTokens: Number(u?.cache_read_input_tokens ?? 0),
    cacheCreationTokens: Number(u?.cache_creation_input_tokens ?? 0),
  };
}

function toRateLimit(info: any): RateLimitInfo {
  const windows: Record<string, { utilization: number; resetsAt: number }> = {};
  for (const [name, w] of Object.entries<any>(info?.unifiedWindows ?? {})) {
    windows[name] = { utilization: Number(w?.utilization ?? 0), resetsAt: Number(w?.resetsAt ?? 0) };
  }
  return {
    status: String(info?.status ?? 'unknown'),
    type: info?.rateLimitType,
    utilization: typeof info?.utilization === 'number' ? info.utilization : undefined,
    resetsAt: typeof info?.resetsAt === 'number' ? info.resetsAt : undefined,
    windows,
  };
}

/**
 * Puts right the two slips a model makes when it writes JSON by hand around code: a backslash that starts no JSON
 * escape (`\d`, `\'`, a Windows path), and a raw line break or tab inside a string. Each is turned into what it plainly
 * meant: the backslash itself, the line break itself. Nothing outside a string is touched, and nothing inside one
 * that is already valid. Used only after the reply has failed to parse as it stands.
 */
export function mendJsonText(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
    } else if (ch === '\\') {
      const next = text[i + 1] ?? '';
      const escape = next === 'u' ? /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6)) : '"\\/bfnrt'.includes(next) && next !== '';
      if (escape) {
        out += ch + next;
        i++;
      } else out += '\\\\';
    } else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch < ' ') out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return out;
}

/**
 * Pulls a JSON object out of plain model text: the reply itself, or what lies between its outer
 * braces when a code fence or a sentence surrounds it. The text is never edited first: a lesson's
 * own Markdown holds code fences inside its strings, and removing fence marks from the reply
 * removed those too (found by the real-engine check of 15 Nov 2026).
 */
export function lenientJson(text: string): unknown {
  const end = text.lastIndexOf('}');
  // The object usually starts at the first brace. A sentence before it may hold a brace of its own, so later ones are tried too.
  let start = text.indexOf('{');
  for (let tries = 0; start !== -1 && start < end && tries < 8; tries++, start = text.indexOf('{', start + 1)) {
    try {
      const value: unknown = JSON.parse(text.slice(start, end + 1));
      if (value !== null && typeof value === 'object') return value;
    } catch {
      /* not an object from here; try the next brace */
    }
  }
  // Nothing parsed as it stands. One more try, from the first brace, with the slips of hand-written JSON put right.
  const first = text.indexOf('{');
  if (first !== -1 && first < end) {
    try {
      const value: unknown = JSON.parse(mendJsonText(text.slice(first, end + 1)));
      if (value !== null && typeof value === 'object') return value;
    } catch {
      /* still not JSON: the caller reports it */
    }
    // A closing bracket too many at the very end, which a long reply sometimes has (seen in the real-engine check of
    // 19 Nov 2026). Taking surplus closers off the end can only ever leave a complete value, so what then parses is
    // the object as it was written.
    let body = text.slice(first, end + 1);
    for (let tries = 0; tries < 3; tries++) {
      body = body.replace(/[}\]]$/, '').trimEnd();
      if (!/[}\]]$/.test(body)) break;
      for (const candidate of [body, mendJsonText(body)]) {
        try {
          const value: unknown = JSON.parse(candidate);
          if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
        } catch {
          /* not yet: one more closer may be surplus */
        }
      }
    }
  }
  if (text.indexOf('{') === -1 || end <= text.indexOf('{')) throw new AdapterError('bad_output', 'The reply did not contain a JSON object.');
  throw new AdapterError('bad_output', 'The reply contained malformed JSON.');
}

function classifyFailure(result: any, stderr: string, rateLimit?: RateLimitInfo): AdapterError {
  const text = `${typeof result?.result === 'string' ? result.result : ''} ${stderr}`.trim();
  const status = result?.api_error_status;
  if (status === 429 || /usage limit|rate limit|limit reached|out of extra usage/i.test(text) || rateLimit?.status === 'rejected') {
    return new AdapterError('rate_limited', text.slice(0, 300) || 'Claude usage limit reached.', rateLimit?.resetsAt);
  }
  if (status === 401 || /not logged in|please run \/login|authenticat/i.test(text)) {
    return new AdapterError('not_signed_in', 'Claude Code is not signed in. Open a terminal, run "claude", and sign in.');
  }
  return new AdapterError('process', text.slice(0, 500) || 'Claude Code ended without a result.');
}

export class ClaudeCodeAdapter implements ProviderAdapter {
  readonly id = 'claude_code' as const;
  /** Pictures go in on stdin as image blocks (`imageMessage`). Run with the real engine for picture hand-ins (docs/STATUS.md). */
  readonly supportsImages = true;
  private cachedStatus: { at: number; value: ProviderStatus } | null = null;

  constructor(private readonly options: ClaudeCodeOptions) {}

  private exe(): string {
    const found = findClaude(this.options.claudePath?.());
    if (!found) throw new AdapterError('not_installed', 'Claude Code was not found on this computer.');
    return found;
  }

  private modelArgs(tier: Tier): string[] {
    const alias = this.options.tierMap()[tier];
    return alias && alias !== 'default' ? ['--model', alias] : [];
  }

  /** Uses `claude --version` and `claude auth status`. Neither spends plan usage. */
  async status(force = false): Promise<ProviderStatus> {
    if (!force && this.cachedStatus && Date.now() - this.cachedStatus.at < 60_000) return this.cachedStatus.value;
    const value = await this.readStatus();
    this.cachedStatus = { at: Date.now(), value };
    return value;
  }

  private async readStatus(): Promise<ProviderStatus> {
    const exe = findClaude(this.options.claudePath?.());
    if (!exe) return { ready: false, state: 'not_installed', detail: 'Claude Code was not found on this computer.' };
    let version: string | undefined;
    try {
      version = (await run(exe, ['--version'], 15_000)).stdout.trim().split(/\s+/)[0];
    } catch (e) {
      return { ready: false, state: 'error', detail: `Claude Code did not start: ${e instanceof Error ? e.message : String(e)}` };
    }
    try {
      // Only the sign-in flag and plan name are read. Account details are never kept.
      const auth = JSON.parse((await run(exe, ['auth', 'status'], 20_000)).stdout) as { loggedIn?: boolean; subscriptionType?: string };
      if (!auth.loggedIn) return { ready: false, state: 'not_signed_in', detail: 'Claude Code is installed but not signed in.', version };
      return { ready: true, state: 'ready', detail: 'Claude Code is installed and signed in.', version, plan: auth.subscriptionType };
    } catch {
      return { ready: false, state: 'not_signed_in', detail: 'Could not confirm that Claude Code is signed in.', version };
    }
  }

  async runStructured(req: StructuredRequest): Promise<StructuredResult> {
    const exe = this.exe();
    if (req.signal?.aborted) throw new AdapterError('cancelled', 'Cancelled.');
    const dir = mkdtempSync(join(tmpdir(), 'pace-call-'));
    const started = Date.now();
    try {
      const promptFile = join(dir, 'system.md');
      writeFileSync(promptFile, req.systemPrompt, 'utf8');
      // Claude Code's validator rejects the "$schema" dialect line that schema converters add.
      const { $schema: _dialect, ...schemaBody } = req.jsonSchema as Record<string, unknown>;
      const schema = JSON.stringify(schemaBody);
      const useSchemaFlag = schema.length <= MAX_SCHEMA_ARG_CHARS;
      const images = req.images ?? [];
      const args = structuredArgs(promptFile, useSchemaFlag ? schema : null, this.modelArgs(req.tier), images.length > 0);

      const child = spawn(exe, args, { cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let resultEvent: any = null;
      let rateLimit: RateLimitInfo | undefined;
      let model: string | null = null;
      let stderr = '';
      let timedOut = false;
      child.stderr.setEncoding('utf8').on('data', (d: string) => {
        if (stderr.length < 4000) stderr += d;
      });
      const lines = createInterface({ input: child.stdout.setEncoding('utf8') });
      lines.on('line', (line) => {
        if (!line.trim()) return;
        let event: any;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        if (event.type === 'result') resultEvent = event;
        else if (event.type === 'rate_limit_event') rateLimit = toRateLimit(event.rate_limit_info);
        else if (event.type === 'system' && event.subtype === 'init' && typeof event.model === 'string') model = event.model;
      });

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, req.timeoutMs);
      const onAbort = () => child.kill();
      req.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdin.on('error', () => {});
      child.stdin.end(images.length > 0 ? imageMessage(req.inputJson, images) : req.inputJson, 'utf8');

      await new Promise<void>((done, fail) => {
        child.on('error', fail);
        child.on('close', () => done());
      }).finally(() => {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
      });

      // A call can fail or be cancelled after the model has already answered. Its usage still counts.
      const withUsage = (err: AdapterError): AdapterError => {
        if (resultEvent?.usage) err.usage = toUsage(resultEvent.usage);
        return err;
      };
      if (req.signal?.aborted) throw withUsage(new AdapterError('cancelled', 'Cancelled.'));
      if (timedOut) throw withUsage(new AdapterError('timeout', `Claude Code did not answer within ${Math.round(req.timeoutMs / 1000)} seconds.`));
      if (!resultEvent || resultEvent.is_error) throw withUsage(classifyFailure(resultEvent, stderr, rateLimit));

      // Without a structured result, try to read JSON from the text. If that fails, hand back the raw
      // text: validation then rejects it as invalid output, which keeps its usage on the books and
      // triggers a repair retry, instead of looking like a call that never happened.
      let output: unknown = resultEvent.structured_output;
      if (output === undefined || output === null) {
        const text = String(resultEvent.result ?? '');
        try {
          output = lenientJson(text);
        } catch {
          output = text;
        }
      }
      const usedModels = Object.keys(resultEvent.modelUsage ?? {});
      return {
        output,
        usage: toUsage(resultEvent.usage),
        model: usedModels[0] ?? model,
        durationMs: Number(resultEvent.duration_ms ?? Date.now() - started),
        rateLimit,
      };
    } catch (e) {
      if (e instanceof AdapterError) throw e;
      throw new AdapterError('process', e instanceof Error ? e.message : String(e));
    } finally {
      removeDir(dir);
    }
  }

  openChat(req: { tier: Tier; systemPrompt: string }): ChatSession {
    return new ClaudeChatSession(this.exe(), req.systemPrompt, this.modelArgs(req.tier));
  }
}

/** One long-lived `claude -p` process speaking stream-json in both directions. */
class ClaudeChatSession implements ChatSession {
  private child: ChildProcessWithoutNullStreams | null = null;
  private dir: string | null = null;
  private queue: any[] = [];
  private waiter: (() => void) | null = null;
  private exited = false;
  private stderr = '';

  constructor(
    private readonly exe: string,
    private readonly systemPrompt: string,
    private readonly modelArgs: string[],
  ) {}

  private start(): ChildProcessWithoutNullStreams {
    if (this.child && !this.exited) return this.child;
    this.dir = mkdtempSync(join(tmpdir(), 'pace-chat-'));
    const promptFile = join(this.dir, 'system.md');
    writeFileSync(promptFile, this.systemPrompt, 'utf8');
    const args = chatArgs(promptFile, this.modelArgs);
    const child = spawn(this.exe, args, { cwd: this.dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.exited = false;
    this.queue = [];
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      if (this.stderr.length < 4000) this.stderr += d;
    });
    createInterface({ input: child.stdout.setEncoding('utf8') }).on('line', (line) => {
      if (!line.trim()) return;
      try {
        this.queue.push(JSON.parse(line));
        this.wake();
      } catch {
        /* not JSON: ignore */
      }
    });
    child.on('close', () => {
      this.exited = true;
      this.wake();
    });
    child.on('error', () => {
      this.exited = true;
      this.wake();
    });
    this.child = child;
    return child;
  }

  private wake(): void {
    const w = this.waiter;
    this.waiter = null;
    w?.();
  }

  async *send(text: string, signal?: AbortSignal): AsyncIterable<ChatEvent> {
    if (signal?.aborted) {
      yield { type: 'error', error: new AdapterError('cancelled', 'Cancelled.') };
      return;
    }
    const child = this.start();
    const onAbort = () => this.close();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const message = { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } };
      child.stdin.write(`${JSON.stringify(message)}\n`, 'utf8');
      let lastRateLimit: RateLimitInfo | undefined;
      for (;;) {
        if (signal?.aborted) {
          this.close();
          yield { type: 'error', error: new AdapterError('cancelled', 'Cancelled.') };
          return;
        }
        const event = this.queue.shift();
        if (!event) {
          if (this.exited) {
            yield { type: 'error', error: classifyFailure(null, this.stderr, lastRateLimit) };
            return;
          }
          await new Promise<void>((r) => (this.waiter = r));
          continue;
        }
        if (event.type === 'stream_event') {
          const delta = event.event?.delta;
          if (event.event?.type === 'content_block_delta' && delta?.type === 'text_delta' && delta.text) {
            yield { type: 'text', text: String(delta.text) };
          }
        } else if (event.type === 'rate_limit_event') {
          lastRateLimit = toRateLimit(event.rate_limit_info);
          yield { type: 'rate_limit', info: lastRateLimit };
        } else if (event.type === 'result') {
          if (event.is_error) {
            yield { type: 'error', error: classifyFailure(event, this.stderr, lastRateLimit) };
          } else {
            yield { type: 'turn_end', usage: toUsage(event.usage), model: Object.keys(event.modelUsage ?? {})[0] ?? null };
          }
          return;
        }
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  close(): void {
    const child = this.child;
    const dir = this.dir;
    this.child = null;
    this.dir = null;
    this.exited = true;
    this.wake();
    if (!dir) return;
    // Remove the temp folder only once the process has really gone (see removeDir).
    if (child && child.exitCode === null && child.signalCode === null) {
      child.once('close', () => removeDir(dir));
      child.kill();
    } else {
      removeDir(dir);
    }
  }
}
