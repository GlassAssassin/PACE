// packages/core must stay free of network and process code (spec/12 §12.6). ESLint enforces it while
// editing; this test enforces it in the test run, by reading every source file in the package.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const BANNED_MODULES = /^(node:)?(http|https|http2|net|tls|dgram|dns|child_process|worker_threads|cluster)$|^(undici|ws|axios|node-fetch)$/;
const BANNED_CALLS = /\b(fetch|WebSocket|XMLHttpRequest|EventSource)\s*\(|\bnew\s+(WebSocket|XMLHttpRequest|EventSource)\b|\beval\s*\(|\bnew\s+Function\s*\(|\bimport\s*\(/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') && name !== 'testing.ts' ? [path] : [];
  });
}

/** Removes comments and string contents, so a banned word in a comment or message is not a false alarm. */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
}

describe('packages/core boundaries', () => {
  const files = sourceFiles(SRC);

  it('finds the source files', () => {
    expect(files.length).toBeGreaterThan(8);
  });

  it('imports no network or process modules', () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const match of readFileSync(file, 'utf8').matchAll(/\bfrom\s+['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        const mod = match[1] ?? match[2] ?? '';
        if (BANNED_MODULES.test(mod)) offenders.push(`${file}: ${mod}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('makes no network calls, evals or dynamic imports', () => {
    const offenders = files.filter((file) => BANNED_CALLS.test(codeOnly(readFileSync(file, 'utf8'))));
    expect(offenders).toEqual([]);
  });
});
