// Where the server finds the files it ships with.
//
// Run from the source folder, they are where the repository keeps them. In the installed app (Phase 6,
// Part 6a) there is no source folder: the shell sets `PACE_RESOURCES` to the one folder that holds
// everything, laid out by `apps/desktop/scripts/stage.mjs`:
//
//   <resources>/package.json       the app's name and version
//   <resources>/server/main.mjs    this server, as one file, with the few packages it loads at run time beside it
//   <resources>/web/               the built web app
//   <resources>/sandbox/           the built code sandbox
//   <resources>/runtime-prompts/   the prompts
//   <resources>/migrations/        the database migrations
//
// There is no `evals` folder in the installed app. The path is still worked out, inside the resources
// folder, so that nothing outside the package is ever read by accident.
import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ServerLayout {
  /** True in the installed app. */
  packaged: boolean;
  /** The folder everything is under: the resources folder, or the repository. */
  root: string;
  webDist: string;
  sandboxDist: string;
  promptsDir: string;
  evalsDir: string;
  /** Set only in the installed app. From source, the database package finds its own migrations. */
  migrationsDir: string | null;
  /** The file that holds the version number. */
  versionFile: string;
}

/** `moduleUrl` is the `import.meta.url` of the server's entry file (`apps/server/src/main.ts` when run from source). */
export function resolveLayout(env: Record<string, string | undefined>, moduleUrl: string): ServerLayout {
  const resources = env.PACE_RESOURCES?.trim();
  if (resources) {
    // A relative path would depend on where the shell happened to start: refuse it rather than guess.
    if (!isAbsolute(resources)) throw new Error('PACE_RESOURCES must be a full path.');
    const root = resolve(resources);
    return {
      packaged: true,
      root,
      webDist: join(root, 'web'),
      sandboxDist: join(root, 'sandbox'),
      promptsDir: join(root, 'runtime-prompts'),
      evalsDir: join(root, 'evals'),
      migrationsDir: join(root, 'migrations'),
      versionFile: join(root, 'package.json'),
    };
  }
  const at = (relative: string) => fileURLToPath(new URL(relative, moduleUrl));
  return {
    packaged: false,
    root: at('../../..'),
    webDist: at('../../web/dist'),
    sandboxDist: at('../../sandbox/dist'),
    promptsDir: at('../../../runtime-prompts'),
    evalsDir: at('../../../evals'),
    migrationsDir: null,
    versionFile: at('../package.json'),
  };
}

/** The version in a `package.json`, or "unknown" when the file cannot be read. */
export function readVersion(file: string): string {
  try {
    const version = (JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' && version ? version : 'unknown';
  } catch {
    return 'unknown';
  }
}
