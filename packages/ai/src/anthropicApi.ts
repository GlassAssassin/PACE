// The Anthropic API engine: the owner's own API key, through Anthropic's official SDK. The key is
// handed in by the server for each call and is never logged, stored here or put in an error.
import Anthropic from '@anthropic-ai/sdk';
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
import { CHAT_MAX_TOKENS, KeyEchoFilter, readReplyJson, redact, refuseEchoedKey, retryAfter, schemaInstruction, strictSchema, STRUCTURED_MAX_TOKENS, type ModelMap } from './apiShared';

export const ANTHROPIC_DEFAULT_MODELS: ModelMap = { deep: 'claude-opus-5-5', standard: 'claude-sonnet-5-5', fast: 'claude-haiku-5-5' };
/** The one address this engine talks to. Set here so no environment variable can send the key elsewhere. */
const ANTHROPIC_URL = 'https://api.anthropic.com';

export interface AnthropicApiOptions {
  /** The owner's key, or null when none is set. Read for each call, so a changed key is used at once. */
  apiKey: () => Promise<string | null>;
  models: () => ModelMap;
  /** Tests pass a stand-in for the network. */
  fetch?: typeof fetch;
}

const toUsage = (u: Partial<Anthropic.Usage> | undefined | null): Usage => ({
  inputTokens: Number(u?.input_tokens ?? 0),
  outputTokens: Number(u?.output_tokens ?? 0),
  cacheReadTokens: Number(u?.cache_read_input_tokens ?? 0) || undefined,
  cacheCreationTokens: Number(u?.cache_creation_input_tokens ?? 0) || undefined,
});

/** Turns whatever the SDK threw into the app's own kind of error. The key never appears in it. */
export function anthropicFailure(e: unknown, key: string | null, timeoutMs?: number): AdapterError {
  if (e instanceof AdapterError) return e;
  if (e instanceof Anthropic.APIUserAbortError) return new AdapterError('cancelled', 'Cancelled.');
  if (e instanceof Anthropic.APIConnectionTimeoutError) {
    return new AdapterError('timeout', timeoutMs ? `The Anthropic API did not answer within ${Math.round(timeoutMs / 1000)} seconds.` : 'The Anthropic API did not answer in time.');
  }
  if (e instanceof Anthropic.APIConnectionError) return new AdapterError('process', 'Could not reach the Anthropic API. Check the internet connection.');
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new AdapterError('not_signed_in', 'The Anthropic API refused the key. Check it in Settings.');
  }
  if (e instanceof Anthropic.RateLimitError) {
    return new AdapterError('rate_limited', 'The Anthropic API rate limit was reached.', retryAfter(e.headers?.get('retry-after')));
  }
  if (e instanceof Anthropic.APIError && /credit balance/i.test(e.message)) {
    return new AdapterError('rate_limited', 'The Anthropic account has no credit left. Add some in the Claude Console.');
  }
  if (e instanceof Anthropic.APIError) return new AdapterError('process', redact(`The Anthropic API answered ${e.status ?? 'with an error'}: ${e.message}`, key).slice(0, 500));
  return new AdapterError('process', redact(e instanceof Error ? e.message : String(e), key).slice(0, 500));
}

function imageBlocks(images: readonly RequestImage[]): Anthropic.ImageBlockParam[] {
  return images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: Buffer.from(i.data).toString('base64') } }));
}

export class AnthropicApiAdapter implements ProviderAdapter {
  readonly id = 'anthropic_api' as const;
  readonly supportsImages = true;
  /** Schemas the API would not take as strict output. Those calls carry the schema in the prompt instead. */
  private readonly looseSchemas = new Set<string>();
  private cachedStatus: { at: number; key: string; value: ProviderStatus } | null = null;

  constructor(private readonly options: AnthropicApiOptions) {}

  private client(key: string): Anthropic {
    const send = this.options.fetch ?? fetch;
    // Redirects are refused, so the key can never be carried on to another host, whatever the SDK's own default is.
    const noRedirects: typeof fetch = (input, init) => send(input, { ...init, redirect: 'error' });
    return new Anthropic({ apiKey: key, authToken: null, baseURL: ANTHROPIC_URL, maxRetries: 1, fetch: noRedirects });
  }

  private async key(): Promise<string> {
    const key = await this.options.apiKey();
    if (!key) throw new AdapterError('not_signed_in', 'No Anthropic API key is set. Add one in Settings.');
    return key;
  }

  /** Lists one model, which costs nothing, to learn whether the key works. */
  async status(force = false): Promise<ProviderStatus> {
    const key = await this.options.apiKey();
    if (!key) return { ready: false, state: 'not_signed_in', detail: 'No Anthropic API key is set.' };
    if (!force && this.cachedStatus && this.cachedStatus.key === key && Date.now() - this.cachedStatus.at < 60_000) return this.cachedStatus.value;
    let value: ProviderStatus;
    try {
      await this.client(key).models.list({ limit: 1 }, { timeout: 20_000 });
      value = { ready: true, state: 'ready', detail: 'The Anthropic API key works.' };
    } catch (e) {
      const err = anthropicFailure(e, key);
      value = err.kind === 'not_signed_in' ? { ready: false, state: 'not_signed_in', detail: err.message } : { ready: false, state: 'error', detail: err.message };
    }
    this.cachedStatus = { at: Date.now(), key, value };
    return value;
  }

  async runStructured(req: StructuredRequest): Promise<StructuredResult> {
    if (req.signal?.aborted) throw new AdapterError('cancelled', 'Cancelled.');
    const key = await this.key();
    const model = this.options.models()[req.tier];
    const strict = this.looseSchemas.has(req.taskId) ? null : strictSchema(req.jsonSchema);
    const started = Date.now();
    const content: Anthropic.ContentBlockParam[] = [...imageBlocks(req.images ?? []), { type: 'text', text: req.inputJson }];
    const send = (schema: Record<string, unknown> | null) =>
      this.client(key)
        .messages.stream(
          {
            model,
            max_tokens: STRUCTURED_MAX_TOKENS,
            // The schema always goes in the prompt too, so a call that falls back to loose output asks for the same JSON.
            system: req.systemPrompt + schemaInstruction(req.jsonSchema),
            messages: [{ role: 'user', content }],
            ...(schema ? { output_config: { format: { type: 'json_schema' as const, schema } } } : {}),
          },
          { signal: req.signal, timeout: req.timeoutMs },
        )
        .finalMessage();
    let message: Anthropic.Message;
    try {
      try {
        message = await send(strict);
      } catch (e) {
        // A schema the API will not enforce is sent once more as words in the prompt, and remembered.
        if (strict && e instanceof Anthropic.BadRequestError && /schema|output_config|format/i.test(e.message)) {
          this.looseSchemas.add(req.taskId);
          message = await send(null);
        } else throw e;
      }
    } catch (e) {
      if (req.signal?.aborted) throw new AdapterError('cancelled', 'Cancelled.');
      throw anthropicFailure(e, key, req.timeoutMs);
    }
    if (message.stop_reason === 'refusal') {
      const err = new AdapterError('bad_output', 'The model declined this request.');
      err.usage = toUsage(message.usage);
      throw err;
    }
    const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    const output = readReplyJson(text);
    // The key goes only to api.anthropic.com, which has no reason to send it back; the same check as for any engine.
    refuseEchoedKey(key, text, output);
    // The model named in Settings is what is logged.
    return { output, usage: toUsage(message.usage), model, durationMs: Date.now() - started };
  }

  openChat(req: { tier: Tier; systemPrompt: string }): ChatSession {
    return new AnthropicChatSession(this, req.systemPrompt, this.options.models()[req.tier]);
  }

  /** For the chat session: a client with the current key. */
  async chatClient(): Promise<{ client: Anthropic; key: string }> {
    const key = await this.key();
    return { client: this.client(key), key };
  }
}

/** One tutor conversation. The history is kept here, in memory, and sent again with each turn. */
class AnthropicChatSession implements ChatSession {
  private readonly history: Anthropic.MessageParam[] = [];
  private closed = false;
  private current: AbortController | null = null;

  constructor(
    private readonly adapter: AnthropicApiAdapter,
    private readonly systemPrompt: string,
    private readonly model: string,
  ) {}

  async *send(text: string, signal?: AbortSignal): AsyncIterable<ChatEvent> {
    if (signal?.aborted || this.closed) {
      yield { type: 'error', error: new AdapterError('cancelled', 'Cancelled.') };
      return;
    }
    let key: string | null = null;
    const controller = new AbortController();
    this.current = controller;
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const turn: Anthropic.MessageParam[] = [...this.history, { role: 'user', content: text }];
    let reply = '';
    try {
      const got = await this.adapter.chatClient();
      key = got.key;
      const echo = new KeyEchoFilter(key);
      const stream = got.client.messages.stream(
        // The conversation so far is cached, so each turn pays full price only for what is new.
        { model: this.model, max_tokens: CHAT_MAX_TOKENS, system: this.systemPrompt, messages: turn, cache_control: { type: 'ephemeral' } },
        { signal: controller.signal },
      );
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta' && event.delta.text) {
          const safe = echo.push(event.delta.text);
          if (safe) {
            reply += safe;
            yield { type: 'text', text: safe };
          }
        }
      }
      const rest = echo.flush();
      if (rest) {
        reply += rest;
        yield { type: 'text', text: rest };
      }
      const final = await stream.finalMessage();
      this.history.push({ role: 'user', content: text }, { role: 'assistant', content: reply || '(no reply)' });
      yield { type: 'turn_end', usage: toUsage(final.usage), model: this.model };
    } catch (e) {
      const cancelled = controller.signal.aborted || signal?.aborted;
      yield { type: 'error', error: cancelled ? new AdapterError('cancelled', 'Cancelled.') : anthropicFailure(e, key) };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (this.current === controller) this.current = null;
    }
  }

  close(): void {
    this.closed = true;
    this.current?.abort();
    this.history.length = 0;
  }
}

