/**
 * The Schema API. The Drizzle (sqlite-core) schema is the single source of truth: tables, columns, constraints, migrations.
 * deltadb adds, on top and without changing the Drizzle objects:
 *   - `defineSchema(tables)`: which tables exist in one scope's database, checked against deltadb's v1 limits;
 *   - `shape(table).where(...)`: the slice of a table a client holds (a predicate, data not code, so every runtime agrees);
 *   - `defineRules(schema, {...})`: SERVER-ONLY: who may read which rows, which columns clients may write, the conflict rule,
 *     a policy per table and the in-transaction `onWrite` hook. Rules never ship to clients (import them only on the hub).
 * Generated artifacts (`deltadb generate`): migrations + capture SQL + a manifest for the client, and Swift types (stub).
 */
import { getTableColumns, getTableName } from "drizzle-orm";
import { getTableConfig, type SQLiteTable } from "drizzle-orm/sqlite-core";
import type { Db, Row } from "../core/db.ts";
import type { Expr, Leaf, Scalar } from "../core/predicate.ts";
import type { Sub } from "../core/protocol.ts";
import type { WindowSpec } from "../core/window.ts";

export type { Expr, Leaf, Scalar, Sub };
export { and, or, not, eq, ne, lt, lte, gt, gte, inList, notIn, all, isNull } from "./where.ts";

// ---- schema -------------------------------------------------------------------------------------------------------------
export interface ColumnMeta { name: string; key: string; type: string; sqlType: string; notNull: boolean; hasDefault: boolean; primary: boolean }
export interface TableMeta { name: string; key: string; pk: string; columns: ColumnMeta[]; checks: string[]; uniques: string[][]; foreignKeys: Array<{ columns: string[]; foreignTable: string; foreignColumns: string[]; onDelete?: string }> }

export interface DeltaSchema<T extends Record<string, SQLiteTable> = Record<string, SQLiteTable>> {
  /** the Drizzle tables as given (camelCase keys of your choice) */
  tables: T;
  /** SQL table name -> description derived from the Drizzle objects */
  meta: Record<string, TableMeta>;
  /** SQL table name -> Drizzle table object */
  byName: Record<string, SQLiteTable>;
}

export class SchemaError extends Error {}

/** Describe the tables of ONE scope's database. Throws a clear error for what deltadb v1 does not support. */
export function defineSchema<T extends Record<string, SQLiteTable>>(tables: T): DeltaSchema<T> {
  const meta: Record<string, TableMeta> = {}, byName: Record<string, SQLiteTable> = {};
  for (const [key, table] of Object.entries(tables)) {
    const cfg = getTableConfig(table);
    const name = getTableName(table);
    if (name.startsWith("_dd_") || name === "dd_conflict") throw new SchemaError(`table ${name}: the names _dd_* and dd_conflict are reserved`);
    const primaryCols = cfg.columns.filter((c) => c.primary);
    const compositePk = cfg.primaryKeys?.[0]?.columns.length ?? 0;
    if (compositePk > 1 || primaryCols.length + (compositePk ? 1 : 0) !== 1) {
      throw new SchemaError(`table ${name}: deltadb v1 needs exactly one primary key column (found ${compositePk > 1 ? "a composite key" : primaryCols.length}); give the row a surrogate text id (decision 10)`);
    }
    const keyOf = new Map<unknown, string>(Object.entries(getTableColumns(table)).map(([k, c]) => [c, k]));
    const columns: ColumnMeta[] = cfg.columns.map((c) => ({
      name: c.name, key: keyOf.get(c) ?? c.name,
      type: c.dataType, sqlType: c.getSQLType(), notNull: c.notNull, hasDefault: c.hasDefault, primary: c.primary,
    }));
    if (cfg.columns.length > 100) throw new SchemaError(`table ${name}: ${cfg.columns.length} columns, the Durable Object SQLite limit is 100`);
    const blob = cfg.columns.find((c) => /blob/i.test(c.getSQLType()));
    if (blob) throw new SchemaError(`table ${name}.${blob.name}: BLOB columns are not supported in v1 (keep bytes in R2 and store a reference)`);
    if (byName[name]) throw new SchemaError(`table ${name} appears twice`);
    meta[name] = {
      name, key, pk: primaryCols[0]?.name ?? cfg.primaryKeys[0].columns[0].name, columns,
      checks: cfg.checks.map((c) => c.name),
      uniques: cfg.uniqueConstraints.map((u) => u.columns.map((c) => c.name)),
      foreignKeys: cfg.foreignKeys.map((f) => { const r = f.reference(); return { columns: r.columns.map((c) => c.name), foreignTable: getTableName(r.foreignTable), foreignColumns: r.foreignColumns.map((c) => c.name), onDelete: f.onDelete }; }),
    };
    byName[name] = table;
  }
  return { tables, meta, byName };
}

/** SQL name of a column given as a Drizzle column or as a string. */
export const colName = (c: string | { name: string }) => (typeof c === "string" ? c : c.name);

// ---- shapes -----------------------------------------------------------------------------------------------------------
export class ShapeBuilder {
  constructor(readonly table: string, private expr: Expr = { all: true }, private sid?: string, private win?: WindowSpec) {}
  where(e: Expr) { return new ShapeBuilder(this.table, "all" in this.expr ? e : { and: [this.expr, e] }, this.sid, this.win); }
  /** a stable id (default: the table plus a hash of the predicate and the order) */
  named(id: string) { return new ShapeBuilder(this.table, this.expr, id, this.win); }
  /**
   * Hold only the first `limit` rows of an order, kept live (DESIGN 23): `shape(message).where(eq(message.mailboxId, id)).window({ order: message.date, dir: "desc", limit: 100 })`.
   * The order column must be NOT NULL and an index must start with the equality columns of `where`, then the order column.
   */
  window(w: { order: string | { name: string }; dir?: "asc" | "desc"; limit: number; page?: number; whole?: boolean; slack?: number }) {
    return new ShapeBuilder(this.table, this.expr, this.sid, { ...w, order: colName(w.order) });
  }
  get id() { return this.sid ?? `${this.table}:${hash(JSON.stringify([this.expr, this.win ? [this.win.order, this.win.dir ?? "asc"] : null]))}`; }
  toSub(): Sub { return { id: this.id, table: this.table, ...("all" in this.expr ? {} : { where: this.expr }), ...(this.win ? { window: this.win } : {}) }; }
}
/** A slice of one table: `shape(rosterEntry).where(eq(rosterEntry.teamId, id))`. Pass it to `scope.subscribe(...)`. */
export function shape(table: SQLiteTable | string): ShapeBuilder { return new ShapeBuilder(typeof table === "string" ? table : getTableName(table)); }
function hash(s: string) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(36); }

// ---- rules (SERVER ONLY) ------------------------------------------------------------------------------------------------
/** The authenticated user of one socket. `role` and any extra claims come from your authenticate hook (e.g. `teamId`). */
export interface Principal { userId: string; role: string; [claim: string]: unknown }

export interface PolicyCtx {
  principal: Principal;
  table: string;
  op: "i" | "u" | "d";
  /** the row before the op (null on insert) and after it (null on delete): complete rows */
  before: Row | null;
  after: Row | null;
  /** read-only use inside `policy`; `onWrite` may write (the writes are part of the same commit and are fanned out like any change) */
  db: Db;
  /** hub clock, ms */
  now: number;
  /** the client write this op belongs to: its device (`clientId`), its id (`batchId`, unique per device: a natural idempotency key for a write-back queue) and the op's position in it */
  clientId: string;
  batchId: string;
  opIndex: number;
}

export interface TableRules {
  /**
   * Which rows a principal may RECEIVE. `true` = every row; a function returns a predicate over the row. A table without `read`
   * is server-internal: it cannot be subscribed to. (Allowlist, like drizzle-zero's.)
   */
  read?: true | ((p: Principal) => Expr);
  /** may clients write this table at all? (default false: ingest/server only) */
  clientWrites?: boolean;
  /** columns a client may set (default: all but the primary key) */
  writable?: string[];
  /** reject (default): the write carries the base version and loses if the row moved. lww: last arrival wins, per changed column. */
  conflict?: "reject" | "lww";
  /** return true, or a reason string to refuse. Runs for every op of a client batch, before it is applied. */
  policy?: (c: PolicyCtx) => true | string;
  /** runs inside the same commit after the op was applied: derived writes, cross-row invariants. Throw `Reject` to refuse. */
  onWrite?: (c: PolicyCtx) => void;
}

export interface Rules<S extends DeltaSchema<any> = DeltaSchema<any>> {
  schema: S;
  tables: Record<string, TableRules>;
  /** roles that see every row of the conflict log and may resolve conflicts (default: ["admin"]) */
  adminRoles: string[];
}

export function defineRules<S extends DeltaSchema<any>>(schema: S, tables: { [K in keyof S["meta"] & string]?: TableRules }, opts: { adminRoles?: string[] } = {}): Rules<S> {
  for (const [name, r] of Object.entries(tables as Record<string, TableRules>)) {
    if (!schema.meta[name]) throw new SchemaError(`rules for unknown table ${name}`);
    if (r.clientWrites && !r.read) throw new SchemaError(`table ${name}: clientWrites needs a read rule (a client must be able to read what it writes)`);
    if (r.writable) for (const c of r.writable) if (!schema.meta[name].columns.some((x) => x.name === c)) throw new SchemaError(`table ${name}: writable column ${c} does not exist`);
  }
  return { schema, tables: tables as Record<string, TableRules>, adminRoles: opts.adminRoles ?? ["admin"] };
}

/** Throw from `policy` / `onWrite` to refuse the batch with a reason the user sees in the conflict log. */
export class Reject extends Error {
  constructor(public reason: import("../core/protocol.ts").Reason, message: string, public opIndex = -1) { super(message); }
}
