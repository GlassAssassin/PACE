// The AI engine interface (spec/04 §4.1). packages/ai implements it; core only knows the types,
// so core stays free of network and process code.

export type Tier = 'deep' | 'standard' | 'fast';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

/** What the provider says about the owner's plan limits, when it says anything. */
export interface RateLimitInfo {
  status: string;
  type?: string;
  utilization?: number;
  /** Epoch seconds. */
  resetsAt?: number;
  windows?: Record<string, { utilization: number; resetsAt: number }>;
}

export type AdapterErrorKind =
  | 'not_installed'
  | 'not_signed_in'
  | 'rate_limited'
  | 'timeout'
  | 'cancelled'
  | 'process'
  | 'bad_output';

export class AdapterError extends Error {
  /** Tokens the call used before it failed or was cancelled, when the provider reported them. */
  usage?: Usage;

  constructor(
    readonly kind: AdapterErrorKind,
    message: string,
    /** Epoch seconds at which a rate limit resets, when known. */
    readonly resetsAt?: number,
  ) {
    super(message);
    this.name = 'AdapterError';
  }
}

/** A picture that goes with a request, for a task that judges one (spec/10 §10.8). */
export interface RequestImage {
  /** The `media_assets` row it came from. The input JSON refers to the picture by this id. */
  mediaId: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  /** The stored file's bytes: already re-encoded by the app, never a learner's original file. */
  data: Uint8Array;
}

export interface StructuredRequest {
  taskId: string;
  tier: Tier;
  systemPrompt: string;
  /** Sent on stdin (or inline for the mock). Never placed on a command line. */
  inputJson: string;
  jsonSchema: object;
  timeoutMs: number;
  signal?: AbortSignal;
  /**
   * Pictures the model is to look at. Like the input, they travel on stdin and never on a command
   * line, and no path a learner chose is ever used. Only sent to an adapter with `supportsImages`.
   */
  images?: RequestImage[];
}

export interface StructuredResult {
  output: unknown;
  usage: Usage;
  model: string | null;
  durationMs: number;
  rateLimit?: RateLimitInfo;
}

export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'turn_end'; usage: Usage; model: string | null }
  | { type: 'rate_limit'; info: RateLimitInfo }
  | { type: 'error'; error: AdapterError };

/** One open tutor conversation. The provider keeps the history; the app sends one turn at a time. */
export interface ChatSession {
  send(text: string, signal?: AbortSignal): AsyncIterable<ChatEvent>;
  close(): void;
}

export interface ProviderStatus {
  ready: boolean;
  state: 'ready' | 'not_chosen' | 'not_installed' | 'not_signed_in' | 'error';
  detail: string;
  version?: string;
  plan?: string;
}

export interface ProviderAdapter {
  /** 'none' stands in until the owner chooses an engine: it runs nothing. */
  id: 'none' | 'claude_code' | 'anthropic_api' | 'openai_compatible' | 'mock';
  /** True when `runStructured` can pass pictures to the model. Without it, a picture answer is `ungradable`, never a miss. */
  readonly supportsImages?: boolean;
  status(): Promise<ProviderStatus>;
  runStructured(req: StructuredRequest): Promise<StructuredResult>;
  openChat(req: { tier: Tier; systemPrompt: string }): ChatSession;
}
