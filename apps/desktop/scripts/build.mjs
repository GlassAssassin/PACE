// Builds the shell's own code into one file, `dist/main.cjs`. Electron itself is the only thing left
// outside it, so the installed app's shell has no node_modules folder at all.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

await build({
  entryPoints: [here('../src/main.ts')],
  outfile: here('../dist/main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  legalComments: 'none',
  logLevel: 'warning',
});
console.log('Built the shell: apps/desktop/dist/main.cjs');
