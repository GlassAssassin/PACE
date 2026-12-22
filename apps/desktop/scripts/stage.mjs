// Lays out everything the installed app carries besides its shell, in `dist/stage/pace`:
//
//   package.json        the app's name and version
//   pace.ico            the icon
//   node/               the Node runtime the server runs on, with its license
//   server/main.mjs     the server, built into one file
//   server/pdfChild.mjs the reading of a PDF, which the server runs in a process of its own
//   server/node_modules the few packages that cannot be built in: the native ones and the stroke data
//   web/  sandbox/      the built web app and code sandbox
//   runtime-prompts/    the prompts
//   migrations/         the database migrations
//   licenses/           the project's license and the third-party notices
//
// `apps/server/src/layout.ts` reads this layout; `apps/desktop/src/layout.ts` finds it.
// The Node runtime that is copied is the one running this script, so the native modules, which were
// built for it when the project was installed, fit it exactly.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const out = fileURLToPath(new URL('../dist/stage/pace', import.meta.url));
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const [major] = process.versions.node.split('.').map(Number);
if (major !== 24) fail(`The package is built with Node 24 (this is ${process.versions.node}). Put the project's own Node first on the PATH.`);
if (process.platform !== 'win32' || process.arch !== 'x64') fail('The package is built on, and for, 64-bit Windows. Nothing else has been tried.');
for (const [path, what] of [
  [join(root, 'apps', 'web', 'dist', 'index.html'), 'The web app'],
  [join(root, 'apps', 'sandbox', 'dist', 'runner.html'), 'The code sandbox'],
]) {
  if (!existsSync(path)) fail(`${what} has not been built yet. Run "pnpm build" first (or "pnpm package", which does).`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// ---- The server, as one file ----
/** Loaded at run time from node_modules beside the server: native code, or data read file by file. */
const RUNTIME_PACKAGES = [
  { name: 'better-sqlite3', from: 'packages/db' },
  { name: 'sharp', from: 'apps/server' },
  { name: '@open-spaced-repetition/binding', from: 'apps/server' },
  { name: 'hanzi-writer-data', from: 'packages/core' },
  { name: '@k1low/hanzi-writer-data-jp', from: 'packages/core' },
  // The PDF reader (Phase 6, Part 6c). Loaded on first use; it finds its own worker and character maps beside itself.
  { name: 'pdfjs-dist', from: 'apps/server' },
];
/**
 * The export code asks for one part of drizzle-orm by name while it runs, through the database
 * package (`apps/server/src/portability.ts`: `createRequire(import.meta.resolve('@pace/db'))`). The
 * server's own copy of drizzle-orm is built into its one file, where a name cannot find it. So a second
 * copy goes beside the server, with a `@pace/db` that is only a signpost to it. From source the same
 * thing happens: that line loads drizzle-orm's `require` build beside the `import` build the rest uses.
 */
const ASKED_FOR_BY_NAME = [{ name: 'drizzle-orm', from: 'packages/db' }];
const SIGNPOSTS = ['@pace/db'];
await build({
  entryPoints: [join(root, 'apps', 'server', 'src', 'main.ts')],
  outfile: join(out, 'server', 'main.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // Not `drizzle-orm`: the server's own copy is built in.
  external: RUNTIME_PACKAGES.map((p) => p.name),
  // Packages written for `require` are built in too, and still call it for Node's own modules.
  banner: { js: "import { createRequire as __paceCreateRequire } from 'node:module';\nconst require = __paceCreateRequire(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
});

await build({
  entryPoints: [join(root, 'apps', 'server', 'src', 'pdfChild.ts')],
  outfile: join(out, 'server', 'pdfChild.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['pdfjs-dist'],
  legalComments: 'none',
  logLevel: 'warning',
});

// ---- The packages beside it ----
/** Needed only while a package is being installed or compiled, never while it runs. */
const INSTALL_ONLY = new Set(['prebuild-install', 'node-gyp', 'node-gyp-build', 'node-addon-api']);
/** What of a package's folder is left out: other packages, and what only a compiler needs. */
const SKIP_DIRS = new Set(['node_modules', '.github', 'docs', 'test', 'tests', 'benchmark']);

function packageDir(name, fromDir) {
  const require = createRequire(join(fromDir, 'package.json'));
  for (const base of require.resolve.paths(name) ?? []) {
    const dir = join(base, name);
    if (existsSync(join(dir, 'package.json'))) return realpathSync(dir);
  }
  return null;
}

const copied = new Map();
function copyPackage(name, fromDir, optional = false) {
  const dir = packageDir(name, fromDir);
  if (!dir) {
    // An optional package for another kind of computer is simply not installed here.
    if (optional) return;
    fail(`The package "${name}" is not installed. Run "pnpm install".`);
  }
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const seen = copied.get(name);
  if (seen) {
    if (seen !== manifest.version) fail(`Two versions of "${name}" are needed (${seen} and ${manifest.version}). The flat layout of the package cannot hold both.`);
    return;
  }
  copied.set(name, manifest.version);
  const target = join(out, 'server', 'node_modules', ...name.split('/'));
  if (name === 'better-sqlite3') {
    // Only what runs here: the JavaScript and the compiled module for 64-bit Windows. The package also
    // carries the SQLite sources and the compiled modules for five other systems; they stay behind.
    const native = join(dir, 'prebuilds', 'win32-x64.node');
    if (!existsSync(native)) fail('better-sqlite3 has no compiled module for 64-bit Windows where one was expected (prebuilds/win32-x64.node). Its package layout has changed; look at scripts/stage.mjs.');
    mkdirSync(join(target, 'prebuilds'), { recursive: true });
    cpSync(native, join(target, 'prebuilds', 'win32-x64.node'));
    cpSync(join(dir, 'lib'), join(target, 'lib'), { recursive: true });
    for (const file of ['package.json', 'LICENSE']) cpSync(join(dir, file), join(target, file));
  } else {
    cpSync(dir, target, { recursive: true, dereference: true, filter: (source) => !(statSync(source).isDirectory() && SKIP_DIRS.has(source.split(/[\\/]/).pop()) && source !== dir) });
  }
  for (const dep of Object.keys(manifest.dependencies ?? {})) if (!INSTALL_ONLY.has(dep)) copyPackage(dep, dir);
  for (const dep of Object.keys(manifest.optionalDependencies ?? {})) if (!INSTALL_ONLY.has(dep)) copyPackage(dep, dir, true);
}
for (const p of [...RUNTIME_PACKAGES, ...ASKED_FOR_BY_NAME]) copyPackage(p.name, join(root, p.from));
for (const name of SIGNPOSTS) {
  const dir = join(out, 'server', 'node_modules', ...name.split('/'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name, private: true, type: 'module', exports: './index.js' }, null, 2)}\n`, 'utf8');
  const lines = ['// Nothing is here. The real code of this package is built into the server file, main.mjs.', '// This folder exists so that packages asked for by name through it are found beside it.', 'export {};', ''];
  writeFileSync(join(dir, 'index.js'), lines.join('\n'), 'utf8');
}

// Anything else the built server would look up by name while it runs must be beside it too. This reads
// the built file and stops the build when a name is asked for that was not put there.
const built = readFileSync(join(out, 'server', 'main.mjs'), 'utf8');
const staged = new Set([...copied.keys(), ...SIGNPOSTS]);
const packageOf = (specifier) => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
const lookedUp = new Set();
for (const match of built.matchAll(/import\.meta\.resolve\(\s*["']([^"']+)["']/g)) lookedUp.add(match[1]);
for (const match of built.matchAll(/^import\s[^;]*?from\s*["']([^"'.][^"']*)["'];?$/gm)) lookedUp.add(match[1]);
for (const match of built.matchAll(/^import\s*["']([^"'.][^"']*)["'];?$/gm)) lookedUp.add(match[1]);
const absent = [...lookedUp].filter((specifier) => !specifier.startsWith('node:') && !builtinModules.includes(specifier) && !staged.has(packageOf(specifier)));
if (absent.length > 0) fail(`The built server looks these up by name, and they are not beside it: ${absent.join(', ')}. Add them in scripts/stage.mjs.`);

// ---- The files the server serves and reads ----
cpSync(join(root, 'apps', 'web', 'dist'), join(out, 'web'), { recursive: true });
cpSync(join(root, 'apps', 'sandbox', 'dist'), join(out, 'sandbox'), { recursive: true });
cpSync(join(root, 'runtime-prompts'), join(out, 'runtime-prompts'), { recursive: true });
cpSync(join(root, 'packages', 'db', 'migrations'), join(out, 'migrations'), { recursive: true });
cpSync(join(root, 'apps', 'launcher', 'pace.ico'), join(out, 'pace.ico'));

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
writeFileSync(join(out, 'package.json'), `${JSON.stringify({ name: 'pace', version, private: true }, null, 2)}\n`, 'utf8');

// ---- The Node runtime, and the licenses ----
const nodeLicense = join(dirname(process.execPath), 'LICENSE');
if (!existsSync(nodeLicense)) fail(`Node's LICENSE file was not found beside ${process.execPath}. It has to ship with the runtime; use the Node from the official zip, which has it.`);
mkdirSync(join(out, 'node'), { recursive: true });
cpSync(process.execPath, join(out, 'node', 'node.exe'));
cpSync(nodeLicense, join(out, 'node', 'LICENSE'));
writeFileSync(join(out, 'node', 'VERSION'), `${process.version}\n`, 'utf8');

mkdirSync(join(out, 'licenses'), { recursive: true });
cpSync(join(root, 'LICENSE'), join(out, 'licenses', 'LICENSE'));
cpSync(join(root, 'THIRD_PARTY_NOTICES.md'), join(out, 'licenses', 'THIRD_PARTY_NOTICES.md'));
cpSync(join(root, 'LICENSES'), join(out, 'licenses', 'LICENSES'), { recursive: true });

// ---- A look at what was made ----
function size(dir) {
  let bytes = 0;
  let files = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = size(path);
      bytes += inner.bytes;
      files += inner.files;
    } else {
      bytes += statSync(path).size;
      files++;
    }
  }
  return { bytes, files };
}
const total = size(out);
console.log(`Staged the app's files: apps/desktop/dist/stage/pace (${total.files} files, ${(total.bytes / 1024 / 1024).toFixed(0)} MB)`);
console.log(`  beside the server: ${[...copied].map(([name, v]) => `${name} ${v}`).join(', ')}`);
