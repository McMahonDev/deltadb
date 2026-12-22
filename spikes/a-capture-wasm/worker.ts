/** Dedicated worker: SQLite WASM (official build) with the capture triggers, an OPFS database, and the vector runner. */
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { runVectors } from "../../conformance/capture/runner.ts";
import { applySystemDdl, coalesce, type LogRow } from "../../src/core/capture.ts";
import type { Db } from "../../src/core/db.ts";

let sqlite3: any;
let pool: any;
let disk: any = null;

const asDb = (d: any): Db & { exec(s: string): void } => ({
  all: (sql, params) => d.exec({ sql, bind: params?.length ? params : undefined, rowMode: "object", returnValue: "resultRows" }),
  run: (sql, params) => void d.exec({ sql, bind: params?.length ? params : undefined }),
  exec: (sql) => d.exec(sql),
});

async function init() {
  sqlite3 ??= await (sqlite3InitModule as any)({ locateFile: (f: string) => new URL(f, self.location.href).href });
}

const ops: Record<string, (a: any) => Promise<any> | any> = {
  async probe() {
    await init();
    const m = asDb(new sqlite3.oo1.DB(":memory:", "c"));
    const opts = m.all<{ compile_options: string }>("select compile_options from pragma_compile_options").map((r) => r.compile_options);
    const capi = sqlite3.capi;
    const ex = sqlite3.wasm.exports ?? {};
    return {
      version: sqlite3.version.libVersion,
      hasSessionOption: opts.includes("ENABLE_SESSION"),
      hasPreupdateOption: opts.includes("ENABLE_PREUPDATE_HOOK"),
      hasFts5: opts.includes("ENABLE_FTS5"),
      jsCapiSession: Object.keys(capi).filter((k) => /session|changeset|preupdate/i.test(k)),
      wasmExportSession: Object.keys(ex).filter((k) => /session|changeset|preupdate/i.test(k)),
      createFunction: typeof new sqlite3.oo1.DB(":memory:").createFunction,
    };
  },
  /** Does the session extension actually WORK from JS in this build? Create a session, attach, write, ask for the changeset size. */
  async sessionWorks() {
    await init();
    const d = new sqlite3.oo1.DB(":memory:", "c");
    d.exec("create table t(id text primary key, a text, b integer)");
    const pp = sqlite3.wasm.pstack.alloc(8);
    try {
      const rc = sqlite3.capi.sqlite3session_create(d, "main", pp);
      const sess = sqlite3.wasm.peekPtr(pp);
      sqlite3.capi.sqlite3session_attach(sess, null);
      const empty0 = sqlite3.capi.sqlite3session_isempty(sess);
      d.exec("insert into t values ('x','one',1); update t set a='two' where id='x'; insert into t values ('y','z',2)");
      const empty1 = sqlite3.capi.sqlite3session_isempty(sess);
      const pn = sqlite3.wasm.pstack.alloc(4), pOut = sqlite3.wasm.pstack.alloc(8);
      const rc2 = sqlite3.capi.sqlite3session_changeset(sess, pn, pOut);
      const size = sqlite3.wasm.peek32(pn);
      sqlite3.capi.sqlite3_free(sqlite3.wasm.peekPtr(pOut));
      sqlite3.capi.sqlite3session_delete(sess);
      return { rc, emptyBefore: Number(empty0), emptyAfter: Number(empty1), changesetBytes: Number(size) };
    } finally { sqlite3.wasm.pstack.restore(sqlite3.wasm.pstack.pointer); }
  },
  async vectors({ schema, capture, file }) {
    await init();
    return runVectors(() => { const d = new sqlite3.oo1.DB(":memory:", "c"); const a = asDb(d); return { db: a, exec: a.exec, tx: (fn: any) => { a.exec("BEGIN"); try { const r = fn(); a.exec("COMMIT"); return r; } catch (e) { a.exec("ROLLBACK"); throw e; } } }; }, schema, capture, file);
  },
  /** Open (or reopen) the persistent OPFS database. Fresh databases get schema + capture; existing ones are left alone. */
  async openDisk({ schema, capture }) {
    await init();
    pool ??= await sqlite3.installOpfsSAHPoolVfs({ clearOnInit: false });
    disk = new pool.OpfsSAHPoolDb("/deltadb-spike.db");
    const a = asDb(disk);
    const existed = a.all<{ n: number }>("select count(*) n from sqlite_master where name = 'team'")[0].n > 0;
    if (!existed) {
      applySystemDdl(a);
      for (const s of schema.split("--> statement-breakpoint").map((x: string) => x.trim()).filter(Boolean)) a.exec(s);
      for (const s of capture.split("--> statement-breakpoint").map((x: string) => x.trim()).filter(Boolean)) a.exec(s);
    }
    return { existed, logRows: a.all<{ n: number }>("select count(*) n from _dd_log")[0].n };
  },
  /** Execute what drizzle's sqlite-proxy sends. A write batch is ONE SQLite transaction stamped with ONE txn id. */
  exec({ stmts, mode }: { stmts: Array<{ sql: string; params: any[]; method: string }>; mode: "read" | "write" }) {
    const a = asDb(disk);
    const run = (s: { sql: string; params: any[]; method: string }) => {
      if (s.method === "run") { a.run(s.sql, s.params); return { rows: [] as any[] }; }
      const rows = disk.exec({ sql: s.sql, bind: s.params?.length ? s.params : undefined, rowMode: "array", returnValue: "resultRows" });
      return { rows: s.method === "get" ? (rows[0] ?? undefined) : rows };
    };
    if (mode === "read") return stmts.map(run);
    a.exec("BEGIN");
    try {
      a.run("UPDATE _dd_ctl SET v = v + 1 WHERE k = 'txn'");
      const out = stmts.map(run);
      a.exec("COMMIT");
      return out;
    } catch (e) { a.exec("ROLLBACK"); throw e; }
  },
  journal() {
    const a = asDb(disk);
    const rows = a.all<LogRow>("select * from _dd_log order by n");
    const byTxn = new Map<number, LogRow[]>();
    for (const r of rows) byTxn.set(r.txn, [...(byTxn.get(r.txn) ?? []), r]);
    return { rows: rows.length, batches: [...byTxn.entries()].map(([txn, rs]) => ({ txn, ops: coalesce(rs) })) };
  },
  /** Which tables does a query read? EXPLAIN's OpenRead root pages mapped through sqlite_master: no authorizer needed. */
  readSet({ sql }: { sql: string }) {
    const a = asDb(disk);
    const plan = a.all<{ opcode: string; p2: number }>(`EXPLAIN ${sql}`).filter((r) => r.opcode === "OpenRead").map((r) => r.p2);
    if (!plan.length) return [];
    const names = a.all<{ name: string; tbl_name: string; rootpage: number }>(`select name, tbl_name, rootpage from sqlite_master where rootpage in (${plan.join(",")})`);
    return [...new Set(names.map((n) => n.tbl_name))].sort();
  },
  /** Cost of capture: bulk insert with and without triggers, on the OPFS database. */
  bench({ n }: { n: number }) {
    const a = asDb(disk);
    const time = (label: string, fn: () => void) => { const t = performance.now(); fn(); return [label, Math.round((performance.now() - t) * 10) / 10] as const; };
    const out: Record<string, number> = {};
    const insert = (prefix: string) => {
      a.exec("BEGIN");
      const st = disk.prepare("INSERT INTO roster_entry(id,team_id,player_id,slot,acquired_at) VALUES (?,?,?,?,?)");
      for (let i = 0; i < n; i++) { st.bind([`${prefix}${i}`, "t1", `${prefix}p${i}`, "BN", 1000]).step(); st.reset(); }
      st.finalize();
      a.exec("COMMIT");
    };
    a.run("UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'");
    out.insertNoCapture = time("a", () => insert("a"))[1];
    a.run("UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'");
    out.insertWithCapture = time("b", () => insert("b"))[1];
    out.updateWithCapture = time("c", () => { a.exec("BEGIN"); a.run("UPDATE roster_entry SET slot = 'QB' WHERE id LIKE 'b%'"); a.exec("COMMIT"); })[1];
    out.coalesceAll = time("d", () => { coalesce(a.all<LogRow>("select * from _dd_log where tbl='roster_entry' and txn >= 0")); })[1];
    a.run("DELETE FROM _dd_log"); a.run("UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'"); a.run("DELETE FROM roster_entry WHERE id LIKE 'a%' OR id LIKE 'b%'"); a.run("UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'");
    return { rows: n, ms: out };
  },
};

self.onmessage = async (ev: MessageEvent) => {
  const { id, op, arg } = ev.data;
  try { (self as any).postMessage({ id, ok: true, result: await ops[op](arg) }); }
  catch (e) { (self as any).postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) }); }
};
