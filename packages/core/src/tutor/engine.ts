// One turn of the tutor (spec/09 §9.10): the learner's message goes out, the reply streams back,
// tool tags are taken out of it and checked, and a reply that would give a protected answer away
// is held back. A tool that returns a result ends the model's turn and gets its answer sent back.
import type { TutorAskDto, TutorCardDto } from '../api';
import type { ChatSession, Usage } from '../provider';
import { LeakFilter, textLeaks, type LeakRules } from './leakFilter';
import { formatToolResult, ToolTagParser } from './toolTags';
import { checkToolCall, RESULT_TOOLS, type Assistance, type TutorToolCall } from './tools';

/** Shown once in place of whatever was held back. */
export const BLOCKED_REPLY = 'I can’t give that away before you’ve had a go. Try it first; “I don’t know” is a fine answer, and help comes right after.';
/** A model may ask for a checked result a few times in one reply; then it has to finish. */
const MAX_ROUNDS = 4;
/** Stored in place of tool arguments that stated something protected. */
export const WITHHELD_ARGS = '[withheld: this stated something the learner has not reached yet]';

export type TutorEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; note: string }
  /** Something the app drew in the conversation: a widget, a piece of notation, an added review question. */
  | { type: 'show'; card: TutorCardDto }
  /** The model's turn has ended on a question only the learner's window can answer: how sure they are, or what a snippet prints. */
  | { type: 'ask'; ask: TutorAskDto }
  | { type: 'done' }
  | { type: 'error'; kind: string; message: string; resetsAt?: number };

/** What carrying out a tool gave: a note for the learner, and for result tools the answer for the model. */
export interface ToolOutcome {
  note: string;
  result?: unknown;
  /** Set when the app would not carry the tool out after all; the model is told why. */
  refused?: string;
  /** Something to draw in the conversation. */
  show?: TutorCardDto;
  /** For a result tool whose answer has to come from the learner's window: the turn ends here, and the result is sent later. */
  wait?: TutorAskDto;
}

export interface TurnRecord {
  /** What the learner was shown. */
  text: string;
  tools: { name: string; args: unknown; ok: boolean; error?: string; result?: unknown }[];
  /** How many chunks were held back. */
  blocked: number;
  usage: Usage;
  model: string | null;
  /** Tool calls that were refused, to tell the model about on its next turn. */
  toolErrors: string[];
  ended: 'done' | 'error' | 'cancelled';
  /** Set when the turn ended on a question for the learner's window. Its answer starts the next turn. */
  awaiting: TutorAskDto | null;
}

export interface TurnDeps {
  chat: ChatSession;
  message: string;
  assistance: Assistance;
  rules: LeakRules | null;
  /**
   * Asked before each piece of the reply is shown: is the learner still on the step this turn is about,
   * with the help it was allowed? Once it says no, nothing more of the reply is shown or recorded.
   */
  stillThere?(): boolean;
  /** Carries out a tool that has passed its checks. `shown` is what the learner has been shown of this reply so far, the app's own notes included. */
  execute(call: TutorToolCall, so: { shown: string }): ToolOutcome | Promise<ToolOutcome>;
  signal?: AbortSignal;
}

const addUsage = (a: Usage, b: Usage): Usage => ({ inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens });

/** Every piece of free text inside a tool's arguments: the values, and the names they are filed under. */
function strings(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') found.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, found);
  else if (value && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      found.push(name);
      strings(item, found);
    }
  }
  return found;
}

/** Runs one turn, yielding what the learner may see as it arrives. Returns the record to store. */
export async function* runTutorTurn(deps: TurnDeps): AsyncGenerator<TutorEvent, TurnRecord> {
  const record: TurnRecord = { text: '', tools: [], blocked: 0, usage: { inputTokens: 0, outputTokens: 0 }, model: null, toolErrors: [], ended: 'done', awaiting: null };
  const filter = new LeakFilter(deps.rules);
  const out: TutorEvent[] = [];
  let message = deps.message;
  // A note or an argument is checked like the reply itself: it is stored, and the learner can read the call log.
  const leaks = (args: unknown): boolean => deps.rules !== null && strings(args).some((text) => textLeaks(text, deps.rules!));
  const refuse = (name: string, args: unknown, error: string): void => {
    record.tools.push({ name, args, ok: false, error });
    record.toolErrors.push(`${name}: ${error}`);
  };
  let ignored = false;
  /** True once the learner has left the step: the rest of the reply is read to its end and dropped. */
  let left = false;
  /** The notes the app has put under this reply ("Noted for next time: …"). The learner reads them like the reply. */
  const said: string[] = [];

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const parser = new ToolTagParser();
    const results: string[] = [];
    let failed: TutorEvent | null = null;
    // Set once a tool that returns a result has run: the model's turn is over until it has the result.
    let waiting = false;

    const release = (events: ReturnType<LeakFilter['push']>): void => {
      for (const e of events) {
        if (left || (deps.stillThere && !deps.stillThere())) {
          left = true;
          continue;
        }
        if (e.type === 'text') {
          record.text += e.text;
          out.push({ type: 'text', text: e.text });
        } else {
          // Said once, however many chunks are held back.
          if (record.blocked === 0) {
            const line = `${record.text && !record.text.endsWith('\n') ? '\n\n' : ''}${BLOCKED_REPLY}\n\n`;
            record.text += line;
            out.push({ type: 'text', text: line });
          }
          record.blocked++;
        }
      }
    };
    const handle = async (events: ReturnType<ToolTagParser['push']>): Promise<void> => {
      for (const e of events) {
        if (waiting) {
          // Whatever follows was written without the result (a sum done in the model's head, say): it is dropped.
          if (e.type !== 'text' || e.text.trim()) ignored = true;
        } else if (e.type === 'text') {
          release(filter.push(e.text));
        } else if (e.type === 'invalid_tool') {
          refuse(e.name, leaks(e.raw) ? WITHHELD_ARGS : e.raw, e.error);
        } else {
          if (leaks(e.args)) {
            refuse(e.name, WITHHELD_ARGS, 'its arguments stated something the learner has not reached yet, so it was not carried out.');
            continue;
          }
          const checked = checkToolCall(e.name, e.args, deps.assistance);
          if (!checked.ok) {
            refuse(e.name, e.args, checked.error);
            continue;
          }
          let outcome: ToolOutcome;
          try {
            outcome = await deps.execute(checked.call, { shown: [record.text, ...said].join('\n') });
          } catch {
            // A tool that breaks must not take the reply, or its record, down with it.
            outcome = { note: '', refused: 'the app could not carry that out.' };
          }
          if (outcome.refused) {
            refuse(e.name, checked.call.args, outcome.refused);
            continue;
          }
          record.tools.push({ name: e.name, args: checked.call.args, ok: true, result: outcome.result });
          if (outcome.note) {
            said.push(outcome.note);
            out.push({ type: 'tool', name: e.name, note: outcome.note });
          }
          if (outcome.show) out.push({ type: 'show', card: outcome.show });
          if (outcome.wait) {
            // Only the learner's window has the answer. The turn ends here; nothing written after the tag is shown.
            record.awaiting = outcome.wait;
            out.push({ type: 'ask', ask: outcome.wait });
            waiting = true;
          } else if (RESULT_TOOLS.has(e.name)) {
            results.push(formatToolResult(e.name, outcome.result ?? null));
            waiting = true;
          }
        }
      }
    };

    for await (const event of deps.chat.send(message, deps.signal)) {
      if (event.type === 'text') await handle(parser.push(event.text));
      else if (event.type === 'turn_end') {
        record.usage = addUsage(record.usage, event.usage);
        record.model = event.model ?? record.model;
      } else if (event.type === 'error') {
        failed = { type: 'error', kind: event.error.kind, message: event.error.message, resetsAt: event.error.resetsAt };
        if (event.error.usage) record.usage = addUsage(record.usage, event.error.usage);
      }
      // What has passed its checks is shown as it arrives.
      while (out.length) yield out.shift()!;
      if (failed) break;
    }
    await handle(parser.flush());
    // The last sentence of a round is checked before the round is over.
    if (results.length === 0 || failed) release(filter.flush());
    while (out.length) yield out.shift()!;

    if (failed) {
      record.ended = failed.type === 'error' && failed.kind === 'cancelled' ? 'cancelled' : 'error';
      yield failed;
      return record;
    }
    if (results.length === 0) break;
    // The model stopped to wait for a result: send it, and let it carry on.
    message = results.join('\n');
    if (round === MAX_ROUNDS - 1) release(filter.flush());
  }
  if (left) record.toolErrors.push('The learner moved to another step while you were replying, so the rest of that reply was not shown.');
  if (ignored) record.toolErrors.push('What you wrote after a tool that returns a result was not shown. End your turn at the tag and wait for the result.');
  while (out.length) yield out.shift()!;
  yield { type: 'done' };
  return record;
}
