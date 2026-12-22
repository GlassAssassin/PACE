// The SQL runner: sql.js (SQLite compiled to WebAssembly) in a worker (spec/10 §10.5).
// Each test gets a database of its own, built in memory from the exercise's tables plus that
// test's rows, so one test can never see what another left behind.
import { rowsText, sameRows, type RunRequest, type SqlRows, type SqlValue } from '@pace/core/code';
import initSqlJs, { type Database, type SqlJsStatic, type SqlJsValue } from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { clip, installMemoryCap, lockDown, post, setMemoryLimit, verdict } from './guard';

installMemoryCap();

const MAX_ROWS = 500;
const MAX_COLUMNS = 40;

const boot: Promise<SqlJsStatic> = initSqlJs({ locateFile: () => wasmUrl });
boot.then(
  () => post({ type: 'ready' }),
  (e: unknown) => post({ type: 'fatal', message: e instanceof Error ? e.message : String(e) }),
);

/** The longest text, and the largest blob, that is compared. Anything longer is an error, never compared in part. */
const MAX_TEXT = 3900;
const MAX_BLOB = 1900;

class TooBig extends Error {}

const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** A value as the message channel carries it, whole. A value too long to carry whole is refused, not cut. */
function plain(v: SqlJsValue): SqlValue {
  if (v instanceof Uint8Array) {
    if (v.length > MAX_BLOB) throw new TooBig(`The query returned a blob of ${v.length} bytes. The most that can be compared is ${MAX_BLOB}.`);
    return `x'${hex(v)}'`;
  }
  if (typeof v === 'string' && v.length > MAX_TEXT) throw new TooBig(`The query returned a text of ${v.length} characters. The most that can be compared is ${MAX_TEXT}.`);
  if (typeof v === 'number' && !Number.isFinite(v)) throw new TooBig('The query returned a number that is not finite, which cannot be compared.');
  return v;
}

/**
 * The rows of the last statement that is a query. Rows are taken one at a time and counted as they
 * come, so a query that would return millions is stopped at the limit instead of being built in full.
 */
function lastRows(db: Database, sql: string): SqlRows {
  let rows: SqlRows = [];
  for (const statement of db.iterateStatements(sql)) {
    const columns = statement.getColumnNames().length;
    if (columns > MAX_COLUMNS) throw new TooBig(`The query returned ${columns} columns. The most that can be compared is ${MAX_COLUMNS}.`);
    const current: SqlRows = [];
    while (statement.step()) {
      if (current.length >= MAX_ROWS) throw new TooBig(`The query returned more than ${MAX_ROWS} rows, which is the most that can be compared.`);
      current.push(statement.get().map(plain));
    }
    // A statement with columns is a query, even when it returns nothing. One without (an INSERT, say) leaves the last query's rows standing.
    if (columns > 0) rows = current;
  }
  return rows;
}

const sqlError = (e: unknown): string => clip(e instanceof Error ? e.message : String(e));

self.onmessage = async (event: MessageEvent<{ type: 'run'; request: RunRequest }>) => {
  const { request } = event.data;
  let SQL: SqlJsStatic;
  try {
    SQL = await boot;
  } catch {
    return; // Already reported as fatal.
  }
  lockDown();
  setMemoryLimit(request.limits.memoryMb, () => post({ type: 'memory' }));
  post({ type: 'started' });
  const source = request.files[0]?.content ?? '';
  const sql = request.sql ?? { setup_sql: '', check_sql: null, ordered: false };

  for (const test of request.tests) {
    if (test.kind !== 'rows') {
      post({ type: 'test', result: verdict(test.id, { reason: 'error', message: 'This kind of test cannot be run for SQL.' }) });
      continue;
    }
    const db = new SQL.Database();
    try {
      try {
        db.exec(sql.setup_sql);
        if (test.setup_sql.trim()) db.exec(test.setup_sql);
      } catch (e) {
        post({ type: 'test', result: verdict(test.id, { reason: 'error', message: `The tables for this test could not be set up: ${sqlError(e)}` }) });
        continue;
      }
      let rows: SqlRows;
      try {
        if (!source.trim()) throw new Error('There is no query to run.');
        rows = lastRows(db, source);
        // For a statement that changes data, what is compared is a query the exercise runs afterwards.
        if (sql.check_sql?.trim()) rows = lastRows(db, sql.check_sql);
      } catch (e) {
        post({ type: 'test', result: verdict(test.id, { reason: 'error', message: e instanceof TooBig ? e.message : sqlError(e) }) });
        continue;
      }
      if (test.expect === null) {
        // Asked to report, not to compare: the caller decides what the rows mean.
        post({ type: 'test', result: verdict(test.id, { reason: 'pass', rows }) });
      } else if (sameRows(rows, test.expect, sql.ordered)) {
        post({ type: 'test', result: verdict(test.id, { reason: 'pass' }) });
      } else {
        post({ type: 'test', result: verdict(test.id, { reason: 'wrong', expected: rowsText(test.expect), actual: rowsText(rows) }) });
      }
    } finally {
      db.close();
    }
  }
  post({ type: 'done' });
};
