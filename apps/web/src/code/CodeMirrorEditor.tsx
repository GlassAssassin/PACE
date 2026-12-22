// The code editor: CodeMirror 6 (spec/10 §10.5; it works on a phone, which Monaco does not).
// Loaded only when a code exercise is on screen. Code is shown and edited here as text; it is
// never run on this page (spec/12 §12.4).
import { indentWithTab } from '@codemirror/commands';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { sql, SQLite } from '@codemirror/lang-sql';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import CodeMirror, { EditorView, keymap, type Extension } from '@uiw/react-codemirror';
import type { RunLanguage } from '@pace/core/code';

/** What the editor can color: every language the sandbox runs, and a style sheet of its own (a file of a project that is a page with style sheets). */
export type EditorLanguage = RunLanguage | 'css';

/**
 * Colors for a style sheet, read a line at a time: comments, text in quotes, at-rules, selectors,
 * property names, numbers and colors, and the words of a value. It is the app's own and simple on
 * purpose (it adds no package): it colors, and checks nothing. Inside an at-rule's block a
 * selector is colored as a property name.
 */
const styleSheet = StreamLanguage.define<{ depth: number; value: boolean; comment: boolean }>({
  name: 'css',
  startState: () => ({ depth: 0, value: false, comment: false }),
  token(stream, state) {
    if (state.comment) {
      if (stream.skipTo('*/')) {
        stream.match('*/');
        state.comment = false;
      } else stream.skipToEnd();
      return 'comment';
    }
    if (stream.eatSpace()) return null;
    if (stream.match('/*')) {
      if (stream.skipTo('*/')) stream.match('*/');
      else {
        stream.skipToEnd();
        state.comment = true;
      }
      return 'comment';
    }
    const ch = stream.peek();
    if (ch === '"' || ch === "'") {
      stream.next();
      while (!stream.eol()) {
        const c = stream.next();
        if (c === '\\') stream.next();
        else if (c === ch) break;
      }
      return 'string';
    }
    if (stream.match(/^@[\w-]+/)) return 'keyword';
    if (ch === '{' || ch === '}') {
      stream.next();
      state.depth = Math.max(0, state.depth + (ch === '{' ? 1 : -1));
      state.value = false;
      return null;
    }
    if (state.depth > 0) {
      if (ch === ':' || ch === ';') {
        stream.next();
        state.value = ch === ':';
        return null;
      }
      if (!state.value && stream.match(/^-{0,2}[A-Za-z][\w-]*/)) return 'property';
      if (stream.match(/^#[0-9a-fA-F]{3,8}\b/) || stream.match(/^-?(?:\d+\.?\d*|\.\d+)(?:%|[A-Za-z]+)?/)) return 'number';
      if (stream.match(/^!important\b/)) return 'keyword';
      if (stream.match(/^[A-Za-z-][\w-]*/)) return 'atom';
    } else {
      if (stream.match(/^[.#]?-?[A-Za-z_][\w-]*/)) return 'tag';
      if (stream.match(/^::?[\w-]+/)) return 'keyword';
    }
    stream.next();
    return null;
  },
});

const LANGUAGE: Record<EditorLanguage, () => Extension> = {
  css: () => styleSheet,
  python: () => python(),
  javascript: () => javascript(),
  typescript: () => javascript({ typescript: true }),
  html: () => html(),
  sql: () => sql({ dialect: SQLite }),
};

// Colors come from the app's own variables, so the editor follows light and dark with everything else.
const look = EditorView.theme({
  '&': { color: 'var(--fg)', backgroundColor: 'var(--panel)', fontSize: '15px', borderRadius: '1rem' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace', padding: '12px 0', caretColor: 'var(--fg)' },
  '.cm-scroller': { lineHeight: '1.55', borderRadius: '1rem' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--muted)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--accent-soft) 55%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--accent-soft)', color: 'var(--fg)' },
  '.cm-cursor': { borderLeftColor: 'var(--fg)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'color-mix(in srgb, var(--accent) 28%, transparent)' },
  '.cm-matchingBracket': { backgroundColor: 'var(--accent-soft)', outline: '1px solid var(--accent)' },
  '.cm-tooltip': { backgroundColor: 'var(--panel)', color: 'var(--fg)', border: '1px solid var(--line)' },
});

const colours = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: 'var(--code-keyword)', fontWeight: '600' },
    { tag: [t.string, t.special(t.string), t.regexp, t.attributeValue], color: 'var(--code-string)' },
    { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--code-number)' },
    { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--muted)', fontStyle: 'italic' },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.variableName), t.className, t.typeName, t.tagName], color: 'var(--code-name)' },
    { tag: [t.attributeName, t.propertyName], color: 'var(--code-property)' },
    { tag: t.invalid, color: 'var(--danger)' },
  ]),
);

export interface CodeEditorProps {
  language: EditorLanguage;
  value: string;
  onChange: (value: string) => void;
  label: string;
  /** The id of the text that says how to leave the editor with the keyboard. */
  describedBy?: string;
  disabled?: boolean;
}

export default function CodeMirrorEditor({ language, value, onChange, label, describedBy, disabled }: CodeEditorProps) {
  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      editable={!disabled}
      readOnly={disabled}
      theme="none"
      minHeight="9rem"
      maxHeight="28rem"
      basicSetup={{ foldGutter: false, highlightSelectionMatches: false, autocompletion: false, searchKeymap: false }}
      extensions={[
        LANGUAGE[language](),
        look,
        colours,
        // Tab indents. CodeMirror lets go of the key after Escape, so the keyboard can always leave the editor.
        keymap.of([indentWithTab]),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': label, ...(describedBy ? { 'aria-describedby': describedBy } : {}), 'data-testid': 'code-editor', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
      ]}
    />
  );
}
