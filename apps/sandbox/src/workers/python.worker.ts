// The Python runner: Pyodide in a module worker (spec/10 §10.5). One worker makes one run and is
// then terminated by the page, so every run starts from a clean interpreter.
import type { RunRequest, TestResult } from '@pace/core/code';
import type { PyodideInterface } from 'pyodide';
import { installMemoryCap, lockDown, post, setMemoryLimit, verdict, type ProjectRun } from './guard';
import { PYTHON_HARNESS } from './pythonHarness';

installMemoryCap();

const base = `/pyodide/${__PYODIDE_VERSION__}/`;
const boot: Promise<PyodideInterface> = (async () => {
  // Pyodide is served by the sandbox itself, as the files it ships. Nothing comes from a CDN.
  const { loadPyodide } = (await import(/* @vite-ignore */ `${base}pyodide.mjs`)) as typeof import('pyodide');
  const py = await loadPyodide({ indexURL: base });
  py.runPython(PYTHON_HARNESS);
  return py;
})();
boot.then(
  () => post({ type: 'ready' }),
  (e: unknown) => post({ type: 'fatal', message: e instanceof Error ? e.message : String(e) }),
);

self.onmessage = async (event: MessageEvent<{ type: 'run'; request: RunRequest; project?: ProjectRun }>) => {
  const { request, project } = event.data;
  let py: PyodideInterface;
  try {
    py = await boot;
  } catch {
    return; // Already reported as fatal.
  }
  // From here on the code is untrusted: no network, no storage, and a cap on the heap.
  lockDown();
  setMemoryLimit(request.limits.memoryMb, () => post({ type: 'memory' }));
  post({ type: 'started' });
  const emit = (kind: string, json: string): void => {
    const data = JSON.parse(json) as Record<string, unknown>;
    if (kind === 'out') post({ type: 'out', stream: data.stream === 'stderr' ? 'stderr' : 'stdout', text: String(data.text ?? '') });
    else if (kind === 'truncated') post({ type: 'truncated' });
    else if (kind === 'test') post({ type: 'test', result: data as unknown as TestResult });
  };
  try {
    const run = py.globals.get('__pace_run') as (spec: string, emit: (kind: string, json: string) => void) => void;
    const tests = request.tests.filter((t) => t.kind === 'expression' || t.kind === 'output');
    // A project of several files: every file goes to the interpreter, which writes them side by side and starts in the entry file.
    run(JSON.stringify({ source: request.files[0]?.content ?? '', tests, outputBytes: request.limits.outputBytes, ...(project ? { project } : {}) }), emit);
    // A test of a kind Python has no runner for is reported, never skipped in silence.
    for (const t of request.tests) {
      if (t.kind !== 'expression' && t.kind !== 'output') post({ type: 'test', result: verdict(t.id, { reason: 'error', message: 'This kind of test cannot be run for Python.' }) });
    }
    post({ type: 'done' });
  } catch (e) {
    // The harness itself failed: nothing trustworthy can be said about the code.
    post({ type: 'fatal', message: e instanceof Error ? e.message : String(e) });
  }
};
