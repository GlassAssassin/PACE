// The OpenAI-compatible engine: any service that speaks the `/chat/completions` protocol. That is
// OpenAI itself, Google Gemini's compatible endpoint, OpenRouter, Groq, and models run on this
// computer with Ollama or LM Studio. Plain `fetch`, no vendor library, so no one company's SDK is
// needed. The key (optional for a local server) is never logged, stored here or put in an error.
import {
  AdapterError,
  type ChatEvent,
  type ChatSession,
  type ProviderAdapter,
  type ProviderStatus,
  type RequestImage,
  type StructuredRequest,
  type StructuredResult,
  type Tier,
  type Usage,
} from '@pace/core';
import { CHAT_MAX_TOKENS, checkServiceUrl, echoesKey, KeyEchoFilter, refuseEchoedKey, readCapped, readReplyJson, redact, retryAfter, schemaInstruction, stripDialect, STRUCTURED_MAX_TOKENS, withoutThinking, type ModelMap } from './apiShared';

export interface OpenAiCompatibleOptions {
  /** The service's base address, such as https://api.openai.com/v1 or http://localhost:11434/v1. */
  baseUrl: () => string | null;
  /** The owner's key, or null for a service that needs none (a local server). */
  apiKey: () => Promise<string | null>;
  models: () => ModelMap;
  /** True when the owner says the chosen models can look at pictures. */
  images: () => boolean;
  /** Tests pass a stand-in for the network. */
  fetch?: typeof fetch;
}

/** How a structured reply is asked for. Services differ; the first that a service takes is kept. */
type JsonMode = 'json_schema' | 'json_object' | 'none';
const MODES: JsonMode[] = ['json_schema', 'json_object', 'none'];

type Message = { role: 'system' | 'user' | 'assistant'; content: string | Array<Record<string, unknown>> };

const toUsage = (u: any): Usage => ({
  inputTokens: Number(u?.prompt_tokens ?? 0),
  outputTokens: Number(u?.completion_tokens ?? 0),
  cacheReadTokens: Number(u?.prompt_tokens_details?.cached_tokens ?? 0) || undefined,
});

function userContent(text: string, images: readonly RequestImage[]): Message['content'] {
  if (images.length === 0) return text;
  return [
    ...images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${Buffer.from(i.data).toString('base64')}` } })),
    { type: 'text', text },
  ];
}

/** The service's own short error text, when its body is JSON with one. */
/**
 * The service's own words about a refusal, with the key taken out before anything is cut short (so no
 * part of a key survives at a cut), and again after, and never more than 300 characters.
 */
function serviceMessage(body: string, key: string | null): string {
  const clean = redact(body, key);
  let message: unknown = null;
  try {
    const parsed = JSON.parse(clean) as any;
    message = parsed?.error?.message ?? parsed?.message ?? parsed?.error;
  } catch {
    /* not JSON */
  }
  const text = typeof message === 'string' ? message : clean;
  return redact(redact(text, key).slice(0, 300), key);
}

/** One request on its way: what was sent with it, so reading its reply can tell a cancel or a time-out from a bad reply. */
export interface SentRequest {
  res: Response;
  key: string | null;
  cancelled: () => boolean;
  timedOut: () => boolean;
  timeoutMs: number;
}

/** Reads a reply's body, saying "cancelled" or "timed out" when that is what stopped it. */
export async function readReply(sent: SentRequest, limit?: number): Promise<string> {
  try {
    return await readCapped(sent.res, limit);
  } catch (e) {
    if (sent.cancelled()) throw new AdapterError('cancelled', 'Cancelled.');
    if (sent.timedOut()) throw new AdapterError('timeout', `The service did not finish within ${Math.round(sent.timeoutMs / 1000)} seconds.`);
    if (e instanceof AdapterError) throw e;
    throw new AdapterError('process', 'The reply was cut off.');
  }
}

export class OpenAiCompatibleAdapter implements ProviderAdapter {
  readonly id = 'openai_compatible' as const;
  /** Which way of asking for JSON each service took, by its address. */
  private readonly modeFor = new Map<string, JsonMode>();
  private cachedStatus: { at: number; sig: string; value: ProviderStatus } | null = null;

  constructor(private readonly options: OpenAiCompatibleOptions) {}

  get supportsImages(): boolean {
    return this.options.images();
  }

  private base(): string {
    const raw = this.options.baseUrl();
    if (!raw) throw new AdapterError('not_installed', 'No service address is set for the OpenAI-compatible engine. Add one in Settings.');
    const checked = checkServiceUrl(raw);
    if (!checked.ok) throw new AdapterError('not_installed', checked.error);
    return checked.url;
  }

  /** One request to the service. Redirects are refused, so the key only ever goes to the address the owner typed. */
  async request(path: string, init: { method: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal; timeoutMs: number }): Promise<SentRequest> {
    const base = this.base();
    const key = await this.options.apiKey();
    const timeout = AbortSignal.timeout(init.timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (key) headers.authorization = `Bearer ${key}`;
    try {
      const res = await (this.options.fetch ?? fetch)(`${base}${path}`, {
        method: init.method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: 'error',
        signal,
      });
      return { res, key, cancelled: () => Boolean(init.signal?.aborted), timedOut: () => timeout.aborted, timeoutMs: init.timeoutMs };
    } catch {
      if (init.signal?.aborted) throw new AdapterError('cancelled', 'Cancelled.');
      if (timeout.aborted) throw new AdapterError('timeout', `The service did not answer within ${Math.round(init.timeoutMs / 1000)} seconds.`);
      const host = new URL(base).host;
      throw new AdapterError('not_installed', redact(`Could not reach ${host}. Check that the service is running and the address is right.`, key));
    }
  }

  /** Turns a refused request into the app's own kind of error. */
  private async failure(sent: SentRequest): Promise<AdapterError> {
    const { res, key } = sent;
    // A cancel or time-out while the refusal is being read is said as what it is.
    const body = await readReply(sent, 64 * 1024).catch((e: unknown) => {
      if (e instanceof AdapterError && (e.kind === 'cancelled' || e.kind === 'timeout')) throw e;
      return '';
    });
    const text = serviceMessage(body, key);
    if (res.status === 401 || res.status === 403) return new AdapterError('not_signed_in', `The service refused the key (${res.status}). Check it in Settings.`);
    if (res.status === 429) return new AdapterError('rate_limited', `The service's rate limit was reached. ${text}`.trim().slice(0, 300), retryAfter(res.headers.get('retry-after')));
    if (res.status === 404) return new AdapterError('process', `The service answered 404. Check the address and the model name. ${text}`.trim().slice(0, 500));
    return new AdapterError('process', `The service answered ${res.status}. ${text}`.trim().slice(0, 500));
  }

  private model(tier: Tier): string {
    const model = this.options.models()[tier]?.trim();
    if (!model) throw new AdapterError('not_installed', 'Name a model for each level in Settings first.');
    return model;
  }

  /** Asks for the model list, which costs nothing, to learn whether the service and key work. */
  async status(force = false): Promise<ProviderStatus> {
    let base: string;
    try {
      base = this.base();
      for (const tier of ['deep', 'standard', 'fast'] as const) this.model(tier);
    } catch (e) {
      return { ready: false, state: 'not_installed', detail: e instanceof Error ? e.message : String(e) };
    }
    const sig = `${base}|${(await this.options.apiKey()) ?? ''}`;
    if (!force && this.cachedStatus && this.cachedStatus.sig === sig && Date.now() - this.cachedStatus.at < 60_000) return this.cachedStatus.value;
    let value: ProviderStatus;
    try {
      const sent = await this.request('/models', { method: 'GET', timeoutMs: 20_000 });
      if (sent.res.ok) {
        // Ready only once the whole answer has arrived.
        await readReply(sent, 4 * 1024 * 1024);
        value = { ready: true, state: 'ready', detail: `Connected to ${new URL(base).host}.` };
      } else {
        const err = await this.failure(sent);
        value = { ready: false, state: err.kind === 'not_signed_in' ? 'not_signed_in' : 'error', detail: err.message };
      }
    } catch (e) {
      const err = e instanceof AdapterError ? e : new AdapterError('process', String(e));
      value = { ready: false, state: err.kind === 'not_installed' ? 'not_installed' : 'error', detail: err.message };
    }
    this.cachedStatus = { at: Date.now(), sig, value };
    return value;
  }

  async runStructured(req: StructuredRequest): Promise<StructuredResult> {
    if (req.signal?.aborted) throw new AdapterError('cancelled', 'Cancelled.');
    const images = req.images ?? [];
    if (images.length > 0 && !this.supportsImages) throw new AdapterError('process', 'This engine is set up without pictures.');
    const base = this.base();
    const model = this.model(req.tier);
    const started = Date.now();
    const messages: Message[] = [
      // Many services ignore a schema they are given, so it is always in the prompt as well.
      { role: 'system', content: req.systemPrompt + schemaInstruction(req.jsonSchema) },
      { role: 'user', content: userContent(req.inputJson, images) },
    ];
    const first = MODES.indexOf(this.modeFor.get(base) ?? 'json_schema');
    for (let m = first; m < MODES.length; m++) {
      const mode = MODES[m]!;
      const body: Record<string, unknown> = { model, messages, max_tokens: STRUCTURED_MAX_TOKENS, stream: false };
      if (mode === 'json_schema') body.response_format = { type: 'json_schema', json_schema: { name: 'reply', schema: stripDialect(req.jsonSchema), strict: false } };
      else if (mode === 'json_object') body.response_format = { type: 'json_object' };
      const sent = await this.request('/chat/completions', { method: 'POST', body, signal: req.signal, timeoutMs: req.timeoutMs });
      const { res, key } = sent;
      // A service that does not know this way of asking for JSON says so with 400 or 422: try the next, plainer way.
      if ((res.status === 400 || res.status === 422) && m < MODES.length - 1) {
        const text = await readReply(sent, 64 * 1024).catch((e: unknown) => {
          if (e instanceof AdapterError && (e.kind === 'cancelled' || e.kind === 'timeout')) throw e;
          return '';
        });
        if (/response_format|json_schema|json_object|schema|format/i.test(text)) continue;
        throw new AdapterError('process', `The service answered ${res.status}. ${serviceMessage(text, key)}`.slice(0, 500));
      }
      if (!res.ok) throw await this.failure(sent);
      this.modeFor.set(base, mode);
      const raw = await readReply(sent);
      // A service that sends the key back could put it in front of a learner or a paired device.
      if (echoesKey(raw, key)) throw new AdapterError('bad_output', 'The service sent the key back in its reply, so PACE did not use the reply.');
      let reply: any;
      try {
        reply = JSON.parse(raw);
      } catch {
        throw new AdapterError('bad_output', 'The service sent a reply that is not JSON.');
      }
      const choice = reply?.choices?.[0];
      const content = choice?.message?.content;
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
      // The model named in Settings is what is logged, not whatever name the service sends back.
      const output = readReplyJson(text);
      refuseEchoedKey(key, text, withoutThinking(text), output);
      return { output, usage: toUsage(reply?.usage), model, durationMs: Date.now() - started };
    }
    throw new AdapterError('process', 'The service would not take any request for JSON.');
  }

  openChat(req: { tier: Tier; systemPrompt: string }): ChatSession {
    return new OpenAiChatSession(this, req.systemPrompt, this.model(req.tier));
  }

  failureFor(sent: SentRequest): Promise<AdapterError> {
    return this.failure(sent);
  }
}

/**
 * Passes text through while holding back a reasoning model's `<think>…</think>` block, which can
 * arrive split across chunks. The learner sees only the answer.
 */
export class ThinkFilter {
  private buffer = '';
  private inside = false;

  push(chunk: string): string {
    this.buffer += chunk;
    let out = '';
    for (;;) {
      if (this.inside) {
        const end = this.buffer.search(/<\/think>/i);
        if (end === -1) {
          this.buffer = this.buffer.slice(-8);
          return out;
        }
        this.buffer = this.buffer.slice(end + 8);
        this.inside = false;
        continue;
      }
      const start = this.buffer.search(/<think>/i);
      if (start !== -1) {
        out += this.buffer.slice(0, start);
        this.buffer = this.buffer.slice(start + 7);
        this.inside = true;
        continue;
      }
      // Keep back the longest tail that could be the start of "<think>", in case the rest comes next.
      let hold = 0;
      for (let n = Math.min(6, this.buffer.length); n > 0; n--) {
        if ('<think>'.startsWith(this.buffer.slice(-n).toLowerCase())) {
          hold = n;
          break;
        }
      }
      out += this.buffer.slice(0, this.buffer.length - hold);
      this.buffer = hold ? this.buffer.slice(-hold) : '';
      return out;
    }
  }

  flush(): string {
    const rest = this.inside ? '' : this.buffer;
    this.buffer = '';
    return rest;
  }
}

/** One tutor conversation, streamed. The history is kept here, in memory, and sent again with each turn. */
class OpenAiChatSession implements ChatSession {
  private readonly history: Message[];
  private closed = false;
  private current: AbortController | null = null;
  private usageOption = true;

  constructor(
    private readonly adapter: OpenAiCompatibleAdapter,
    systemPrompt: string,
    private readonly model: string,
  ) {
    this.history = [{ role: 'system', content: systemPrompt }];
  }

  async *send(text: string, signal?: AbortSignal): AsyncIterable<ChatEvent> {
    if (signal?.aborted || this.closed) {
      yield { type: 'error', error: new AdapterError('cancelled', 'Cancelled.') };
      return;
    }
    const controller = new AbortController();
    this.current = controller;
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const messages: Message[] = [...this.history, { role: 'user', content: text }];
    const filter = new ThinkFilter();
    let reply = '';
    let usage: Usage = { inputTokens: 0, outputTokens: 0 };
    let finished = false;
    try {
      let got: SentRequest | null = null;
      for (let tries = 0; tries < 2 && !got; tries++) {
        const body: Record<string, unknown> = { model: this.model, messages, max_tokens: CHAT_MAX_TOKENS, stream: true };
        if (this.usageOption) body.stream_options = { include_usage: true };
        const attempt = await this.adapter.request('/chat/completions', { method: 'POST', body, signal: controller.signal, timeoutMs: 10 * 60_000 });
        // Some services reject the usage option; ask once more without it.
        if ((attempt.res.status === 400 || attempt.res.status === 422) && this.usageOption) {
          await attempt.res.body?.cancel().catch(() => {});
          this.usageOption = false;
          continue;
        }
        got = attempt;
      }
      if (!got) throw new AdapterError('process', 'The service would not take the conversation.');
      if (!got.res.ok) throw await this.adapter.failureFor(got);
      if (!got.res.body) throw new AdapterError('bad_output', 'The service sent no reply.');
      const reader = got.res.body.getReader();
      const decoder = new TextDecoder();
      const echo = new KeyEchoFilter(got.key);
      const key = got.key;
      let pending = '';
      let size = 0;
      /** The data lines of the event being read (an event ends at a blank line). */
      let data: string[] = [];
      const show = function* (piece: string): Generator<ChatEvent> {
        const safe = echo.push(filter.push(piece));
        if (safe) {
          reply += safe;
          yield { type: 'text', text: safe };
        }
      };
      /** Handles one whole event. Returns true at the end of the stream. */
      const handle = function* (raw: string): Generator<ChatEvent, boolean> {
        if (!raw) return false;
        if (raw === '[DONE]') return true;
        let event: any;
        try {
          event = JSON.parse(raw);
        } catch {
          throw new AdapterError('bad_output', 'The service sent a reply PACE could not read.');
        }
        if (event?.error) {
          const message = typeof event.error === 'string' ? event.error : typeof event.error?.message === 'string' ? event.error.message : 'The service stopped with an error.';
          throw new AdapterError('process', redact(redact(message, key).slice(0, 300), key));
        }
        if (event?.usage) usage = toUsage(event.usage);
        const choice = event?.choices?.[0];
        if (choice?.finish_reason) finished = true;
        const delta = choice?.delta?.content;
        if (typeof delta === 'string' && delta) yield* show(delta);
        return false;
      };
      let ended = false;
      while (!ended) {
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try {
          chunk = await reader.read();
        } catch {
          if (got.cancelled() || controller.signal.aborted) throw new AdapterError('cancelled', 'Cancelled.');
          if (got.timedOut()) throw new AdapterError('timeout', 'The service did not finish its reply in time.');
          throw new AdapterError('process', 'The reply was cut off.');
        }
        if (chunk.done) {
          pending += decoder.decode();
          if (pending) {
            if (pending.startsWith('data:')) data.push(pending.slice(5).replace(/^ /, ''));
            pending = '';
          }
          if (data.length) ended = yield* handle(data.join('\n'));
          break;
        }
        size += chunk.value.byteLength;
        if (size > 20 * 1024 * 1024) throw new AdapterError('bad_output', 'The service sent a reply too large to read.');
        pending += decoder.decode(chunk.value, { stream: true });
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (line === '') {
            const raw = data.join('\n');
            data = [];
            if (yield* handle(raw)) {
              ended = true;
              break;
            }
          } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
          // Comments (":…"), event names and ids carry nothing PACE needs.
        }
      }
      if (ended || finished) await reader.cancel().catch(() => {});
      const rest = echo.push(filter.flush()) + echo.flush();
      if (rest) {
        reply += rest;
        yield { type: 'text', text: rest };
      }
      // A stream that ended with no reply and no sign that it finished is a failure, not an empty answer.
      if (!reply.trim() && !ended && !finished) throw new AdapterError('bad_output', 'The service ended the reply before saying anything.');
      this.history.push({ role: 'user', content: text }, { role: 'assistant', content: withoutThinking(reply) || '(no reply)' });
      yield { type: 'turn_end', usage, model: this.model };
    } catch (e) {
      const cancelled = controller.signal.aborted || signal?.aborted;
      yield { type: 'error', error: cancelled ? new AdapterError('cancelled', 'Cancelled.') : e instanceof AdapterError ? e : new AdapterError('process', String(e)) };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (this.current === controller) this.current = null;
    }
  }

  close(): void {
    this.closed = true;
    this.current?.abort();
    this.history.length = 1;
  }
}
