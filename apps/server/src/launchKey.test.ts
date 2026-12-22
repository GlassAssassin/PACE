import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLaunchKey, readLaunchKey } from './launchKey';

describe('the launch secret', () => {
  it('is new on every start, written for the launcher, and read back', () => {
    const home = mkdtempSync(join(tmpdir(), 'pace-launch-'));
    const first = createLaunchKey(home, {});
    const second = createLaunchKey(home, {});
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(second).not.toBe(first);
    expect(readFileSync(join(home, 'launch-key'), 'utf8')).toBe(second);
    expect(readLaunchKey(home)).toBe(second);
    expect(readLaunchKey(mkdtempSync(join(tmpdir(), 'pace-launch-')))).toBeNull();
  });

  it('takes a secret the browser tests set, only if it looks like one, and removes it from the environment', () => {
    const home = mkdtempSync(join(tmpdir(), 'pace-launch-'));
    const env: NodeJS.ProcessEnv = { PACE_LAUNCH_KEY: 'c3'.repeat(32) };
    expect(createLaunchKey(home, env)).toBe('c3'.repeat(32));
    expect(env.PACE_LAUNCH_KEY).toBeUndefined();
    expect(createLaunchKey(home, { PACE_LAUNCH_KEY: 'short' })).not.toBe('short');
  });
});
