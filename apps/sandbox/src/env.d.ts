/** The Pyodide version copied into the build; it names the folder its files are served from. */
declare const __PYODIDE_VERSION__: string;

declare module 'sql.js' {
  export type SqlJsValue = number | string | Uint8Array | null;
  export interface QueryExecResult {
    columns: string[];
    values: SqlJsValue[][];
  }
  export interface Statement {
    step(): boolean;
    get(): SqlJsValue[];
    getColumnNames(): string[];
  }
  export interface Database {
    exec(sql: string): QueryExecResult[];
    /** Runs the statements of `sql` one at a time, handing each over before it is stepped. */
    iterateStatements(sql: string): Iterable<Statement>;
    close(): void;
  }
  export interface SqlJsStatic {
    Database: new () => Database;
  }
  export default function initSqlJs(config?: { locateFile?: (file: string) => string }): Promise<SqlJsStatic>;
}
