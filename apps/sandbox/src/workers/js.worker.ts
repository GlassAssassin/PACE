// The JavaScript and TypeScript runner: QuickJS compiled to WebAssembly, inside a worker
// (spec/10 §10.5: "JavaScript for grading runs in quickjs-emscripten: memory limit, deadline
// interrupt, stack limit and no host access"). The code under test never touches the browser's own
// JavaScript engine: it runs in an interpreter that has the language and nothing else. The only
// thing it can reach on the outside is one function that takes a line of printed text.
//
// TypeScript has its types stripped with Sucrase first. Types are not checked.
//
// A level's project of several files is run as ES modules (`runProject`): the entry file is
// evaluated as a module, and an `import` in it is answered by QuickJS's own module system from the
// files of that hand-in and from nowhere else. The loader below is the only source of a module:
// there is no file system and no network to fall back on. Every other run is one file, evaluated
// exactly as it always was.
import { resolveProjectImport, type RunRequest, type RunTest, type TestResult } from '@pace/core/code';
import releaseSync from '@jitl/quickjs-wasmfile-release-sync';
import wasmUrl from '@jitl/quickjs-wasmfile-release-sync/wasm?url';
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSContext, type QuickJSHandle, type QuickJSRuntime, type QuickJSWASMModule } from 'quickjs-emscripten-core';
import { transform } from 'sucrase';
import { CappedStream, clip, installMemoryCap, lockDown, normalOutput, post, setMemoryLimit, verdict, type ProjectRun } from './guard';

installMemoryCap();

const STACK_BYTES = 512 * 1024;
/** The interpreter's own heap limit. The worker-wide cap in `guard.ts` backs it up. */
const VM_HEAP_FRACTION = 0.5;

const boot: Promise<QuickJSWASMModule> = newQuickJSWASMModuleFromVariant(newVariant(releaseSync, { wasmLocation: wasmUrl }));
boot.then(
  () => post({ type: 'ready' }),
  (e: unknown) => post({ type: 'fatal', message: e instanceof Error ? e.message : String(e) }),
);

/** Defined inside the interpreter before the code under test: printing, and how values are compared and shown. */
const PRELUDE = `
(() => {
  const show = (v, depth = 0) => {
    if (typeof v === 'string') return JSON.stringify(v);
    if (typeof v === 'bigint') return String(v) + 'n';
    if (typeof v === 'function') return '[function ' + (v.name || 'anonymous') + ']';
    if (typeof v === 'symbol' || v === undefined || v === null || typeof v !== 'object') return String(v);
    if (depth > 4) return '…';
    if (Array.isArray(v)) return '[' + v.map((x) => show(x, depth + 1)).join(', ') + ']';
    if (v instanceof Map) return 'Map {' + [...v].map(([k, x]) => show(k, depth + 1) + ' => ' + show(x, depth + 1)).join(', ') + '}';
    if (v instanceof Set) return 'Set {' + [...v].map((x) => show(x, depth + 1)).join(', ') + '}';
    if (v instanceof Error) return v.name + ': ' + v.message;
    return '{' + Object.keys(v).map((k) => k + ': ' + show(v[k], depth + 1)).join(', ') + '}';
  };
  const same = (a, b, depth = 0) => {
    if (Object.is(a, b)) return true;
    if (typeof a === 'number' && typeof b === 'number') return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || depth > 50) return false;
    // Two objects are compared only when they are the same kind of thing: a plain object never equals a Set, a Map or a Date.
    if (Object.prototype.toString.call(a) !== Object.prototype.toString.call(b) || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    if (Array.isArray(a) && a.length !== b.length) return false;
    if (a instanceof Map && b instanceof Map) return a.size === b.size && [...a].every(([k, x]) => b.has(k) && same(x, b.get(k), depth + 1));
    if (a instanceof Set && b instanceof Set) return a.size === b.size && [...a].every((x) => b.has(x));
    if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
    const [ka, kb] = [Object.keys(a), Object.keys(b)];
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k], depth + 1));
  };
  const out = globalThis.__pace_out;
  delete globalThis.__pace_out;
  const print = (stream) => (...args) => out(stream, args.map((x) => (typeof x === 'string' ? x : show(x))).join(' '));
  globalThis.console = { log: print('stdout'), info: print('stdout'), debug: print('stdout'), warn: print('stderr'), error: print('stderr') };
  Object.defineProperty(globalThis, '__pace', { value: Object.freeze({ show, same }), writable: false, configurable: false, enumerable: false });
})();
`;

class Stopped extends Error {
  constructor(readonly why: 'timeout' | 'memory') {
    super(why);
  }
}

interface VmError {
  name?: string;
  message?: string;
  stack?: string;
}

/** Where in the project's own files an error came from, from the interpreter's own trace: " (helpers.js, line 3)", or nothing. */
function whereInProject(dumped: unknown, names: ReadonlySet<string>): string {
  const stack = String((dumped as VmError | null)?.stack ?? '');
  for (const m of stack.matchAll(/([A-Za-z][A-Za-z0-9_]*\.[a-z]+):(\d+)/g)) {
    if (names.has(m[1]!)) return ` (${m[1]}, line ${m[2]})`;
  }
  return '';
}

function describeError(dumped: unknown): string {
  const e = (typeof dumped === 'object' && dumped !== null ? dumped : { message: String(dumped) }) as VmError;
  const name = e.name ?? 'Error';
  const message = e.message ?? '';
  if (/stack overflow/i.test(message)) return 'The code called itself too many times (stack overflow).';
  return clip(message ? `${name}: ${message}` : name);
}

self.onmessage = async (event: MessageEvent<{ type: 'run'; request: RunRequest; project?: ProjectRun }>) => {
  const { request, project } = event.data;
  let quickjs: QuickJSWASMModule;
  try {
    quickjs = await boot;
  } catch {
    return; // Already reported as fatal.
  }
  lockDown();
  setMemoryLimit(request.limits.memoryMb, () => post({ type: 'memory' }));
  post({ type: 'started' });

  const stdout = new CappedStream('stdout', request.limits.outputBytes);
  const stderr = new CappedStream('stderr', request.limits.outputBytes);
  const deadline = Date.now() + request.limits.timeMs;
  let source = request.files[0]?.content ?? '';
  let broken: string | null = null;
  // (A project's files are each stripped by themselves, in `runProject`.)
  if (request.language === 'typescript' && !project) {
    try {
      source = transform(source, { transforms: ['typescript'], disableESTransforms: true }).code;
    } catch (e) {
      broken = clip(`SyntaxError: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  let runtime: QuickJSRuntime | null = null;
  let stopped: 'timeout' | 'memory' | null = null;
  /** What the test being run has printed, for `output` tests: kept up to the output cap, and no further. */
  let printed: string[] = [];
  let printedRoom = 0;
  let printedOverflow = false;

  /** Runs code in the interpreter and returns its value as plain data; throws what it threw. */
  const evaluate = (vm: QuickJSContext, code: string, file: string, read = true): unknown => {
    const result = vm.evalCode(code, file);
    if (result.error) {
      const dumped = vm.dump(result.error) as unknown;
      result.error.dispose();
      if (Date.now() >= deadline) throw new Stopped('timeout');
      if (/out of memory/i.test(String((dumped as VmError)?.message ?? dumped))) throw new Stopped('memory');
      throw new Error(describeError(dumped));
    }
    // A learner's script may end in a promise (`main();` of an async function, or a `.then(...)`). Reading that as
    // plain data fails in the interpreter's binding, and nothing uses the value of a script: only a test's own
    // expression is read.
    if (!read) {
      result.value.dispose();
      return undefined;
    }
    const value = vm.dump(result.value) as unknown;
    result.value.dispose();
    return value;
  };

  /**
   * A program is over when nothing is left to run, as it is wherever JavaScript runs. So every job that is waiting is
   * run, a batch at a time and under the same deadline: the callbacks of promises (`Promise.resolve().then(...)`,
   * an `async` function that was called), which would otherwise never print what they print. Throws what one threw.
   */
  const runPendingJobs = (): void => {
    while (runtime!.hasPendingJob()) {
      if (Date.now() >= deadline) throw new Stopped('timeout');
      const jobs = runtime!.executePendingJobs(200);
      if (jobs.error) {
        const dumped = jobs.error.context.dump(jobs.error) as unknown;
        jobs.error.dispose();
        if (Date.now() >= deadline) throw new Stopped('timeout');
        if (/out of memory/i.test(String((dumped as VmError)?.message ?? dumped))) throw new Stopped('memory');
        throw new Error(describeError(dumped));
      }
    }
    // A step cut off by the time limit leaves nothing waiting, which is not the same as having ended.
    if (Date.now() >= deadline) throw new Stopped('timeout');
  };

  const runTest = (test: RunTest): TestResult => {
    if (test.kind !== 'expression' && test.kind !== 'output') return verdict(test.id, { reason: 'error', message: 'This kind of test cannot be run for JavaScript.' });
    if (broken) return verdict(test.id, { reason: 'error', message: broken });
    // A context of its own for every test: globals one test sets are gone before the next.
    const vm = runtime!.newContext();
    printed = [];
    printedRoom = request.limits.outputBytes;
    printedOverflow = false;
    try {
      const out = vm.newFunction('__pace_out', (streamHandle: QuickJSHandle, textHandle: QuickJSHandle) => {
        const text = `${vm.getString(textHandle)}\n`;
        if (vm.getString(streamHandle) === 'stderr') stderr.write(text);
        else {
          stdout.write(text);
          if (text.length <= printedRoom) {
            printed.push(text);
            printedRoom -= text.length;
          } else {
            if (printedRoom > 0) printed.push(text.slice(0, printedRoom));
            printedRoom = 0;
            printedOverflow = true;
          }
        }
      });
      vm.setProp(vm.global, '__pace_out', out);
      out.dispose();
      evaluate(vm, PRELUDE, 'prelude.js', false);
      evaluate(vm, source, request.files[0]?.name ?? 'solution.js', false);
      // What the code left waiting runs before anything is compared: a line printed from a promise is part of the output.
      runPendingJobs();
      if (test.kind === 'output') {
        const [expected, actual] = [normalOutput(test.expect_stdout), normalOutput(printed.join(''))];
        // More was printed than is kept. What was dropped cannot be compared, so this cannot pass.
        if (printedOverflow) return verdict(test.id, { reason: 'wrong', expected: clip(JSON.stringify(expected)), actual: 'more output than can be compared' });
        return actual === expected ? verdict(test.id, { reason: 'pass' }) : verdict(test.id, { reason: 'wrong', expected: clip(JSON.stringify(expected)), actual: clip(JSON.stringify(actual)) });
      }
      // The test's two expressions are evaluated inside the interpreter, next to the code they exercise.
      const compared = evaluate(
        vm,
        `(() => { const actual = (\n${test.expr}\n); const expected = (\n${test.expect}\n); return JSON.stringify({ same: __pace.same(actual, expected), actual: __pace.show(actual), expected: __pace.show(expected) }); })()`,
        'test.js',
      );
      const outcome = JSON.parse(String(compared)) as { same: boolean; actual: string; expected: string };
      return outcome.same ? verdict(test.id, { reason: 'pass' }) : verdict(test.id, { reason: 'wrong', expected: clip(outcome.expected), actual: clip(outcome.actual) });
    } catch (e) {
      if (e instanceof Stopped) {
        stopped = e.why;
        return verdict(test.id, { reason: e.why });
      }
      return verdict(test.id, { reason: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      vm.dispose();
    }
  };

  /**
   * Runs a project of several files: the entry file as an ES module, with the other files there for
   * it to import. The result says only how the run ended; what it printed has gone to the streams.
   */
  const runProject = (test: RunTest, files: ProjectRun): TestResult => {
    const language = request.language === 'typescript' ? 'typescript' : 'javascript';
    const sources = new Map<string, string>();
    for (const f of files.files) {
      let code = f.content;
      if (language === 'typescript') {
        try {
          code = transform(code, { transforms: ['typescript'], disableESTransforms: true }).code;
        } catch (e) {
          return verdict(test.id, { reason: 'error', message: clip(`SyntaxError in ${f.name}: ${e instanceof Error ? e.message : String(e)}`) });
        }
      }
      sources.set(f.name, code);
    }
    const names: ReadonlySet<string> = new Set(sources.keys());
    // The only place a module can come from: the files of this hand-in, by name.
    runtime!.setModuleLoader(
      (name) => {
        const code = sources.get(name);
        if (code !== undefined) return code;
        // Not a file of the project: refused here, in words that say what can be imported.
        const found = resolveProjectImport(name, names, language);
        return { error: 'error' in found ? found.error : new Error(`There is no file "${clip(name, 80)}" in this project.`) };
      },
      // An import that names no file of the project is passed on as it was written, so that the loader above refuses it.
      (_base, requested) => {
        const found = resolveProjectImport(requested, names, language);
        return 'value' in found ? found.value : requested;
      },
    );
    const vm = runtime!.newContext();
    /** Throws what the interpreter threw, in words, with the file and line when the trace names one of the project's files. */
    const raise = (dumped: unknown): never => {
      if (Date.now() >= deadline) throw new Stopped('timeout');
      if (/out of memory/i.test(String((dumped as VmError)?.message ?? dumped))) throw new Stopped('memory');
      throw new Error(`${describeError(dumped)}${whereInProject(dumped, names)}`);
    };
    try {
      const out = vm.newFunction('__pace_out', (streamHandle: QuickJSHandle, textHandle: QuickJSHandle) => {
        const text = `${vm.getString(textHandle)}\n`;
        if (vm.getString(streamHandle) === 'stderr') stderr.write(text);
        else stdout.write(text);
      });
      vm.setProp(vm.global, '__pace_out', out);
      out.dispose();
      evaluate(vm, PRELUDE, 'prelude.js');
      const result = vm.evalCode(sources.get(files.entry) ?? '', files.entry, { type: 'module' });
      if (result.error) {
        const dumped = vm.dump(result.error) as unknown;
        result.error.dispose();
        return raise(dumped);
      }
      const value = result.value;
      try {
        // A program is over when nothing is left to run, as it is wherever JavaScript runs. So every job that is waiting is
        // run first, a batch at a time and under the same deadline: the steps of a module that awaits, and the callbacks of
        // promises that nothing awaits (`Promise.resolve().then(...)`), which would otherwise never print what they print.
        while (runtime!.hasPendingJob()) {
          if (Date.now() >= deadline) throw new Stopped('timeout');
          const jobs = runtime!.executePendingJobs(200);
          if (jobs.error) {
            const dumped = jobs.error.context.dump(jobs.error) as unknown;
            jobs.error.dispose();
            return raise(dumped);
          }
        }
        // A step cut off by the time limit leaves nothing waiting, which is not the same as having ended.
        if (Date.now() >= deadline) throw new Stopped('timeout');
        // A module's evaluation may hand back a promise (the engine's own way of running modules, and top-level `await`).
        const state = vm.getPromiseState(value);
        if (state.type === 'rejected') {
          const dumped = vm.dump(state.error) as unknown;
          state.error.dispose();
          return raise(dumped);
        }
        if (state.type === 'pending') throw new Error('The program ended while it was still waiting for something (an `await` that never finished).');
        if (!state.notAPromise) state.value.dispose();
      } finally {
        value.dispose();
      }
      return verdict(test.id, { reason: 'pass' });
    } catch (e) {
      if (e instanceof Stopped) {
        stopped = e.why;
        return verdict(test.id, { reason: e.why });
      }
      return verdict(test.id, { reason: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      vm.dispose();
    }
  };

  try {
    runtime = quickjs.newRuntime();
    runtime.setMemoryLimit(Math.floor(request.limits.memoryMb * 1024 * 1024 * VM_HEAP_FRACTION));
    runtime.setMaxStackSize(STACK_BYTES);
    runtime.setInterruptHandler(() => Date.now() >= deadline);
    for (const test of request.tests) {
      if (stopped) {
        post({ type: 'test', result: verdict(test.id, { reason: 'not_run' }) });
        continue;
      }
      const result = project ? runProject(test, project) : runTest(test);
      stdout.flush();
      stderr.flush();
      post({ type: 'test', result });
    }
    stdout.flush();
    stderr.flush();
    if (stopped === 'timeout') post({ type: 'timeout' });
    else if (stopped === 'memory') post({ type: 'memory' });
    post({ type: 'done' });
  } catch (e) {
    post({ type: 'fatal', message: e instanceof Error ? e.message : String(e) });
  }
};
