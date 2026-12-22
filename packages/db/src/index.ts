import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { ulid } from 'ulid';
import { migrationsFolder } from './migrationsFolder';
import * as schema from './schema';

export * from './schema';
export { migrationTags, OlderRowsError, upgradeRows, type StoredRow } from './upgrade';
export { schema };
export { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';

export type Db = BetterSQLite3Database<typeof schema>;
/** A transaction handle has the same query surface as the database. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface OpenedDb {
  db: Db;
  close(): void;
}

/** Opens (and migrates) the app database. Pass ":memory:" in tests. */
export function openDb(file: string): OpenedDb {
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: migrationsFolder() });
  return { db, close: () => sqlite.close() };
}

export const newId = (): string => ulid();

/** Standard id + timestamps for an insert. */
export function stamp(now: number = Date.now()) {
  return { id: newId(), createdAt: now, updatedAt: now };
}
