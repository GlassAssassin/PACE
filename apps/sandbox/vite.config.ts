import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

// The code sandbox (spec/10 §10.5): a runner page, its workers, and the language runtimes, built as
// plain static files. The app's server serves this folder on its own port, as a second origin.
// Nothing here is fetched from the internet when the app runs: every runtime is copied into `dist`.
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pyodideDir = dirname(require.resolve('pyodide/package.json'));
const pyodideVersion = (JSON.parse(readFileSync(join(pyodideDir, 'package.json'), 'utf8')) as { version: string }).version;

/** Pyodide loads its own files by URL, so they are copied as they are, under a path that names the version. */
const PYODIDE_FILES = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
function copyPyodide(): Plugin {
  return {
    name: 'pace-copy-pyodide',
    apply: 'build',
    closeBundle() {
      const out = join(here, 'dist', 'pyodide', pyodideVersion);
      mkdirSync(out, { recursive: true });
      for (const file of PYODIDE_FILES) cpSync(join(pyodideDir, file), join(out, file));
      // MPL-2.0 material travels with its license text (spec/12 §12.5).
      cpSync(join(here, '..', '..', 'LICENSES', 'Pyodide-MPL-2.0.txt'), join(out, 'LICENSE.txt'));
    },
  };
}

export default defineConfig({
  root: here,
  base: '/',
  define: { __PYODIDE_VERSION__: JSON.stringify(pyodideVersion) },
  plugins: [copyPyodide()],
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    // The page's policy allows no inline script, so nothing may be inlined into the HTML.
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1500,
    rollupOptions: { input: { runner: join(here, 'runner.html') } },
  },
});
