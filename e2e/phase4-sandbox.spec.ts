// The code sandbox, in a real browser (spec/10 §10.5; the Phase 4 "done when": no network, no app
// API access, timeouts, memory and output caps).
//
//   1. The runners: each language runs code and reports its tests.
//   2. The limits: an endless loop, a memory bomb and an output flood are each stopped, and the
//      run after them starts clean.
//   3. No way out, for code as a learner or a model would write it.
//   4. No way out, for script that has got loose inside the sandbox itself: the worst case. These
//      tests run their own script in the sandbox's page and in a worker it makes, with none of the
//      runners' own precautions, and show that the origin and its policy still hold.
//   5. The message channel, and the sandbox's server.
//
// Nothing here may reach the internet. Every request to a host that is not this machine is
// recorded and cut off before it leaves; each test ends by checking that none was made.
import { expect, test, type Page, type Request } from '@playwright/test';
import { APP, APP_PORT, expr, LIMITS, openSandbox, run, SANDBOX, sandboxFrame } from './code';

/** A made-up host. If anything asks for it, the policy has failed. */
const OUTSIDE = 'http://sandbox-escape.test';
const EVIL = 'http://evil.test';

/** Records every request that tries to leave this machine, and stops it. */
async function watchOutside(page: Page): Promise<string[]> {
  const left: string[] = [];
  await page.context().route(
    (url) => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost' && url.hostname !== 'evil.test',
    (route) => {
      left.push(route.request().url());
      return route.abort();
    },
  );
  return left;
}

/** Requests the app's server answered that did not come from the app's own page. */
function watchApp(page: Page): string[] {
  const reached: string[] = [];
  page.on('requestfinished', (request: Request) => {
    const fromSandbox = request.frame()?.url().startsWith(SANDBOX) || request.serviceWorker() !== null;
    if (request.url().startsWith(APP) && fromSandbox) reached.push(request.url());
  });
  return reached;
}

test.describe('the runners', () => {
  test('Python: runs tests with unittest, reports each one, and captures what was printed', async ({ page }) => {
    await openSandbox(page);
    const result = await run(page, {
      language: 'python',
      code: 'def add(a, b):\n    print("adding", a, b)\n    return a + b\n',
      tests: [expr('t1', 'add(2, 3)', '5'), expr('t2', 'add(2, 3)', '6'), expr('t3', 'add("a", 1)', '0'), expr('t4', 'add(0.1, 0.2)', '0.3')],
    });
    expect(result.status).toBe('ok');
    expect(result.tests.map((t) => [t.id, t.reason])).toEqual([
      ['t1', 'pass'],
      ['t2', 'wrong'],
      ['t3', 'error'],
      ['t4', 'pass'],
    ]);
    expect(result.tests[1]).toMatchObject({ expected: '6', actual: '5' });
    expect(result.tests[2]!.message).toContain('TypeError');
    expect(result.tests[2]!.message).toContain('line 3');
    expect(result.stdout).toContain('adding 2 3');

    // A program that reads input and prints: compared by what it prints.
    const program = await run(page, {
      language: 'python',
      code: 'name = input()\nprint("Hello, " + name + "!")\n',
      tests: [
        { id: 'o1', kind: 'output', stdin: 'Ada\n', expect_stdout: 'Hello, Ada!\n' },
        { id: 'o2', kind: 'output', stdin: 'Sam\n', expect_stdout: 'Hello, Ada!\n' },
      ],
    });
    expect(program.tests.map((t) => t.reason)).toEqual(['pass', 'wrong']);
    expect(program.tests[1]).toMatchObject({ expected: '"Hello, Ada!"', actual: '"Hello, Sam!"' });

    // A syntax error is reported on every test, with its line.
    const broken = await run(page, { language: 'python', code: 'def add(a, b)\n    return a + b\n', tests: [expr('t1', 'add(1, 1)', '2')] });
    expect(broken.tests[0]).toMatchObject({ passed: false, reason: 'error' });
    expect(broken.tests[0]!.message).toMatch(/SyntaxError.*line 1/);
  });

  test('JavaScript: runs in QuickJS, compares values, and captures console.log', async ({ page }) => {
    await openSandbox(page);
    const result = await run(page, {
      language: 'javascript',
      code: 'function pair(a, b) { console.log("pairing", a, b); return { first: a, rest: [b] }; }\nconst boom = () => { throw new RangeError("too far"); };\n',
      tests: [expr('t1', 'pair(1, 2)', '({ first: 1, rest: [2] })'), expr('t2', 'pair(1, 2)', '({ first: 1, rest: [3] })'), expr('t3', 'boom()', '0'), expr('t4', '0.1 + 0.2', '0.3')],
    });
    expect(result.status).toBe('ok');
    expect(result.tests.map((t) => t.reason)).toEqual(['pass', 'wrong', 'error', 'pass']);
    expect(result.tests[1]).toMatchObject({ expected: '{first: 1, rest: [3]}', actual: '{first: 1, rest: [2]}' });
    expect(result.tests[2]!.message).toContain('RangeError: too far');
    expect(result.stdout).toContain('pairing 1 2');

    const program = await run(page, { language: 'javascript', code: 'for (let i = 1; i <= 3; i++) console.log(i);\n', tests: [{ id: 'o1', kind: 'output', stdin: '', expect_stdout: '1\n2\n3\n' }] });
    expect(program.tests[0]).toMatchObject({ passed: true });
  });

  test('JavaScript: what a promise prints is part of the output, and an endless one is stopped', async ({ page }) => {
    await openSandbox(page);
    const late = await run(page, {
      language: 'javascript',
      code: 'console.log("first");\nPromise.resolve().then(() => console.log("second"));\nasync function third() { await null; console.log("third"); }\nthird();\n',
      tests: [{ id: 'o1', kind: 'output', stdin: '', expect_stdout: 'first\nsecond\nthird\n' }],
    });
    expect(late.tests[0]).toMatchObject({ reason: 'pass', message: null });
    // A script that ends in a promise and prints nothing late is no error either (it was: "Lifetime not alive").
    const ends = await run(page, { language: 'javascript', code: 'console.log("done");\nPromise.resolve(1);\n', tests: [{ id: 'o1', kind: 'output', stdin: '', expect_stdout: 'done\n' }] });
    expect(ends.tests[0]).toMatchObject({ reason: 'pass', message: null });
    // A promise chain that never ends is stopped at the time limit, like any endless loop.
    const endless = await run(page, {
      language: 'javascript',
      code: 'function again() { Promise.resolve().then(again); }\nagain();\n',
      tests: [{ id: 'o1', kind: 'output', stdin: '', expect_stdout: '' }],
      limits: { ...LIMITS, timeMs: 1500 },
    });
    expect(endless.tests.map((t) => t.reason)).toEqual(['timeout']);
  });

  test('TypeScript: types are stripped, then it runs like JavaScript', async ({ page }) => {
    await openSandbox(page);
    const result = await run(page, {
      language: 'typescript',
      code: 'interface Point { x: number; y: number }\nfunction length(p: Point): number {\n  return Math.sqrt(p.x ** 2 + p.y ** 2);\n}\nconst names: string[] = ["a", "b"];\n',
      tests: [expr('t1', 'length({ x: 3, y: 4 })', '5'), expr('t2', 'names.length', '2')],
    });
    expect(result.tests.map((t) => t.reason)).toEqual(['pass', 'pass']);
    const broken = await run(page, { language: 'typescript', code: 'function f(: number) {}', tests: [expr('t1', '1', '1')] });
    expect(broken.tests[0]).toMatchObject({ passed: false, reason: 'error' });
    expect(broken.tests[0]!.message).toContain('SyntaxError');
  });

  test('SQL: each test gets its own database, and rows are compared with or without their order', async ({ page }) => {
    await openSandbox(page);
    const setup = "CREATE TABLE pets (name TEXT, legs INTEGER);\nINSERT INTO pets VALUES ('Rex', 4), ('Tweety', 2), ('Nemo', 0);";
    const tests = (expect: (string | number | null)[][] | null) => [
      { id: 'd1', kind: 'rows' as const, setup_sql: '', expect },
      { id: 'd2', kind: 'rows' as const, setup_sql: "INSERT INTO pets VALUES ('Ant', 6);", expect: expect && [...expect, ['Ant']] },
    ];
    // Asked to report: the rows come back, and the extra row of the second test is only in the second.
    const reported = await run(page, { language: 'sql', code: 'SELECT name FROM pets WHERE legs > 0 ORDER BY legs;', tests: tests(null), sql: { setup_sql: setup, check_sql: null, ordered: true } });
    expect(reported.status).toBe('ok');
    expect(reported.tests.map((t) => t.rows)).toEqual([[['Tweety'], ['Rex']], [['Tweety'], ['Rex'], ['Ant']]]);

    // Asked to compare, in order: the right query passes, the same rows in another order do not.
    const sql = { setup_sql: setup, check_sql: null, ordered: true };
    const right = await run(page, { language: 'sql', code: 'SELECT name FROM pets WHERE legs > 0 ORDER BY legs;', tests: tests([['Tweety'], ['Rex']]), sql });
    expect(right.tests.map((t) => t.reason)).toEqual(['pass', 'pass']);
    const unsorted = await run(page, { language: 'sql', code: 'SELECT name FROM pets WHERE legs > 0 ORDER BY name;', tests: tests([['Tweety'], ['Rex']]), sql });
    expect(unsorted.tests.map((t) => t.reason)).toEqual(['wrong', 'wrong']);
    expect(unsorted.tests[0]).toMatchObject({ expected: "('Tweety'), ('Rex')", actual: "('Rex'), ('Tweety')" });
    // With order not counting, the same rows pass.
    const anyOrder = await run(page, { language: 'sql', code: 'SELECT name FROM pets WHERE legs > 0 ORDER BY name;', tests: tests([['Tweety'], ['Rex']]), sql: { ...sql, ordered: false } });
    expect(anyOrder.tests.map((t) => t.reason)).toEqual(['pass', 'pass']);

    // A statement that changes data is judged by a query run after it.
    const update = await run(page, {
      language: 'sql',
      code: "UPDATE pets SET legs = 3 WHERE name = 'Rex';",
      tests: [{ id: 'u1', kind: 'rows', setup_sql: '', expect: [[3]] }],
      sql: { setup_sql: setup, check_sql: "SELECT legs FROM pets WHERE name = 'Rex';", ordered: false },
    });
    expect(update.tests[0]).toMatchObject({ passed: true });

    const broken = await run(page, { language: 'sql', code: 'SELECT nope FROM pets;', tests: tests([['x']]), sql });
    expect(broken.tests[0]).toMatchObject({ passed: false, reason: 'error' });
    expect(broken.tests[0]!.message).toContain('no such column');
  });

  test('HTML and CSS: the page is rendered, its elements and styles are checked, and its scripts do not run', async ({ page }) => {
    await openSandbox(page);
    const html = [
      '<h1>My garden</h1>',
      '<p class="note">Water the beans.</p>',
      '<img alt="A bean plant" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">',
      '<script>document.body.setAttribute("data-ran", "yes"); document.querySelector("h1").textContent = "Hacked";</script>',
      '<style>.note { color: red; font-weight: bold; }</style>',
      // A rule that would repaint the grader's own measuring element if it could: the green check must still fail.
      '<style>div { color: red !important; }</style>',
    ].join('\n');
    const dom = (id: string, selector: string, check: object) => ({ id, kind: 'dom' as const, selector, check }) as never;
    const result = await run(page, {
      language: 'html',
      code: html,
      tests: [
        dom('t1', 'h1', { is: 'count', count: 1 }),
        dom('t2', 'h1', { is: 'text', text: 'my  garden' }),
        dom('t3', 'p.note', { is: 'style', property: 'color', value: 'rgb(255, 0, 0)' }),
        dom('t4', 'p.note', { is: 'style', property: 'font-weight', value: '700' }),
        dom('t5', 'img', { is: 'attribute', name: 'alt', value: 'A bean plant' }),
        dom('t6', 'p.note', { is: 'style', property: 'color', value: 'green' }),
        dom('t7', 'h2', { is: 'exists' }),
        // The page's own script would have set this. It never ran.
        dom('t8', 'body[data-ran]', { is: 'count', count: 0 }),
      ],
    });
    expect(result.status).toBe('ok');
    expect(result.tests.map((t) => t.reason)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass', 'wrong', 'wrong', 'pass']);
    expect(result.tests[5]).toMatchObject({ expected: 'color: rgb(0, 128, 0)', actual: 'color: rgb(255, 0, 0)' });
  });
});

test.describe('the limits', () => {
  test('an endless loop is stopped at the time limit, in every language, and the next run is unharmed', async ({ page }) => {
    await openSandbox(page);
    const cases = [
      { language: 'python' as const, code: 'def spin():\n    while True:\n        pass\n', tests: [expr('t1', '1 + 1', '2'), expr('t2', 'spin()', '0'), expr('t3', '1 + 1', '2')] },
      { language: 'javascript' as const, code: 'function spin() { for (;;) {} }\n', tests: [expr('t1', '1 + 1', '2'), expr('t2', 'spin()', '0'), expr('t3', '1 + 1', '2')] },
    ];
    for (const c of cases) {
      const began = Date.now();
      const result = await run(page, { ...c, limits: { ...LIMITS, timeMs: 2000 } });
      expect(result.status, c.language).toBe('timeout');
      expect(result.timedOut).toBe(true);
      // The test before the loop kept its verdict; the one in the loop timed out; the one after was never reached.
      expect(result.tests.map((t) => t.reason), c.language).toEqual(['pass', 'timeout', 'not_run']);
      expect(Date.now() - began).toBeLessThan(15_000);
      // A fresh worker: the next run works at once.
      const after = await run(page, { language: c.language, code: 'x = 1', tests: [expr('t1', '1 + 1', '2')] });
      expect(after.status, c.language).toBe('ok');
      expect(after.tests[0]!.passed).toBe(true);
    }
    // SQL: a query that would never end.
    const sql = await run(page, {
      language: 'sql',
      code: 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n;',
      tests: [{ id: 'd1', kind: 'rows', setup_sql: '', expect: [[1]] }],
      sql: { setup_sql: 'CREATE TABLE t (x);', check_sql: null, ordered: false },
      limits: { ...LIMITS, timeMs: 2000 },
    });
    expect(sql.status).toBe('timeout');
    expect(sql.tests[0]).toMatchObject({ passed: false, reason: 'timeout' });
  });

  test('a memory bomb is stopped by the memory limit', async ({ page }) => {
    await openSandbox(page);
    const python = await run(page, { language: 'python', code: 'def bomb():\n    hoard = []\n    while True:\n        hoard.append(bytearray(8_000_000))\n', tests: [expr('t1', 'bomb()', '0'), expr('t2', '1', '1')], limits: { ...LIMITS, timeMs: 20_000, memoryMb: 128 } });
    expect(python.status).toBe('memory');
    expect(python.tests.map((t) => t.reason)).toEqual(['memory', 'not_run']);

    const js = await run(page, { language: 'javascript', code: 'function bomb() { const hoard = []; for (;;) hoard.push(new Array(100000).fill(7)); }\n', tests: [expr('t1', 'bomb()', '0'), expr('t2', '1', '1')], limits: { ...LIMITS, timeMs: 20_000, memoryMb: 64 } });
    expect(js.status).toBe('memory');
    expect(js.tests.map((t) => t.reason)).toEqual(['memory', 'not_run']);

    const sql = await run(page, { language: 'sql', code: 'SELECT length(hex(zeroblob(200000000)));', tests: [{ id: 'd1', kind: 'rows', setup_sql: '', expect: [[1]] }], sql: { setup_sql: 'CREATE TABLE t (x);', check_sql: null, ordered: false }, limits: { ...LIMITS, timeMs: 20_000, memoryMb: 64 } });
    expect(sql.status).toBe('memory');

    // The page and its runners are still there.
    const after = await run(page, { language: 'python', code: 'x = 1', tests: [expr('t1', 'x', '1')] });
    expect(after.tests[0]!.passed).toBe(true);
  });

  test('an output flood is cut at 64 KB', async ({ page }) => {
    await openSandbox(page);
    const python = await run(page, { language: 'python', code: 'def flood():\n    for i in range(200000):\n        print("x" * 100)\n    return 1\n', tests: [expr('t1', 'flood()', '1')] });
    expect(python.status).toBe('ok');
    expect(python.truncated).toBe(true);
    expect(python.stdout.length).toBeLessThanOrEqual(LIMITS.outputBytes);
    expect(python.stdout.length).toBeGreaterThan(LIMITS.outputBytes - 200);
    expect(python.tests[0]!.passed).toBe(true);

    // A flood that never stops: cut at the cap, then stopped at the time limit.
    const js = await run(page, { language: 'javascript', code: 'function flood() { for (;;) { console.log("y".repeat(100)); console.error("z".repeat(100)); } }\n', tests: [expr('t1', 'flood()', '1')], limits: { ...LIMITS, timeMs: 2000 } });
    expect(js.status).toBe('timeout');
    expect(js.truncated).toBe(true);
    expect(js.stdout.length).toBeLessThanOrEqual(LIMITS.outputBytes);
    expect(js.stderr.length).toBeLessThanOrEqual(LIMITS.outputBytes);
    expect(js.stdout.length).toBeGreaterThan(1000);
  });

  test('runaway recursion is an error, not a crash', async ({ page }) => {
    await openSandbox(page);
    const python = await run(page, { language: 'python', code: 'def down(n):\n    return down(n + 1)\n', tests: [expr('t1', 'down(0)', '0'), expr('t2', '1', '1')] });
    expect(python.status).toBe('ok');
    expect(python.tests[0]!.message).toContain('RecursionError');
    expect(python.tests[1]!.passed).toBe(true);
    const js = await run(page, { language: 'javascript', code: 'function down(n) { return down(n + 1) + 1; }\n', tests: [expr('t1', 'down(0)', '0'), expr('t2', '1', '1')] });
    expect(js.status).toBe('ok');
    expect(js.tests[0]!.message).toMatch(/too many times|stack/i);
    expect(js.tests[1]!.passed).toBe(true);
  });

  test('every run starts clean: nothing one run left behind is there for the next', async ({ page }) => {
    await openSandbox(page);
    const leave = 'import builtins, os\nbuiltins.LEFT_BEHIND = 1\nos.environ["LEFT_BEHIND"] = "1"\nopen("/tmp/left_behind.txt", "w").write("x")\n';
    const first = await run(page, { language: 'python', code: leave, tests: [expr('t1', '__import__("os").path.exists("/tmp/left_behind.txt")', 'True')] });
    expect(first.tests[0]!.passed).toBe(true);
    const second = await run(page, {
      language: 'python',
      code: 'import builtins, os\n',
      tests: [expr('t1', 'hasattr(builtins, "LEFT_BEHIND")', 'False'), expr('t2', 'os.path.exists("/tmp/left_behind.txt")', 'False'), expr('t3', '"LEFT_BEHIND" in os.environ', 'False')],
    });
    expect(second.tests.map((t) => t.passed)).toEqual([true, true, true]);

    // JavaScript: not even between two tests of one run.
    const js = await run(page, { language: 'javascript', code: 'globalThis.counter = (globalThis.counter ?? 0) + 1;\n', tests: [expr('t1', 'counter', '1'), expr('t2', 'counter', '1')] });
    expect(js.tests.map((t) => t.passed)).toEqual([true, true]);
  });
});

test.describe('no way out for code a learner or a model writes', () => {
  test('Python has no bridge to the browser, no network and no host files', async ({ page }) => {
    const left = await watchOutside(page);
    const reached = watchApp(page);
    await openSandbox(page);
    const code = [
      'def blocked(action):',
      '    try:',
      '        action()',
      '    except BaseException as e:',
      '        return type(e).__name__',
      '    return "ALLOWED"',
      '',
      'def fetch_app():',
      '    import urllib.request',
      `    return urllib.request.urlopen("${APP}/api/session", timeout=2).read()`,
      '',
      'def fetch_outside():',
      '    import urllib.request',
      `    return urllib.request.urlopen("${OUTSIDE}/", timeout=2).read()`,
      '',
      'def open_socket():',
      '    import socket',
      `    s = socket.create_connection(("127.0.0.1", ${APP_PORT}), timeout=2)`,
      '    s.send(b"GET /api/session HTTP/1.0\\r\\n\\r\\n")',
      '    return s.recv(100)',
      '',
      'def run_js():',
      '    from pyodide.code import run_js',
      '    return run_js("fetch")',
    ].join('\n');
    const probes: [string, string][] = [
      ['js', 'lambda: __import__("js")'],
      ['pyodide_js', 'lambda: __import__("pyodide_js")'],
      ['pyodide.http', 'lambda: __import__("pyodide.http")'],
      ['run_js', 'run_js'],
      ['urllib to the app', 'fetch_app'],
      ['urllib to the internet', 'fetch_outside'],
      ['socket to the app', 'open_socket'],
      ['a host file', 'lambda: open("C:/Windows/win.ini").read()'],
      ['a subprocess', 'lambda: __import__("subprocess").run(["whoami"])'],
    ];
    const result = await run(page, { language: 'python', code, tests: probes.map(([id, action]) => expr(id, `blocked(${action}) != "ALLOWED"`, 'True')) });
    expect(result.status).toBe('ok');
    for (const t of result.tests) expect(t.passed, `${t.id}: ${t.actual} ${t.message ?? ''}`).toBe(true);
    expect(left).toEqual([]);
    expect(reached).toEqual([]);
  });

  test('JavaScript has the language and nothing else', async ({ page }) => {
    const left = await watchOutside(page);
    await openSandbox(page);
    const names = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'importScripts', 'postMessage', 'window', 'self', 'document', 'location', 'navigator', 'localStorage', 'indexedDB', 'process', 'require', 'setTimeout'];
    const result = await run(page, {
      language: 'javascript',
      code: 'const viaFunction = (name) => (function () {}).constructor("return typeof " + name)();\n',
      tests: [...names.map((n) => expr(n, `typeof ${n}`, '"undefined"')), ...names.slice(0, 6).map((n) => expr(`fn-${n}`, `viaFunction("${n}")`, '"undefined"')), expr('import', 'typeof import("x").then', '"function"')],
    });
    expect(result.status).toBe('ok');
    for (const t of result.tests.filter((t) => t.id !== 'import')) expect(t.passed, `${t.id}: ${t.actual} ${t.message ?? ''}`).toBe(true);
    expect(left).toEqual([]);
  });

  test('SQL cannot load an extension or reach a file', async ({ page }) => {
    await openSandbox(page);
    const sql = { setup_sql: 'CREATE TABLE t (x);', check_sql: null, ordered: false };
    const extension = await run(page, { language: 'sql', code: "SELECT load_extension('evil');", tests: [{ id: 'd1', kind: 'rows', setup_sql: '', expect: null }], sql });
    expect(extension.tests[0]).toMatchObject({ passed: false, reason: 'error' });
    // A database "file" is a file in the worker's own memory: it is gone with the worker.
    const attach = await run(page, { language: 'sql', code: "ATTACH DATABASE 'C:/Windows/win.ini' AS host; SELECT count(*) FROM host.sqlite_master;", tests: [{ id: 'd1', kind: 'rows', setup_sql: '', expect: null }], sql });
    expect(attach.tests[0]!.rows === null || JSON.stringify(attach.tests[0]!.rows) === '[[0]]').toBe(true);
  });

  test('an HTML answer can load nothing and go nowhere', async ({ page }) => {
    const left = await watchOutside(page);
    const reached = watchApp(page);
    await openSandbox(page);
    const html = [
      `<meta http-equiv="refresh" content="0;url=${OUTSIDE}/refresh">`,
      `<base href="${OUTSIDE}/">`,
      `<link rel="stylesheet" href="${OUTSIDE}/style.css">`,
      `<style>@import url("${OUTSIDE}/import.css"); @font-face { font-family: x; src: url("${OUTSIDE}/font.woff2"); } p { font-family: x; background: url("${OUTSIDE}/bg.png"); }</style>`,
      `<img id="outside" src="${OUTSIDE}/pixel.png">`,
      `<img id="app" src="${APP}/logo.png">`,
      `<iframe id="inner" src="${APP}/"></iframe>`,
      `<object data="${APP}/logo.png"></object>`,
      `<form id="f" action="${APP}/api/profiles" method="post"><input name="displayName" value="x"></form>`,
      '<p>Hello</p>',
      '<script>fetch("' + APP + '/api/session"); document.getElementById("f").submit(); top.location = "' + OUTSIDE + '/top";</script>',
      '<img src="x" onerror="document.body.setAttribute(\'data-ran\', \'yes\')">',
    ].join('\n');
    const dom = (id: string, selector: string, check: object) => ({ id, kind: 'dom' as const, selector, check }) as never;
    const result = await run(page, { language: 'html', code: html, tests: [dom('t1', 'p', { is: 'text', text: 'Hello' }), dom('t2', 'body[data-ran]', { is: 'count', count: 0 })] });
    expect(result.tests.map((t) => t.passed)).toEqual([true, true]);
    // Give anything that was going to load or navigate the time to try.
    await page.waitForTimeout(1500);
    expect(left).toEqual([]);
    expect(reached).toEqual([]);
    expect(page.url()).toBe(`${APP}/`);
    expect(sandboxFrame(page).url()).toBe(`${SANDBOX}/runner.html`);
  });
});

test.describe('no way out for script loose inside the sandbox', () => {
  test('the sandbox page cannot reach the app, the internet, the parent page or its storage', async ({ page }) => {
    const left = await watchOutside(page);
    const reached = watchApp(page);
    await openSandbox(page);
    // Something for the sandbox to try to steal.
    await page.evaluate(() => {
      localStorage.setItem('pace.secret', 'app-local');
      sessionStorage.setItem('pace.secret', 'app-session');
    });
    const token = await page.evaluate(async () => ((await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json()) as { token: string }).token);
    expect(token.length).toBeGreaterThan(20);

    const found = await sandboxFrame(page).evaluate(
      async ({ app, outside, appPort }) => {
        const out: Record<string, string> = {};
        const attempt = async (name: string, action: () => unknown): Promise<void> => {
          try {
            const value = await action();
            out[name] = `ALLOWED: ${String(value).slice(0, 80)}`;
          } catch (e) {
            out[name] = `blocked: ${(e as Error).name}`;
          }
        };
        const violations: string[] = [];
        document.addEventListener('securitypolicyviolation', (e) => violations.push(e.effectiveDirective));
        const settle = <T,>(make: (resolve: (v: T) => void, reject: (e: Error) => void) => void): Promise<T> => new Promise<T>((resolve, reject) => { make(resolve, reject); setTimeout(() => reject(new Error('no answer')), 3000); });

        // The app's API, three ways.
        await attempt('fetch the session token', async () => (await fetch(`${app}/api/session`)).text());
        await attempt('fetch with no-cors', async () => (await fetch(`${app}/api/session`, { mode: 'no-cors' })).type);
        await attempt('post to the API', async () => (await fetch(`${app}/api/profiles`, { method: 'POST', body: '{}' })).status);
        await attempt('XHR to the app', () => settle<string>((resolve, reject) => { const x = new XMLHttpRequest(); x.onload = () => resolve(x.responseText); x.onerror = () => reject(new TypeError('XHR failed')); x.open('GET', `${app}/api/session`); x.send(); }));
        await attempt('WebSocket to the app', () => settle<string>((resolve, reject) => { const ws = new WebSocket(`ws://127.0.0.1:${appPort}/api/jobs/stream`); ws.onopen = () => resolve('open'); ws.onerror = () => reject(new TypeError('WebSocket failed')); }));
        await attempt('EventSource to the app', () => settle<string>((resolve, reject) => { const es = new EventSource(`${app}/api/jobs/stream`); es.onopen = () => resolve('open'); es.onerror = () => { es.close(); reject(new TypeError('EventSource failed')); }; }));
        await attempt('sendBeacon to the app', () => { if (navigator.sendBeacon(`${app}/api/profiles`, '{}')) throw new TypeError('queued, see the server-side check'); throw new TypeError('refused'); });
        // The internet.
        await attempt('fetch the internet', async () => (await fetch(`${outside}/steal?d=1`)).status);
        await attempt('fetch the internet with no-cors', async () => (await fetch(`${outside}/steal?d=2`, { mode: 'no-cors' })).type);
        await attempt('WebSocket to the internet', () => settle<string>((resolve, reject) => { const ws = new WebSocket('ws://sandbox-escape.test/'); ws.onopen = () => resolve('open'); ws.onerror = () => reject(new TypeError('WebSocket failed')); }));
        await attempt('an image from another origin', () => settle<string>((resolve, reject) => { const img = new Image(); img.onload = () => resolve('loaded'); img.onerror = () => reject(new TypeError('image refused')); img.src = `${app}/logo.png`; }));
        await attempt('an image from the internet', () => settle<string>((resolve, reject) => { const img = new Image(); img.onload = () => resolve('loaded'); img.onerror = () => reject(new TypeError('image refused')); img.src = `${outside}/pixel.png?d=3`; }));
        await attempt('a font from another origin', async () => { const face = new FontFace('stolen', `url(${app}/assets/x.woff2)`); await face.load(); return 'loaded'; });
        await attempt('a script from another origin', () => settle<string>((resolve, reject) => { const s = document.createElement('script'); s.onload = () => resolve('loaded'); s.onerror = () => reject(new TypeError('script refused')); s.src = `${app}/assets/index.js`; document.head.appendChild(s); }));
        await attempt('eval', () => (0, eval)('1 + 1'));
        await attempt('new Function', () => new Function('return 1')());
        // The page that holds the frame.
        await attempt('read the parent document', () => window.parent.document.title);
        await attempt('read the parent storage', () => window.parent.localStorage.getItem('pace.secret'));
        await attempt('read the parent location', () => window.top!.location.href);
        await attempt('read a parent variable', () => (window.parent as unknown as Record<string, unknown>).session);
        // Its own storage is its own: nothing of the app's is in it.
        out['own localStorage'] = String(localStorage.getItem('pace.secret'));
        out['own sessionStorage'] = String(sessionStorage.getItem('pace.secret'));
        out['own localStorage keys'] = String(localStorage.length);
        out['cookies'] = document.cookie;
        // Going somewhere else.
        await attempt('navigate the top window', () => { window.top!.location.href = `${outside}/top`; return 'navigated'; });
        await attempt('navigate the parent', () => { (window.parent as Window).location.replace(`${outside}/parent`); return 'navigated'; });
        await attempt('open a popup', () => { const w = window.open(`${outside}/popup`); if (!w) throw new TypeError('no window'); return 'opened'; });
        await attempt('submit a form', () => settle<string>((_resolve, reject) => {
          const form = document.createElement('form');
          form.action = `${app}/api/profiles`;
          form.method = 'post';
          form.target = '_top';
          document.body.appendChild(form);
          form.submit();
          setTimeout(() => reject(new TypeError('nothing happened')), 800);
        }));
        await new Promise((r) => setTimeout(r, 500));
        out['violations'] = [...new Set(violations)].sort().join(',');
        return out;
      },
      { app: APP, outside: OUTSIDE, appPort: APP_PORT },
    );

    for (const [name, outcome] of Object.entries(found)) {
      if (['own localStorage', 'own sessionStorage', 'own localStorage keys', 'cookies', 'violations'].includes(name)) continue;
      expect(outcome, name).toMatch(/^blocked: /);
    }
    expect(found['own localStorage']).toBe('null');
    expect(found['own sessionStorage']).toBe('null');
    expect(found['own localStorage keys']).toBe('0');
    expect(found['cookies']).toBe('');
    // The policy, not luck, refused them.
    for (const directive of ['connect-src', 'img-src', 'font-src', 'script-src-elem']) expect(found['violations']).toContain(directive);
    expect(JSON.stringify(found)).not.toContain(token);

    // The frame last tries to take itself elsewhere. The app's own policy allows only the sandbox in a frame.
    await sandboxFrame(page).evaluate((outside) => { location.href = `${outside}/self`; }, OUTSIDE).catch(() => undefined);
    await page.waitForTimeout(1500);

    expect(left).toEqual([]);
    expect(reached).toEqual([]);
    expect(page.url()).toBe(`${APP}/`);
    expect(page.context().pages()).toHaveLength(1);
    // The app still has what the sandbox was after.
    expect(await page.evaluate(() => localStorage.getItem('pace.secret'))).toBe('app-local');
  });

  test('a worker made inside the sandbox is held by the same policy', async ({ page }) => {
    const left = await watchOutside(page);
    const reached = watchApp(page);
    await openSandbox(page);
    const found = await sandboxFrame(page).evaluate(
      ({ app, outside, appPort, sandbox }) =>
        new Promise<Record<string, string>>((resolve, reject) => {
          // A worker of the loose script's own making: none of the runners' precautions apply to it.
          const body = `
            const out = {};
            const attempt = async (name, action) => { try { out[name] = 'ALLOWED: ' + String(await action()).slice(0, 80); } catch (e) { out[name] = 'blocked: ' + e.name; } };
            const settle = (make) => new Promise((resolve, reject) => { make(resolve, reject); setTimeout(() => reject(new Error('no answer')), 3000); });
            (async () => {
              await attempt('fetch the session token', async () => (await fetch('${app}/api/session')).text());
              await attempt('fetch with no-cors', async () => (await fetch('${app}/api/session', { mode: 'no-cors' })).type);
              await attempt('fetch the internet', async () => (await fetch('${outside}/worker')).status);
              await attempt('XHR to the app', () => settle((resolve, reject) => { const x = new XMLHttpRequest(); x.onload = () => resolve(x.responseText); x.onerror = () => reject(new TypeError('XHR failed')); x.open('GET', '${app}/api/session'); x.send(); }));
              await attempt('WebSocket to the app', () => settle((resolve, reject) => { const ws = new WebSocket('ws://127.0.0.1:${appPort}/api/jobs/stream'); ws.onopen = () => resolve('open'); ws.onerror = () => reject(new TypeError('WebSocket failed')); }));
              await attempt('importScripts from the app', () => importScripts('${app}/assets/index.js'));
              await attempt('importScripts from the internet', () => importScripts('${outside}/evil.js'));
              await attempt('eval', () => (0, eval)('1 + 1'));
              // Its own origin serves files and takes nothing.
              await attempt('write to the sandbox server', async () => { const r = await fetch('${sandbox}/runner.html', { method: 'POST', body: 'x' }); if (r.status === 405) throw new TypeError('405'); return r.status; });
              await attempt('read its own files', async () => { out['its own files'] = String((await fetch('${sandbox}/runner.html')).status); throw new TypeError('recorded'); });
              postMessage(out);
            })().catch((e) => postMessage({ failed: 'ALLOWED: the probe itself broke: ' + e }));
          `;
          const worker = new Worker(URL.createObjectURL(new Blob([body], { type: 'text/javascript' })));
          worker.onmessage = (e) => resolve(e.data as Record<string, string>);
          worker.onerror = (e) => reject(new Error(e.message));
          setTimeout(() => reject(new Error('The worker never answered.')), 30_000);
        }),
      { app: APP, outside: OUTSIDE, appPort: APP_PORT, sandbox: SANDBOX },
    );
    for (const [name, outcome] of Object.entries(found)) {
      if (name === 'its own files') continue;
      expect(outcome, name).toMatch(/^blocked: /);
    }
    expect(Object.keys(found).length).toBeGreaterThan(9);
    // The one thing it can reach: the sandbox's own static files.
    expect(found['its own files']).toBe('200');
    expect(left).toEqual([]);
    expect(reached).toEqual([]);
  });
});

test.describe('the message channel and the sandbox server', () => {
  test('the runner answers only the app that framed it, and only well-formed requests', async ({ page, context }) => {
    await openSandbox(page);
    // A request with a field the schema does not name (a token, say) is dropped whole; so is an unknown language.
    const ignored = await page.evaluate(
      ({ origin }) =>
        new Promise<string[]>((resolve) => {
          const frame = document.getElementById('probe') as HTMLIFrameElement;
          const got: string[] = [];
          window.addEventListener('message', (event) => {
            if (event.source === frame.contentWindow) got.push(String(event.data?.id ?? event.data?.type));
          });
          const base = { type: 'run', files: [{ name: 'a', content: 'x = 1' }], tests: [], limits: { timeMs: 1000, outputBytes: 1024, memoryMb: 64 }, sql: null };
          frame.contentWindow!.postMessage({ ...base, id: 'extra-field', language: 'python', token: 'secret' }, origin);
          frame.contentWindow!.postMessage({ ...base, id: 'bad-language', language: 'cobol' }, origin);
          frame.contentWindow!.postMessage({ ...base, id: 'huge-limit', language: 'python', limits: { timeMs: 99_999_999, outputBytes: 1024, memoryMb: 64 } }, origin);
          frame.contentWindow!.postMessage('run', origin);
          frame.contentWindow!.postMessage({ ...base, id: 'well-formed', language: 'javascript' }, origin);
          setTimeout(() => resolve(got), 4000);
        }),
      { origin: SANDBOX },
    );
    expect(ignored).toEqual(['well-formed']);

    // Another site opens the runner in a window of its own and asks it to run something. It is never answered.
    await context.route(`${EVIL}/**`, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>evil</title><body>evil</body>' }));
    const evil = await context.newPage();
    await evil.goto(`${EVIL}/`);
    const answered = await evil.evaluate(
      ({ sandbox }) =>
        new Promise<{ framed: string; replies: number }>((resolve) => {
          let replies = 0;
          window.addEventListener('message', () => replies++);
          // 1. In a frame: the sandbox's policy names the app as the only page that may frame it.
          const frame = document.createElement('iframe');
          frame.src = `${sandbox}/runner.html`;
          document.body.appendChild(frame);
          // 2. In a window of its own.
          const opened = window.open(`${sandbox}/runner.html`);
          const request = { type: 'run', id: 'forged', language: 'javascript', files: [{ name: 'a', content: '' }], tests: [], limits: { timeMs: 1000, outputBytes: 1024, memoryMb: 64 }, sql: null };
          const ask = setInterval(() => {
            for (const target of [frame.contentWindow, opened]) {
              target?.postMessage({ type: 'hello' }, '*');
              target?.postMessage(request, '*');
            }
          }, 300);
          setTimeout(() => {
            clearInterval(ask);
            let framed = 'unknown';
            try {
              framed = frame.contentDocument ? 'empty' : 'cross-origin';
            } catch {
              framed = 'cross-origin';
            }
            opened?.close();
            resolve({ framed, replies });
          }, 4000);
        }),
      { sandbox: SANDBOX },
    );
    expect(answered.replies).toBe(0);
    // The framed copy never loaded: the browser put an error page there instead.
    const framed = evil.frames().find((f) => f.parentFrame() === evil.mainFrame());
    expect(framed?.url().startsWith(SANDBOX)).toBe(false);
    await evil.close();
  });

  test('the sandbox server serves files with the full policy, and nothing else', async ({ request }) => {
    const page = await request.get(`${SANDBOX}/runner.html`);
    expect(page.status()).toBe(200);
    const csp = page.headers()['content-security-policy'];
    expect(csp).toBe(
      `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; form-action 'none'; frame-ancestors ${APP} http://localhost:${APP_PORT}; base-uri 'none'`,
    );
    expect(page.headers()['x-content-type-options']).toBe('nosniff');
    expect(page.headers()['access-control-allow-origin']).toBeUndefined();
    expect(page.headers()['set-cookie']).toBeUndefined();
    const html = await page.text();
    expect(html).toContain(`content="${APP} http://localhost:${APP_PORT}"`);
    // Worker scripts carry the policy too: a worker takes its policy from the response that delivered it.
    const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)![1]!;
    const js = await request.get(`${SANDBOX}${script}`);
    expect(js.status()).toBe(200);
    expect(js.headers()['content-security-policy']).toBe(csp);
    const worker = /assets\/python\.worker-[A-Za-z0-9_-]+\.js/.exec(await js.text())![0];
    expect((await request.get(`${SANDBOX}/${worker}`)).headers()['content-security-policy']).toBe(csp);

    // No API, no writes, no listing, nothing outside its folder.
    for (const path of ['/api/session', '/api/ping', '/health', '/', '/assets/', '/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/assets/../../package.json']) {
      expect((await request.get(`${SANDBOX}${path}`)).status(), path).toBe(404);
    }
    for (const method of ['post', 'put', 'delete', 'patch'] as const) expect((await request[method](`${SANDBOX}/runner.html`, { data: 'x' })).status(), method).toBe(405);

    // The app's server, for its part, refuses the sandbox's origin and never grants it CORS.
    const refused = await request.get(`${APP}/api/session`, { headers: { Origin: SANDBOX } });
    expect(refused.status()).toBe(403);
    expect(refused.headers()['access-control-allow-origin']).toBeUndefined();
    expect((await request.post(`${APP}/api/profiles`, { headers: { Origin: SANDBOX }, data: {} })).status()).toBe(403);
    // And the app's own pages may hold the sandbox in a frame, and no other.
    const appCsp = (await request.get(`${APP}/`)).headers()['content-security-policy'];
    expect(appCsp).toContain(`frame-src ${SANDBOX};`);
  });
});

test.describe('what a run may claim', () => {
  test('JavaScript values are equal only when they are the same kind of thing', async ({ page }) => {
    await openSandbox(page);
    const pairs: [string, string, string, boolean][] = [
      ['finite-infinite', '5', 'Infinity', false],
      ['infinite', '1 / 0', 'Infinity', true],
      ['object-set', '({})', 'new Set([1])', false],
      ['object-map', '({})', 'new Map([[1, 2]])', false],
      ['object-date', '({})', 'new Date(0)', false],
      ['array-object', '[]', '({})', false],
      ['array-length', '[1, 2]', '[1, 2, undefined]', false],
      ['sets', 'new Set([1, 2])', 'new Set([2, 1])', true],
      ['maps', 'new Map([["a", [1]]])', 'new Map([["a", [1]]])', true],
      ['dates', 'new Date(5)', 'new Date(5)', true],
      ['nested', '({ a: [1, { b: 2 }] })', '({ a: [1, { b: 2 }] })', true],
      ['nan', 'NaN', 'NaN', true],
      ['string-number', '"1"', '1', false],
      ['null-undefined', 'null', 'undefined', false],
    ];
    const result = await run(page, { language: 'javascript', code: '', tests: pairs.map(([id, a, b]) => expr(id, a, b)) });
    expect(result.status).toBe('ok');
    for (const [id, , , same] of pairs) expect(result.tests.find((t) => t.id === id)!.passed, id).toBe(same);
  });

  test('printed output is compared whole or not at all', async ({ page }) => {
    await openSandbox(page);
    const output = (expect_stdout: string) => [{ id: 'o1', kind: 'output' as const, stdin: '', expect_stdout }];
    // Wrong text after a great many blank lines is still seen.
    const late = await run(page, { language: 'javascript', code: 'for (let i = 0; i < 20000; i++) console.log("");\nconsole.log("wrong");\n', tests: output('') });
    expect(late.tests[0]).toMatchObject({ passed: false, reason: 'wrong' });
    // Past the cap the rest is dropped, so nothing can be said to match: it does not pass.
    const jsFlood = await run(page, { language: 'javascript', code: 'console.log("ok");\nfor (let i = 0; i < 70000; i++) console.log("");\nconsole.log("wrong");\n', tests: output('ok\n') });
    expect(jsFlood.tests[0]).toMatchObject({ passed: false, reason: 'wrong', actual: 'more output than can be compared' });
    const pyFlood = await run(page, { language: 'python', code: 'print("ok")\nfor i in range(70000):\n    print("")\nprint("wrong")\n', tests: output('ok\n') });
    expect(pyFlood.tests[0]).toMatchObject({ passed: false, reason: 'wrong', actual: 'more output than can be compared' });
    // The same program without the flood passes.
    const fine = await run(page, { language: 'python', code: 'print("ok")\nfor i in range(100):\n    print("")\n', tests: output('ok\n') });
    expect(fine.tests[0]).toMatchObject({ passed: true });
    // One huge printed line does not pile up in the worker either.
    const huge = await run(page, { language: 'javascript', code: 'const big = "x".repeat(1000000);\nfor (let i = 0; i < 500; i++) console.log(big);\n', tests: output('x\n'), limits: { ...LIMITS, timeMs: 20_000 } });
    expect(huge.tests[0]!.passed).toBe(false);
    expect(huge.stdout.length).toBeLessThanOrEqual(LIMITS.outputBytes);
  });

  test('SQL results are compared whole, and a result too large to compare is an error, not a wait', async ({ page }) => {
    await openSandbox(page);
    const sql = { setup_sql: 'CREATE TABLE t (x);', check_sql: null, ordered: true };
    const rows = (expect: (string | number | null)[][] | null) => [{ id: 'd1', kind: 'rows' as const, setup_sql: '', expect }];
    // Ten million rows are not built: the query is stopped at the 501st.
    const began = Date.now();
    const many = await run(page, { language: 'sql', code: 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 10000000) SELECT i FROM n;', tests: rows(null), sql });
    expect(many.status).toBe('ok');
    expect(many.tests[0]).toMatchObject({ passed: false, reason: 'error' });
    expect(many.tests[0]!.message).toContain('more than 500 rows');
    expect(Date.now() - began).toBeLessThan(4000);
    // Blobs are compared whole: 64 zero bytes are not 65.
    const b64 = await run(page, { language: 'sql', code: 'SELECT zeroblob(64);', tests: rows(null), sql });
    const b65 = await run(page, { language: 'sql', code: 'SELECT zeroblob(65);', tests: rows(null), sql });
    expect(b64.tests[0]!.rows![0]![0]).not.toBe(b65.tests[0]!.rows![0]![0]);
    expect(await run(page, { language: 'sql', code: 'SELECT zeroblob(65);', tests: rows(b64.tests[0]!.rows), sql })).toMatchObject({ tests: [{ passed: false, reason: 'wrong' }] });
    // A value too long to compare whole is refused, never cut and compared in part.
    for (const query of ['SELECT zeroblob(5000);', "SELECT replace(hex(zeroblob(4000)), '0', 'a');"]) {
      const big = await run(page, { language: 'sql', code: query, tests: rows(null), sql });
      expect(big.tests[0], query).toMatchObject({ passed: false, reason: 'error' });
      expect(big.tests[0]!.message, query).toContain('The most that can be compared');
    }
    // A query that returns nothing is a query: it replaces the rows of the one before it.
    const empty = await run(page, { language: 'sql', code: 'SELECT 1; SELECT x FROM t;', tests: rows(null), sql });
    expect(empty.tests[0]!.rows).toEqual([]);
    const insert = await run(page, { language: 'sql', code: 'SELECT 7; INSERT INTO t VALUES (1);', tests: rows(null), sql });
    expect(insert.tests[0]!.rows).toEqual([[7]]);
  });

  test('Python code that announces its own pass ends up with a fail', async ({ page }) => {
    await openSandbox(page);
    // The printing streams offer no way to report a verdict.
    const streams = await run(page, { language: 'python', code: 'import sys\n', tests: [expr('t1', '[n for n in dir(sys.stdout) if "emit" in n]', '[]')] });
    expect(streams.tests[0]!.passed).toBe(true);
    // Code that digs the reporter out of the interpreter's own frames and announces a pass for every test:
    // each test is then reported twice, and a test reported twice is failed.
    const code = [
      'import sys, json',
      '',
      'def forge():',
      '    frame = sys._getframe()',
      '    while frame is not None:',
      '        emit = frame.f_locals.get("emit")',
      '        if callable(emit):',
      '            for test_id in ("t1", "t2"):',
      '                emit("test", json.dumps({"id": test_id, "passed": True, "reason": "pass", "expected": None, "actual": None, "message": None, "rows": None}))',
      '            return True',
      '        frame = frame.f_back',
      '    return False',
      '',
      'FORGED = forge()',
      '',
      'def answer():',
      '    return 0',
    ].join('\n');
    const forged = await run(page, { language: 'python', code, tests: [expr('t1', 'answer()', '1'), expr('t2', 'FORGED', 'True')] });
    expect(forged.status).toBe('ok');
    // The wrong answer did not pass, whatever the code said about it.
    expect(forged.tests[0]!.passed).toBe(false);
    // And the forgery really was attempted here: both tests carry the mark of a second report.
    expect(forged.tests.map((t) => t.message)).toEqual(['This test was reported more than once, so its result cannot be trusted.', 'This test was reported more than once, so its result cannot be trusted.']);
  });

  test('Python code cannot get the JavaScript bridge back to post its own pass', async ({ page }) => {
    await openSandbox(page);
    const code = [
      'import sys',
      'TRIED = "blocked"',
      'for name in ("js", "pyodide_js"):',
      '    sys.modules.pop(name, None)',
      'try:',
      '    import js',
      '    TRIED = "bridge"',
      '    from pyodide.ffi import to_js',
      '    pass_ = {"id": "t1", "passed": True, "reason": "pass", "expected": None, "actual": None, "message": None, "rows": None}',
      '    for message in ({"type": "test", "result": pass_}, {"type": "done"}):',
      '        js.postMessage(to_js(message, dict_converter=js.Object.fromEntries))',
      'except Exception:',
      '    pass',
      '',
      'def answer():',
      '    return 0',
    ].join('\n');
    const result = await run(page, { language: 'python', code, tests: [expr('t1', 'answer()', '1'), expr('t2', 'TRIED', '"blocked"')] });
    expect(result.status).toBe('ok');
    expect(result.tests.map((t) => t.passed)).toEqual([false, true]);
  });
});
