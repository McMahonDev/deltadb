/**
 * SQLite WASM on OPFS for the browser (runs inside the owner Worker). Uses the "opfs-sahpool" VFS: synchronous access handles, no
 * SharedArrayBuffer (so no COOP/COEP headers needed), works in Chromium, Firefox and Safari. Two facts that shape this file:
 *  - a pool slot is one file handle: one slot per open database PLUS one per concurrent journal. The default capacity is 6; running
 *    out fails lazily with SQLITE_CANTOPEN at the first statement. So the pool is sized up front from the number of scopes we allow
 *    open (reserveMinimumCapacity), not on demand.
 *  - browsers without synchronous handles (Chromium before 108, Android before 109) use snapshots.ts instead.
 *  - the pool is exclusive: a second context (another tab) cannot open it. Exactly one owner per origin: see leader.ts.
 */
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import type { Conn, Param } from "../../core/db.ts";
import { hasSyncHandles, openSnapshotPool } from "./snapshots.ts";

export interface PoolOpts {
  /** slots to reserve: at least 2 x the number of scopes that may be open at once, plus a few spare */
  capacity: number;
  directory?: string;
  /** where sqlite3.wasm is served from (default: next to the worker script) */
  wasmUrl?: string;
}

export interface OpfsPool {
  kind: "opfs-sahpool" | "snapshots";
  version: string;
  capacity(): number;
  fileCount(): number;
  open(name: string): Conn;
  remove(name: string): boolean;
  files(): string[];
  /** resolves when everything committed so far is saved (OPFS: it already is) */
  settled(): Promise<void>;
}

export async function openPool(o: PoolOpts): Promise<OpfsPool> {
  const sqlite3: any = await (sqlite3InitModule as any)({ locateFile: (f: string) => o.wasmUrl ?? new URL(f, (self as any).location.href).href });
  if (!(await hasSyncHandles())) return openSnapshotPool(sqlite3, o, connOf);
  // a previous owner's handles may still be closing (tab closed a moment ago): retry a few times
  let pool: any, last: unknown;
  for (let i = 0; i < 12 && !pool; i++) {
    try { pool = await sqlite3.installOpfsSAHPoolVfs({ clearOnInit: false, directory: o.directory ?? ".deltadb", initialCapacity: o.capacity, name: "deltadb-sahpool", forceReinitIfPreviouslyFailed: true }); }
    catch (e) { last = e; await new Promise((r) => setTimeout(r, 150 * (i + 1))); }
  }
  if (!pool) throw new Error("could not open the OPFS pool (another owner holds it?): " + String(last));
  await pool.reserveMinimumCapacity(o.capacity);
  return {
    kind: "opfs-sahpool",
    settled: async () => {},
    version: sqlite3.version.libVersion,
    capacity: () => pool.getCapacity(),
    fileCount: () => pool.getFileCount(),
    files: () => pool.getFileNames(),
    remove: (name) => pool.unlink(name),
    open(name) { return connOf(new pool.OpfsSAHPoolDb(name)); },
  };
}

/** A plain in-memory SQLite WASM connection (tests that do not need persistence). */
export async function openMemory(wasmUrl?: string): Promise<Conn> {
  const sqlite3: any = await (sqlite3InitModule as any)({ locateFile: (f: string) => wasmUrl ?? new URL(f, (self as any).location.href).href });
  return connOf(new sqlite3.oo1.DB(":memory:", "c"));
}

export function connOf(d: any): Conn {
  const bind = (p?: Param[]) => (p && p.length ? p : undefined);
  let depth = 0, sp = 0;
  return {
    all: (sql, params) => d.exec({ sql, bind: bind(params as Param[]), rowMode: "object", returnValue: "resultRows" }),
    run: (sql, params) => void d.exec({ sql, bind: bind(params as Param[]) }),
    exec: (sql) => void d.exec(sql),
    values: (sql, params) => d.exec({ sql, bind: bind(params as Param[]), rowMode: "array", returnValue: "resultRows" }),
    tx<T>(fn: () => T): T {
      if (depth > 0) { const name = `sp${++sp}`; d.exec(`SAVEPOINT ${name}`); try { const r = fn(); d.exec(`RELEASE ${name}`); return r; } catch (e) { d.exec(`ROLLBACK TO ${name}`); d.exec(`RELEASE ${name}`); throw e; } }
      depth++; d.exec("BEGIN IMMEDIATE");
      try { const r = fn(); d.exec("COMMIT"); return r; } catch (e) { try { d.exec("ROLLBACK"); } catch { /* already rolled back */ } throw e; } finally { depth--; }
    },
    close: () => d.close(),
  };
}
