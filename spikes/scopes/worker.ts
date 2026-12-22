/** Dedicated worker for the scope-overhead spike: SQLite WASM + OPFS SAH pool, one database file per scope. */
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { migrations } from "../hub-worker/migrations.gen.ts";
import { migrate } from "../../src/core/migrate.ts";
import type { Db } from "../../src/core/db.ts";

let sqlite3: any, pool: any;
const dbs = new Map<string, any>();
const asDb = (d: any): Db & { exec(s: string): void } => ({
  all: (sql, params) => d.exec({ sql, bind: params?.length ? params : undefined, rowMode: "object", returnValue: "resultRows" }),
  run: (sql, params) => void d.exec({ sql, bind: params?.length ? params : undefined }),
  exec: (sql) => d.exec(sql),
});
const tx = (d: any) => <T,>(fn: () => T): T => { d.exec("BEGIN"); try { const r = fn(); d.exec("COMMIT"); return r; } catch (e) { d.exec("ROLLBACK"); throw e; } };

function mem() {
  const heap = sqlite3.wasm.heap8u().byteLength;
  return {
    wasmHeapMB: +(heap / 1048576).toFixed(1),
    sqliteMemUsedMB: sqlite3.wasm.exports.sqlite3_memory_used ? +(Number(sqlite3.wasm.exports.sqlite3_memory_used()) / 1048576).toFixed(2) : null,
    jsHeapMB: (performance as any).memory ? +((performance as any).memory.usedJSHeapSize / 1048576).toFixed(1) : null,
    poolCapacity: pool?.getCapacity?.() ?? null,
    poolFiles: pool?.getFileCount?.() ?? null,
    openDbs: dbs.size,
  };
}

const ops: Record<string, (a: any) => Promise<any> | any> = {
  async init({ clear, capacity }: { clear: boolean; capacity?: number }) {
    const t = performance.now();
    sqlite3 ??= await (sqlite3InitModule as any)({ locateFile: (f: string) => new URL(f, self.location.href).href });
    pool ??= await sqlite3.installOpfsSAHPoolVfs({ clearOnInit: clear, ...(capacity ? { initialCapacity: capacity } : {}) });
    return { ms: Math.round(performance.now() - t), ...mem() };
  },
  /** Open (create + migrate on first use) the database of one scope. */
  async open({ name }: { name: string }) {
    const t = performance.now();
    // The SAH pool keeps every pooled file open as a FileSystemSyncAccessHandle and fails with SQLITE_CANTOPEN (lazily, at the first statement)
    // when no free slot is left: one slot per database file plus one per concurrently open rollback journal. The library has to pre-size it.
    let grew: string | null = null;
    if (pool.getCapacity() - pool.getFileCount() < 3) { grew = `capacity ${pool.getCapacity()} -> ${pool.getCapacity() + 4}`; await pool.addCapacity(4); }
    const d = new pool.OpfsSAHPoolDb(`/scope-${name}.db`);
    dbs.set(name, d);
    const a = asDb(d);
    const existed = a.all<{ n: number }>("select count(*) n from sqlite_master")[0].n > 0;
    a.run("PRAGMA foreign_keys = OFF");
    const r = migrate(a, migrations, tx(d));
    a.run("PRAGMA foreign_keys = OFF");   // migrate() restores the connection default; the client engine runs with FK checks off (partial replicas)
    a.run("INSERT OR IGNORE INTO _dd_meta(k, v) VALUES ('lastSeq', ''), ('epoch', '')");
    const m = (k: string) => a.all<{ v: string }>("select v from _dd_meta where k = ?", [k])[0]?.v ?? "";
    return { grew, existed, migrated: r.applied.length, ms: +(performance.now() - t).toFixed(1), lastSeq: m("lastSeq") === "" ? null : Number(m("lastSeq")), epoch: m("epoch") || null };
  },
  /** Apply a snapshot or delta frame set the way the engine does: capture off, upsert the row, keep the version. */
  apply({ name, frames }: { name: string; frames: any[] }) {
    const d = dbs.get(name), a = asDb(d), t = performance.now();
    const first = frames[0];
    let n = 0;
    tx(d)(() => {
      a.run("UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'");
      if (frames.some((f) => f.reset)) { for (const tb of ["player", "roster_entry", "fantasy_team", "draft_pick", "draft", "league_member", "lineup_lock"]) a.run(`DELETE FROM ${tb}`); a.run("DELETE FROM _dd_row"); }
      const prep = new Map<string, any>();
      for (const f of frames) for (const c of f.changes) {
        n++;
        if (c.d === null) { a.run(`DELETE FROM "${c.t}" WHERE id = ?`, [c.k]); a.run("DELETE FROM _dd_row WHERE tbl = ? AND pk = ?", [c.t, c.k]); continue; }
        const cols = Object.keys(c.d);
        const sql = `INSERT OR REPLACE INTO "${c.t}" (${cols.map((x) => `"${x}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})`;
        let st = prep.get(sql); if (!st) { st = d.prepare(sql); prep.set(sql, st); }
        st.bind(cols.map((x) => c.d[x])).step(); st.reset();
        a.run("INSERT OR REPLACE INTO _dd_row(tbl, pk, v) VALUES (?, ?, ?)", [c.t, c.k, c.v]);
      }
      for (const st of prep.values()) st.finalize();
      a.run("UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'");
      a.run("INSERT OR REPLACE INTO _dd_meta(k, v) VALUES ('lastSeq', ?), ('epoch', ?)", [String(first.seq), first.epoch]);
    });
    return { rows: n, ms: +(performance.now() - t).toFixed(1) };
  },
  /** A normal local write (capture on) and what the SAH pool holds while it is in flight (journal file). */
  write({ name }: { name: string }) {
    const d = dbs.get(name), a = asDb(d);
    d.exec("BEGIN");
    a.run("UPDATE _dd_ctl SET v = v + 1 WHERE k = 'txn'");
    a.run("UPDATE player SET adp = adp WHERE id = (SELECT min(id) FROM player)");
    a.run("UPDATE player SET name = name || '!' WHERE id = (SELECT min(id) FROM player)");
    const during = pool.getFileCount();
    d.exec("COMMIT");
    return { filesDuringWrite: during, filesAfter: pool.getFileCount(), journalRows: a.all<{ n: number }>("select count(*) n from _dd_log")[0].n };
  },
  /** Typical screen queries: warms each connection's page cache. */
  query({ name }: { name: string }) {
    const a = asDb(dbs.get(name)); const t = performance.now();
    const n = a.all<{ n: number }>("select count(*) n from player where active = 1")[0].n;
    a.all("select p.id, p.name from player p order by p.adp limit 50");
    return { players: n, ms: +(performance.now() - t).toFixed(1) };
  },
  /** Baseline for "one database with everything": synthetic rows, no network. */
  single({ rows }: { rows: number }) {
    const t = performance.now();
    const d = new pool.OpfsSAHPoolDb("/single.db");
    dbs.set("single", d);
    const a = asDb(d);
    a.run("PRAGMA foreign_keys = OFF");
    migrate(a, migrations, tx(d));
    const mig = performance.now() - t;
    tx(d)(() => {
      a.run("UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'");
      const st = d.prepare("INSERT INTO player(id,name,positions,pro_team_id,active,adp) VALUES (?,?,?,?,?,?)");
      for (let i = 0; i < rows; i++) { st.bind([`p${i}`, `Player ${i}`, '["QB"]', `T${i % 32}`, i % 5 ? 1 : 0, i]).step(); st.reset(); }
      st.finalize();
      a.run("UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'");
    });
    return { migrateMs: +mig.toFixed(1), totalMs: +(performance.now() - t).toFixed(1) };
  },
  closeAll() { for (const d of dbs.values()) d.close(); dbs.clear(); return mem(); },
  mem() { return mem(); },
  gc() { (globalThis as any).gc?.(); return true; },
};

self.onmessage = async (ev: MessageEvent) => {
  const { id, op, arg } = ev.data;
  try { (self as any).postMessage({ id, ok: true, result: await ops[op](arg) }); }
  catch (e) { (self as any).postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) }); }
};
