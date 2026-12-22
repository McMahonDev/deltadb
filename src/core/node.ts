/** node:sqlite as a Conn: tests, Node tools, servers running a replica. */
import { DatabaseSync } from "node:sqlite";
import type { Conn, Param } from "./db.ts";

export function openNodeDb(path = ":memory:"): Conn & { raw: DatabaseSync } {
  const d = new DatabaseSync(path);
  d.exec("PRAGMA journal_mode = WAL");
  let depth = 0, sp = 0;
  const stmts = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  const prep = (sql: string) => { let s = stmts.get(sql); if (!s) { s = d.prepare(sql); if (stmts.size > 300) stmts.clear(); stmts.set(sql, s); } return s; };
  // schema changes invalidate prepared statements in node:sqlite only by re-preparing; keep it simple and safe: no cache across DDL
  const dropCache = () => stmts.clear();
  return {
    raw: d,
    all: (sql, params: Param[] = []) => { if (/^\s*(CREATE|DROP|ALTER|PRAGMA)/i.test(sql)) dropCache(); return prep(sql).all(...(params as any[])) as any[]; },
    run: (sql, params: Param[] = []) => { if (/^\s*(CREATE|DROP|ALTER|PRAGMA)/i.test(sql)) dropCache(); void prep(sql).run(...(params as any[])); },
    exec: (sql) => { dropCache(); d.exec(sql); },
    values(sql, params: Param[] = []) { const s = d.prepare(sql); s.setReturnArrays(true); return s.all(...(params as any[])) as unknown as any[][]; },
    tx<T>(fn: () => T): T {
      if (depth > 0) { const name = `sp${++sp}`; d.exec(`SAVEPOINT ${name}`); try { const r = fn(); d.exec(`RELEASE ${name}`); return r; } catch (e) { d.exec(`ROLLBACK TO ${name}`); d.exec(`RELEASE ${name}`); throw e; } }
      depth++; d.exec("BEGIN IMMEDIATE");
      try { const r = fn(); d.exec("COMMIT"); return r; } catch (e) { try { d.exec("ROLLBACK"); } catch { /* already rolled back */ } throw e; } finally { depth--; }
    },
    close: () => d.close(),
  };
}
