// What the two web-API engines (Anthropic API key, OpenAI-compatible) share: how a reply's JSON is
// asked for and read, how a schema is made strict, and how a service's address is checked.
import { AdapterError, type Tier, type Usage } from '@pace/core';
import { lenientJson } from './claudeCode';

/** The models an API engine uses for each tier. The owner names them; nothing here guesses. */
export type ModelMap = Record<Tier, string>;

/** Most output a structured call may produce. Long lessons fit well inside it. */
export const STRUCTURED_MAX_TOKENS = 32_000;
/** Most output one tutor turn may produce. */
export const CHAT_MAX_TOKENS = 8_000;
/** A reply bigger than this is refused rather than read into memory. */
export const MAX_REPLY_BYTES = 20 * 1024 * 1024;

/**
 * The words added to the system prompt when the service is not given the schema itself, or may
 * ignore it. Every engine gets the same JSON to return, whatever it can enforce.
 */
export function schemaInstruction(schema: object): string {
  return [
    '',
    '---',
    'Answer with exactly one JSON object and nothing else: no code fence, no words before or after it.',
    'The object must match this JSON Schema:',
    JSON.stringify(stripDialect(schema)),
  ].join('\n');
}

export function stripDialect(schema: object): Record<string, unknown> {
  const { $schema: _dialect, ...body } = schema as Record<string, unknown>;
  return body;
}

const DROPPED_KEYWORDS = new Set([
  '$schema',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'default',
]);

/**
 * A copy of the schema that a service enforcing strict JSON accepts, or null when it holds
 * something no strict schema can say (a map with free keys, a reference back into itself). Limits
 * on numbers, lengths and counts are left out here: the app checks every reply against the full
 * schema anyway, and asks for a repair when one is broken.
 */
export function strictSchema(schema: object): Record<string, unknown> | null {
  let ok = true;
  /** A map whose keys are names (property names, definitions), not keywords: each value is a schema. */
  const walkMap = (map: unknown): unknown => {
    if (map === null || typeof map !== 'object' || Array.isArray(map)) return walk(map);
    // No prototype, so a property named "__proto__" stays a property.
    const out: Record<string, unknown> = Object.create(null);
    for (const [name, value] of Object.entries(map as Record<string, unknown>)) out[name] = walk(value);
    return out;
  };
  const walk = (node: unknown): unknown => {
    if (!ok) return null;
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== 'object') return node;
    const out: Record<string, unknown> = Object.create(null);
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'properties' || key === '$defs' || key === 'definitions') {
        out[key] = walkMap(value);
        continue;
      }
      if (DROPPED_KEYWORDS.has(key)) continue;
      if (key === '$ref' && value === '#') {
        ok = false;
        return null;
      }
      if (key === 'additionalProperties') {
        if (value === false) out[key] = false;
        else {
          ok = false;
          return null;
        }
        continue;
      }
      if (key === 'propertyNames' || key === 'patternProperties') {
        ok = false;
        return null;
      }
      out[key] = walk(value);
    }
    if (out.type === 'object' || (out.properties && typeof out.properties === 'object')) out.additionalProperties = false;
    return out;
  };
  const result = walk(schema) as Record<string, unknown>;
  return ok ? result : null;
}

/** Removes a reasoning model's `<think>…</think>` block from a reply. */
export function withoutThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim();
}

/**
 * The reply's JSON object, or the text itself when there is none. Handing back the text lets the
 * app's own check reject it, which keeps the call on the books and asks for a repair.
 */
export function readReplyJson(text: string): unknown {
  const clean = withoutThinking(text);
  try {
    const value: unknown = JSON.parse(clean);
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    /* not plain JSON; try the lenient reader */
  }
  try {
    return lenientJson(clean);
  } catch {
    return clean;
  }
}

export const emptyUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0 });

/** Epoch seconds from a `retry-after` header (seconds or an HTTP date), when one was sent. */
export function retryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(now / 1000 + seconds);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.ceil(at / 1000);
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Checks the address of an OpenAI-compatible service and returns it without a trailing slash.
 * The key travels with every request, so plain http is allowed only to this computer itself, and an
 * address may not carry a user name, password, query or fragment.
 */
export function checkServiceUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return { ok: false, error: 'That is not a web address. It should look like https://api.example.com/v1.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'The address must start with https:// (or http:// for a service on this computer).' };
  if (url.username || url.password) return { ok: false, error: 'The address may not hold a user name or password. Put the key in the key field.' };
  if (url.search || url.hash || /[?#]/.test(input)) return { ok: false, error: 'The address may not hold a query (?…) or a fragment (#…).' };
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname.toLowerCase())) {
    return { ok: false, error: 'Plain http:// is allowed only for a service on this computer (localhost). Anywhere else, use https:// so the key is not sent in the clear.' };
  }
  return { ok: true, url: url.toString().replace(/\/+$/, '') };
}

/** Reads a response body, refusing one larger than `limit` bytes. */
export async function readCapped(res: Response, limit = MAX_REPLY_BYTES): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > limit) throw new AdapterError('bad_output', 'The service sent a reply too large to read.');
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new AdapterError('bad_output', 'The service sent a reply too large to read.');
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * Holds back the end of a stream that could be the start of the key, so a service that echoes the key
 * back across two chunks never gets it to the screen in pieces. `push` returns what is safe to show.
 */
export class KeyEchoFilter {
  private held = '';
  constructor(private readonly key: string | null | undefined) {}
  push(chunk: string): string {
    if (!this.key || this.key.length < 8) return chunk;
    // Only the key itself is taken out here: a tutor may well write about other key-like text.
    const text = (this.held + chunk).split(this.key).join('[key]');
    let keep = 0;
    for (let n = Math.min(this.key.length - 1, text.length); n > 0; n--) {
      if (this.key.startsWith(text.slice(text.length - n))) {
        keep = n;
        break;
      }
    }
    this.held = text.slice(text.length - keep);
    return text.slice(0, text.length - keep);
  }
  flush(): string {
    const rest = this.held;
    this.held = '';
    return rest;
  }
}

/** True when a reply holds the key itself: a service that does that is not to be trusted with it. */
export function echoesKey(text: string, key: string | null | undefined): boolean {
  return Boolean(key && key.length >= 8 && text.includes(key));
}

/**
 * Refuses a structured reply that holds the key anywhere: in the raw body, in the text put together from its
 * parts, or in what that text decodes to (JSON escapes can spell a key the raw body does not show). Keys hold
 * only characters JSON writes as themselves, so the decoded output, written out again, shows any key in it.
 */
export function refuseEchoedKey(key: string | null | undefined, ...seen: unknown[]): void {
  if (!key || key.length < 8) return;
  for (const part of seen) {
    const text = typeof part === 'string' ? part : JSON.stringify(part) ?? '';
    if (text.includes(key)) throw new AdapterError('bad_output', 'The service sent the key back in its reply, so PACE did not use the reply.');
  }
}

/**
 * Hides from the text that goes into errors and logs anything that looks like a key: a long run of
 * key characters, or the key itself when it is known.
 */
export function redact(text: string, key?: string | null): string {
  let out = text;
  if (key && key.length >= 8) out = out.split(key).join('[key]');
  return out.replace(/\b(sk|pk|key|api|gsk|xai|or)[-_][A-Za-z0-9_-]{12,}\b/gi, '[key]').replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[key]');
}
