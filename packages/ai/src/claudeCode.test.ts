import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AdapterError } from '@pace/core';
import { chatArgs, ClaudeCodeAdapter, findClaude, isNetworkPath, lenientJson, mendJsonText, structuredArgs, sweepStaleTempDirs } from './claudeCode';

describe('Claude Code command lines', () => {
  const schema = JSON.stringify({ type: 'object', properties: { echo: { type: 'string' } } });
  const callFile = String.raw`C:\tmp\pace-call-x\system.md`;
  const chatFile = String.raw`C:\tmp\pace-chat-x\system.md`;
  const structured = structuredArgs(callFile, schema, ['--model', 'haiku']);
  const chat = chatArgs(chatFile, []);

  it('isolates every call from the owner’s tools, skills, hooks and settings', () => {
    for (const args of [structured, chat]) {
      expect(args).toContain('--safe-mode');
      expect(args).toContain('--disable-slash-commands');
      expect(args).toContain('--no-session-persistence');
      expect(args[args.indexOf('--tools') + 1]).toBe('');
    }
  });

  it('never uses --bare, which would disable subscription sign-in', () => {
    expect(structured).not.toContain('--bare');
    expect(chat).not.toContain('--bare');
  });

  it('carries no prompt or learner text: only flags, a file path, the schema and a model alias', () => {
    const known = new Set(['-p', '--safe-mode', '--tools', '', '--disable-slash-commands', '--no-session-persistence', '--output-format', '--input-format', 'stream-json', '--verbose', '--include-partial-messages', '--system-prompt-file', '--json-schema', '--model', 'haiku']);
    const extras = [...structured, ...chat].filter((a) => !known.has(a));
    expect(extras.sort()).toEqual([callFile, chatFile, schema].sort());
  });

  it('leaves the schema flag out when the schema is too large for a command line', () => {
    expect(structuredArgs('p.md', null, [])).not.toContain('--json-schema');
  });
});

describe('lenientJson', () => {
  it('reads an object that has a closing bracket too many at its end, and nothing else that is broken', () => {
    expect(lenientJson('{"a": {"b": [1, 2]}, "c": "x"}}')).toEqual({ a: { b: [1, 2] }, c: 'x' });
    expect(lenientJson('{"warnings": ["one", "two"]}}\n')).toEqual({ warnings: ['one', 'two'] });
    // A reply cut short, or broken in the middle, is still refused.
    expect(() => lenientJson('{"a": {"b": [1, 2}, "c": 3}}')).toThrow();
    expect(() => lenientJson('{"a": [1, 2}')).toThrow();
  });

  it('reads JSON wrapped in a code fence or surrounded by text', () => {
    expect(lenientJson('Here you go:\n```json\n{"a": 1}\n```\nDone.')).toEqual({ a: 1 });
  });
  it('keeps the code fences inside the reply\'s own strings', () => {
    const lesson = { content_md: 'Run this:\n\n```python\nprint(3 + 4)\n```\n\nIt shows:\n\n```\n7\n```' };
    expect(lenientJson(JSON.stringify(lesson))).toEqual(lesson);
    expect(lenientJson(`Here is the lesson.\n\`\`\`json\n${JSON.stringify(lesson, null, 2)}\n\`\`\`\nDone.`)).toEqual(lesson);
  });
  it('skips a brace in the sentence before the object', () => {
    expect(lenientJson('I used the {b1} blank style.\n{"a": {"b": 2}}')).toEqual({ a: { b: 2 } });
  });
  it('rejects a reply with no JSON object', () => {
    expect(() => lenientJson('no json here')).toThrow(AdapterError);
    expect(() => lenientJson('{"a": ')).toThrow(AdapterError);
  });
});

describe('a reply whose JSON was written by hand around code', () => {
  it('is read when a backslash in a string starts no JSON escape', () => {
    // What a model writes for a brief about Python: \d in a pattern, \' in a string, a Windows path.
    const reply = String.raw`{"brief_md": "Match \d+ with re, print('it\'s done') and save to C:\data\out.txt", "points": 3}`;
    expect(() => JSON.parse(reply)).toThrow();
    expect(lenientJson(reply)).toEqual({ brief_md: String.raw`Match \d+ with re, print('it\'s done') and save to C:\data\out.txt`, points: 3 });
  });
  it('is read when a string holds a raw line break or a tab', () => {
    const reply = '{"code": "def f(x):\n\treturn x + 1", "n": 1}';
    expect(() => JSON.parse(reply)).toThrow();
    expect(lenientJson(reply)).toEqual({ code: 'def f(x):\n\treturn x + 1', n: 1 });
  });
  it('leaves every valid escape, and everything outside a string, exactly as it was', () => {
    const value = { a: 'line one\nline two\t"quoted" \\ back / slash é', b: [1, 2, { c: null }], d: 'snow\u2603' };
    const text = JSON.stringify(value, null, 2);
    expect(mendJsonText(text)).toBe(text);
    expect(mendJsonText(String.raw`{"u": "\u00e9 and \u12"}`)).toBe(String.raw`{"u": "\u00e9 and \\u12"}`);
  });
  it('still refuses a reply that is not JSON at all', () => {
    expect(() => lenientJson('{"a": tru}')).toThrow(AdapterError);
    expect(() => lenientJson('{"a": "unfinished')).toThrow(AdapterError);
  });
});

describe('chat cancellation', () => {
  it('starts no process when the request is cancelled before it is sent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pace-find-'));
    const fakeExe = join(dir, 'claude.exe');
    writeFileSync(fakeExe, '');
    const adapter = new ClaudeCodeAdapter({ claudePath: () => fakeExe, tierMap: () => ({ deep: 'default', standard: 'default', fast: 'default' }) });
    const session = adapter.openChat({ tier: 'fast', systemPrompt: 'test' });
    const controller = new AbortController();
    controller.abort();
    const events = [];
    for await (const event of session.send('hello', controller.signal)) events.push(event);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', error: { kind: 'cancelled' } });
    // Nothing was spawned, so no temp folder for this conversation exists.
    session.close();
  });
});

describe('findClaude', () => {
  it('uses a configured path that exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pace-find-'));
    const exe = join(dir, 'claude.exe');
    writeFileSync(exe, '');
    expect(findClaude(exe)).toBe(exe);
  });

  it('does not fall back to another copy when the configured path is wrong', () => {
    expect(findClaude(join(tmpdir(), 'pace-no-such-folder', 'claude.exe'))).toBeNull();
  });

  it('resolves an npm .cmd shim to the executable it runs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pace-find-'));
    const bin = join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'claude.exe'), '');
    const shim = join(dir, 'claude.cmd');
    const target = String.raw`"%dp0%\node_modules\@anthropic-ai\claude-code\bin\claude.exe"   %*`;
    writeFileSync(shim, `@ECHO off\r\n${target}\r\n`);
    expect(findClaude(shim)).toBe(join(bin, 'claude.exe'));
  });
  it('never looks at a network path, set or found on PATH', () => {
    for (const path of [String.raw`\\attacker\share\claude.exe`, '//attacker/share/claude.exe']) {
      expect(isNetworkPath(path)).toBe(true);
      expect(findClaude(path)).toBeNull();
    }
    const savedPath = process.env.PATH;
    const savedUser = process.env.USERPROFILE;
    const savedApp = process.env.APPDATA;
    const savedOverride = process.env.PACE_CLAUDE_PATH;
    try {
      delete process.env.PACE_CLAUDE_PATH;
      process.env.PATH = String.raw`\\attacker\share`;
      process.env.USERPROFILE = String.raw`\\attacker\home`;
      process.env.APPDATA = String.raw`\\attacker\roaming`;
      expect(findClaude()).toBeNull();
    } finally {
      process.env.PATH = savedPath;
      process.env.USERPROFILE = savedUser;
      process.env.APPDATA = savedApp;
      if (savedOverride === undefined) delete process.env.PACE_CLAUDE_PATH;
      else process.env.PACE_CLAUDE_PATH = savedOverride;
    }
    expect(isNetworkPath(String.raw`C:\Users\someone\claude.exe`)).toBe(false);
  });
});

describe('sweepStaleTempDirs', () => {
  it('removes an old call folder of its own and leaves look-alikes alone', () => {
    // Its own root, so no folder of a running app or another test is ever looked at.
    const root = mkdtempSync(join(tmpdir(), 'pace-sweep-test-'));
    try {
      const ours = join(root, 'pace-call-a');
      mkdirSync(ours);
      writeFileSync(join(ours, 'system.md'), 'prompt');
      const empty = join(root, 'pace-chat-b');
      mkdirSync(empty);
      const notOurs = join(root, 'pace-chat-c');
      mkdirSync(notOurs);
      writeFileSync(join(notOurs, 'notes.txt'), 'someone else');
      // A folder named system.md, with something inside it, is not a prompt file.
      const disguised = join(root, 'pace-call-d');
      mkdirSync(join(disguised, 'system.md'), { recursive: true });
      writeFileSync(join(disguised, 'system.md', 'keep.txt'), 'someone else');
      const file = join(root, 'pace-call-file');
      writeFileSync(file, 'a file, not a folder');
      expect(sweepStaleTempDirs(0, Date.now() + 60_000, root)).toBe(2);
      expect(existsSync(ours)).toBe(false);
      expect(existsSync(empty)).toBe(false);
      expect(existsSync(join(notOurs, 'notes.txt'))).toBe(true);
      expect(existsSync(join(disguised, 'system.md', 'keep.txt'))).toBe(true);
      expect(existsSync(file)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
