import { fileURLToPath } from 'node:url';

/**
 * Beside this package when run from source. The installed app (Phase 6, Part 6a) is one bundled file with
 * no package folders, so its server names the folder in `PACE_MIGRATIONS_DIR` before it opens the database.
 */
export const migrationsFolder = (): string => process.env.PACE_MIGRATIONS_DIR || fileURLToPath(new URL('../migrations', import.meta.url));
