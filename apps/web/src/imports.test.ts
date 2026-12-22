// The shared package's main entry also holds code that only runs on the server (it reads files). The web app may
// take types from it, which vanish when the app is built, but never running code: that builds without complaint and
// then leaves a blank page in the browser. Running code for the browser comes through the package's own browser
// entries ("@pace/core/widgets", "@pace/core/engine-notice", …). This test reads the web app's source and fails on
// any import from the main entry that is not types only. (Found the slow way on 21 Nov 2026.)
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

/** Every import statement of a source text that names the package's main entry, as written. */
export function mainEntryImports(source: string): string[] {
  return [...source.matchAll(/import\s+(type\s+)?([^;]*?)\s+from\s+'@pace\/core';/g)].map((m) => m[0]);
}

/** True when an import brings in nothing that exists once the app is built. */
export function typesOnly(statement: string): boolean {
  if (/^import\s+type\s/.test(statement)) return true;
  const names = /\{([^}]*)\}/.exec(statement)?.[1];
  // `import { type A, type B } from …` is types only too; a default or namespace import never is.
  return names !== undefined && !/^import\s+[A-Za-z_*]/.test(statement) && names.split(',').map((n) => n.trim()).filter(Boolean).every((n) => n.startsWith('type '));
}

describe('what the web app takes from the shared package', () => {
  it('tells an import of types from an import of running code', () => {
    expect(typesOnly("import type { A, B } from '@pace/core';")).toBe(true);
    expect(typesOnly("import { type A, type B } from '@pace/core';")).toBe(true);
    expect(typesOnly("import { a, type B } from '@pace/core';")).toBe(false);
    expect(typesOnly("import { a } from '@pace/core';")).toBe(false);
    expect(typesOnly("import core from '@pace/core';")).toBe(false);
    expect(typesOnly("import * as core from '@pace/core';")).toBe(false);
    expect(mainEntryImports("import type {\n  A,\n  B,\n} from '@pace/core';\nimport { x } from '@pace/core/widgets';")).toHaveLength(1);
  });

  it('takes only types from the main entry, in every file', () => {
    const files = readdirSync(ROOT, { recursive: true, withFileTypes: true })
      // Tests run on the server side of the fence, and this file quotes the very imports it looks for.
      .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
      .map((e) => join(e.parentPath, e.name));
    expect(files.length).toBeGreaterThan(40);
    const running = files.flatMap((file) => mainEntryImports(readFileSync(file, 'utf8')).filter((s) => !typesOnly(s)).map((s) => `${file.slice(ROOT.length)}: ${s.replace(/\s+/g, ' ')}`));
    expect(running).toEqual([]);
  });
});
