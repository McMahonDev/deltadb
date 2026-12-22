/** Page: plain Drizzle calls on the main thread, SQL executed in the worker's SQLite WASM; every write is captured by triggers. */
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { eq } from "drizzle-orm";

export const team = sqliteTable("team", {
  id: text("id").primaryKey(), name: text("name").notNull(), abbr: text("abbr").notNull(),
  waiverPriority: integer("waiver_priority").notNull(), faabRemaining: integer("faab_remaining").notNull().default(100),
  autodraft: integer("autodraft", { mode: "boolean" }).notNull().default(false), note: text("note"),
});
export const rosterEntry = sqliteTable("roster_entry", {
  id: text("id").primaryKey(), teamId: text("team_id").notNull(), playerId: text("player_id").notNull(),
  slot: text("slot").notNull(), acquiredAt: integer("acquired_at").notNull(),
});

const worker = new Worker("./worker.js", { type: "module" });
let next = 1;
const waiting = new Map<number, { ok: (v: any) => void; err: (e: Error) => void }>();
worker.onmessage = (ev) => { const w = waiting.get(ev.data.id); if (!w) return; waiting.delete(ev.data.id); ev.data.ok ? w.ok(ev.data.result) : w.err(new Error(ev.data.error)); };
const call = (op: string, arg?: unknown) => new Promise<any>((ok, err) => { const id = next++; waiting.set(id, { ok, err }); worker.postMessage({ id, op, arg }); });

const isWrite = (sql: string) => !/^\s*(select|with|explain|pragma)/i.test(sql);
export const db = drizzle(
  async (sql, params, method) => {
    const [r] = await call("exec", { stmts: [{ sql, params, method }], mode: isWrite(sql) ? "write" : "read" });
    return { rows: r.rows };
  },
  // db.batch([...]): ONE transaction, ONE txn id: the unit that becomes one atomic write on the server
  async (queries: any) => (await call("exec", { stmts: queries, mode: "write" })).map((r: any) => ({ rows: r.rows })),
);

Object.assign(window, { call, db, team, rosterEntry, eq });
(window as any).ready = true;
