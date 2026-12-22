// The mock provider powers Demo mode and every automated test (spec/14 §14.1). No test needs Claude Code.
import {
  AdapterError,
  type ChatEvent,
  type ChatSession,
  type ProviderAdapter,
  type ProviderStatus,
  type StructuredRequest,
  type StructuredResult,
} from '@pace/core';
import { demoImageGrade } from './demoMedia';
import { demoCourseMap, demoExam, demoGrade, demoLesson, demoPlacementItems, demoPlacementSummary, demoExplain, demoProfile, demoReplan, demoTeachability, demoTutorReply, demoVerify } from './demoContent';
import { demoProbe } from './demoProbe';

export type MockMode = 'valid' | 'invalid_once' | 'invalid_always' | 'adapter_error' | 'rate_limited' | 'not_json';

/** A fixture gets the task's input and, for a task that sends pictures, the request itself. */
export type MockFixture = (input: any, req: StructuredRequest) => unknown;

export interface MockOptions {
  mode?: MockMode;
  /** How long each call takes. A cancelled call rejects as soon as its signal fires. */
  delayMs?: number;
  /** Replaces the demo tutor's reply, given the message it was sent. */
  chat?: (message: string) => string;
  /** Per-task outputs. Defaults cover every task the app ships a fixture for. */
  fixtures?: Record<string, MockFixture>;
}

const DEFAULT_FIXTURES: Record<string, MockFixture> = {
  'skill.teachability': demoTeachability,
  'course.map': demoCourseMap,
  'lesson.build': demoLesson,
  'exam.build': demoExam,
  'content.verify': demoVerify,
  'answer.grade': demoGrade,
  'answer.grade_image': demoImageGrade,
  'placement.items': demoPlacementItems,
  'placement.summary': demoPlacementSummary,
  'course.replan': demoReplan,
  'profile.analyze': demoProfile,
  'profile.explain': demoExplain,
  'profile.probe': demoProbe,
  'engine.selftest': (input) => ({
    echo: String(input?.nonce ?? ''),
    ready: true,
    note: 'Demo mode is working. No AI was called.',
  }),
};

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AdapterError('cancelled', 'Cancelled.'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AdapterError('cancelled', 'Cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class MockAdapter implements ProviderAdapter {
  readonly id = 'mock' as const;
  /** The sample grader takes a picture and never looks at it. Tests set this to false to stand in for an engine that cannot be sent one. */
  supportsImages = true;
  /** Every request received, for assertions. */
  readonly requests: StructuredRequest[] = [];
  mode: MockMode;
  delayMs: number;
  private readonly chat?: (message: string) => string;
  private readonly fixtures: Record<string, MockFixture>;

  constructor(options: MockOptions = {}) {
    this.mode = options.mode ?? 'valid';
    this.delayMs = options.delayMs ?? 0;
    this.chat = options.chat;
    this.fixtures = { ...DEFAULT_FIXTURES, ...options.fixtures };
  }

  async status(): Promise<ProviderStatus> {
    return { ready: true, state: 'ready', detail: 'Demo mode: sample content, no AI calls.', version: 'mock' };
  }

  async runStructured(req: StructuredRequest): Promise<StructuredResult> {
    this.requests.push(req);
    await sleep(this.delayMs, req.signal);
    if (this.mode === 'adapter_error') throw new AdapterError('process', 'The mock engine was told to fail.');
    if (this.mode === 'rate_limited') {
      throw new AdapterError('rate_limited', 'Claude usage limit reached (mock).', Math.floor(Date.now() / 1000) + 3600);
    }
    const input = JSON.parse(req.inputJson);
    const fixture = this.fixtures[req.taskId];
    if (!fixture) throw new AdapterError('process', `The mock engine has no fixture for task "${req.taskId}".`);
    const isRepair = input?.repair !== undefined;
    let output: unknown;
    if (this.mode === 'not_json') output = 'this is not json';
    else if (this.mode === 'invalid_always' || (this.mode === 'invalid_once' && !isRepair)) output = { wrong_field: 1 };
    else output = fixture(input, req);
    return {
      output,
      usage: { inputTokens: Math.ceil(req.inputJson.length / 4), outputTokens: Math.ceil(JSON.stringify(output).length / 4) },
      model: 'mock',
      durationMs: this.delayMs,
    };
  }

  /** Every message sent to a chat, newest last. Tests read these to see what the tutor was told. */
  readonly chatMessages: string[] = [];

  openChat(): ChatSession {
    const delay = () => this.delayMs;
    const record = (text: string) => this.chatMessages.push(text);
    const custom = this.chat;
    return {
      async *send(text: string, signal?: AbortSignal): AsyncIterable<ChatEvent> {
        record(text);
        const reply = custom ? custom(text) : demoTutorReply(text);
        try {
          for (const piece of reply.match(/.{1,7}/gs) ?? []) {
            await sleep(delay() ? Math.min(delay(), 20) : 0, signal);
            yield { type: 'text', text: piece };
          }
          yield { type: 'turn_end', usage: { inputTokens: 1, outputTokens: 1 }, model: 'mock' };
        } catch (e) {
          yield { type: 'error', error: e instanceof AdapterError ? e : new AdapterError('process', String(e)) };
        }
      },
      close() {},
    };
  }
}
