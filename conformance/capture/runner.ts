/**
 * Runs vectors.json against a SQLite. Runtime-neutral (no node imports): used from node:sqlite and from SQLite WASM
 * inside Chromium. The Swift runner (spikes/a-capture-swift) implements the same steps natively.
 */
import { applySystemDdl, coalesce, type LogRow } from "../../src/core/capture.ts";
import type { Db } from "../../src/core/db.ts";

export interface Conn {
  db: Db;
  /** run one or more statements (no result) */
  exec(sql: string): void;
  /** run fn in a transaction; throw to roll back (Durable Objects: transactionSync, SQL BEGIN is not allowed there) */
  tx<T>(fn: () => T): T;
}
export interface VectorFile { version: number; vectors: any[] }
export interface VectorResult { name: string; ok: boolean; detail?: string }

const split = (sql: string) => sql.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
const same = (a: unknown, b: unknown) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(v: any): any {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

export function runVectors(open: () => Conn, schemaSql: string, captureSql: string, file: VectorFile): VectorResult[] {
  const out: VectorResult[] = [];
  for (const v of file.vectors) {
    const c = open();
    try {
      applySystemDdl(c.db);
      for (const s of v.pragma ?? []) c.exec(s);
      for (const s of split(schemaSql)) c.exec(s);
      for (const s of split(captureSql)) c.exec(s);
      // setup runs with capture off, then versions are seeded
      c.db.run(`UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'`);
      for (const s of v.setup ?? []) c.db.run(s.sql, s.params);
      for (const [key, ver] of Object.entries<number>(v.versions ?? {})) {
        const [tbl, pk] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
        c.db.run(`INSERT INTO _dd_row(tbl, pk, v) VALUES (?, ?, ?)`, [tbl, pk, ver]);
      }
      c.db.run(`UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'`);
      const got: unknown[] = [];
      let txn = 0;
      for (const t of v.txns) {
        txn++;
        c.db.run(`UPDATE _dd_ctl SET v = ? WHERE k = 'txn'`, [txn]);
        let err: string | null = null;
        try { c.tx(() => { for (const s of t.stmts) c.db.run(s.sql, s.params); }); }
        catch (e) { err = e instanceof Error ? e.message : String(e); }
        const rows = c.db.all<LogRow>(`SELECT * FROM _dd_log WHERE txn = ? ORDER BY n`, [txn]);
        got.push(err !== null ? { error: err, journalRows: rows.length } : coalesce(rows));
      }
      let ok = true;
      let detail = "";
      v.expect.forEach((want: any, i: number) => {
        const g: any = got[i];
        if (want && !Array.isArray(want) && "error" in want) {
          if (!(g && typeof g.error === "string" && g.error.includes(want.error) && g.journalRows === 0)) { ok = false; detail += `txn ${i + 1}: want error containing '${want.error}' and an empty journal, got ${JSON.stringify(g)}; `; }
        } else if (!same(g, want)) { ok = false; detail += `txn ${i + 1}: want ${JSON.stringify(want)} got ${JSON.stringify(g)}; `; }
      });
      out.push({ name: v.name, ok, detail: detail || undefined });
    } catch (e) {
      out.push({ name: v.name, ok: false, detail: "harness error: " + (e instanceof Error ? e.message : String(e)) });
    }
  }
  return out;
}
