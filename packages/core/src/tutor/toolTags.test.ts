import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { formatToolResult, ToolTagParser, type TagEvent } from './toolTags';

const feed = (chunks: string[]): TagEvent[] => {
  const p = new ToolTagParser();
  const out: TagEvent[] = [];
  for (const c of chunks) out.push(...p.push(c));
  out.push(...p.flush());
  return out;
};
const visible = (events: TagEvent[]) => events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('');

describe('ToolTagParser', () => {
  const reply = 'Let me check.\n<tool name="run_check">{"kind":"math","expression":"17*23"}</tool>\nThen we continue.';

  it('separates visible text from a tool call', () => {
    const events = feed([reply]);
    expect(visible(events)).toBe('Let me check.\nThen we continue.');
    expect(events.find((e) => e.type === 'tool')).toEqual({ type: 'tool', name: 'run_check', args: { kind: 'math', expression: '17*23' } });
  });

  it('gives the same result however the stream is chunked', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 9 }), { minLength: 1, maxLength: 40 }), (sizes) => {
        const chunks: string[] = [];
        let i = 0;
        for (const s of sizes) {
          if (i >= reply.length) break;
          chunks.push(reply.slice(i, i + s));
          i += s;
        }
        chunks.push(reply.slice(i));
        const events = feed(chunks);
        const tools = events.filter((e) => e.type === 'tool');
        return visible(events) === 'Let me check.\nThen we continue.' && tools.length === 1;
      }),
    );
  });

  it('never shows part of a tag while it is still arriving', () => {
    const p = new ToolTagParser();
    const first = p.push('Thinking <to');
    expect(visible(first)).toBe('Thinking ');
    const second = p.push('ol name="suggest_break">{"minutes":5,"reason":"tired"}</tool>');
    expect(second).toEqual([{ type: 'tool', name: 'suggest_break', args: { minutes: 5, reason: 'tired' } }]);
  });

  it('releases an ordinary "<" as text', () => {
    expect(visible(feed(['3 < 5 and x <y> z']))).toBe('3 < 5 and x <y> z');
  });

  it('reports invalid JSON instead of running it', () => {
    const events = feed(['<tool name="run_check">{not json}</tool>']);
    expect(events[0]).toMatchObject({ type: 'invalid_tool', name: 'run_check' });
  });

  it('reports a tool call that never closes', () => {
    const events = feed(['ok <tool name="speak">{"text":"hola"']);
    expect(visible(events)).toBe('ok ');
    expect(events.at(-1)).toMatchObject({ type: 'invalid_tool', name: 'speak' });
  });

  it('handles several tool calls in one reply', () => {
    const events = feed(['a<tool name="mark_told">{"node_id":"n1","item_id":"e1"}</tool>b<tool name="suggest_break">{"minutes":3,"reason":"x"}</tool>c']);
    expect(events.filter((e) => e.type === 'tool')).toHaveLength(2);
    expect(visible(events)).toBe('abc');
  });

  it('formats a tool result message', () => {
    expect(formatToolResult('run_check', { value: 391 })).toBe('<tool_result name="run_check">{"value":391}</tool_result>');
  });
});
