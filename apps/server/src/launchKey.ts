// This run's launch secret (M1). The server makes a new one each time it starts and writes it to a small file in
// the app's data folder, which only this Windows user can read. Whatever opens PACE's window (the launcher, the
// installed app's shell) reads it there and opens `/launch?k=<secret>`. Something that reaches the server's port
// by any other road, such as a port forward on this computer, has no way to read the file, so it never gets the
// session token.
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const LAUNCH_KEY_FILE = 'launch-key';

/**
 * Makes this run's secret and writes it where the launcher can find it. The browser tests set
 * `PACE_LAUNCH_KEY` so they know it in advance; the launcher and the installed app never pass that
 * variable on. It is taken out of the environment at once, so no child process inherits it.
 */
export function createLaunchKey(home: string, env: NodeJS.ProcessEnv = process.env): string {
  const given = env.PACE_LAUNCH_KEY;
  delete env.PACE_LAUNCH_KEY;
  const secret = given && /^[a-f0-9]{32,128}$/.test(given) ? given : randomBytes(32).toString('hex');
  const file = join(home, LAUNCH_KEY_FILE);
  const temp = `${file}.tmp`;
  writeFileSync(temp, secret, { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, file);
  return secret;
}

/** The current run's secret, for whatever opens the window. Null when no server has written one. */
export function readLaunchKey(home: string): string | null {
  try {
    const secret = readFileSync(join(home, LAUNCH_KEY_FILE), 'utf8').trim();
    return /^[a-f0-9]{32,128}$/.test(secret) ? secret : null;
  } catch {
    return null;
  }
}
