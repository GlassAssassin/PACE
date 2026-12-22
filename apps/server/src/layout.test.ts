import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readVersion, resolveLayout } from './layout';

const MAIN = new URL('./main.ts', import.meta.url).href;

describe('where the server finds its files', () => {
  it('uses the repository when run from source', () => {
    const layout = resolveLayout({}, MAIN);
    expect(layout.packaged).toBe(false);
    expect(layout.migrationsDir).toBeNull();
    // These are the real folders of this checkout.
    expect(existsSync(join(layout.promptsDir, '00_shared_principles.md'))).toBe(true);
    expect(existsSync(join(layout.evalsDir, 'gold'))).toBe(true);
    expect(layout.webDist).toBe(join(layout.root, 'apps', 'web', 'dist'));
    expect(layout.sandboxDist).toBe(join(layout.root, 'apps', 'sandbox', 'dist'));
    expect(readVersion(layout.versionFile)).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('uses one folder for everything in the installed app', () => {
    const res = resolve(tmpdir(), 'PACE', 'resources', 'pace');
    const layout = resolveLayout({ PACE_RESOURCES: res }, pathToFileURL(join(res, 'server', 'main.mjs')).href);
    expect(layout).toEqual({
      packaged: true,
      root: res,
      webDist: join(res, 'web'),
      sandboxDist: join(res, 'sandbox'),
      promptsDir: join(res, 'runtime-prompts'),
      evalsDir: join(res, 'evals'),
      migrationsDir: join(res, 'migrations'),
      versionFile: join(res, 'package.json'),
    });
  });

  it('keeps every path inside the package, wherever the server file itself is', () => {
    const res = resolve(tmpdir(), 'somewhere', 'pace');
    // From source, three folders up from the entry file is the repository. In a package that would be outside it.
    const layout = resolveLayout({ PACE_RESOURCES: res }, pathToFileURL(resolve(tmpdir(), 'a', 'b', 'c', 'main.mjs')).href);
    for (const path of [layout.webDist, layout.sandboxDist, layout.promptsDir, layout.evalsDir, layout.migrationsDir!, layout.versionFile]) {
      expect(path.startsWith(res)).toBe(true);
    }
  });

  it('refuses a resources folder that is not a full path', () => {
    expect(() => resolveLayout({ PACE_RESOURCES: 'resources\\pace' }, MAIN)).toThrow('full path');
    // Empty or blank means "not installed", as if it were not set.
    expect(resolveLayout({ PACE_RESOURCES: '' }, MAIN).packaged).toBe(false);
    expect(resolveLayout({ PACE_RESOURCES: '   ' }, MAIN).packaged).toBe(false);
  });
});

describe('the version', () => {
  it('is read from a package.json, and is "unknown" when it cannot be', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pace-layout-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'pace', version: '1.2.3' }), 'utf8');
    expect(readVersion(join(dir, 'package.json'))).toBe('1.2.3');
    expect(readVersion(join(dir, 'missing.json'))).toBe('unknown');
    writeFileSync(join(dir, 'bad.json'), '{', 'utf8');
    expect(readVersion(join(dir, 'bad.json'))).toBe('unknown');
    writeFileSync(join(dir, 'odd.json'), JSON.stringify({ version: 7 }), 'utf8');
    expect(readVersion(join(dir, 'odd.json'))).toBe('unknown');
  });
});
