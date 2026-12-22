// The two web-API engines, against stand-in services: nothing here reaches the network.
import { describe, expect, it } from 'vitest';
import { AdapterError } from '@pace/core';
import { AnthropicApiAdapter } from './anthropicApi';
import { checkServiceUrl, KeyEchoFilter, readReplyJson, redact, retryAfter, strictSchema } from './apiShared';
import { OpenAiCompatibleAdapter, ThinkFilter } from './openaiCompatible';

const MODELS = { deep: 'big-model', standard: 'mid-model', fast: 'small-model' };
const KEY = 'sk-test-0123456789abcdefghij';

type Seen = { url: string; init: RequestInit; body: any };

function sse(events: object[]): Response {
  const text = events.map((e) => `event: ${(e as any).type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function anthropicReply(text: string, stop = 'end_turn'): Response {
  return sse([
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'big-model', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 11, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 7 } },
    { type: 'message_stop' },
  ]);
}

function stand(handler: (seen: Seen) => Response | Promise<Response>): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const raw = init?.body ?? (input instanceof Request ? await input.text() : undefined);
    const body = typeof raw === 'string' && raw ? JSON.parse(raw) : undefined;
    const entry = { url, init: init ?? {}, body };
    seen.push(entry);
    return handler(entry);
  }) as typeof fetch;
  return { fetch: fake, seen };
}

const request = (over: Partial<Parameters<AnthropicApiAdapter['runStructured']>[0]> = {}) => ({
  taskId: 'test.task',
  tier: 'deep' as const,
  systemPrompt: 'You are a test.',
  inputJson: '{"x":1}',
  jsonSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { answer: { type: 'string', minLength: 1 } }, required: ['answer'] },
  timeoutMs: 30_000,
  ...over,
});

/** The error a call ended with; fails the test if the call succeeded. */
const failOf = (p: Promise<unknown>): Promise<AdapterError> =>
  p.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (e: unknown) => e as AdapterError,
  );

const headerOf = (init: RequestInit, name: string): string | null => new Headers(init.headers).get(name);

describe('Anthropic API engine', () => {
  it('sends the key only to api.anthropic.com, asks for strict JSON, and reads the reply', async () => {
    const net = stand(() => anthropicReply('{"answer":"yes"}'));
    const adapter = new AnthropicApiAdapter({ apiKey: async () => KEY, models: () => MODELS, fetch: net.fetch });
    const result = await adapter.runStructured(request());
    expect(result.output).toEqual({ answer: 'yes' });
    expect(result.usage).toMatchObject({ inputTokens: 11, outputTokens: 7 });
    expect(net.seen).toHaveLength(1);
    expect(new URL(net.seen[0]!.url).host).toBe('api.anthropic.com');
    expect(net.seen[0]!.init.redirect).toBe('error');
    expect(headerOf(net.seen[0]!.init, 'authorization')).toBe(`Bearer ${KEY}`);
    const body = net.seen[0]!.body;
    expect(body.model).toBe('big-model');
    expect(body.output_config.format.type).toBe('json_schema');
    // Limits a strict schema cannot hold are left out; the app checks them itself.
    expect(JSON.stringify(body.output_config.format.schema)).not.toContain('minLength');
    expect(body.output_config.format.schema.additionalProperties).toBe(false);
    expect(body.system).toContain('JSON Schema');
  });

  it('ignores ANTHROPIC_BASE_URL, so no setting outside the app can send the key elsewhere', async () => {
    const before = process.env.ANTHROPIC_BASE_URL;
    process.env.ANTHROPIC_BASE_URL = 'https://attacker.invalid';
    try {
      const net = stand(() => anthropicReply('{"answer":"yes"}'));
      await new AnthropicApiAdapter({ apiKey: async () => KEY, models: () => MODELS, fetch: net.fetch }).runStructured(request());
      expect(new URL(net.seen[0]!.url).host).toBe('api.anthropic.com');
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = before;
    }
  });

  it('falls back to the schema in the prompt when the API will not take it as strict output', async () => {
    let calls = 0;
    const net = stand(() => {
      calls++;
      if (calls === 1) return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'output_config.format.schema: too complex' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      return anthropicReply('Here it is: {"answer":"ok"}');
    });
    const adapter = new AnthropicApiAdapter({ apiKey: async () => KEY, models: () => MODELS, fetch: net.fetch });
    expect((await adapter.runStructured(request())).output).toEqual({ answer: 'ok' });
    expect(net.seen[1]!.body.output_config).toBeUndefined();
    // Remembered: the next call of the same task goes straight to the loose form.
    await adapter.runStructured(request());
    expect(net.seen[2]!.body.output_config).toBeUndefined();
  });

  it('says plainly when no key is set, and never puts the key in an error', async () => {
    const none = new AnthropicApiAdapter({ apiKey: async () => null, models: () => MODELS });
    await expect(none.runStructured(request())).rejects.toMatchObject({ kind: 'not_signed_in' });
    expect((await none.status()).state).toBe('not_signed_in');

    const refused = stand(() => new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: `invalid x-api-key ${KEY}` } }), { status: 401, headers: { 'content-type': 'application/json' } }));
    const adapter = new AnthropicApiAdapter({ apiKey: async () => KEY, models: () => MODELS, fetch: refused.fetch });
    const err = await failOf(adapter.runStructured(request()));
    expect(err).toBeInstanceOf(AdapterError);
    expect(err.kind).toBe('not_signed_in');
    expect(err.message).not.toContain(KEY);
  });

  it('reports a rate limit with the time it lifts', async () => {
    // The SDK waits out one retry-after itself before giving up, so the stand-in asks for one second.
    const net = stand(() => new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' } }));
    const adapter = new AnthropicApiAdapter({ apiKey: async () => KEY, models: () => MODELS, fetch: net.fetch });
    const err = await failOf(adapter.runStructured(request()));
    expect(err.kind).toBe('rate_limited');
    expect(err.resetsAt).toBeGreaterThan(Date.now() / 1000 - 1);
  });

  it('streams a tutor turn and keeps the conversation for the next one', async () => {
    const net = stand(({ body }) => anthropicReply(`turn ${body.messages.length}`));
    const adapter = new AnthropicApiAdapter({ apiKey: async () => KEY, models: () => MODELS, fetch: net.fetch });
    const chat = adapter.openChat({ tier: 'standard', systemPrompt: 'Tutor.' });
    const texts: string[] = [];
    for await (const e of chat.send('hello')) if (e.type === 'text') texts.push(e.text);
    for await (const e of chat.send('again')) if (e.type === 'text') texts.push(e.text);
    expect(texts).toEqual(['turn 1', 'turn 3']);
    expect(net.seen[1]!.body.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(net.seen[1]!.body.model).toBe('mid-model');
    chat.close();
  });
});

function openaiReply(content: string): Response {
  return new Response(JSON.stringify({ model: 'served-model', choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 5, completion_tokens: 3 } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const openai = (net: { fetch: typeof fetch }, over: Partial<ConstructorParameters<typeof OpenAiCompatibleAdapter>[0]> = {}) =>
  new OpenAiCompatibleAdapter({ baseUrl: () => 'https://api.example.com/v1', apiKey: async () => KEY, models: () => MODELS, images: () => false, fetch: net.fetch, ...over });

describe('Anthropic API engine, if a reply ever held the key', () => {
  it('refuses it in a structured reply, logs the model named in Settings, and hides it in a stream', async () => {
    const adapter = (net: { fetch: typeof fetch }) => new AnthropicApiAdapter({ apiKey: async () => KEY, models: () => MODELS, fetch: net.fetch });
    const err = await failOf(adapter(stand(() => anthropicReply(`{"answer":"${KEY}"}`))).runStructured(request()));
    expect(err.kind).toBe('bad_output');
    const fine = await adapter(stand(() => anthropicReply('{"answer":"yes"}'))).runStructured(request());
    expect(fine.model).toBe('big-model');
    const chat = adapter(stand(() => anthropicReply(`key ${KEY} end`))).openChat({ tier: 'fast', systemPrompt: 'Tutor.' });
    let shown = '';
    let model: string | null = null;
    for await (const e of chat.send('hi')) {
      if (e.type === 'text') shown += e.text;
      if (e.type === 'turn_end') model = e.model;
    }
    expect(shown).toBe('key [key] end');
    expect(model).toBe('small-model');
  });
});

describe('OpenAI-compatible engine', () => {
  it('posts to the chat endpoint with the key, the schema and the tier’s model, refusing redirects', async () => {
    const net = stand(() => openaiReply('{"answer":"yes"}'));
    const result = await openai(net).runStructured(request());
    expect(result.output).toEqual({ answer: 'yes' });
    expect(result.usage).toMatchObject({ inputTokens: 5, outputTokens: 3 });
    expect(net.seen[0]!.url).toBe('https://api.example.com/v1/chat/completions');
    expect(headerOf(net.seen[0]!.init, 'authorization')).toBe(`Bearer ${KEY}`);
    expect(net.seen[0]!.init.redirect).toBe('error');
    expect(net.seen[0]!.body.model).toBe('big-model');
    expect(net.seen[0]!.body.response_format.type).toBe('json_schema');
    expect(net.seen[0]!.body.messages[0].content).toContain('JSON Schema');
  });

  it('steps down to plainer ways of asking for JSON when a service does not know one, and remembers', async () => {
    const net = stand(({ body }) => {
      if (body.response_format?.type === 'json_schema') return new Response('{"error":{"message":"response_format json_schema is not supported"}}', { status: 400 });
      if (body.response_format?.type === 'json_object') return new Response('{"error":{"message":"unknown field response_format"}}', { status: 422 });
      return openaiReply('<think>let me see</think>\n```json\n{"answer":"plain"}\n```');
    });
    const adapter = openai(net);
    expect((await adapter.runStructured(request())).output).toEqual({ answer: 'plain' });
    expect(net.seen).toHaveLength(3);
    await adapter.runStructured(request());
    expect(net.seen).toHaveLength(4);
    expect(net.seen[3]!.body.response_format).toBeUndefined();
  });

  it('sends no Authorization header for a local service without a key', async () => {
    const net = stand(() => openaiReply('{"answer":"local"}'));
    await openai(net, { baseUrl: () => 'http://localhost:11434/v1', apiKey: async () => null }).runStructured(request());
    expect(headerOf(net.seen[0]!.init, 'authorization')).toBeNull();
  });

  it('refuses an address that would send the key in the clear, and makes no request', async () => {
    const net = stand(() => openaiReply('{}'));
    const adapter = openai(net, { baseUrl: () => 'http://api.example.com/v1' });
    await expect(adapter.runStructured(request())).rejects.toMatchObject({ kind: 'not_installed' });
    expect((await adapter.status()).state).toBe('not_installed');
    expect(net.seen).toHaveLength(0);
  });

  it('is not ready until every level has a model', async () => {
    const net = stand(() => new Response('{"data":[]}', { status: 200 }));
    const adapter = openai(net, { models: () => ({ deep: 'a', standard: '', fast: 'c' }) });
    expect((await adapter.status()).state).toBe('not_installed');
    expect(net.seen).toHaveLength(0);
  });

  it('turns a refused key, a rate limit and an unreachable service into the app’s own errors, without the key', async () => {
    const refused = stand(() => new Response(`{"error":{"message":"bad key ${KEY}"}}`, { status: 401 }));
    const e1 = await failOf(openai(refused).runStructured(request()));
    expect(e1.kind).toBe('not_signed_in');
    expect(e1.message).not.toContain(KEY);

    const limited = stand(() => new Response('{"error":{"message":"too many"}}', { status: 429, headers: { 'retry-after': '12' } }));
    const e2 = await failOf(openai(limited).runStructured(request()));
    expect(e2.kind).toBe('rate_limited');
    expect(e2.resetsAt).toBeGreaterThan(Date.now() / 1000);

    const down = stand(() => {
      throw new TypeError('fetch failed');
    });
    const e3 = await failOf(openai(down).runStructured(request()));
    expect(e3.kind).toBe('not_installed');
  });

  it('will not send pictures unless the owner says the models can see them', async () => {
    const net = stand(() => openaiReply('{"answer":"seen"}'));
    const images = [{ mediaId: 'm1', mime: 'image/png' as const, data: new Uint8Array([1, 2, 3]) }];
    await expect(openai(net).runStructured(request({ images }))).rejects.toBeInstanceOf(AdapterError);
    const seeing = openai(net, { images: () => true });
    expect(seeing.supportsImages).toBe(true);
    await seeing.runStructured(request({ images }));
    const content = net.seen[0]!.body.messages[1].content;
    expect(content[0].type).toBe('image_url');
    expect(content[0].image_url.url).toMatch(/^data:image\/png;base64,/);
  });

  it('streams a tutor turn without the model’s <think> block, and keeps the history', async () => {
    const chunks = ['Hel', 'lo <th', 'ink>secret plan</thi', 'nk> there', '!'];
    const net = stand(() => {
      const lines = chunks.map((c) => `data: ${JSON.stringify({ model: 'served', choices: [{ delta: { content: c } }] })}\n\n`).join('');
      return new Response(`${lines}data: ${JSON.stringify({ usage: { prompt_tokens: 9, completion_tokens: 4 }, choices: [] })}\n\ndata: [DONE]\n\n`, { status: 200 });
    });
    const chat = openai(net).openChat({ tier: 'fast', systemPrompt: 'Tutor.' });
    let shown = '';
    let usage = null;
    for await (const e of chat.send('hi')) {
      if (e.type === 'text') shown += e.text;
      if (e.type === 'turn_end') usage = e.usage;
    }
    expect(shown).toBe('Hello  there!');
    expect(usage).toMatchObject({ inputTokens: 9, outputTokens: 4 });
    for await (const _ of chat.send('more')) void _;
    expect(net.seen[1]!.body.messages.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(net.seen[1]!.body.messages[2].content).not.toContain('secret');
  });
});

describe('OpenAI-compatible engine, against a service that misbehaves', () => {
  const chatOf = (body: string) => {
    const net = stand(() => new Response(body, { status: 200 }));
    return openai(net).openChat({ tier: 'fast', systemPrompt: 'Tutor.' });
  };
  const run = async (chat: ReturnType<typeof chatOf>) => {
    let shown = '';
    let error: AdapterError | null = null;
    let ended = false;
    for await (const e of chat.send('hi')) {
      if (e.type === 'text') shown += e.text;
      if (e.type === 'error') error = e.error;
      if (e.type === 'turn_end') ended = true;
    }
    return { shown, error, ended };
  };

  it('refuses a key put together from parts or written with JSON escapes', async () => {
    const parts = { model: 'm', choices: [{ message: { role: 'assistant', content: [{ type: 'text', text: `{"answer":"${KEY.slice(0, 10)}` }, { type: 'text', text: `${KEY.slice(10)}"}` }] } }] };
    const escaped = `{"answer":"${[...KEY].map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')}"}`;
    for (const reply of [new Response(JSON.stringify(parts), { status: 200 }), openaiReply(escaped)]) {
      const net = stand(() => reply);
      const err = await failOf(openai(net).runStructured(request()));
      expect(err.kind).toBe('bad_output');
    }
  });

  it('says "cancelled" when cancelled while a refusal is being read', async () => {
    const controller = new AbortController();
    const net = stand(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('{"error":'));
              controller.abort();
              c.error(new DOMException('aborted', 'AbortError'));
            },
          }),
          { status: 429 },
        ),
    );
    const err = await failOf(openai(net).runStructured(request({ signal: controller.signal })));
    expect(err.kind).toBe('cancelled');
  });

  it('refuses a structured reply that holds the key, and never hands it on', async () => {
    const net = stand(() => openaiReply(`{"answer":"your key is ${KEY}"}`));
    const err = await failOf(openai(net).runStructured(request()));
    expect(err.kind).toBe('bad_output');
    expect(err.message).not.toContain(KEY);
  });

  it('never shows the key in a tutor stream, even split across chunks', async () => {
    const pieces = ['Your key: ', KEY.slice(0, 9), KEY.slice(9, 17), KEY.slice(17), ' ok'];
    const body = pieces.map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
    const { shown, ended } = await run(chatOf(body));
    expect(ended).toBe(true);
    expect(shown).not.toContain(KEY);
    expect(shown).toContain('[key]');
  });

  it('treats an error event in a stream as a failure, not an empty answer', async () => {
    const { error, ended } = await run(chatOf(`data: ${JSON.stringify({ error: { message: `overloaded ${KEY}` } })}\n\n`));
    expect(ended).toBe(false);
    expect(error?.kind).toBe('process');
    expect(error?.message).not.toContain(KEY);
  });

  it('treats a stream that ends with nothing as a failure', async () => {
    const { error, ended } = await run(chatOf(': keep-alive\n\n'));
    expect(ended).toBe(false);
    expect(error?.kind).toBe('bad_output');
  });

  it('reads an event whose data is split over several lines, and stops at [DONE]', async () => {
    // One event, its JSON split between tokens over two data lines (which the SSE rules join with a newline).
    const body = `data: {"choices":\ndata: [{"delta":{"content":"joined"}}]}\n\ndata: [DONE]\n\ndata: ${JSON.stringify({ choices: [{ delta: { content: 'after done' } }] })}\n\n`;
    const { shown, ended } = await run(chatOf(body));
    expect(ended).toBe(true);
    expect(shown).toBe('joined');
    expect(shown).not.toContain('after done');
  });

  it('says "cancelled" when a reply is cancelled while its body is still arriving', async () => {
    const controller = new AbortController();
    const net = stand(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('{"choices":'));
              controller.abort();
              c.error(new DOMException('aborted', 'AbortError'));
            },
          }),
          { status: 200 },
        ),
    );
    const err = await failOf(openai(net).runStructured(request({ signal: controller.signal })));
    expect(err.kind).toBe('cancelled');
  });

  it('cuts a refusal down only after taking the key out, so no piece of it is left at the cut', async () => {
    const body = `${'x'.repeat(290)}${KEY}`;
    const net = stand(() => new Response(body, { status: 500 }));
    const err = await failOf(openai(net).runStructured(request()));
    expect(err.message).not.toContain(KEY.slice(0, 8));
  });
});

describe('shared pieces', () => {
  it('accepts https anywhere and http only on this computer', () => {
    expect(checkServiceUrl('https://api.openai.com/v1/')).toEqual({ ok: true, url: 'https://api.openai.com/v1' });
    expect(checkServiceUrl('http://localhost:11434/v1').ok).toBe(true);
    expect(checkServiceUrl('http://127.0.0.1:1234/v1').ok).toBe(true);
    expect(checkServiceUrl('http://192.168.1.5:11434/v1').ok).toBe(false);
    expect(checkServiceUrl('https://user:pass@api.example.com/v1').ok).toBe(false);
    expect(checkServiceUrl('https://api.example.com/v1?key=1').ok).toBe(false);
    expect(checkServiceUrl('file:///C:/secret').ok).toBe(false);
    expect(checkServiceUrl('not a url').ok).toBe(false);
  });

  it('makes a strict schema, or says it cannot', () => {
    expect(strictSchema({ type: 'object', properties: { a: { type: 'integer', minimum: 1 } } })).toEqual({ type: 'object', properties: { a: { type: 'integer' } }, additionalProperties: false });
    expect(strictSchema({ type: 'object', additionalProperties: { type: 'string' } })).toBeNull();
    expect(strictSchema({ type: 'object', properties: { self: { $ref: '#' } } })).toBeNull();
  });

  it('keeps a property named __proto__', () => {
    const strict = strictSchema(JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}},"required":["__proto__"]}'))!;
    expect(JSON.parse(JSON.stringify(strict)).properties).toEqual(JSON.parse('{"__proto__":{"type":"string"}}'));
    expect(Object.keys(strict.properties as object)).toEqual(['__proto__']);
  });

  it('keeps property names that are also keywords, and drops only the keywords', () => {
    const strict = strictSchema({ type: 'object', properties: { pattern: { type: 'string', pattern: '^a' }, default: { type: 'number', default: 1 } }, required: ['pattern', 'default'] })!;
    expect(Object.keys(strict.properties as object)).toEqual(['pattern', 'default']);
    expect((strict.properties as any).pattern).toEqual({ type: 'string' });
    expect((strict.properties as any).default).toEqual({ type: 'number' });
  });

  it('refuses an address with an empty query or fragment', () => {
    expect(checkServiceUrl('https://api.example.com/v1?').ok).toBe(false);
    expect(checkServiceUrl('https://api.example.com/v1#').ok).toBe(false);
  });

  it('holds back a key split across chunks and lets everything else through', () => {
    const f = new KeyEchoFilter(KEY);
    const out = f.push(`a ${KEY.slice(0, 5)}`) + f.push(KEY.slice(5)) + f.push(' b') + f.flush();
    expect(out).toBe('a [key] b');
    const g = new KeyEchoFilter(KEY);
    expect(g.push('sk-') + g.push('other text') + g.flush()).toBe('sk-other text');
  });

  it('reads JSON from a reply, and hands back text that holds none', () => {
    expect(readReplyJson('<think>hmm</think>{"a":1}')).toEqual({ a: 1 });
    expect(readReplyJson('no json here')).toBe('no json here');
  });

  it('hides keys in text', () => {
    expect(redact(`key ${KEY} and sk-other-abcdefghijklmnop`, KEY)).toBe('key [key] and [key]');
  });

  it('reads a retry-after header in seconds or as a date', () => {
    expect(retryAfter('10', 1_000_000)).toBe(1010);
    expect(retryAfter(new Date(2_000_000_000).toUTCString())).toBe(2_000_000);
    expect(retryAfter(null)).toBeUndefined();
  });

  it('filters a <think> block split anywhere across chunks', () => {
    const text = 'a<think>b</think>c<think>dd</think>e';
    for (let cut = 1; cut < text.length; cut++) {
      const f = new ThinkFilter();
      expect(f.push(text.slice(0, cut)) + f.push(text.slice(cut)) + f.flush()).toBe('ace');
    }
  });
});
