/**
 * Write capture: plain SQL writes -> a change journal, by triggers.
 *
 * The trigger SQL is GENERATED here (TypeScript, at build time, by `deltadb generate`) and shipped as plain .sql next
 * to the Drizzle migrations. Runtimes without this generator (Swift) just execute the file. The same file runs on the
 * client (journal = offline write queue) and in the Durable Object (journal = what to fan out).
 */
import type { Db, Row } from "./db.ts";
import { q } from "./db.ts";

export interface TableSpec {
  name: string;
  /** Single-column primary key (v1 limitation). */
  pk: string;
  columns: string[];
}

/** System tables, created on every database before the app's tables. */
export const SYSTEM_DDL = [
  `CREATE TABLE IF NOT EXISTS _dd_ctl (k TEXT PRIMARY KEY, v INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS _dd_meta (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID`,
  // the journal: one row per changed row per statement, with full before/after images
  `CREATE TABLE IF NOT EXISTS _dd_log (
     n INTEGER PRIMARY KEY AUTOINCREMENT,
     txn INTEGER NOT NULL,
     tbl TEXT NOT NULL,
     pk TEXT NOT NULL,
     op TEXT NOT NULL,
     old TEXT,
     new TEXT,
     base INTEGER
   )`,
  // server-assigned version (the commit seq that last wrote the row) of every row this database holds
  `CREATE TABLE IF NOT EXISTS _dd_row (tbl TEXT NOT NULL, pk TEXT NOT NULL, v INTEGER NOT NULL, del INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tbl, pk)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS _dd_row_v ON _dd_row(v)`,
  // server only: outcome of every client batch (idempotency + "after" references), harmless and empty on clients
  `CREATE TABLE IF NOT EXISTS _dd_batch (client_id TEXT NOT NULL, batch_id TEXT NOT NULL, ok INTEGER NOT NULL, seq INTEGER NOT NULL, conflict TEXT, at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (client_id, batch_id)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS _dd_batch_at ON _dd_batch(at)`,
  // which migrations this database has applied (identity = content hash; a changed history is detected, not silently skipped)
  `CREATE TABLE IF NOT EXISTS _dd_migrations (idx INTEGER PRIMARY KEY, tag TEXT NOT NULL, hash TEXT NOT NULL, compat TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID`,
];

/**
 * Create the library's own tables if they are missing. Writes NOTHING on a database that already has them: in a Durable Object a
 * wake that wrote anything can no longer switch foreign_keys back on in the same event (MEASURED), so warm wakes must stay read-only.
 */
/** What a runtime without `applySystemDdl` (a Swift client, a SQL file) runs after SYSTEM_DDL. */
export const SYSTEM_DEFAULTS = `INSERT OR IGNORE INTO _dd_ctl(k, v) VALUES ('capture', 1), ('txn', 0)`;
export function applySystemDdl(db: Db) {
  for (const s of SYSTEM_DDL) db.run(s);
  if (!db.all(`SELECT 1 FROM _dd_ctl WHERE k = 'capture'`).length) db.run(`INSERT INTO _dd_ctl(k, v) VALUES ('capture', 1), ('txn', 0)`);
}

/** Read the tables of a (migrated) database. `only` limits which tables are captured. */
export function readTables(db: Db, only?: string[]): TableSpec[] {
  const names = db
    .all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_dd\\_%' ESCAPE '\\' AND name NOT LIKE '\\_\\_drizzle%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE '%\\_fts%' ESCAPE '\\' ORDER BY name`)
    .map((r) => r.name)
    .filter((n) => !only || only.includes(n));
  return names.map((name) => {
    const info = db.all<{ name: string; pk: number }>(`PRAGMA table_info(${q(name)})`);
    const pks = info.filter((c) => c.pk > 0);
    if (pks.length !== 1) throw new Error(`table ${name}: deltadb v1 needs exactly one primary key column (found ${pks.length})`);
    return { name, pk: pks[0].name, columns: info.map((c) => c.name) };
  });
}

/**
 * SQL expression building a JSON object of all columns of NEW or OLD. SQLite functions take at most 32 arguments in
 * Durable Objects (documented limit "Arguments per SQL function: 32"), so: json_object for the first 15 columns, then
 * nested json_set for 15 more at a time. (json_patch would drop NULL columns.)
 */
export function imageSql(which: "NEW" | "OLD", cols: string[]): string {
  const pair = (c: string) => [`'${c}'`, `${which}.${q(c)}`];
  let expr = `json_object(${cols.slice(0, 15).flatMap(pair).join(", ")})`;
  for (let i = 15; i < cols.length; i += 15) {
    expr = `json_set(${expr}, ${cols.slice(i, i + 15).flatMap((c) => [`'$.${c}'`, `${which}.${q(c)}`]).join(", ")})`;
  }
  return expr;
}

const ON = `(SELECT v FROM _dd_ctl WHERE k = 'capture') = 1`;
const TXN = `(SELECT v FROM _dd_ctl WHERE k = 'txn')`;

export function captureTriggers(t: TableSpec): string[] {
  const n = q(t.name);
  const pkOf = (w: "NEW" | "OLD") => `CAST(${w}.${q(t.pk)} AS TEXT)`;
  const base = (w: "NEW" | "OLD") => `(SELECT v FROM _dd_row WHERE tbl = '${t.name}' AND pk = ${pkOf(w)})`;
  const others = t.columns.filter((c) => c !== t.pk);
  const changed = others.length ? others.map((c) => `OLD.${q(c)} IS NOT NEW.${q(c)}`).join(" OR ") : "0";
  return [
    `DROP TRIGGER IF EXISTS ${q(`_dd_${t.name}_i`)}`,
    `DROP TRIGGER IF EXISTS ${q(`_dd_${t.name}_u`)}`,
    `DROP TRIGGER IF EXISTS ${q(`_dd_${t.name}_d`)}`,
    `DROP TRIGGER IF EXISTS ${q(`_dd_${t.name}_k`)}`,
    `CREATE TRIGGER ${q(`_dd_${t.name}_i`)} AFTER INSERT ON ${n} WHEN ${ON}
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES (${TXN}, '${t.name}', ${pkOf("NEW")}, 'i', NULL, ${imageSql("NEW", t.columns)}, ${base("NEW")});
END`,
    `CREATE TRIGGER ${q(`_dd_${t.name}_u`)} AFTER UPDATE ON ${n} WHEN ${ON} AND (${changed})
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES (${TXN}, '${t.name}', ${pkOf("NEW")}, 'u', ${imageSql("OLD", t.columns)}, ${imageSql("NEW", t.columns)}, ${base("NEW")});
END`,
    `CREATE TRIGGER ${q(`_dd_${t.name}_d`)} AFTER DELETE ON ${n} WHEN ${ON}
BEGIN
  INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
  VALUES (${TXN}, '${t.name}', ${pkOf("OLD")}, 'd', ${imageSql("OLD", t.columns)}, NULL, ${base("OLD")});
END`,
    // the primary key is the row's identity on the wire; changing it is not a diff we can express
    `CREATE TRIGGER ${q(`_dd_${t.name}_k`)} BEFORE UPDATE OF ${q(t.pk)} ON ${n} WHEN OLD.${q(t.pk)} IS NOT NEW.${q(t.pk)}
BEGIN
  SELECT RAISE(ABORT, 'deltadb: primary key of ${t.name} is immutable (delete and insert instead)');
END`,
  ];
}

/** The whole capture file for a migrated database: every synced table, idempotent (safe to re-run after any migration). */
export function captureSql(tables: TableSpec[]): string[] {
  return tables.flatMap(captureTriggers);
}

/** Remove triggers of tables that no longer exist (a migration dropped them with the table, this is belt and braces). */
export function dropCapture(db: Db, table: string) {
  for (const s of ["i", "u", "d", "k"]) db.run(`DROP TRIGGER IF EXISTS ${q(`_dd_${table}_${s}`)}`);
}

// ---- journal -> ops --------------------------------------------------------------------------------------------

export interface LogRow { n: number; txn: number; tbl: string; pk: string; op: string; old: string | null; new: string | null; base: number | null }

export type { WireOp } from "./protocol.ts";
import type { WireOp } from "./protocol.ts";

const same = (a: unknown, b: unknown) => a === b || (typeof a === "number" && typeof b === "number" && a === b);

/**
 * Coalesce journal rows of ONE transaction into row-level ops: first old image, last new image, base of the first.
 * insert+delete cancels, delete+insert becomes an update, an update that changes nothing disappears.
 */
export function coalesce(rows: LogRow[]): WireOp[] {
  const groups = new Map<string, LogRow[]>();
  for (const r of [...rows].sort((a, b) => a.n - b.n)) {
    const k = `${r.tbl}\u0000${r.pk}`;
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  const ops: WireOp[] = [];
  for (const g of groups.values()) {
    const first = g[0], last = g[g.length - 1];
    const old: Row | null = first.old === null ? null : JSON.parse(first.old);
    const nw: Row | null = last.new === null ? null : JSON.parse(last.new);
    if (old === null && nw === null) continue;
    if (old === null) ops.push({ t: first.tbl, k: first.pk, o: "i", row: nw!, base: null });
    else if (nw === null) ops.push({ t: first.tbl, k: first.pk, o: "d", base: first.base });
    else {
      const set: Row = {};
      for (const c of Object.keys(nw)) if (!same(old[c], nw[c])) set[c] = nw[c];
      if (Object.keys(set).length) ops.push({ t: first.tbl, k: first.pk, o: "u", set, base: first.base });
    }
  }
  return ops;
}

/** The conflict log is a synced system table with the same shape everywhere (server, TypeScript client, Swift client). */
export const CONFLICT_DDL = `CREATE TABLE IF NOT EXISTS dd_conflict (
  id TEXT PRIMARY KEY NOT NULL,
  batch_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  user_id TEXT,
  tbl TEXT,
  pk TEXT,
  op TEXT,
  reason TEXT NOT NULL,
  detail TEXT,
  base_v INTEGER,
  current_v INTEGER,
  attempted TEXT NOT NULL,
  "current" TEXT,
  attempted_at INTEGER NOT NULL,
  arrived_at INTEGER NOT NULL,
  arrived_seq INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  resolved_by TEXT,
  resolved_at INTEGER,
  note TEXT
)`;
export const CONFLICT_TABLE: TableSpec = {
  name: "dd_conflict", pk: "id",
  columns: ["id", "batch_id", "client_id", "user_id", "tbl", "pk", "op", "reason", "detail", "base_v", "current_v", "attempted", "current", "attempted_at", "arrived_at", "arrived_seq", "status", "resolved_by", "resolved_at", "note"],
};
