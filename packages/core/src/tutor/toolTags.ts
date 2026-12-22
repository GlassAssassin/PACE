// The tutor's tool calls with the Claude Code adapter are a text protocol (DECISIONS §2.17):
// the model writes <tool name="…">{json}</tool> on its own line, and the app strips the tag
// from the visible stream, validates it and runs it. This parser handles the streaming part.

export type TagEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; args: unknown }
  | { type: 'invalid_tool'; name: string; raw: string; error: string };

const OPEN = /<tool\s+name="([a-z_][a-z0-9_]*)"\s*>/i;
const CLOSE = '</tool>';
const OPEN_PREFIX = '<tool';
/** A tool call longer than this is treated as broken rather than buffered forever. */
const MAX_TOOL_CHARS = 20_000;

export function formatToolResult(name: string, result: unknown): string {
  return `<tool_result name="${name}">${JSON.stringify(result)}</tool_result>`;
}

/**
 * Splits streamed tutor text into visible text and tool calls. Text is released as soon as it
 * can't be the start of a tool tag, so the learner never sees a half-written tag.
 */
export class ToolTagParser {
  private buffer = '';
  /** True when a tag has just closed at the very end of what has arrived: the line break after it may come in the next piece. */
  private afterTool = false;

  push(chunk: string): TagEvent[] {
    this.buffer += chunk;
    if (this.afterTool && this.buffer) {
      this.buffer = this.buffer.replace(/^\r?\n/, '');
      this.afterTool = false;
    }
    return this.drain(false);
  }

  /** Call when the turn ends. Anything left over is released as text. */
  flush(): TagEvent[] {
    return this.drain(true);
  }

  private drain(final: boolean): TagEvent[] {
    const events: TagEvent[] = [];
    const text = (t: string) => {
      if (!t) return;
      const last = events[events.length - 1];
      if (last?.type === 'text') last.text += t;
      else events.push({ type: 'text', text: t });
    };

    for (;;) {
      const open = OPEN.exec(this.buffer);
      if (!open) {
        if (final) {
          text(this.buffer);
          this.buffer = '';
        } else {
          const keep = this.partialOpenLength();
          text(this.buffer.slice(0, this.buffer.length - keep));
          this.buffer = this.buffer.slice(this.buffer.length - keep);
        }
        return events;
      }

      text(this.buffer.slice(0, open.index));
      const bodyStart = open.index + open[0].length;
      const closeAt = this.buffer.indexOf(CLOSE, bodyStart);
      const name = open[1]!.toLowerCase();

      if (closeAt === -1) {
        const pending = this.buffer.slice(open.index);
        if (final || pending.length > MAX_TOOL_CHARS) {
          events.push({ type: 'invalid_tool', name, raw: pending.slice(0, 500), error: 'The tool call was never closed.' });
          this.buffer = '';
          if (!final) continue;
        } else {
          this.buffer = pending;
        }
        return events;
      }

      const raw = this.buffer.slice(bodyStart, closeAt).trim();
      const rest = this.buffer.slice(closeAt + CLOSE.length);
      this.afterTool = rest === '';
      this.buffer = rest.replace(/^\r?\n/, '');
      try {
        events.push({ type: 'tool', name, args: JSON.parse(raw) });
      } catch (e) {
        events.push({ type: 'invalid_tool', name, raw: raw.slice(0, 500), error: e instanceof Error ? e.message : 'Invalid JSON' });
      }
    }
  }

  /** How many trailing characters could still be the beginning of an opening tag. */
  private partialOpenLength(): number {
    const lt = this.buffer.lastIndexOf('<');
    if (lt === -1) return 0;
    const tail = this.buffer.slice(lt);
    if (tail.length > 200) return 0;
    const lower = tail.toLowerCase();
    const couldBeOpen = lower.length <= OPEN_PREFIX.length ? OPEN_PREFIX.startsWith(lower) : lower.startsWith(OPEN_PREFIX) && !lower.includes('>');
    return couldBeOpen ? tail.length : 0;
  }
}
