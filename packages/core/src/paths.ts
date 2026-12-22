import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const APP_NAME = 'PACE';

export interface AppPaths {
  home: string;
  dbFile: string;
  callLogs: string;
  /** Pictures learners uploaded and images made from their drawings, one folder per profile. */
  uploads: string;
  logs: string;
  promptOverrides: string;
}

/** Resolves (and creates) the app's data folder. Defaults to %USERPROFILE%\.pace; override with PACE_HOME. */
export function resolvePaths(homeOverride?: string): AppPaths {
  const fallback = join(homedir(), '.pace');
  const home = homeOverride ?? process.env.PACE_HOME ?? fallback;
  const paths: AppPaths = {
    home,
    dbFile: join(home, 'pace.db'),
    callLogs: join(home, 'media', 'logs'),
    uploads: join(home, 'media', 'uploads'),
    logs: join(home, 'logs'),
    promptOverrides: join(home, 'prompts'),
  };
  for (const dir of [home, paths.callLogs, paths.logs]) mkdirSync(dir, { recursive: true });
  return paths;
}
