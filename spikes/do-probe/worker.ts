/** What does DO SQLite (workerd, local) allow? Run the capture vectors inside a Durable Object and probe the documented limits. */
import { DurableObject } from "cloudflare:workers";
import { runVectors } from "../../conformance/capture/runner.ts";
import { doDb } from "../../src/core/db.ts";
import vectors from "../../conformance/capture/vectors.json";
// @ts-ignore text modules (wrangler default rule for .sql)
import schemaSql from "../../conformance/capture/schema.sql";
// @ts-ignore
import captureSql from "../../conformance/capture/capture.sql";

interface Env { PROBE: DurableObjectNamespace<Probe> }

export class Probe extends DurableObject<Env> {
  /** changes every time the object is (re)constructed: proves a second call hit a NEW instance (eviction, deploy) */
  readonly boot = crypto.randomUUID();
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // a scope whose wake-up work is too slow: a stand-in for a huge lazy migration (n = recursive-CTE iterations to burn)
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec("create table if not exists burn_cfg(n integer)").toArray();
      const row = ctx.storage.sql.exec("select n from burn_cfg limit 1").toArray()[0] as { n: number } | undefined;
      if (row?.n) ctx.storage.sql.exec("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?) SELECT count(*) AS n FROM c", row.n).toArray();
    });
  }
  burn(n: number) { return this.ctx.storage.sql.exec("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?) SELECT count(*) AS n FROM c", n).one().n; }
  setBurn(n: number) { this.ctx.storage.sql.exec("create table if not exists burn_cfg(n integer)").toArray(); this.ctx.storage.sql.exec("delete from burn_cfg").toArray(); this.ctx.storage.sql.exec("insert into burn_cfg values (?)", n).toArray(); return { boot: this.boot, n }; }
  resetMe() { this.ctx.abort("test reset"); }
  ping() { return { boot: this.boot }; }

  /** Second event on an object that already has tables: which preceding statement makes PRAGMA foreign_keys = OFF stick or not? */
  fkSetup() { const sql = this.ctx.storage.sql; sql.exec("create table if not exists s1(id text primary key, x)").toArray(); sql.exec("create table if not exists s_meta(k text primary key, v)").toArray(); sql.exec("insert or ignore into s_meta values ('a', 1)").toArray(); return { boot: this.boot }; }
  fkAfter(kind: string) {
    const sql = this.ctx.storage.sql;
    const get = () => (sql.exec("PRAGMA foreign_keys").toArray()[0] as any).foreign_keys;
    const start = get();
    if (kind === "none") {}
    if (kind === "select") sql.exec("select * from s1").toArray();
    if (kind === "select_meta") sql.exec("select v from s_meta where k = 'a'").toArray();
    if (kind === "create_if_not_exists") sql.exec("create table if not exists s1(id text primary key, x)").toArray();
    if (kind === "insert_or_ignore") sql.exec("insert or ignore into s_meta values ('a', 1)").toArray();
    if (kind === "update") sql.exec("update s_meta set v = 2 where k = 'a'").toArray();
    sql.exec("PRAGMA foreign_keys = OFF").toArray();
    return { kind, start, afterOff: get(), boot: this.boot };
  }
  vector(i: number) {
    const sql = this.ctx.storage.sql;
    const db = doDb(sql);
    const file = { version: 1, vectors: [(vectors as any).vectors[i]] };
    const st = this.ctx.storage;
    return runVectors(() => ({
      db,
      exec: (s: string) => void sql.exec(s).toArray(),
      tx: <T>(fn: () => T) => st.transactionSync(fn),
    }), schemaSql as string, captureSql as string, file as any);
  }
  probe() {
    const sql = this.ctx.storage.sql;
    const out: Record<string, unknown> = {};
    const t = (name: string, fn: () => unknown) => { try { out[name] = fn(); } catch (e) { out[name] = "ERROR: " + (e instanceof Error ? e.message : String(e)); } };
    t("sqlite_version", () => sql.exec("select sqlite_version() v").one().v);
    t("pragma_foreign_keys_get", () => sql.exec("PRAGMA foreign_keys").toArray());
    t("pragma_foreign_keys_set_on", () => { sql.exec("PRAGMA foreign_keys = ON").toArray(); return sql.exec("PRAGMA foreign_keys").toArray(); });
    t("pragma_foreign_keys_set_off", () => { sql.exec("PRAGMA foreign_keys = OFF").toArray(); return sql.exec("PRAGMA foreign_keys").toArray(); });
    t("pragma_recursive_triggers_set", () => { sql.exec("PRAGMA recursive_triggers = ON").toArray(); return sql.exec("PRAGMA recursive_triggers").toArray(); });
    t("pragma_defer_foreign_keys", () => { sql.exec("PRAGMA defer_foreign_keys = ON").toArray(); return "ok"; });
    t("pragma_table_info", () => { sql.exec("create table pt(id text primary key, a int)").toArray(); return sql.exec("PRAGMA table_info(pt)").toArray().length; });
    t("compile_options", () => sql.exec("select compile_options from pragma_compile_options").toArray().map((r: any) => r.compile_options).filter((o: string) => /SESSION|PREUPDATE|FTS5|JSON|MAX_FUNCTION|MAX_VARIABLE|DEFAULT_FOREIGN|RECURSIVE/.test(o)));
    t("json_object_40_args_(20_pairs)", () => sql.exec("select json_object(" + Array.from({ length: 20 }, (_, i) => `'k${i}', ${i}`).join(",") + ") j").one().j);
    t("json_object_32_args_(16_pairs)", () => (sql.exec("select json_object(" + Array.from({ length: 16 }, (_, i) => `'k${i}', ${i}`).join(",") + ") j").one().j as string).length);
    t("json_object_34_args_(17_pairs)", () => (sql.exec("select json_object(" + Array.from({ length: 17 }, (_, i) => `'k${i}', ${i}`).join(",") + ") j").one().j as string).length);
    t("json_set_nested_30_cols", () => (sql.exec("select json_set(json_object('a',1), " + Array.from({ length: 15 }, (_, i) => `'$.k${i}', ${i}`).join(",") + ") j").one().j as string).length);
    t("fts5", () => { sql.exec("create virtual table ft using fts5(a)").toArray(); sql.exec("insert into ft values ('hello world')").toArray(); return sql.exec("select count(*) c from ft where ft match 'hello'").one().c; });
    t("trigger_create_and_fire", () => {
      sql.exec("create table tg(id text primary key, v int)").toArray();
      sql.exec("create table tlog(x text)").toArray();
      sql.exec("create trigger tg_i after insert on tg begin insert into tlog values (new.id); end").toArray();
      sql.exec("insert into tg values ('a',1)").toArray();
      return sql.exec("select count(*) c from tlog").one().c;
    });
    t("sql_exec_BEGIN_refused", () => { try { sql.exec("BEGIN").toArray(); return "allowed?!"; } catch (e) { return "refused: " + (e as Error).message; } });
    t("sql_exec_SAVEPOINT_refused", () => { try { sql.exec("SAVEPOINT a").toArray(); return "allowed?!"; } catch (e) { return "refused: " + (e as Error).message; } });
    t("transactionSync_rolls_back_on_throw", () => {
      try { this.ctx.storage.transactionSync(() => { sql.exec("insert into tg values ('rolled',1)").toArray(); throw new Error("boom"); }); } catch {}
      return sql.exec("select count(*) c from tg where id = 'rolled'").one().c;
    });
    t("nested_transactionSync_inner_rollback_keeps_outer", () => {
      this.ctx.storage.transactionSync(() => {
        sql.exec("insert into tg values ('outer',1)").toArray();
        try { this.ctx.storage.transactionSync(() => { sql.exec("insert into tg values ('inner',1)").toArray(); throw new Error("inner"); }); } catch {}
      });
      return sql.exec("select id from tg order by id").toArray().map((r: any) => r.id);
    });
    t("drop_table_drops_its_triggers", () => {
      sql.exec("drop table tg").toArray();
      return sql.exec("select count(*) c from sqlite_master where type='trigger' and name='tg_i'").one().c;
    });
    t("bound_params_100_ok_101", () => {
      sql.exec("create table bp(x)").toArray();
      const ins = (n: number) => { try { sql.exec(`insert into bp values ${Array.from({ length: n }, () => "(?)").join(",")}`, ...Array.from({ length: n }, (_, i) => i)).toArray(); return "ok"; } catch (e) { return "refused: " + (e as Error).message.slice(0, 90); } };
      return { "100": ins(100), "101": ins(101) };
    });
    t("row_and_string_sizes", () => {
      sql.exec("create table big(id integer primary key, v text)").toArray();
      const tryLen = (n: number) => { try { sql.exec("insert into big(v) values (?)", "x".repeat(n)).toArray(); return "ok"; } catch (e) { return "refused: " + (e as Error).message.slice(0, 80); } };
      return { "2 MB": tryLen(2_000_000), "7.5 MB": tryLen(7_500_000), "8.5 MB": tryLen(8_500_000) };
    });
    t("sql_function_args_32_vs_40", () => {
      const f = (n: number) => { try { sql.exec(`select json_object(${Array.from({ length: n / 2 }, (_, i) => `'k${i}', ${i}`).join(",")}) as j`).one(); return "ok"; } catch (e) { return "refused: " + (e as Error).message.slice(0, 80); } };
      return { "32 args": f(32), "34 args": f(34), "40 args": f(40), "64 args": f(64) };
    });
    t("statement_over_100KB", () => { try { sql.exec(`select '${"x".repeat(120_000)}' as v`).toArray(); return "ok"; } catch (e) { return "refused: " + (e as Error).message.slice(0, 90); } });
    t("databaseSize", () => this.ctx.storage.sql.databaseSize);
    t("rowsWritten_reported", () => { const c = sql.exec("insert into pt values ('x',1),('y',2)"); c.toArray(); return { rowsRead: c.rowsRead, rowsWritten: c.rowsWritten }; });
    return out;
  }
}

export default {
  async fetch(req: Request, env: Env) {
    const u = new URL(req.url);
    if (u.pathname === "/probe") return Response.json(await env.PROBE.getByName("probe-" + u.searchParams.get("run")).probe());
    if (u.pathname === "/burn") {
      const stub = env.PROBE.getByName("burn-" + (u.searchParams.get("name") ?? "a"));
      const n = Number(u.searchParams.get("n") ?? 0);
      const t0 = Date.now();
      try {
        const op = u.searchParams.get("op");
        const out = op === "calibrate" ? await stub.burn(n) : op === "set" ? await stub.setBurn(n) : op === "reset" ? await stub.resetMe().then(() => "reset") .catch((e: Error) => "reset: " + e.message) : await stub.ping();
        return Response.json({ ok: true, out, workerMs: Date.now() - t0 });
      } catch (e) { return Response.json({ ok: false, error: String((e as Error).message ?? e).slice(0, 300), workerMs: Date.now() - t0 }); }
    }
    if (u.pathname === "/fk3") {
      // one object per (run, kind): `setup` creates tables, a later `probe` call (after eviction or a new process) must see a NEW boot id
      const stub = env.PROBE.getByName(`fk3-${u.searchParams.get("run") ?? "persisted"}-${u.searchParams.get("kind") ?? "none"}`);
      if (u.searchParams.get("phase") === "setup") return Response.json(await stub.fkSetup());
      return Response.json(await stub.fkAfter(u.searchParams.get("kind") ?? "none"));
    }
    if (u.pathname === "/vectors") {
      const run = u.searchParams.get("run");
      const all: unknown[] = [];
      for (let i = 0; i < (vectors as any).vectors.length; i++) all.push(...(await env.PROBE.getByName(`vec-${run}-${i}`).vector(i)));
      return Response.json(all);
    }
    return new Response("probe");
  },
};
