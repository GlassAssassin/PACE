// Phase 0 check (spec/00-overview §15, DECISIONS §2.17): proves the tutor's text tool protocol end to end
// through the real Claude Code adapter: a streamed reply, one run_check round trip with a result
// continuation, and cancellation mid-reply. It makes three small calls on the lightest model.
//   pnpm prove:tutor            (add --mock to run the same script against the mock engine)
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ClaudeCodeAdapter, MockAdapter } from '../packages/ai/src/index';
import { formatToolResult, ToolTagParser, type ChatSession, type TagEvent } from '../packages/core/src/index';

const SYSTEM = `You are a brief test tutor inside a learning app.

To call a tool, write the call on its own line as one tag holding a JSON object, like this:
<tool name="run_check">{"kind":"math","expression":"17*23"}</tool>

Rules:
- Never do arithmetic in your head. When asked for a calculation, say one short sentence, then call run_check, then stop and wait.
- The app replies with <tool_result name="run_check">{...}</tool_result>. Then state the result in one short sentence.
- Never put a tool tag inside a code block.`;

interface TurnReport {
  textChunks: number;
  visibleText: string;
  tools: Array<{ name: string; args: unknown }>;
  invalidTools: number;
  ended: 'turn_end' | 'error';
  error?: string;
  ms: number;
}

async function turn(session: ChatSession, text: string, signal?: AbortSignal, onFirstText?: () => void): Promise<TurnReport> {
  const parser = new ToolTagParser();
  const report: TurnReport = { textChunks: 0, visibleText: '', tools: [], invalidTools: 0, ended: 'error', ms: 0 };
  const started = Date.now();
  const take = (events: TagEvent[]) => {
    for (const e of events) {
      if (e.type === 'text') report.visibleText += e.text;
      else if (e.type === 'tool') report.tools.push({ name: e.name, args: e.args });
      else report.invalidTools++;
    }
  };
  for await (const event of session.send(text, signal)) {
    if (event.type === 'text') {
      if (report.textChunks === 0) onFirstText?.();
      report.textChunks++;
      take(parser.push(event.text));
    } else if (event.type === 'turn_end') {
      report.ended = 'turn_end';
    } else if (event.type === 'error') {
      report.ended = 'error';
      report.error = `${event.error.kind}: ${event.error.message}`;
    }
  }
  take(parser.flush());
  report.ms = Date.now() - started;
  return report;
}

function multiply(expression: unknown): number | null {
  const m = /^\s*(\d{1,6})\s*[*x×]\s*(\d{1,6})\s*$/.exec(String(expression));
  return m ? Number(m[1]) * Number(m[2]) : null;
}

const useMock = process.argv.includes('--mock');
const adapter = useMock ? new MockAdapter({ delayMs: 20 }) : new ClaudeCodeAdapter({ tierMap: () => ({ deep: 'haiku', standard: 'haiku', fast: 'haiku' }) });
const checks: Record<string, boolean> = {};
const session = adapter.openChat({ tier: 'fast', systemPrompt: SYSTEM });

// 1. A streamed reply that ends in a tool call.
const first = await turn(session, 'What is 17 × 23?');
const call = first.tools.find((t) => t.name === 'run_check');
const value = call ? multiply((call.args as { expression?: unknown }).expression) : null;
checks.streamed_in_several_chunks = first.textChunks >= 2;
checks.tool_call_parsed = !!call && value === 391;
checks.tag_hidden_from_visible_text = !/<tool|<\/tool>/.test(first.visibleText);

// 2. The result goes back as the next message, and the reply continues from it.
const second = value === null ? null : await turn(session, formatToolResult('run_check', { value }));
checks.continued_with_result = !!second && second.ended === 'turn_end' && second.visibleText.includes('391');

// 3. Cancellation mid-reply stops the stream promptly.
const controller = new AbortController();
const cancelStarted = Date.now();
const third = await turn(session, 'Write the numbers from 1 to 300, one per line, with a short remark after each.', controller.signal, () =>
  setTimeout(() => controller.abort(), 150),
);
checks.cancelled_mid_reply = third.ended === 'error' && /cancelled/.test(third.error ?? '') && Date.now() - cancelStarted < 30_000 && third.textChunks < 400;
session.close();

const report = { adapter: adapter.id, when: new Date().toISOString(), checks, turns: { first, second, third: { ...third, visibleText: `${third.visibleText.slice(0, 80)}…` } } };
const out = fileURLToPath(new URL('../docs/evidence/', import.meta.url));
mkdirSync(out, { recursive: true });
if (!useMock) writeFileSync(`${out}phase0-tutor-protocol.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
// Give the cancelled process a moment to exit, so its temp folder can be removed.
await new Promise((r) => setTimeout(r, 1500));
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
