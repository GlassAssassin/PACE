// Prints the `files` lines for an entry of the asset manifest (packages/core/src/assets/entries/).
//
// An asset can only be downloaded by the app once every one of its files is pinned: an exact size
// and a SHA-256. Those can only be had by fetching the file once. This script does that, for the
// addresses you give it, and prints what to paste into the manifest. It keeps nothing: each file is
// hashed as it streams past.
//
// It is the owner's tool, run on purpose, and it DOES go to the internet. Before pasting the lines:
// check that each address is the project's own, that the license in the entry is the license of
// exactly these files, and that the sizes are what the project says they are.
//
//   node scripts/asset-pin.mjs <https address> [<https address> ...]
//   node scripts/asset-pin.mjs --yes <https address> ...     (skips the question)
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';

const args = process.argv.slice(2);
const yes = args.includes('--yes');
const urls = args.filter((a) => a !== '--yes');
if (urls.length === 0 || urls.some((u) => !u.startsWith('https://'))) {
  console.error('Give one or more https addresses. Nothing was fetched.');
  process.exit(1);
}

console.log(`This will download ${urls.length} file${urls.length === 1 ? '' : 's'} to measure and hash ${urls.length === 1 ? 'it' : 'them'}. Nothing is kept on disk.`);
for (const u of urls) console.log(`  ${u}`);
if (!yes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Go ahead? (y/N) ');
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) {
    console.log('Nothing was fetched.');
    process.exit(0);
  }
}

const lines = [];
for (const url of urls) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    console.error(`${url}: the server answered ${res.status}.`);
    process.exit(1);
  }
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of res.body) {
    hash.update(chunk);
    bytes += chunk.byteLength;
  }
  // The path under the asset's folder: the last part of the address, which you may want to change.
  const path = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? 'file').replace(/[^A-Za-z0-9._-]/g, '_');
  lines.push(`      { path: '${path}', url: '${url}', bytes: ${bytes}, sha256: '${hash.digest('hex')}' },`);
  console.error(`${path}: ${bytes} bytes`);
}
console.log('\n    files: [');
for (const line of lines) console.log(line);
console.log('    ],');
console.log('\nAlso set the entry\'s `version` to the release these files belong to, and remove `approxBytes`.');
