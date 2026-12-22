/**
 * The only thing the core needs from a SQLite: run a statement, read rows. Synchronous on purpose: Durable Object
 * SQL storage, node:sqlite, and SQLite WASM inside a Worker are all synchronous, and so is the C API in Swift.
 */
export type Param = string | number | bigint | null | Uint8Array;
export type Row = Record<string, any>;
export interface Db {
  all<T = Row>(sql: string, params?: Param[]): T[];
  run(sql: string, params?: Param[]): void;
}

/** What a client engine needs on top of Db: raw exec, a (nestable) transaction, and rows as value arrays (for Drizzle's sqlite-proxy). */
export interface Conn extends Db {
  exec(sql: string): void;
  /** run fn in one transaction; nested calls join the outer transaction */
  tx<T>(fn: () => T): T;
  /** rows as arrays of values, in column order */
  values(sql: string, params?: Param[]): any[][];
  close?(): void;
}

/** Adapter for node:sqlite `DatabaseSync` (tests, Node tools). */
export function nodeDb(d: { prepare(sql: string): { all(...p: any[]): any[]; run(...p: any[]): any }; exec(sql: string): void }): Db & { exec(sql: string): void } {
  return {
    all: (sql, params = []) => d.prepare(sql).all(...params) as any[],
    run: (sql, params = []) => void d.prepare(sql).run(...params),
    exec: (sql) => d.exec(sql),
  };
}

/** Adapter for Durable Object `ctx.storage.sql`. */
export function doDb(sql: { exec(q: string, ...b: any[]): { toArray(): any[] } }): Db {
  return {
    all: (q, params = []) => sql.exec(q, ...params).toArray() as any[],
    run: (q, params = []) => void sql.exec(q, ...params).toArray(),
  };
}

export const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const q = (ident: string) => {
  if (!IDENT.test(ident)) throw new Error(`bad identifier: ${ident}`);
  return `"${ident}"`;
};
