/**
 * Applying Drizzle-generated migrations. The same algorithm runs on the client (TypeScript or Swift) and in a Durable Object
 * waking up. A "migration" here is a Drizzle SQL file already split into statements, plus the capture SQL (trigger set) valid
 * for the schema AFTER that migration, plus a compat class and a content hash computed at build time (`deltadb generate`).
 *
 * Two production findings shape this file (DESIGN 10.2, MEASURED against a deployed Worker):
 *  - drizzle-kit changes constraints by rebuilding tables (copy all rows); in production that costs about 4.4 us per row and a
 *    wake that needs more CPU than the platform limit (30 s default) kills the object on every wake. So a migration is
 *    estimated BEFORE it runs, and over budget it is refused (MigrationOverBudget) instead of attempted; the server then offers
 *    the chunked path (src/server/chunked.ts).
 *  - PRAGMA foreign_keys is ignored once an event has written anything, so it is switched OFF first, before any write.
 */
import type { Db } from "./db.ts";
import { q } from "./db.ts";
import { applySystemDdl } from "./capture.ts";

export interface Migration {
  idx: number;
  tag: string;
  /** content hash of the SQL file: the identity of the migration (a changed history is detected, never silently skipped) */
  hash: string;
  statements: string[];
  /** DROP/CREATE TRIGGER statements for every synced table, as the schema is after this migration. */
  capture: string[];
  /** additive: older clients can keep working (expand). breaking: clients must upgrade first (contract). */
  compat: "additive" | "breaking";
  /** the migration changes row DATA (UPDATE/INSERT/DELETE of existing rows): the hub bumps the epoch so clients resync */
  data?: boolean;
}

export interface MigrateResult { from: number; to: number; applied: string[]; ms: number; bumpEpoch: boolean }

export interface MigrateOptions {
  /** estimated CPU budget in ms; absent = no check (clients) */
  budgetMs?: number;
  /** estimated microseconds per rebuilt row (default 5) */
  usPerRow?: number;
  /** apply regardless of the estimate (the operator decided) */
  force?: boolean;
}

export interface CostItem { migration: string; table: string; rows: number; ms: number; kind: "rebuild" | "index" }
export class MigrationOverBudget extends Error {
  constructor(public estimateMs: number, public budgetMs: number, public items: CostItem[]) {
    super(`migration needs about ${Math.round(estimateMs)} ms of CPU (budget ${budgetMs} ms): ${items.map((i) => `${i.migration}: ${i.kind} of ${i.table} (${i.rows} rows)`).join("; ")}`);
  }
}
export class MigrationHistoryError extends Error {}

const COPY = /^INSERT INTO [`"]?__new_(\w+)[`"]?\s*(\([^)]*\))?\s*SELECT\b[\s\S]*\bFROM\s+[`"]?(\w+)[`"]?\s*;?\s*$/i;
const INDEX = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+[`"]?\w+[`"]?\s+ON\s+[`"]?(\w+)[`"]?/i;
export const isCopyStatement = (s: string) => COPY.test(s.trim());
export const copyTarget = (s: string) => COPY.exec(s.trim())?.[3] ?? null;

const tableExists = (db: Db, t: string) => db.all(`SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?`, [t]).length > 0;
const countRows = (db: Db, t: string) => (db.all<{ n: number }>(`SELECT count(*) n FROM ${q(t)}`)[0]?.n ?? 0);

/** Estimated cost of the pending migrations, from the row counts of the tables they rebuild or index. */
export function estimateCost(db: Db, pending: Migration[], usPerRow = 5): { totalMs: number; items: CostItem[] } {
  const items: CostItem[] = [];
  const counts = new Map<string, number>();
  const rows = (t: string) => { if (!counts.has(t)) counts.set(t, tableExists(db, t) ? countRows(db, t) : 0); return counts.get(t)!; };
  for (const m of pending) {
    for (const raw of m.statements) {
      const s = raw.trim();
      const c = COPY.exec(s);
      if (c) { const n = rows(c[3]); items.push({ migration: m.tag, table: c[3], rows: n, ms: (n * usPerRow) / 1000, kind: "rebuild" }); continue; }
      const ix = INDEX.exec(s);
      if (ix) { const n = rows(ix[1]); if (n) items.push({ migration: m.tag, table: ix[1], rows: n, ms: (n * usPerRow * 0.4) / 1000, kind: "index" }); }
    }
  }
  return { totalMs: items.reduce((a, i) => a + i.ms, 0), items };
}

/** Throws when the database's recorded history is not a prefix of `migrations` (a hash differs, or the database is ahead). */
export function checkHistory(db: Db, migrations: Migration[]) {
  const have = db.all<{ idx: number; hash: string; tag: string }>(`SELECT idx, hash, tag FROM _dd_migrations ORDER BY idx`);
  for (const h of have) {
    const m = migrations.find((x) => x.idx === h.idx);
    if (!m) throw new MigrationHistoryError(`database has migration ${h.idx} (${h.tag}) that this code does not know: refusing to run older code on a newer database`);
    if (m.hash !== h.hash) throw new MigrationHistoryError(`migration ${h.idx} (${h.tag}) changed after it was applied (hash ${h.hash.slice(0, 8)} -> ${m.hash.slice(0, 8)}): never edit an applied migration, add a new one`);
  }
}

export function currentIdx(db: Db): number {
  const cur = db.all<{ v: string }>(`SELECT v FROM _dd_meta WHERE k = 'schema_idx'`)[0];
  return cur ? Number(cur.v) : -1;
}

/** Record that migration m is done: history row, schema_idx/hash for the version gate, capture triggers. */
export function finishMigration(db: Db, m: Migration, now: number) {
  for (const s of m.capture) db.run(s);
  db.run(`INSERT OR REPLACE INTO _dd_migrations(idx, tag, hash, compat, at) VALUES (?, ?, ?, ?, ?)`, [m.idx, m.tag, m.hash, m.compat, now]);
  db.run(`INSERT INTO _dd_meta(k, v) VALUES ('schema_idx', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, [String(m.idx)]);
  db.run(`INSERT INTO _dd_meta(k, v) VALUES ('schema_hash', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, [m.hash]);
}

/** `run` wraps one migration in a transaction (DO: transactionSync; node: BEGIN/COMMIT). */
export function migrate(db: Db, migrations: Migration[], run: <T>(fn: () => T) => T, opts: MigrateOptions = {}): MigrateResult {
  // Drizzle's table-rebuild migrations contain PRAGMA foreign_keys=OFF/ON, which SQLite ignores inside a transaction. On a
  // database with foreign_keys=ON (Durable Objects: the default) DROP TABLE of a parent would cascade-delete its children. So the
  // pragma is applied here, OUTSIDE the transaction, and the in-file PRAGMA statements are skipped. MEASURED on workerd: in a
  // Durable Object the pragma only takes effect BEFORE the first write of the event; afterwards it is silently ignored. So OFF is
  // the first statement here and switching it back ON is the next event's job (the hub's beforeEvent hook).
  const fkNow = () => (db.all<{ foreign_keys: number }>(`PRAGMA foreign_keys`)[0] as any).foreign_keys as number;
  const t0 = Date.now();
  db.run(`PRAGMA foreign_keys = OFF`);
  applySystemDdl(db);
  checkHistory(db, migrations);
  const from = currentIdx(db);
  const pending = migrations.filter((m) => m.idx > from).sort((a, b) => a.idx - b.idx);
  const applied: string[] = [];
  if (!pending.length) return { from, to: from, applied, ms: 0, bumpEpoch: false };
  if (fkNow() !== 0) throw new Error("foreign_keys could not be switched off before a migration (a write ran earlier in this event)");
  if (opts.budgetMs !== undefined && !opts.force) {
    const est = estimateCost(db, pending, opts.usPerRow);
    if (est.totalMs > opts.budgetMs) throw new MigrationOverBudget(est.totalMs, opts.budgetMs, est.items);
  }
  let bumpEpoch = false;
  try {
    for (const m of pending) {
      run(() => {
        db.run(`UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'`); // migrations are not user writes
        for (const s of m.statements) if (!/^PRAGMA\s+foreign_keys/i.test(s.replace(/;\s*$/, ""))) db.run(s);
        const bad = db.all(`PRAGMA foreign_key_check`);
        if (bad.length) throw new Error(`migration ${m.tag}: foreign_key_check found ${bad.length} violations`);
        finishMigration(db, m, Date.now());
        db.run(`UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'`);
      });
      if (m.data) bumpEpoch = true;
      applied.push(m.tag);
    }
  } finally { db.run(`PRAGMA foreign_keys = ON`); } // best effort: a no-op if this event already wrote (see above)
  return { from, to: currentIdx(db), applied, ms: Date.now() - t0, bumpEpoch };
}
