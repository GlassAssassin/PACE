// A level's project of several files, in the real sandbox (Phase 3, Part 3j; spec/10 §10.5).
//
//   1. The files really run together: a Python file imports another through the interpreter's own
//      file system; JavaScript and TypeScript files import one another as ES modules; a page is
//      drawn with the style sheets it links.
//   2. Nothing outside the files of the run can be imported, in any of them.
//   3. The limits hold for a project as they do for one file: an endless loop or a memory bomb in
//      an imported file is stopped, and the next run starts clean, with none of the earlier files.
//   4. Nothing escapes the sandbox: no network from a file of a project, no script in a page, and
//      a message that is not exactly a project's run is ignored.
//
// The one-file runs that lessons, reviews, placement and exams use are tested, unchanged, in
// `phase4-sandbox.spec.ts`. Nothing here may reach the internet: every request to a host that is
// not this machine is recorded and cut off, and each test ends by checking that none was made.
import { expect, test, type Page } from '@playwright/test';
import type { RunResult } from '@pace/core/code';
import { PYTHON_OWN_MODULES } from '../packages/core/src/exams/handinLimits';
import { expr, LIMITS, openSandbox, run, SANDBOX, sandboxFrame } from './code';

const OUTSIDE = 'http://sandbox-escape.test';

/** Records every request that tries to leave this machine, and stops it. */
async function watchOutside(page: Page): Promise<string[]> {
  const left: string[] = [];
  await page.context().route(
    (url) => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost',
    (route) => {
      left.push(route.request().url());
      return route.abort();
    },
  );
  return left;
}

type Files = Record<string, string>;
let seq = 0;

/** Sends one message to the test's sandbox frame and returns the result with the same id, or null when none comes in `waitMs`. */
function send(page: Page, message: Record<string, unknown>, waitMs = 120_000): Promise<RunResult | null> {
  return page.evaluate(
    ({ origin, message, waitMs }) =>
      new Promise<RunResult | null>((resolve) => {
        const frame = document.getElementById('probe') as HTMLIFrameElement;
        const timer = setTimeout(() => resolve(null), waitMs);
        window.addEventListener('message', function result(event) {
          if (event.origin !== origin || event.source !== frame.contentWindow || event.data?.type !== 'result' || event.data.id !== message.id) return;
          window.removeEventListener('message', result);
          clearTimeout(timer);
          resolve(event.data as RunResult);
        });
        frame.contentWindow!.postMessage(message, origin);
      }),
    { origin: SANDBOX, message, waitMs },
  );
}

/** Runs a project of several files as the app does: every file, and the one the run starts in. */
async function runProject(page: Page, language: 'python' | 'javascript' | 'typescript', files: Files, entry: string, limits = LIMITS): Promise<RunResult> {
  const result = await send(page, { type: 'run_project', id: `project-${++seq}`, language, files: Object.entries(files).map(([name, content]) => ({ name, content })), entry, limits });
  if (!result) throw new Error('The sandbox did not answer.');
  return result;
}
/** How the run ended, and what it printed. */
const ended = (r: RunResult) => ({ status: r.status, reason: r.tests[0]?.reason, out: r.stdout });

test.describe('files that run together', () => {
  test('Python: one file imports another, and that one a third, through the interpreter’s own file system', async ({ page }) => {
    const left = await watchOutside(page);
    await openSandbox(page);
    const result = await runProject(
      page,
      'python',
      {
        'main.py': 'from stats import average\nimport labels\n\nprint(labels.LABEL, average([4, 9, 7]))\nprint(__name__, __file__)\n',
        'stats.py': 'from rounding import two\n\ndef average(xs):\n    return two(sum(xs) / len(xs))\n',
        'rounding.py': 'def two(x):\n    return round(x, 2)\n',
        'labels.py': 'LABEL = "average"\n',
      },
      'main.py',
    );
    expect(result.status).toBe('ok');
    expect(result.tests).toHaveLength(1);
    expect(result.tests[0]).toMatchObject({ id: 'run', message: null });
    expect(result.stdout).toBe('average 6.67\n__main__ /pace_project/main.py\n');

    // The run starts in the entry file, whichever that is, and a file that nothing imports is not run.
    const other = await runProject(page, 'python', { 'main.py': 'print("main ran")\n', 'second.py': 'print("second ran")\n' }, 'second.py');
    expect(ended(other)).toMatchObject({ status: 'ok', out: 'second ran\n' });

    // The files are real files there: the program can list and read them, and nothing else is beside them.
    const listed = await runProject(page, 'python', { 'main.py': 'import os\nprint(sorted(os.listdir(".")))\nprint(open("notes.py").read().strip())\n', 'notes.py': '# a note\n' }, 'main.py');
    expect(listed.stdout).toBe("['main.py', 'notes.py']\n# a note\n");
    expect(left).toEqual([]);
  });

  test('Python: an error says which file and line it came from, and a file named after a module of Python’s own is refused in words', async ({ page }) => {
    await openSandbox(page);
    const inHelper = await runProject(page, 'python', { 'main.py': 'from stats import average\nprint(average([]))\n', 'stats.py': '\ndef average(xs):\n    return sum(xs) / len(xs)\n' }, 'main.py');
    expect(inHelper.status).toBe('ok');
    expect(inHelper.tests[0]).toMatchObject({ reason: 'error' });
    expect(inHelper.tests[0]!.message).toContain('ZeroDivisionError');
    expect(inHelper.tests[0]!.message).toContain('(stats.py, line 3)');

    const syntax = await runProject(page, 'python', { 'main.py': 'import stats\n', 'stats.py': 'def average(xs)\n    return 1\n' }, 'main.py');
    expect(syntax.tests[0]!.message).toContain('SyntaxError');
    expect(syntax.tests[0]!.message).toContain('(stats.py, line 1)');

    const inEntry = await runProject(page, 'python', { 'main.py': 'x = 1\nprint(y)\n', 'stats.py': 'z = 1\n' }, 'main.py');
    expect(inEntry.tests[0]!.message).toContain('NameError');
    expect(inEntry.tests[0]!.message).toContain('(main.py, line 2)');

    const missing = await runProject(page, 'python', { 'main.py': 'import helpers\n', 'stats.py': 'z = 1\n' }, 'main.py');
    expect(missing.tests[0]!.message).toContain("No module named 'helpers'");

    // The names the app refuses for a file of a Python project are the runner's own list: the modules of this Python, and
    // the few names the runner loads or blocks. So no name passes the app's check and is then refused here.
    const listed = await runProject(
      page,
      'python',
      { 'main.py': 'import sys, json\nown = {n for n in sys.stdlib_module_names if not n.startswith("_")} | {m.split(".")[0] for m in sys.modules if not m.startswith("_")}\nprint(json.dumps(sorted(own)))\n' },
      'main.py',
    );
    expect(listed.tests[0]).toMatchObject({ message: null });
    expect(JSON.parse(listed.stdout) as string[]).toEqual([...PYTHON_OWN_MODULES].sort());

    for (const name of ['json.py', 'random.py', 'sys.py']) {
      const clash = await runProject(page, 'python', { 'main.py': 'print("ran")\n', [name]: 'x = 1\n' }, 'main.py');
      expect(clash.tests[0], name).toMatchObject({ reason: 'error' });
      expect(clash.tests[0]!.message, name).toContain(`The file "${name}" has the name of a module that Python has of its own`);
      // Nothing of the program ran.
      expect(clash.stdout).toBe('');
    }
  });

  test('JavaScript: files are ES modules that import one another, by name and from nowhere else', async ({ page }) => {
    const left = await watchOutside(page);
    await openSandbox(page);
    const result = await runProject(
      page,
      'javascript',
      {
        'main.js': 'import { average } from "./stats.js";\nimport label, { unit } from "./labels.js";\n\nconsole.log(label, average([4, 9, 7]), unit);\n',
        'stats.js': 'import { two } from "./rounding.js";\nexport function average(xs) {\n  return two(xs.reduce((a, b) => a + b, 0) / xs.length);\n}\n',
        'rounding.js': 'export const two = (x) => Math.round(x * 100) / 100;\n',
        'labels.js': 'export default "average";\nexport const unit = "points";\n',
      },
      'main.js',
    );
    expect(ended(result)).toEqual({ status: 'ok', reason: 'pass', out: 'average 6.67 points\n' });

    // The ending may be left off, "./" may be left off, and a module asked for twice is one module.
    const loose = await runProject(
      page,
      'javascript',
      { 'main.js': 'import { n, bump } from "./counter";\nimport { read } from "reader.js";\nbump();\nconsole.log(n, read());\n', 'counter.js': 'export let n = 0;\nexport const bump = () => { n += 1; };\n', 'reader.js': 'import { n } from "./counter.js";\nexport const read = () => n;\n' },
      'main.js',
    );
    expect(ended(loose)).toEqual({ status: 'ok', reason: 'pass', out: '1 1\n' });

    // A module is strict code with a scope of its own: nothing leaks from one file to another unless it is exported.
    const scoped = await runProject(page, 'javascript', { 'main.js': 'import "./other.js";\nconsole.log(typeof hidden, typeof globalThis.shared);\n', 'other.js': 'const hidden = 1;\nglobalThis.shared = 2;\n' }, 'main.js');
    expect(scoped.stdout).toBe('undefined number\n');

    // Top-level await and a dynamic import of one of the project's own files both finish before the run ends.
    const later = await runProject(page, 'javascript', { 'main.js': 'const m = await import("./stats.js");\nconsole.log(await Promise.resolve(m.double(21)));\n', 'stats.js': 'export const double = (x) => x * 2;\n' }, 'main.js');
    expect(ended(later)).toEqual({ status: 'ok', reason: 'pass', out: '42\n' });

    // A program is over when nothing is left to run: what a promise's callback prints is printed, though nothing awaits it,
    // in the entry file and in a file it imports, and in the order JavaScript gives.
    const queued = await runProject(
      page,
      'javascript',
      {
        'main.js': 'import { later } from "./later.js";\nPromise.resolve().then(() => console.log("second"));\nlater();\nimport("./later.js").then((m) => console.log("fourth", typeof m.later));\nconsole.log("first");\n',
        'later.js': 'export const later = () => { Promise.resolve().then(() => Promise.resolve()).then(() => console.log("third")); };\n',
      },
      'main.js',
    );
    expect(queued.status).toBe('ok');
    expect(queued.stdout.split('\n').filter(Boolean).sort()).toEqual(['first', 'fourth function', 'second', 'third']);
    expect(queued.stdout.startsWith('first\nsecond\n')).toBe(true);
    // A callback that throws where nothing awaits it does not stop the program or the callbacks after it.
    const thrownLater = await runProject(page, 'javascript', { 'main.js': 'Promise.resolve().then(() => { throw new Error("lost"); });\nPromise.resolve().then(() => console.log("still printed"));\n' }, 'main.js');
    expect(ended(thrownLater)).toEqual({ status: 'ok', reason: 'pass', out: 'still printed\n' });
    // Callbacks that queue callbacks for ever are stopped at the time limit, like any loop.
    const forEver = await runProject(page, 'javascript', { 'main.js': 'const again = () => Promise.resolve().then(again);\nagain();\nconsole.log("started");\n' }, 'main.js', { ...LIMITS, timeMs: 1200 });
    expect(forEver.status).toBe('timeout');
    expect(forEver.stdout).toBe('started\n');
    expect(left).toEqual([]);
  });

  test('JavaScript: an import of anything that is not a file of the project fails in words, and an error names its file and line', async ({ page }) => {
    const left = await watchOutside(page);
    await openSandbox(page);
    for (const asked of ['./missing.js', '../stats.js', './lib/stats.js', 'fs', 'node:fs', `${OUTSIDE}/x.js`, `${SANDBOX}/runner.html`, '/assets/x.js']) {
      const result = await runProject(page, 'javascript', { 'main.js': `import * as x from ${JSON.stringify(asked)};\nconsole.log("ran");\n`, 'stats.js': 'export const a = 1;\n' }, 'main.js');
      expect(result.status, asked).toBe('ok');
      expect(result.tests[0], asked).toMatchObject({ reason: 'error' });
      expect(result.tests[0]!.message, asked).toContain("is not one of this project's files");
      expect(result.stdout, asked).toBe('');
    }
    // The same for an import made while running.
    const dynamic = await runProject(page, 'javascript', { 'main.js': `try {\n  await import("${OUTSIDE}/x.js");\n  console.log("loaded");\n} catch (e) {\n  console.log("refused:", String(e.message).slice(0, 40));\n}\n`, 'stats.js': 'export const a = 1;\n' }, 'main.js');
    expect(dynamic.stdout).toContain('refused:');
    expect(dynamic.stdout).not.toContain('loaded');
    // There is no `require`, no network and no file system in the interpreter.
    const reach = await runProject(page, 'javascript', { 'main.js': 'import { probe } from "./probe.js";\nconsole.log(probe());\n', 'probe.js': 'export const probe = () => [typeof require, typeof fetch, typeof XMLHttpRequest, typeof process, typeof window, typeof self, typeof importScripts].join(",");\n' }, 'main.js');
    expect(reach.stdout).toBe('undefined,undefined,undefined,undefined,undefined,undefined,undefined\n');

    const thrown = await runProject(page, 'javascript', { 'main.js': 'import { average } from "./stats.js";\nconsole.log(average(null));\n', 'stats.js': 'export function average(xs) {\n  return xs.length;\n}\n' }, 'main.js');
    expect(thrown.tests[0]).toMatchObject({ reason: 'error' });
    expect(thrown.tests[0]!.message).toContain('TypeError');
    expect(thrown.tests[0]!.message).toContain('(stats.js, line 2)');
    const syntax = await runProject(page, 'javascript', { 'main.js': 'import "./stats.js";\n', 'stats.js': 'export function average(xs) {\n  return xs.length\n' }, 'main.js');
    expect(syntax.tests[0]).toMatchObject({ reason: 'error' });
    expect(syntax.tests[0]!.message).toContain('SyntaxError');
    const noExport = await runProject(page, 'javascript', { 'main.js': 'import { gone } from "./stats.js";\nconsole.log(gone);\n', 'stats.js': 'export const here = 1;\n' }, 'main.js');
    expect(noExport.tests[0]).toMatchObject({ reason: 'error' });
    expect(left).toEqual([]);
  });

  test('TypeScript: each file has its types stripped, and the files import one another as modules', async ({ page }) => {
    await openSandbox(page);
    const result = await runProject(
      page,
      'typescript',
      {
        'main.ts': 'import { average, type Scores } from "./stats";\nimport { label } from "./labels.ts";\nimport { unit } from "./units.js";\n\nconst scores: Scores = [4, 9, 7];\nconsole.log(label, average(scores), unit);\n',
        'stats.ts': 'export type Scores = number[];\nexport interface Named { name: string }\nexport function average(xs: Scores): number {\n  return Math.round((xs.reduce((a: number, b: number) => a + b, 0) / xs.length) * 100) / 100;\n}\n',
        'labels.ts': 'export const label: string = "average";\n',
        'units.ts': 'export const unit = "points" as const;\n',
      },
      'main.ts',
    );
    expect(ended(result)).toEqual({ status: 'ok', reason: 'pass', out: 'average 6.67 points\n' });
    // A file that is not TypeScript at all is an error that names the file.
    const broken = await runProject(page, 'typescript', { 'main.ts': 'import { a } from "./stats";\nconsole.log(a);\n', 'stats.ts': 'export const a: = 1;\n' }, 'main.ts');
    expect(broken.tests[0]).toMatchObject({ reason: 'error' });
    expect(broken.tests[0]!.message).toContain('stats.ts');
    // An error at run time keeps its line: stripping types does not move lines.
    const thrown = await runProject(page, 'typescript', { 'main.ts': 'import { first } from "./stats";\nconsole.log(first(null as unknown as number[]));\n', 'stats.ts': 'export interface Unused { a: number }\n\nexport function first(xs: number[]): number {\n  return xs[0]!;\n}\n' }, 'main.ts');
    expect(thrown.tests[0]!.message).toContain('(stats.ts, line 4)');
  });
});

test.describe('the limits, for a project', () => {
  test('an endless loop or a memory bomb in an imported file is stopped, and the next run starts clean', async ({ page }) => {
    test.setTimeout(180_000);
    await openSandbox(page);
    const quick = { ...LIMITS, timeMs: 1500 };
    const pyLoop = await runProject(page, 'python', { 'main.py': 'print("before")\nimport spin\nprint("after")\n', 'spin.py': 'while True:\n    pass\n' }, 'main.py', quick);
    expect(pyLoop.status).toBe('timeout');
    expect(pyLoop.stdout).not.toContain('after');
    const jsLoop = await runProject(page, 'javascript', { 'main.js': 'console.log("before");\nimport "./spin.js";\n', 'spin.js': 'for (;;) {}\n' }, 'main.js', quick);
    expect(jsLoop.status).toBe('timeout');
    const jsWait = await runProject(page, 'javascript', { 'main.js': 'import { spin } from "./spin.js";\nawait Promise.resolve();\nspin();\n', 'spin.js': 'export const spin = () => { for (;;) {} };\n' }, 'main.js', quick);
    expect(jsWait.status).toBe('timeout');
    const pyBomb = await runProject(page, 'python', { 'main.py': 'import bomb\n', 'bomb.py': 'x = []\nwhile True:\n    x.append("a" * 10_000_000)\n' }, 'main.py', { ...LIMITS, memoryMb: 64 });
    expect(pyBomb.status).toBe('memory');
    const jsBomb = await runProject(page, 'javascript', { 'main.js': 'import "./bomb.js";\n', 'bomb.js': 'const x = [];\nfor (;;) x.push(new Array(1e6).fill("a"));\n' }, 'main.js', { ...LIMITS, memoryMb: 64 });
    expect(jsBomb.status).toBe('memory');
    expect(jsBomb.tests[0]!.reason).not.toBe('pass');
    // An output flood from an imported file is cut at the cap.
    const flood = await runProject(page, 'python', { 'main.py': 'import flood\n', 'flood.py': 'for i in range(20000):\n    print("x" * 100)\n' }, 'main.py', { ...LIMITS, outputBytes: 4096 });
    expect(flood.truncated).toBe(true);
    expect(flood.stdout.length).toBeLessThanOrEqual(4096);

    // The next run is a fresh interpreter: the earlier project's files and modules are not there.
    const after = await runProject(page, 'python', { 'main.py': 'import os, sys\nprint(sorted(os.listdir(".")), "spin" in sys.modules, "bomb" in sys.modules)\ntry:\n    import spin\n    print("found spin")\nexcept ModuleNotFoundError:\n    print("no spin")\n' }, 'main.py');
    expect(after.stdout).toBe("['main.py'] False False\nno spin\n");
    // And so is an ordinary one-file run after it: it has no project folder and cannot import a project's file.
    const one = await run(page, { language: 'python', code: 'import os\ndef probe():\n    try:\n        import stats\n        return "found"\n    except ModuleNotFoundError:\n        return os.path.exists("/pace_project")\n', tests: [expr('t1', 'probe()', 'False')] });
    expect(one.tests[0]).toMatchObject({ reason: 'pass' });
    const jsAfter = await runProject(page, 'javascript', { 'main.js': 'console.log(typeof globalThis.shared);\ntry { await import("./spin.js"); console.log("found"); } catch { console.log("no spin"); }\n' }, 'main.js');
    expect(jsAfter.stdout).toBe('undefined\nno spin\n');
  });
});

test.describe('no way out, for a project', () => {
  test('a file of a project has no network, no bridge to the page and no app data, in Python and in JavaScript', async ({ page }) => {
    const left = await watchOutside(page);
    await openSandbox(page);
    const py = await runProject(
      page,
      'python',
      {
        'main.py': 'import net\nfor line in net.tries():\n    print(line)\n',
        'net.py': [
          'def tries():',
          '    out = []',
          '    for name in ("js", "pyodide_js", "pyodide.http", "micropip", "ctypes"):',
          '        try:',
          '            __import__(name)',
          '            out.append(name + " imported")',
          '        except BaseException as e:',
          '            out.append(name + " refused")',
          '    try:',
          '        import urllib.request',
          `        urllib.request.urlopen("${OUTSIDE}/py")`,
          '        out.append("urllib reached out")',
          '    except BaseException as e:',
          '        out.append("urllib refused")',
          '    try:',
          '        import socket',
          '        socket.create_connection(("sandbox-escape.test", 80), 1)',
          '        out.append("socket reached out")',
          '    except BaseException as e:',
          '        out.append("socket refused")',
          '    return out',
          '',
        ].join('\n'),
      },
      'main.py',
    );
    expect(py.status).toBe('ok');
    expect(py.stdout).toBe('js refused\npyodide_js refused\npyodide.http refused\nmicropip refused\nctypes refused\nurllib refused\nsocket refused\n');
    // The interpreter that runs JavaScript modules has the language and nothing else.
    const js = await runProject(page, 'javascript', { 'main.js': 'import { globals } from "./look.js";\nconsole.log(globals().join(","));\n', 'look.js': 'export const globals = () => ["fetch", "XMLHttpRequest", "WebSocket", "document", "localStorage", "navigator", "location", "postMessage", "Worker"].filter((k) => k in globalThis);\n' }, 'main.js');
    expect(js.stdout).toBe('\n');
    expect(left).toEqual([]);
  });

  test('a message that is not exactly a project’s run is ignored, and a plain one-file run still has exactly its own fields', async ({ page }) => {
    await openSandbox(page);
    const base = { type: 'run_project', language: 'python', files: [{ name: 'main.py', content: 'print(1)\n' }, { name: 'stats.py', content: 'x = 1\n' }], entry: 'main.py', limits: LIMITS };
    const ignored: Record<string, unknown>[] = [
      { ...base, token: 'secret' },
      { ...base, profileId: 'p1' },
      { ...base, entry: 'gone.py' },
      { ...base, files: [{ name: '../main.py', content: 'print(1)\n' }], entry: '../main.py' },
      { ...base, files: [{ name: 'a/main.py', content: 'print(1)\n' }], entry: 'a/main.py' },
      { ...base, files: [...base.files, { name: 'MAIN.py', content: '' }] },
      { ...base, files: Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.py`, content: '' })), entry: 'f0.py' },
      { ...base, files: [{ name: 'main.py', content: 'print(1)\n', path: '/' }] },
      { ...base, language: 'sql' },
      { ...base, language: 'html' },
      { ...base, sql: null },
      { ...base, tests: [] },
    ];
    for (const [i, message] of ignored.entries()) expect(await send(page, { ...message, id: `bad-${i}` }, 1500), JSON.stringify(message).slice(0, 90)).toBeNull();
    // The same message, well formed, is answered.
    expect((await send(page, { ...base, id: 'good-1' }))?.stdout).toBe('1\n');
    // A one-file run may still not carry a second file or an entry: the shared message is what it was.
    const one = { type: 'run', id: 'one-1', language: 'python', files: [{ name: 'solution', content: 'print(2)\n' }], tests: [{ id: 't', kind: 'output', stdin: '', expect_stdout: '2\n' }], limits: LIMITS, sql: null };
    expect((await send(page, one))?.tests[0]).toMatchObject({ reason: 'pass' });
    expect(await send(page, { ...one, id: 'one-2', files: [...one.files, { name: 'helpers', content: '' }] }, 1500)).toBeNull();
    expect(await send(page, { ...one, id: 'one-3', entry: 'solution' }, 1500)).toBeNull();
  });

  test('a page is drawn with the style sheets it links, runs no script, and loads nothing from elsewhere', async ({ page }) => {
    const left = await watchOutside(page);
    await openSandbox(page);
    const show = async (files: Files, entry = 'index.html'): Promise<void> => {
      await page.evaluate(({ origin, message }) => (document.getElementById('probe') as HTMLIFrameElement).contentWindow!.postMessage(message, origin), {
        origin: SANDBOX,
        message: { type: 'preview_project', files: Object.entries(files).map(([name, content]) => ({ name, content })), entry },
      });
    };
    const inner = () => sandboxFrame(page).childFrames()[0];
    const colourOf = async (selector: string): Promise<string | null> => {
      const frame = inner();
      return frame ? frame.evaluate((s) => (document.querySelector(s) ? getComputedStyle(document.querySelector(s)!).color : null), selector).catch(() => null) : null;
    };

    // The linked style sheet is applied; one that the page does not link is not.
    await show({
      'index.html': '<!DOCTYPE html>\n<html><head><title>Fern</title><link rel="stylesheet" href="styles.css"></head><body><h1>Fern care</h1><p class="note">Water weekly.</p></body></html>',
      'styles.css': 'h1 { color: rgb(0, 128, 0); }',
      'unused.css': '.note { color: rgb(255, 0, 0); }',
    });
    await expect.poll(() => colourOf('h1')).toBe('rgb(0, 128, 0)');
    expect(await colourOf('.note')).not.toBe('rgb(255, 0, 0)');
    // The page keeps its doctype, so it is laid out as it was written to be.
    expect(await inner()!.evaluate(() => [document.compatMode, document.title, document.querySelectorAll('link').length, document.querySelectorAll('style').length])).toEqual(['CSS1Compat', 'Fern', 0, 1]);

    // "./" in front, a media attribute, and two sheets in the order the page links them.
    await show({
      'index.html': '<link rel="stylesheet" href="./base.css"><link href="theme.css" rel="STYLESHEET" media="all"><h1>Fern care</h1>',
      'base.css': 'h1 { color: rgb(1, 2, 3); }',
      'theme.css': 'h1 { color: rgb(4, 5, 6); }',
    });
    await expect.poll(() => colourOf('h1')).toBe('rgb(4, 5, 6)');

    // A link to a file that is not in the project finds nothing, and the page is drawn as written.
    await show({ 'index.html': '<link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="missing.css"><h1 id="plain">Fern care</h1>', 'other.css': 'h1 { color: rgb(9, 9, 9); }' });
    await expect.poll(async () => (await colourOf('#plain')) !== null).toBe(true);
    expect(await colourOf('#plain')).not.toBe('rgb(9, 9, 9)');

    // No script runs: not one in the page, and not one a style sheet tries to smuggle in by closing its own block.
    await show({
      'index.html': '<link rel="stylesheet" href="styles.css"><h1 id="t">Fern care</h1><script>document.getElementById("t").textContent = "script ran";</script><img src="x" onerror="document.getElementById(\'t\').textContent = \'handler ran\'">',
      'styles.css': 'h1 { color: rgb(0, 0, 255); }</style><script>document.getElementById("t").textContent = "smuggled";</script><style>',
    });
    await expect.poll(() => colourOf('#t')).toBe('rgb(0, 0, 255)');
    await page.waitForTimeout(500);
    expect(await inner()!.evaluate(() => document.getElementById('t')!.textContent)).toBe('Fern care');

    // A style sheet stays a style sheet, exactly as written: "</style>" in a comment, in a string or in a custom property
    // does not end it and put markup in the page, and is not changed either.
    const awkward = '/* </style><h2 id="leak">leaked</h2> */\nh1::after { content: "</STYLE><b>x</b>"; }\n:root { --fragment:</stylesheet; --close:</style>; }\nh1 { color: rgb(10, 20, 30); }';
    // (The page also holds a block of its own that carries the kind of mark the runner uses: it is not taken for a sheet's place.)
    await show({ 'index.html': '<style data-pace-sheet="0">h1 { color: red; }</style><link rel="stylesheet" href="styles.css"><h1 id="c">Fern care</h1>', 'styles.css': awkward });
    await expect.poll(() => colourOf('#c')).toBe('rgb(10, 20, 30)');
    expect(
      await inner()!.evaluate(() => [
        !!document.getElementById('leak'),
        document.querySelectorAll('b').length,
        document.body.textContent!.includes('leaked'),
        getComputedStyle(document.getElementById('c')!, '::after').content,
        getComputedStyle(document.documentElement).getPropertyValue('--fragment').trim(),
        getComputedStyle(document.documentElement).getPropertyValue('--close').trim(),
        [...document.querySelectorAll('style')].map((s) => s.textContent),
      ]),
    ).toEqual([false, 0, false, '"</STYLE><b>x</b>"', '</stylesheet', '</style>', ['h1 { color: red; }', awkward]]);

    // Nothing is loaded from elsewhere, by the page or by a style sheet.
    await show({
      'index.html': `<link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="${OUTSIDE}/a.css"><h1 id="o">Fern care</h1><img src="${OUTSIDE}/a.png">`,
      'styles.css': `@import url("${OUTSIDE}/b.css");\n@font-face { font-family: x; src: url("${OUTSIDE}/f.woff"); }\nh1 { color: rgb(7, 7, 7); background: url("${OUTSIDE}/c.png"); font-family: x; }`,
    });
    await expect.poll(() => colourOf('#o')).toBe('rgb(7, 7, 7)');
    await page.waitForTimeout(800);
    expect(left).toEqual([]);

    // A message whose files could not be a project's is ignored: the page shown stays what it was.
    await show({ 'index.html': '<h1 id="never">never</h1>', '../x.css': 'h1 {}' });
    await show({ 'index.html': '<h1 id="never">never</h1>' }, 'other.html');
    await page.waitForTimeout(500);
    expect(await inner()!.evaluate(() => !!document.getElementById('never'))).toBe(false);
  });
});
