// Comparing two SQL result sets. Shared by the sandbox (a learner's query against the expected
// rows) and the server (a broken solution's rows against the reference solution's), so both
// decide "the same rows" in exactly the same way. Pure, and safe to load in a browser.
import type { SqlRows, SqlValue } from './protocol';

/** Numbers are equal within a tiny tolerance (SQLite does sums in floating point); everything else must match exactly. */
function sameValue(a: SqlValue, b: SqlValue): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b || (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)));
  return a === b;
}

const sameRow = (a: readonly SqlValue[], b: readonly SqlValue[]): boolean => a.length === b.length && a.every((v, i) => sameValue(v, b[i]!));

/**
 * True when two result sets hold the same rows. Column names are not compared (an alias is the
 * writer's choice); the number of columns and every value are. With `ordered` false the rows may
 * come in any order, but each must appear the same number of times.
 */
export function sameRows(actual: SqlRows, expected: SqlRows, ordered: boolean): boolean {
  if (actual.length !== expected.length) return false;
  if (ordered) return actual.every((row, i) => sameRow(row, expected[i]!));
  // Each row of one side is paired with a row of the other that it equals, and each row is used once.
  // (At most 500 rows a side, so pairing them one by one is cheap.)
  const left = [...expected];
  for (const row of actual) {
    const at = left.findIndex((other) => sameRow(row, other));
    if (at === -1) return false;
    left.splice(at, 1);
  }
  return true;
}

/** A result set as short text, for "expected … got …". */
export function rowsText(rows: SqlRows, max = 600): string {
  const text = rows.length === 0 ? 'no rows' : rows.map((r) => `(${r.map((v) => (v === null ? 'NULL' : typeof v === 'string' ? `'${v}'` : String(v))).join(', ')})`).join(', ');
  return text.length > max ? `${text.slice(0, max)}… (${rows.length} rows)` : text;
}
