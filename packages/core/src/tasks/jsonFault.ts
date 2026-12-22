/**
 * Why a reply that came back as text could not be read as a JSON object, in words the model can act on in a
 * repair: what the parser said, and the few characters around the place it stopped. "Expected object, received
 * string" told the model nothing, and it made the same slip again (seen in the real-engine check of 19 Nov 2026).
 */
/** What most often causes what the parser said. A hint about backslashes helps nobody whose reply has a bracket too many. */
function adviceFor(said: string): string {
  if (/after JSON/i.test(said)) return 'The object ends before the reply does: there is a closing bracket too many, or text after the object. Reply with the one object alone.';
  if (/Expected ',' or|Expected property name|Expected double-quoted|Unexpected token|Unexpected end/i.test(said))
    return 'Most often a double quote inside a string was not escaped (write \\" for every quote inside a string, as in an SVG or HTML attribute), or a bracket was closed too early or not at all.';
  return 'Inside a JSON string every backslash must be written as two, and a line break as \\n.';
}

/**
 * Where the reader stood when it stopped: what was still open, and the last objects it had closed, with their keys.
 * A brace left out in the middle of a long reply is not seen where it is missing: the reader carries on and stops
 * later, somewhere that looks fine. What shows the slip is a key filed under the wrong object. A real lesson was
 * written three times with the same brace missing, on advice that could not say where (real-engine check, 20 Nov 2026).
 */
export function structureAt(text: string, pos: number): string {
  interface Frame { object: boolean; path: string; keys: string[]; index: number; key: string | null }
  const stack: Frame[] = [];
  const closed: { path: string; keys: string[] }[] = [];
  const childPath = (): string => {
    const top = stack.at(-1);
    if (!top) return '';
    return top.object ? (top.path ? `${top.path}.${top.key ?? '?'}` : (top.key ?? '?')) : `${top.path}[${top.index}]`;
  };
  for (let i = 0; i < pos && i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      const top = stack.at(-1);
      // A string followed by a colon, inside an object, is a key.
      if (top?.object && /^\s*:/.test(text.slice(end + 1, end + 12))) {
        top.key = text.slice(i + 1, end).slice(0, 40);
        top.keys.push(top.key);
      }
      i = end;
    } else if (ch === '{' || ch === '[') stack.push({ object: ch === '{', path: childPath(), keys: [], index: 0, key: null });
    else if (ch === '}' || ch === ']') {
      const done = stack.pop();
      if (done?.object) closed.push({ path: done.path, keys: done.keys });
    } else if (ch === ',') {
      const top = stack.at(-1);
      if (top && !top.object) top.index++;
    }
  }
  const name = (path: string): string => (path ? `\`${path.slice(0, 80)}\`` : 'the whole reply');
  const open = stack.at(-1);
  const last = closed.slice(-2).map((c) => `${name(c.path)} (keys: ${c.keys.slice(0, 8).join(', ') || 'none'}${c.keys.length > 8 ? ', …' : ''})`);
  if (!open && !last.length) return '';
  return `${open ? `There, ${name(open.path)} is still open${open.object ? '' : ' (a list)'}.` : ''}${last.length ? ` The last objects closed before that: ${last.join('; ')}. A key listed under the wrong object means a closing brace is missing just before it.` : ''}`.trim();
}

export function jsonFault(text: string): string {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return 'The reply holds no JSON object: reply with the JSON object alone, with nothing before or after it.';
  try {
    JSON.parse(text.slice(start, end + 1));
    return 'The reply holds text around its JSON object: reply with the JSON object alone.';
  } catch (e) {
    const said = e instanceof Error ? e.message : String(e);
    const at = /position (\d+)/.exec(said);
    const pos = at ? start + Number(at[1]) : -1;
    const near = pos >= 0 ? ` Near: ${JSON.stringify(text.slice(Math.max(0, pos - 60), pos + 20))}.` : '';
    // For a slip in the structure, say where the reader stood: that is what lets a repair find a missing brace.
    const where = pos >= 0 && !/after JSON/i.test(said) && /Expected|Unexpected/i.test(said) ? structureAt(text.slice(start), pos - start) : '';
    return `The reply is not valid JSON (${said.slice(0, 160)}).${near} ${adviceFor(said)}${where ? ` ${where}` : ''}`;
  }
}
