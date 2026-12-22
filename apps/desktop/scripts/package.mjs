// Makes the Windows installer: builds the shell, lays out the app's files, and runs electron-builder.
// Run it as "pnpm package" from the project folder (which builds the web app and the sandbox first).
// The result is apps/desktop/dist/release/PACE-Setup-<version>.exe. It is never committed.
//
// The first run downloads two things, once, into the user's cache folders: the Electron runtime for
// Windows (from Electron's own releases) and the tool that makes the installer (NSIS, from
// electron-builder's releases).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));
const root = fileURLToPath(new URL('../../..', import.meta.url));
const require = createRequire(import.meta.url);

function run(label, file, args, env = {}) {
  console.log(`\n== ${label} ==`);
  const result = spawnSync(process.execPath, [file, ...args], { cwd: here, stdio: 'inherit', env: { ...process.env, ...env } });
  if (result.status !== 0) {
    console.error(`\n"${label}" did not finish. Nothing was packaged.`);
    process.exit(result.status ?? 1);
  }
}

run('Build the shell', join(here, 'scripts', 'build.mjs'), []);
run('Lay out the app’s files', join(here, 'scripts', 'stage.mjs'), []);

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
run(
  'Make the installer',
  require.resolve('electron-builder/cli.js'),
  ['--win', '--x64', '--config', 'electron-builder.yml', '--publish', 'never', `-c.extraMetadata.version=${version}`, "-c.extraMetadata.name=pace"],
  // The installer is not signed. This stops the tool from looking for a certificate to sign it with.
  { CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
);

const release = join(here, 'dist', 'release');
const installers = existsSync(release) ? readdirSync(release).filter((name) => /^PACE-Setup-.*\.exe$/.test(name)) : [];
if (installers.length === 0) {
  console.error('\nThe tool finished but no installer was found in apps/desktop/dist/release.');
  process.exit(1);
}
console.log('');
for (const name of installers) console.log(`Installer: apps/desktop/dist/release/${name} (${(statSync(join(release, name)).size / 1024 / 1024).toFixed(0)} MB)`);
console.log('It is not signed: Windows will say it does not know the publisher when you open it.');
console.log('The same app, not installed, is in apps/desktop/dist/release/win-unpacked. "pnpm --filter @pace/desktop smoke" checks it without showing a window.');
