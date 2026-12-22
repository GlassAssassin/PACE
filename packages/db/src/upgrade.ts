// Brings rows written by an older version of the database up to this one.
//
// A profile export, and so every automatic backup, holds rows as the database had them on the day it was
// written. Each update of the app may change the tables, and until Phase 6 a file from before an update
// could not be read after it: a backup stopped being a backup the day the app moved on.
//
// The way up is the way the real database took. A scratch database is made in memory, the app's own
// migrations are run up to the version the file names, the file's rows are put in, the remaining
// migrations are run over them, and the rows are read back. Nothing here is specific to one migration, so
// a migration added later is covered by itself, and what it does to old rows is what it did to the real ones.
//
// The file is untrusted. Its table and column names are only ever compared with the names the scratch
// database has at that version; none is put into SQL. Its values are bound as values. What comes out
// is checked again, in full, by the import itself (`importProfile`), exactly as a file of this version is.
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrationsFolder } from './migrationsFolder';

export type StoredRow = Record<string, string | number | null>;

/** Said in words a person can read; the caller adds which file it was about. */
export class OlderRowsError extends Error {}
const refuse = (message: string): never => {
  throw new OlderRowsError(message);
};

interface JournalEntry {
  tag: string;
}

/** Every version the database has had, oldest first, by the name its migration has. The last is this version. */
export function migrationTags(): string[] {
  const journal = JSON.parse(readFileSync(join(migrationsFolder(), 'meta', '_journal.json'), 'utf8')) as { entries: JournalEntry[] };
  return journal.entries.map((e) => e.tag);
}

const quoted = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const short = (text: string): string => (text.length > 60 ? `${text.slice(0, 60)}…` : text);

/**
 * `tables` as an older version wrote them (table name to rows), brought up to this version.
 *
 * `fromTag` names that version. `keep` lists the tables to read back: each comes back, with no rows if
 * it has none. `never` lists tables a file may not hold at all. Throws `OlderRowsError` when the file
 * does not fit the version it names; nothing is kept from a refused file.
 */
export function upgradeRows(tables: Record<string, unknown>, fromTag: string, keep: readonly string[], never: readonly string[]): Record<string, StoredRow[]> {
  const tags = migrationTags();
  const at = tags.indexOf(fromTag);
  if (at < 0) return refuse('It names a version of the data this copy of PACE does not know.');
  const folder = migrationsFolder();
  const sqlite = new Database(':memory:');
  try {
    // The migrations rebuild tables. With no checks on in the scratch database, a rebuild cannot remove a
    // row through a link. Every link is checked afterwards, against the whole file, by the import.
    sqlite.pragma('foreign_keys = OFF');
    const run = (tag: string): void => {
      for (const statement of readFileSync(join(folder, `${tag}.sql`), 'utf8').split('--> statement-breakpoint')) if (statement.trim()) sqlite.exec(statement);
    };
    for (const tag of tags.slice(0, at + 1)) run(tag);

    const tableNames = (): Set<string> =>
      new Set((sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").all() as { name: string }[]).map((r) => r.name));
    const then = tableNames();
    const put = sqlite.transaction(() => {
      for (const [name, rows] of Object.entries(tables)) {
        if (never.includes(name)) refuse(`The table "${short(name)}" is not profile data and cannot be imported.`);
        if (!then.has(name)) refuse(`It holds a table, "${short(name)}", that the version it names did not have.`);
        if (!Array.isArray(rows)) refuse(`The rows of ${name} are not a list.`);
        // From here on `name` is one of the scratch database's own table names.
        const columnList = (sqlite.prepare(`PRAGMA table_info(${quoted(name)})`).all() as { name: string }[]).map((c) => c.name);
        const columns = new Set(columnList);
        // An export's rows are whole rows, so every row must name every column the table had. That also means one
        // statement a table, however a file orders or leaves out its fields.
        const insert = sqlite.prepare(`INSERT INTO ${quoted(name)} (${columnList.map(quoted).join(', ')}) VALUES (${columnList.map(() => '?').join(', ')})`);
        for (const row of rows as unknown[]) {
          if (typeof row !== 'object' || row === null || Array.isArray(row)) refuse(`Invalid row in ${name}.`);
          const keys = Object.keys(row as object);
          for (const key of keys) {
            if (!columns.has(key)) refuse(`Unknown column "${short(key)}" in ${name} for the version the file names.`);
            const value = (row as Record<string, unknown>)[key];
            if (value !== null && typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) refuse(`Invalid value for ${name}.${key}.`);
          }
          for (const column of columnList) if (!Object.hasOwn(row as object, column)) refuse(`Missing value for ${name}.${column}.`);
          insert.run(...columnList.map((column) => (row as StoredRow)[column]));
        }
      }
    });
    put();

    for (const tag of tags.slice(at + 1)) run(tag);

    const now = tableNames();
    return Object.fromEntries(keep.map((name) => [name, now.has(name) ? (sqlite.prepare(`SELECT * FROM ${quoted(name)} ORDER BY id`).all() as StoredRow[]) : []]));
  } catch (error) {
    if (error instanceof OlderRowsError) throw error;
    // A row the old tables would not take, or one a later migration could not carry over. SQLite's own
    // words name tables and columns, never a value.
    return refuse(`Its rows do not fit the version it names (${error instanceof Error ? short(error.message) : 'unknown reason'}).`);
  } finally {
    sqlite.close();
  }
}
