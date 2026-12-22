/**
 * HubCore: the whole server side of one scope, independent of the runtime. A Durable Object (src/server/hub.ts) and the Node
 * test harness (src/server/testing.ts) both host it, so the same code runs in unit tests and on Cloudflare.
 *
 *   plain SQL write (client batch, ingest, import)  ->  capture triggers fill _dd_log  ->  coalesce  ->  row versions (_dd_row)
 *   ->  fan-out of row states to every socket whose shapes cover the row.
 *
 * Everything is synchronous and runs inside `host.tx` (one SQLite transaction per commit).
 */
import { CONFLICT_DDL, CONFLICT_TABLE, applySystemDdl, captureSql, type LogRow } from "../core/capture.ts";
import { q, type Db, type Row } from "../core/db.ts";
import { rowHash } from "../core/checksum.ts";
import { MAX_DEPTH, MAX_IN, match, sql as predSql, type Expr } from "../core/predicate.ts";
import { beyondSql, cmpKey, inWindow, keyOf, orderSql, withinSql, type Bound, type WinState, type WireWindow } from "../core/window.ts";
import { checkHistory, copyTarget, currentIdx, estimateCost, finishMigration, migrate, MigrationOverBudget, type Migration } from "../core/migrate.ts";
import { CLOSE, DEFAULT_LIMITS, PROTOCOL_VERSION, type AckFrame, type ChangeFrame, type HubLimits, type Reason, type RowChange, type Sub, type SyncFrame, type WireOp, type WriteFrame } from "../core/protocol.ts";
import { Reject, type PolicyCtx, type Principal, type Rules, type TableRules } from "../schema/index.ts";

export { Reject };
export type { Principal, PolicyCtx };

export interface HubSocket {
  send(text: string): void;
  close(code: number, reason?: string): void;
  /** the per-socket state that must survive hibernation (Durable Object: serializeAttachment, max 16,384 bytes) */
  get(): Att | null;
  set(a: Att): void;
}
export interface Att { p: Principal; cid: string; subs: Sub[]; ready: boolean; schema: number }

export interface HubHost {
  db: Db;
  /** run fn in one SQLite transaction (Durable Object: storage.transactionSync) */
  tx<T>(fn: () => T): T;
  sockets(): HubSocket[];
  now(): number;
  uuid(): string;
  /** called first thing in every event (Durable Object: put foreign_keys back ON, which only works before the first write) */
  beforeEvent?(): void;
  /** Durable Object alarm */
  setAlarm?(at: number): void;
}

export interface HubAlert { kind: "migration_over_budget" | "migration_failed" | "housekeeping" | "hook_failed"; message: string; detail?: unknown }
/** what `HubConfig.afterCommit` is told */
export interface CommitInfo { seq: number; /** rows changed */ changes: number; source: "write" | "ingest" | "import" }
export interface HubConfig {
  migrations: Migration[];
  rules: Rules;
  limits?: Partial<HubLimits>;
  /** the hub finishes an over-budget migration by itself, chunk by chunk, from alarms (default false: refuse and alert, an operator decides) */
  autoChunk?: boolean;
  /** rows copied per alarm / `migrateStep` call in the chunked path (default 20,000) */
  chunkRows?: number;
  /**
   * Tables whose rows may arrive after everything else when a client catches up (wide rows that nothing on screen waits for). The delta a
   * reconnecting client gets is then two syncs: the other tables first, applied at once with the client's cursor unchanged, then these, which
   * moves the cursor. A connection that dies between the two asks for both again. Clients need no change.
   */
  lateTables?: string[];
  onAlert?(a: HubAlert): void;
  /** the app's own alarm work (server jobs); called after the library's housekeeping */
  onAlarm?(core: HubCore): void | Promise<void>;
  /**
   * Called after every commit that changed rows (a client write, an ingest, an import), once it is fanned out: arm a timer for
   * what the commit scheduled (`core.schedule`), enqueue work, count. It runs outside the commit, so a throw cannot undo the write
   * (it is reported through `onAlert` as `hook_failed`).
   */
  afterCommit?(core: HubCore, info: CommitInfo): void;
}

interface TableInfo { cols: string[]; pk: string; /** column facts, for windows */ meta: Map<string, { type: string; notnull: boolean }>; /** declared indexes (column lists), read once per table on first use */ indexes?: string[][] }
type Change = { t: string; k: string; old: Row | null; new: Row | null };
const COPY_STATE = "mig_state";
/** `_dd_meta` key prefix of the per-user access-change marker (see disconnectUser) */
const ACL_PREFIX = "acl:";
const DAY = 24 * 3600 * 1000;
/** bump when the library's own tables or triggers (dd_conflict, _dd_*) change: they are re-applied once, not on every wake */
const SYS_VERSION = "1";

export class HubCore {
  readonly limits: HubLimits;
  readonly tables = new Map<string, TableInfo>();
  /** set while the hub refuses clients: an over-budget migration waiting for an operator, or a chunked one in progress */
  blocked: { reason: "migration_over_budget" | "migrating"; message: string; detail?: unknown } | null = null;
  migrationLog: { wokeAt: number; from: number; to: number; applied: string[]; ms: number } | null = null;
  private buckets = new Map<HubSocket, { tokens: number; at: number }>();
  private extendBuckets = new Map<HubSocket, { tokens: number; at: number }>();

  constructor(readonly host: HubHost, readonly cfg: HubConfig) {
    this.limits = { ...DEFAULT_LIMITS, ...cfg.limits };
    this.cfg.rules.tables.dd_conflict ??= {
      read: () => ({ all: true }), // narrowed in inScope(): own rows, admin roles all
      clientWrites: true,
      writable: ["status", "resolved_by", "resolved_at", "note"],
      policy: (c) => (cfg.rules.adminRoles.includes(c.principal.role) ? true : "only an admin resolves conflicts"),
    };
  }
  get db() { return this.host.db; }

  // ---- startup ---------------------------------------------------------------------------------------------------------
  /** Run on every (re)start of the object: lazy per-scope migration with the budget check, system tables, table metadata. */
  init() {
    const db = this.db;
    db.run(`PRAGMA foreign_keys = OFF`); // must be the first statement of the event (see migrate.ts)
    applySystemDdl(db);
    const t0 = this.host.now();
    const stateRaw = this.meta(COPY_STATE);
    if (stateRaw) {
      this.blocked = { reason: "migrating", message: "a chunked migration is in progress", detail: JSON.parse(stateRaw) };
      this.loadTables();
      if (this.cfg.autoChunk) this.host.setAlarm?.(this.host.now() + 50);
      this.closeAll(CLOSE.maintenance, "maintenance");
      return;
    }
    try {
      const r = migrate(db, this.cfg.migrations, this.host.tx, { budgetMs: this.limits.migrationBudgetMs, usPerRow: this.limits.rebuildUsPerRow });
      this.migrationLog = { wokeAt: t0, from: r.from, to: r.to, applied: r.applied, ms: r.ms };
      // a warm wake does no writes at all, so foreign_keys can still be switched back ON in this same event (see HubHost.beforeEvent)
      if (r.applied.length || !this.meta("epoch") || this.meta("sys") !== SYS_VERSION) this.afterMigration(r.bumpEpoch);
      else { this.loadTables(); this.blocked = null; }
    } catch (e) {
      if (e instanceof MigrationOverBudget) {
        this.blocked = { reason: "migration_over_budget", message: e.message, detail: { estimateMs: e.estimateMs, budgetMs: e.budgetMs, items: e.items } };
        this.loadTables();
        this.cfg.onAlert?.({ kind: "migration_over_budget", message: e.message, detail: this.blocked.detail });
        if (this.cfg.autoChunk) this.host.setAlarm?.(this.host.now() + 50);
        this.closeAll(CLOSE.maintenance, "maintenance");
        return;
      }
      this.cfg.onAlert?.({ kind: "migration_failed", message: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }

  private afterMigration(bumpEpoch: boolean) {
    const db = this.db;
    this.host.tx(() => {
      db.run(CONFLICT_DDL);
      for (const s of captureSql([CONFLICT_TABLE])) db.run(s);
      db.run(`INSERT OR IGNORE INTO _dd_meta(k, v) VALUES ('epoch', ?), ('seq', '0')`, [this.host.uuid()]);
      if (bumpEpoch) this.setMeta("epoch", this.host.uuid());
      this.setMeta("sys", SYS_VERSION);
    });
    this.loadTables();
    this.blocked = null;
    this.scheduleHousekeeping();
  }

  private loadTables() {
    this.tables.clear();
    for (const t of this.db.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_dd\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_\\_drizzle%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE '%\\_fts%' ESCAPE '\\'`)) {
      const info = this.db.all<{ name: string; pk: number; type: string; notnull: number }>(`PRAGMA table_info(${q(t.name)})`);
      const pk = info.find((c) => c.pk > 0);
      if (pk) this.tables.set(t.name, { cols: info.map((c) => c.name), pk: pk.name, meta: new Map(info.map((c: any) => [c.name, { type: String(c.type), notnull: !!c.notnull }])) });
    }
  }

  private closeAll(code: number, reason: string) { for (const ws of this.host.sockets()) { try { ws.close(code, reason); } catch { /* already closing */ } } }

  // ---- small helpers --------------------------------------------------------------------------------------------------------
  meta(k: string): string { return this.db.all<{ v: string }>(`SELECT v FROM _dd_meta WHERE k = ?`, [k])[0]?.v ?? ""; }
  setMeta(k: string, v: string) { this.db.run(`INSERT INTO _dd_meta(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, [k, v]); }
  head(): number { return Number(this.meta("seq")); }
  schemaIdx(): number { return currentIdx(this.db); }
  minClientSchema(): number { return this.cfg.migrations.reduce((m, x) => (x.compat === "breaking" ? Math.max(m, x.idx) : m), 0); }
  private rules(table: string): TableRules | undefined { return this.cfg.rules.tables[table]; }
  private readPred(table: string, p: Principal): Expr | null {
    const r = this.rules(table)?.read;
    return r === undefined ? null : r === true ? { all: true } : r(p);
  }
  private isAdmin(p: Principal) { return this.cfg.rules.adminRoles.includes(p.role); }
  private send(ws: HubSocket, m: unknown) { ws.send(JSON.stringify(m)); }
  private pkOf(t: string) { return this.tables.get(t)?.pk ?? "id"; }

  // ---- the one write path -----------------------------------------------------------------------------------------------------
  /**
   * Run fn (plain SQL on this.db) as ONE commit: triggers journal the row changes, the journal is coalesced into row changes, every
   * changed row gets the new commit seq as its version, and the changes are returned for fan-out. Throwing rolls everything back.
   */
  protected commit(fn: () => void, batch?: { clientId: string; batchId: string }): { seq: number; changes: Change[] } {
    return this.host.tx(() => {
      this.db.run(`DELETE FROM _dd_log`);
      fn();
      const log = this.db.all<LogRow>(`SELECT * FROM _dd_log ORDER BY n`);
      const byRow = new Map<string, LogRow[]>();
      for (const r of log) { const k = `${r.tbl}\u0000${r.pk}`; const g = byRow.get(k); if (g) g.push(r); else byRow.set(k, [r]); }
      const changes: Change[] = [];
      for (const rows of byRow.values()) {
        const old = rows[0].old === null ? null : (JSON.parse(rows[0].old) as Row);
        const nw = rows[rows.length - 1].new === null ? null : (JSON.parse(rows[rows.length - 1].new!) as Row);
        if (old === null && nw === null) continue;
        if (old && nw && JSON.stringify(old) === JSON.stringify(nw)) continue;
        changes.push({ t: rows[0].tbl, k: rows[0].pk, old, new: nw });
      }
      let seq = this.head();
      if (changes.length) {
        seq += 1;
        this.setMeta("seq", String(seq));
        for (const c of changes) this.db.run(`INSERT INTO _dd_row(tbl, pk, v, del) VALUES (?, ?, ?, ?) ON CONFLICT(tbl, pk) DO UPDATE SET v = excluded.v, del = excluded.del`, [c.t, c.k, seq, c.new === null ? 1 : 0]);
      }
      this.db.run(`DELETE FROM _dd_log`);
      if (batch) this.db.run(`INSERT OR REPLACE INTO _dd_batch(client_id, batch_id, ok, seq, at) VALUES (?, ?, 1, ?, ?)`, [batch.clientId, batch.batchId, seq, this.host.now()]);
      return { seq, changes };
    });
  }

  private committed(res: { seq: number; changes: Change[] }, source: CommitInfo["source"]) {
    try { this.cfg.afterCommit?.(this, { seq: res.seq, changes: res.changes.length, source }); }
    catch (e) { this.cfg.onAlert?.({ kind: "hook_failed", message: e instanceof Error ? e.message : String(e), detail: { hook: "afterCommit", seq: res.seq } }); }
  }

  private assertOpen() {
    this.host.beforeEvent?.();
    if (this.blocked) throw new Error(`hub is not serving writes: ${this.blocked.reason}: ${this.blocked.message}`);
  }

  // ---- trusted server writers (ingest Worker, alarms, import) ---------------------------------------------------------------
  /** Ingest: plain SQL statements from trusted code, one atomic commit, fanned out like any write. Idempotent by key. */
  ingest(req: { key?: string; statements?: Array<{ sql: string; params?: any[] }>; /** trusted code in the same commit: read what it needs and write through `db` (derived counters, a write-back queue row) */ run?: (db: Db) => void }) {
    this.assertOpen();
    if (req.key) {
      const prev = this.db.all<{ seq: number }>(`SELECT seq FROM _dd_batch WHERE client_id = 'ingest' AND batch_id = ?`, [req.key])[0];
      if (prev) return { seq: prev.seq, duplicate: true, changes: 0 };
    }
    const res = this.commit(() => { for (const s of req.statements ?? []) this.db.run(s.sql, s.params ?? []); req.run?.(this.db); }, req.key ? { clientId: "ingest", batchId: req.key } : undefined);
    if (res.changes.length) { this.broadcast(res.seq, res.changes, null); this.committed(res, "ingest"); }
    return { seq: res.seq, duplicate: false, changes: res.changes.length };
  }

  /** Upsert complete rows (a typed ingest: no SQL, no parameter-count worries). One commit, idempotent by key. */
  ingestRows(req: { key?: string; rows: Array<{ t: string; row: Row }> }) {
    return this.ingest({ key: req.key, statements: req.rows.map(({ t, row }) => this.upsertStatement(t, row)) });
  }
  private upsertStatement(t: string, row: Row) {
    const info = this.tables.get(t);
    if (!info) throw new Error(`unknown table ${t}`);
    const cols = info.cols.filter((c) => c in row);
    return { sql: `INSERT INTO ${q(t)} (${cols.map(q).join(",")}) VALUES (${cols.map(() => "?").join(",")}) ON CONFLICT(${q(info.pk)}) DO UPDATE SET ${cols.filter((c) => c !== info.pk).map((c) => `${q(c)} = excluded.${q(c)}`).join(",") || `${q(info.pk)} = excluded.${q(info.pk)}`}`, params: cols.map((c) => this.scalar(row[c])) };
  }
  private scalar(v: unknown): any { return typeof v === "boolean" ? Number(v) : v === undefined ? null : v; }

  /** Import: upsert full rows, resumable by cursor, then verify with `stats` (count + order-independent checksum). */
  importBatch(req: { job: string; cursor: number; rows: Array<{ t: string; row: Row }> }) {
    this.assertOpen();
    const have = Number(this.meta(`import:${req.job}`) || "0");
    if (req.cursor <= have) return { applied: 0, cursor: have, stale: true };
    const res = this.commit(() => {
      for (const { t, row } of req.rows) { const s = this.upsertStatement(t, row); this.db.run(s.sql, s.params); }
      this.setMeta(`import:${req.job}`, String(req.cursor));
    });
    if (res.changes.length) { this.broadcast(res.seq, res.changes, null); this.committed(res, "import"); }
    return { applied: req.rows.length, cursor: req.cursor, stale: false };
  }
  importCursor(job: string) { this.host.beforeEvent?.(); return Number(this.meta(`import:${job}`) || "0"); }

  stats(tables: string[]) {
    this.host.beforeEvent?.();
    const out: Record<string, { count: number; checksum: string }> = {};
    for (const t of tables) {
      let a = 0, b = 0, n = 0;
      const pk = this.pkOf(t);
      for (const r of this.db.all<Row>(`SELECT * FROM ${q(t)}`)) { const [x, y] = rowHash(String(r[pk]), r); a = (a + x) >>> 0; b = (b + y) >>> 0; n++; }
      out[t] = { count: n, checksum: a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0") };
    }
    return out;
  }
  /** Export one page of a table in primary-key order (keyset paging): feed `next` back as `after`. */
  exportRows(req: { table: string; after?: string | null; limit?: number }) {
    this.host.beforeEvent?.();
    const pk = this.pkOf(req.table);
    const limit = Math.min(req.limit ?? 1000, 10_000);
    const rows = this.db.all<Row>(`SELECT * FROM ${q(req.table)} ${req.after == null ? "" : `WHERE ${q(pk)} > ?`} ORDER BY ${q(pk)} LIMIT ${limit}`, req.after == null ? [] : [req.after]);
    return { rows, next: rows.length === limit ? String(rows[rows.length - 1][pk]) : null };
  }
  info() {
    return { head: this.head(), schema: this.schemaIdx(), epoch: this.meta("epoch"), migrationLog: this.migrationLog, sockets: this.host.sockets().length, blocked: this.blocked };
  }
  /** Read-only SQL for tests and admin tools. */
  query(sql: string, params: any[] = []) { this.host.beforeEvent?.(); return this.db.all(sql, params); }

  /**
   * Close the sockets of a user whose role or membership changed (call it right after committing the change). The hub also remembers the
   * head seq of that moment for the user: a client of theirs that comes back with a cursor at or before it gets a snapshot with `reset`
   * (the delta alone would not tell it to drop rows it may no longer see but that did not change), then the cursor moves on.
   * The marker is cleared by `compact()` (the epoch change resets everyone anyway). Closing code: 4403 by default (the client stops
   * until the app signs in again); pass another code for a plain reconnect.
   */
  disconnectUser(userId: string, code: number = CLOSE.forbidden) {
    this.host.beforeEvent?.();
    this.setMeta(ACL_PREFIX + userId, String(this.head()));
    let n = 0;
    for (const ws of this.host.sockets()) { const a = ws.get(); if (a?.p.userId === userId) { try { ws.close(code, "reauthorize"); n++; } catch { /* closing */ } } }
    return n;
  }

  /** Forget tombstones and bump the epoch: every client resyncs with `reset` (needed before `_dd_row` grows without bound). */
  compact() {
    this.host.beforeEvent?.();
    return this.host.tx(() => {
      const gone = this.db.all<{ n: number }>(`SELECT count(*) n FROM _dd_row WHERE del = 1`)[0].n;
      this.db.run(`DELETE FROM _dd_row WHERE del = 1`);
      this.db.run(`DELETE FROM _dd_meta WHERE k LIKE 'acl:%'`);
      this.setMeta("epoch", this.host.uuid());
      return { tombstones: gone };
    });
  }

  /** Library housekeeping: forget batch outcomes older than the retention horizon (decision 8). Runs from the alarm; callable by hand. */
  housekeeping() {
    this.host.beforeEvent?.();
    const cut = this.host.now() - this.limits.batchRetentionMs;
    const n = this.db.all<{ n: number }>(`SELECT count(*) n FROM _dd_batch WHERE at > 0 AND at < ?`, [cut])[0].n;
    this.db.run(`DELETE FROM _dd_batch WHERE at > 0 AND at < ?`, [cut]);
    return { batchesForgotten: n };
  }
  private scheduleHousekeeping() { this.setMeta("hk_at", String(this.host.now() + 7 * DAY)); this.arm(); }

  // ---- timers: one alarm per object, owned by the library -------------------------------------------------------------------------
  /**
   * Set the time (ms) the app wants `HubConfig.onAlarm` to run (null: none). The last call wins: an app computes its next due time
   * from its own data and says so. A Durable Object has ONE alarm; the library keeps the app's wish next to its own housekeeping
   * (every 7 days) and arms the alarm for whichever is first, so neither overwrites the other. After the alarm ran the wish is
   * cleared: `onAlarm` asks again for what is still to do. Persisted: it survives eviction.
   */
  schedule(at: number | null) {
    this.setMeta("wake", at === null ? "" : String(Math.max(at, this.host.now() + 1)));
    this.arm();
  }
  /** The time the app asked to be woken at, if it is still ahead. */
  nextWake(): number | null { const w = Number(this.meta("wake") || "0"); return w || null; }
  private arm() {
    const wake = Number(this.meta("wake") || "0"), hk = Number(this.meta("hk_at") || "0");
    const due = [wake, hk].filter((x) => x > 0);
    if (due.length) this.host.setAlarm?.(Math.max(Math.min(...due), this.host.now() + 1));
  }

  /** Durable Object alarm: chunked migration steps, housekeeping, then the app's own jobs. */
  async alarm() {
    this.host.beforeEvent?.();
    if (this.blocked && this.cfg.autoChunk) {
      const r = this.migrateStep();
      if (!r.done) this.host.setAlarm?.(this.host.now() + 50);
      return;
    }
    if (this.blocked) return;
    const now = this.host.now();
    const hk = Number(this.meta("hk_at") || "0");
    if (!hk || hk <= now) { this.housekeeping(); this.scheduleHousekeeping(); }
    const wake = Number(this.meta("wake") || "0");
    if (wake && wake <= now) this.setMeta("wake", "");
    try { await this.cfg.onAlarm?.(this); } finally { this.arm(); }
  }

  // ---- chunked migration (over-budget path, operator-driven or from alarms) -----------------------------------------------------
  /**
   * Advance a migration that was refused as over budget (or is in progress) by at most `rows` copied rows, in one event. While it
   * runs the hub serves nobody (writes during a table copy would be lost). Call until `done`. MEASURED rationale: DESIGN 10.2.
   */
  migrateStep(opts: { rows?: number } = {}): { done: boolean; copied: number; applied: string[]; state: unknown } {
    // first statement of the event, before any write: the foreign-key pragma is ignored afterwards (MEASURED)
    this.db.run(`PRAGMA foreign_keys = OFF`);
    applySystemDdl(this.db);
    checkHistory(this.db, this.cfg.migrations);
    let budget = opts.rows ?? this.cfg.chunkRows ?? 20_000;
    let copied = 0;
    const applied: string[] = [];
    let bump = false;
    for (;;) {
      const idx = currentIdx(this.db);
      const m = this.cfg.migrations.filter((x) => x.idx > idx).sort((a, b) => a.idx - b.idx)[0];
      if (!m) break;
      const st: { idx: number; stmt: number; cursor: number } = this.meta(COPY_STATE) ? JSON.parse(this.meta(COPY_STATE)) : { idx: m.idx, stmt: 0, cursor: 0 };
      this.blocked ??= { reason: "migrating", message: "a chunked migration is in progress" };
      let stop = false;
      while (st.stmt < m.statements.length && !stop) {
        const s = m.statements[st.stmt].trim();
        if (/^PRAGMA\s+foreign_keys/i.test(s.replace(/;\s*$/, ""))) { st.stmt++; continue; }
        const table = copyTarget(s);
        if (table && /^INSERT INTO/i.test(s)) {
          // the table rebuild's "copy every row" statement, in rowid slices: each slice is its own transaction and its own event budget
          const next = this.db.all<{ r: number | null }>(`SELECT max(r) r FROM (SELECT rowid r FROM ${q(table)} WHERE rowid > ? ORDER BY rowid LIMIT ?)`, [st.cursor, Math.max(1, budget)])[0].r;
          if (next === null) { st.stmt++; st.cursor = 0; continue; }
          const n = this.db.all<{ n: number }>(`SELECT count(*) n FROM ${q(table)} WHERE rowid > ? AND rowid <= ?`, [st.cursor, next])[0].n;
          this.host.tx(() => {
            this.db.run(`UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'`);
            this.db.run(s.replace(/;?\s*$/, ` WHERE rowid > ? AND rowid <= ?`), [st.cursor, next]);
            this.db.run(`UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'`);
            st.cursor = next;
            this.setMeta(COPY_STATE, JSON.stringify({ ...st, idx: m.idx }));
          });
          copied += n; budget -= n;
          if (budget <= 0) stop = true;
          continue;
        }
        this.host.tx(() => {
          this.db.run(`UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'`);
          this.db.run(s);
          this.db.run(`UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'`);
          st.stmt++; st.cursor = 0;
          this.setMeta(COPY_STATE, JSON.stringify({ ...st, idx: m.idx }));
        });
      }
      if (stop) return { done: false, copied, applied, state: st };
      this.host.tx(() => {
        this.db.run(`UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'`);
        const bad = this.db.all(`PRAGMA foreign_key_check`);
        if (bad.length) throw new Error(`migration ${m.tag}: foreign_key_check found ${bad.length} violations`);
        finishMigration(this.db, m, this.host.now());
        this.db.run(`UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'`);
        this.db.run(`DELETE FROM _dd_meta WHERE k = ?`, [COPY_STATE]);
      });
      if (m.data) bump = true;
      applied.push(m.tag);
    }
    this.migrationLog = { wokeAt: this.host.now(), from: -1, to: currentIdx(this.db), applied, ms: 0 };
    this.afterMigration(bump);
    return { done: true, copied, applied, state: null };
  }

  /** Estimated cost of what is still pending (for dashboards and the over-budget alert). */
  pendingMigrationCost() {
    const idx = currentIdx(this.db);
    return estimateCost(this.db, this.cfg.migrations.filter((m) => m.idx > idx), this.limits.rebuildUsPerRow);
  }

  // ---- sockets ----------------------------------------------------------------------------------------------------------------
  /** A new, authenticated socket. The client says `hello` next. */
  open(ws: HubSocket, principal: Principal) {
    ws.set({ p: principal, cid: "", subs: [], ready: false, schema: -1 });
  }

  onClose(ws: HubSocket) { this.buckets.delete(ws); this.extendBuckets.delete(ws); }

  onMessage(ws: HubSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string") return ws.close(CLOSE.unsupportedData, "text only");
    if (raw === "ping") return; // the platform's auto-response answers "pong" without waking us; this is the fallback
    this.host.beforeEvent?.();
    let m: any;
    try { m = JSON.parse(raw); } catch { return ws.close(CLOSE.unsupportedData, "bad json"); }
    if (this.blocked) { this.send(ws, { t: "error", code: "maintenance", message: this.blocked.message }); return ws.close(CLOSE.maintenance, "maintenance"); }
    try {
      if (m.t === "hello") return this.onHello(ws, m);
      const a = ws.get();
      if (!a?.ready) return this.send(ws, { t: "error", code: "not_ready", message: "hello first" });
      if (m.t === "write") {
        if (!this.takeToken(ws)) { this.send(ws, { t: "error", code: "rate_limited", message: "too many writes" }); return ws.close(CLOSE.rateLimited, "rate_limited"); }
        return this.onWrite(ws, m as WriteFrame, raw.length);
      }
      if (m.t === "sub") return this.onSub(ws, a, m.sub);
      if (m.t === "unsub") { a.subs = a.subs.filter((s) => s.id !== m.id); ws.set(a); return; }
      if (m.t === "extend") return this.onExtend(ws, a, m);
      if (m.t === "rebound") return this.onRebound(ws, a, m);
      this.send(ws, { t: "error", code: "bad_message", message: String(m.t) });
    } catch (e) {
      this.send(ws, { t: "error", code: "internal", message: e instanceof Error ? e.message : String(e) });
    }
  }

  private takeToken(ws: HubSocket): boolean {
    const now = this.host.now(), rate = this.limits.writesPerSecond, cap = rate * 2;
    const b = this.buckets.get(ws) ?? { tokens: cap, at: now };
    b.tokens = Math.min(cap, b.tokens + ((now - b.at) / 1000) * rate); b.at = now;
    this.buckets.set(ws, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  // ---- hello, subscriptions, snapshot, delta --------------------------------------------------------------------------------------
  private onHello(ws: HubSocket, m: any) {
    const a = ws.get()!;
    if (m.v !== PROTOCOL_VERSION) { this.send(ws, { t: "error", code: "unsupported_version", message: "v1 only" }); return ws.close(CLOSE.unsupportedVersion, "unsupported_version"); }
    const server = this.schemaIdx();
    // SCHEMA GATE: a client older than the last breaking migration must upgrade first; a client NEWER than this object is told to retry
    if (m.schema < this.minClientSchema()) { this.send(ws, { t: "error", code: "upgrade_required", message: `client schema ${m.schema} < required ${this.minClientSchema()}`, need: this.minClientSchema() }); return ws.close(CLOSE.upgradeRequired, "upgrade_required"); }
    if (m.schema > server) { this.send(ws, { t: "error", code: "server_behind", message: `client schema ${m.schema} > server ${server}` }); return ws.close(CLOSE.serverBehind, "server_behind"); }
    a.cid = String(m.clientId); a.subs = []; a.ready = true; a.schema = m.schema;
    for (const s of (m.subs ?? []).slice(0, this.limits.maxSubs)) { const bad = this.checkSub(a, s, true); if (bad) this.send(ws, { t: "suberr", id: s?.id, code: bad }); else a.subs.push(this.cleanSub(s, true)); }
    ws.set(a);
    const epoch = this.meta("epoch");
    const acl = this.meta(ACL_PREFIX + a.p.userId);
    if (m.lastSeq === null || m.epoch !== epoch || m.lastSeq > this.head() || (acl !== "" && m.lastSeq <= Number(acl))) return this.sendSnapshot(ws, a, a.subs, "hello", true);
    // a window the client holds no bound for yet is resolved like a new subscription, after the delta
    const fresh = a.subs.filter((s) => s.window && s.window.bound === undefined);
    this.sendDelta(ws, a, a.subs.filter((s) => !fresh.includes(s)), m.lastSeq);
    for (const s of fresh) this.sendSnapshot(ws, a, [s], "sub");
  }

  /** null when the subscription is acceptable, else the suberr code. `hello`: a window's size is clamped instead of refused. */
  private checkSub(a: Att, s: any, hello = false): string | null {
    if (!s || typeof s.id !== "string" || typeof s.table !== "string") return "bad_sub";
    const info = this.tables.get(s.table);
    if (!info && s.table !== "dd_conflict") return "unknown_table";
    if (s.table !== "dd_conflict" && this.rules(s.table)?.read === undefined) return "not_synced";
    try {
      const cols = new Set(s.table === "dd_conflict" ? CONFLICT_TABLE.columns : info!.cols);
      const walk = (e: Expr, d: number) => {
        if (d > MAX_DEPTH) throw new Error("deep");
        if ("and" in e) e.and.forEach((x) => walk(x, d + 1));
        else if ("or" in e) e.or.forEach((x) => walk(x, d + 1));
        else if ("not" in e) walk(e.not, d + 1);
        else if (!("all" in e)) { if (!cols.has(e.f)) throw new Error("col"); if (Array.isArray(e.v) && e.v.length > MAX_IN) throw new Error("in"); }
      };
      if (s.where) { walk(s.where, 0); predSql(s.where, []); }
    } catch { return "bad_predicate"; }
    if (s.window !== undefined) { const bad = this.checkWindow(s, info, hello); if (bad) return bad; }
    if (JSON.stringify(a).length + JSON.stringify(s).length > 14_000) return "too_large"; // hibernation attachment limit is 16,384 bytes
    return null;
  }

  /** A window: the order column exists, is NOT NULL, the primary key is text, an index serves it, the size is sane. */
  private checkWindow(s: any, info: TableInfo | undefined, hello: boolean): string | null {
    const w = s.window;
    if (!info || !w || typeof w !== "object" || typeof w.order !== "string") return "bad_window";
    const col = info.meta.get(w.order), pk = info.meta.get(info.pk);
    if (!col || !col.notnull || !pk || !/text/i.test(pk.type)) return "bad_window";
    if (w.dir !== undefined && w.dir !== "asc" && w.dir !== "desc") return "bad_window";
    if (!Number.isInteger(w.limit) || w.limit < 1) return "bad_window";
    if (w.page !== undefined && (!Number.isInteger(w.page) || w.page < 1)) return "bad_window";
    if (w.limit > this.limits.maxWindowRows && !hello) return "limit_too_large";
    const b = w.bound;
    if (b !== undefined && b !== null && (typeof b !== "object" || typeof b.i !== "string" || !(typeof b.s === "number" || typeof b.s === "string") || (typeof b.s === "number" && !Number.isFinite(b.s)))) return "bad_window";
    if (!this.windowIndexed(info, s.table, s.where, w.order)) return "no_index";
    return null;
  }
  private eqCols(e: Expr | undefined, out = new Set<string>()): Set<string> {
    if (!e || "all" in e) return out;
    if ("and" in e) e.and.forEach((x) => this.eqCols(x, out));
    else if ("f" in e && e.op === "=" && e.v !== null) out.add(e.f);
    return out;
  }
  /** An index whose first columns are the shape's equality columns, followed by the order column: a window costs O(window), never a scan. */
  private windowIndexed(info: TableInfo, table: string, where: Expr | undefined, order: string): boolean {
    info.indexes ??= this.db.all<{ name: string; partial: number }>(`PRAGMA index_list(${q(table)})`).filter((ix) => !ix.partial)
      .map((ix) => this.db.all<{ name: string; seqno: number }>(`PRAGMA index_info(${q(ix.name)})`).sort((x, y) => x.seqno - y.seqno).map((c) => c.name));
    const eq = this.eqCols(where);
    return info.indexes.some((cols) => cols.length > eq.size && cols.slice(0, eq.size).every((c) => eq.has(c)) && cols[eq.size] === order);
  }
  /** The subscription as kept on the socket (and in the hibernation attachment): known fields only. */
  private cleanSub(s: any, hello = false): Sub {
    const out: Sub = { id: s.id, table: s.table, where: s.where };
    if (s.window) {
      const w = s.window;
      out.window = { order: w.order, dir: w.dir ?? "asc", limit: hello ? Math.min(w.limit, this.limits.maxWindowRows) : w.limit, ...(w.page ? { page: w.page } : {}), ...(w.bound !== undefined ? { bound: w.bound } : {}) };
    }
    return out;
  }

  private onSub(ws: HubSocket, a: Att, s: Sub) {
    if (a.subs.length >= this.limits.maxSubs && !a.subs.some((x) => x.id === s?.id)) return this.send(ws, { t: "suberr", id: s?.id, code: "too_many_subs" });
    const bad = this.checkSub(a, s);
    if (bad) return this.send(ws, { t: "suberr", id: s?.id, code: bad });
    const clean = this.cleanSub(s);
    a.subs = [...a.subs.filter((x) => x.id !== s.id), clean];
    ws.set(a);
    this.sendSnapshot(ws, a, [clean], "sub");
  }

  /** May this principal receive this row of this table, through these subscriptions? */
  private inScope(table: string, row: Row, a: Att, subs: Sub[]): boolean {
    if (table === "dd_conflict") { if (!(this.isAdmin(a.p) || row.user_id === a.p.userId)) return false; }
    else { const p = this.readPred(table, a.p); if (!p || !match(row, p)) return false; }
    return subs.some((s) => s.table === table && match(row, s.where ?? { all: true }) && (!s.window || inWindow(row, s.window, this.pkOf(table))));
  }

  // ---- windows (DESIGN 23) ----------------------------------------------------------------------------------------------------------
  /**
   * The rows of a window and where it ends now. "open": a new window (bound absent: the first `limit` rows), or one the client holds
   * (a bound: every row in the range, up to maxWindowRows, then the bound is clamped; null: everything, same cap). "extend": the next `more`
   * rows beyond the bound. The read policy is part of the SQL, so a bound never reveals a row the principal may not read.
   */
  private resolveWindow(a: Att, s: Sub, kind: "open" | "extend", more = 0): { changes: RowChange[]; bound: Bound | null; remaining: number } {
    const w = s.window as WireWindow, pk = this.pkOf(s.table), max = this.limits.maxWindowRows, cur = w.bound;
    const read = this.readPred(s.table, a.p);
    if (!read) return { changes: [], bound: cur ?? null, remaining: 0 };
    const params: Array<string | number> = [];
    const conds = [predSql(s.where ?? { all: true }, params), predSql(read, params)];
    let n: number;
    if (kind === "extend") {
      if (cur === null || cur === undefined) return { changes: [], bound: null, remaining: 0 }; // already complete
      conds.push(beyondSql(w, pk, cur, params));
      n = Math.min(Math.max(1, Math.floor(more)), max);
    } else if (cur === undefined) n = Math.min(w.limit, max);
    else { if (cur) conds.push(withinSql(w, pk, cur, params)); n = max; }
    const rows = this.db.all<Row>(
      `SELECT t.*, COALESCE(r.v, 0) AS __v FROM (SELECT * FROM ${q(s.table)} WHERE ${conds.join(" AND ")} ORDER BY ${orderSql(w, pk)} LIMIT ${n + 1}) t LEFT JOIN _dd_row r ON r.tbl = ? AND r.pk = CAST(t.${q(pk)} AS TEXT) ORDER BY ${orderSql(w, pk, "t")}`,
      [...params, s.table]);
    const more1 = rows.length > n, kept = more1 ? rows.slice(0, n) : rows;
    const last = kept.length ? keyOf(kept[kept.length - 1], w, pk) : null;
    let bound: Bound | null;
    if (more1) bound = last;
    else if (kind === "open" && cur !== undefined) bound = cur;                    // the range the client holds fits: unchanged
    else bound = null;                                                             // reached the end: complete
    const changes: RowChange[] = kept.map((row) => { const v = row.__v as number; delete row.__v; return { t: s.table, k: String(row[pk]), v, d: row }; });
    return { changes, bound, remaining: bound ? this.remainingBeyond(a, s, bound) : 0 };
  }
  /** How many rows the principal may read lie beyond `bound` (exact: there is no other policy than the SQL predicate). */
  private remainingBeyond(a: Att, s: Sub, bound: Bound): number {
    const w = s.window as WireWindow, read = this.readPred(s.table, a.p);
    if (!read) return 0;
    const params: Array<string | number> = [];
    const where = [predSql(s.where ?? { all: true }, params), predSql(read, params), beyondSql(w, this.pkOf(s.table), bound, params)].join(" AND ");
    return this.db.all<{ n: number }>(`SELECT COUNT(*) n FROM ${q(s.table)} WHERE ${where}`, params)[0].n;
  }
  private takeExtendToken(ws: HubSocket): boolean {
    const now = this.host.now(), rate = this.limits.extendsPerSecond, cap = rate * 2;
    const b = this.extendBuckets.get(ws) ?? { tokens: cap, at: now };
    b.tokens = Math.min(cap, b.tokens + ((now - b.at) / 1000) * rate); b.at = now;
    this.extendBuckets.set(ws, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
  private onExtend(ws: HubSocket, a: Att, m: any) {
    const s = a.subs.find((x) => x.id === m.id);
    if (!s || !s.window || s.window.bound === undefined) return this.send(ws, { t: "suberr", id: m?.id, code: "unknown_sub" });
    if (!Number.isFinite(m.more) || m.more < 1) return this.send(ws, { t: "suberr", id: m.id, code: "bad_window" });
    if (!this.takeExtendToken(ws)) return this.send(ws, { t: "suberr", id: m.id, code: "rate_limited" });
    const r = this.resolveWindow(a, s, "extend", m.more);
    s.window.bound = r.bound;
    ws.set(a);
    this.sendSubsync(ws, s.id, r.changes, r.bound, r.remaining);
  }
  /** The client dropped everything beyond `bound`: record it, so the window stays narrow for live changes and for the next hello. */
  private onRebound(ws: HubSocket, a: Att, m: any) {
    const s = a.subs.find((x) => x.id === m.id), b = m?.bound;
    if (!s || !s.window || s.window.bound === undefined) return this.send(ws, { t: "suberr", id: m?.id, code: "unknown_sub" });
    if (!b || typeof b.i !== "string" || !(typeof b.s === "number" || typeof b.s === "string")) return this.send(ws, { t: "suberr", id: m.id, code: "bad_window" });
    const old = s.window.bound;
    // narrowing only: the new bound must lie inside the old range (it may widen an unbounded window to a bounded one)
    if (old && ((s.window.dir ?? "asc") === "desc" ? cmpKey(b, old) < 0 : cmpKey(b, old) > 0)) return this.send(ws, { t: "suberr", id: m.id, code: "bad_window" });
    s.window.bound = { s: b.s, i: b.i };
    ws.set(a);
  }
  /** `changes` as frames of at most `rows` rows and about `frameBytes` characters, at least one frame; one frame is held in memory at a time. */
  private framed(changes: Iterable<RowChange>, rows: number, emit: (chunk: RowChange[], first: boolean, done: boolean) => void) {
    let chunk: RowChange[] = [], size = 0, first = true;
    for (const c of changes) {
      let n = 48;
      if (c.d) for (const k in c.d) { const v = (c.d as Row)[k]; n += k.length + 6 + (typeof v === "string" ? v.length : 12); }
      if (chunk.length && (chunk.length >= rows || size + n > this.limits.frameBytes)) { emit(chunk, first, false); first = false; chunk = []; size = 0; }
      chunk.push(c); size += n;
    }
    emit(chunk, first, true);
  }

  private sendSubsync(ws: HubSocket, id: string, changes: RowChange[], bound: Bound | null, remaining: number, window = true) {
    const seq = this.head(), epoch = this.meta("epoch"), schema = this.schemaIdx();
    this.framed(changes, this.limits.snapshotChunk, (chunk, _first, done) => this.send(ws, { t: "subsync", id, mode: "snapshot", epoch, seq, schema, changes: chunk, done, ...(done && window ? { bound, remaining } : {}) }));
  }

  private sendSnapshot(ws: HubSocket, a: Att, subs: Sub[], why: "hello" | "sub", reset = false) {
    const changes: RowChange[] = [];
    const wins: WinState[] = [];
    for (const s of subs) {
      if (!this.tables.has(s.table)) continue;
      const pk = this.pkOf(s.table);
      if (s.window) {
        const r = this.resolveWindow(a, s, "open");
        changes.push(...r.changes);
        wins.push({ id: s.id, bound: r.bound, remaining: r.remaining });
        s.window.bound = r.bound;
        continue;
      }
      const params: Array<string | number> = [];
      const w = predSql(s.where ?? { all: true }, params);
      for (const row of this.db.all<Row>(`SELECT t.*, COALESCE(r.v, 0) AS __v FROM ${q(s.table)} t LEFT JOIN _dd_row r ON r.tbl = ? AND r.pk = CAST(t.${q(pk)} AS TEXT) WHERE ${w}`, [s.table, ...params])) {
        const v = row.__v as number; delete row.__v;
        if (!this.inScope(s.table, row, a, [s])) continue;
        changes.push({ t: s.table, k: String(row[pk]), v, d: row });
      }
    }
    if (wins.length) ws.set(a); // the resolved bounds live in the attachment
    if (why === "sub") return this.sendSubsync(ws, subs[0].id, changes, wins[0]?.bound ?? null, wins[0]?.remaining ?? 0, !!wins.length);
    const seq = this.head(), epoch = this.meta("epoch"), schema = this.schemaIdx();
    this.framed(changes, this.limits.snapshotChunk, (chunk, first, done) => this.send(ws, { t: "sync", mode: "snapshot", epoch, seq, schema, ...(reset && first ? { reset: true } : {}), changes: chunk, done, ...(done && wins.length ? { wins } : {}) } satisfies SyncFrame));
  }

  private sendDelta(ws: HubSocket, a: Att, subs: Sub[], lastSeq: number) {
    const moved = this.db.all<{ tbl: string; pk: string; v: number; del: number }>(`SELECT tbl, pk, v, del FROM _dd_row WHERE v > ? ORDER BY v`, [lastSeq]);
    const self = this;
    // rows are read as their frame is built, not all up front
    function* rows(list: typeof moved): Generator<RowChange> {
      for (const m of list) {
        const pkCol = self.pkOf(m.tbl);
        const row = m.del || !self.tables.has(m.tbl) ? null : (self.db.all<Row>(`SELECT * FROM ${q(m.tbl)} WHERE ${q(pkCol)} = ?`, [m.pk])[0] ?? null);
        // a changed row that matches nothing (deleted, left the shape or the window, no longer readable) is sent as a REMOVE: the client may hold it
        yield { t: m.tbl, k: m.pk, v: m.v, d: row && self.inScope(m.tbl, row, a, subs) ? row : null };
      }
    }
    // windows keep their bound across a reconnect: the answer is only how many rows lie beyond it now
    const wins: WinState[] = subs.filter((s) => s.window && s.window.bound !== undefined && this.tables.has(s.table)).map((s) => ({ id: s.id, bound: s.window!.bound!, remaining: s.window!.bound ? this.remainingBeyond(a, s, s.window!.bound) : 0 }));
    const epoch = this.meta("epoch"), head = this.head(), schema = this.schemaIdx();
    const sync = (list: typeof moved, seq: number) => this.framed(rows(list), this.limits.deltaChunk, (chunk, _first, done) => this.send(ws, { t: "sync", mode: "delta", epoch, seq, schema, changes: chunk, done, ...(done && wins.length ? { wins } : {}) } satisfies SyncFrame));
    const late = this.cfg.lateTables?.length ? moved.filter((m) => this.cfg.lateTables!.includes(m.tbl)) : [];
    if (!late.length) return sync(moved, head);
    sync(moved.filter((m) => !this.cfg.lateTables!.includes(m.tbl)), lastSeq);
    sync(late, head);
  }

  // ---- client writes -------------------------------------------------------------------------------------------------------------
  private onWrite(ws: HubSocket, m: WriteFrame, bytes: number) {
    const a = ws.get()!;
    const prev = this.db.all<{ ok: number; seq: number; conflict: string | null }>(`SELECT ok, seq, conflict FROM _dd_batch WHERE client_id = ? AND batch_id = ?`, [a.cid, m.id])[0];
    if (prev) return this.send(ws, { t: "ack", id: m.id, ok: !!prev.ok, seq: prev.seq, duplicate: true, ...(prev.conflict ? { conflict: prev.conflict } : {}) } satisfies AckFrame);
    if (!Array.isArray(m.ops) || typeof m.id !== "string") return this.send(ws, { t: "error", code: "bad_message", message: "write needs id and ops" });
    if (bytes > this.limits.maxBatchBytes || m.ops.length > this.limits.maxOpsPerBatch) return this.reject(ws, a, m, new Reject("too_large", `batch of ${m.ops.length} ops / ${bytes} bytes exceeds the hub's limits (${this.limits.maxOpsPerBatch} ops, ${this.limits.maxBatchBytes} bytes)`), false);
    const arrivedAt = this.host.now();
    if (typeof m.at === "number" && m.at < arrivedAt - this.limits.batchRetentionMs) return this.reject(ws, a, m, new Reject("expired", `this write was made more than ${Math.round(this.limits.batchRetentionMs / DAY)} days ago; the hub no longer remembers batch outcomes that old`), true);
    try {
      const res = this.commit(() => this.applyOps(a, m), { clientId: a.cid, batchId: m.id });
      if (res.changes.length) { this.broadcast(res.seq, res.changes, { ws, id: m.id }); this.committed(res, "write"); }
      else this.send(ws, { t: "ack", id: m.id, ok: true, seq: res.seq } satisfies AckFrame);
    } catch (e) {
      this.reject(ws, a, m, e instanceof Reject ? e : new Reject("internal", e instanceof Error ? e.message : String(e)), true, arrivedAt);
    }
  }

  /** The whole batch was rolled back; record WHY in the conflict log (itself a normal synced table) and tell the writer. */
  private reject(ws: HubSocket, a: Att, m: WriteFrame, rj: Reject, log: boolean, arrivedAt = this.host.now()) {
    if (!log) return this.send(ws, { t: "ack", id: m.id, ok: false, seq: this.head(), reason: rj.reason, detail: rj.message } satisfies AckFrame);
    const cid = this.host.uuid();
    const op = m.ops[rj.opIndex] ?? null;
    const rawCur = op && this.tables.has(op.t) ? this.db.all<Row>(`SELECT * FROM ${q(op.t)} WHERE ${q(this.pkOf(op.t))} = ?`, [String(op.k)])[0] ?? null : null;
    // The log is readable by the rejected writer, so it may only carry what that writer could read anyway: a row the principal may
    // not read is neither copied into `current` nor revealed through its version (decision 9).
    const rp = op ? this.readPred(op.t, a.p) : null;
    const readable = rawCur !== null && !!rp && match(rawCur, rp);
    const cur = readable ? rawCur : null;
    const curV = op && (rawCur === null || readable) ? (this.db.all<{ v: number }>(`SELECT v FROM _dd_row WHERE tbl = ? AND pk = ?`, [op.t, String(op.k)])[0]?.v ?? null) : null;
    const res = this.commit(() => {
      this.db.run(
        `INSERT INTO dd_conflict(id, batch_id, client_id, user_id, tbl, pk, op, reason, detail, base_v, current_v, attempted, "current", attempted_at, arrived_at, arrived_seq, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'open')`,
        [cid, m.id, a.cid, a.p.userId, op?.t ?? null, op ? String(op.k) : null, op?.o ?? null, rj.reason, rj.message, op?.base ?? null, curV, JSON.stringify(m.ops), cur ? JSON.stringify(cur) : null, typeof m.at === "number" ? m.at : arrivedAt, arrivedAt, this.head()],
      );
      this.db.run(`INSERT OR REPLACE INTO _dd_batch(client_id, batch_id, ok, seq, conflict, at) VALUES (?, ?, 0, ?, ?, ?)`, [a.cid, m.id, this.head(), cid, arrivedAt]);
    });
    this.send(ws, { t: "ack", id: m.id, ok: false, seq: res.seq, reason: rj.reason, detail: rj.message, opIndex: rj.opIndex, conflict: cid } satisfies AckFrame);
    this.broadcast(res.seq, res.changes, null);
  }

  private applyOps(a: Att, m: WriteFrame) {
    m.ops.forEach((op, i) => {
      const info = this.tables.get(op.t);
      const rules = this.rules(op.t);
      if (!info || !rules) throw new Reject("unknown_table", `unknown table ${op.t}`, i);
      if (!rules.clientWrites) throw new Reject("forbidden", `${op.t} is read-only to clients`, i);
      const { cols, pk } = info;
      const key = String(op.k);
      this.checkValues(op, pk, i);
      const stored = this.db.all<Row>(`SELECT * FROM ${q(op.t)} WHERE ${q(pk)} = ?`, [key])[0] ?? null;
      // a row the principal may not read does not exist as far as this principal can tell (no existence oracle through stale_base)
      const rp = op.o === "i" ? null : this.readPred(op.t, a.p);
      const before = stored && (op.o === "i" || (rp && match(stored, rp))) ? stored : null;
      const curV = this.db.all<{ v: number }>(`SELECT v FROM _dd_row WHERE tbl = ? AND pk = ?`, [op.t, key])[0]?.v ?? null;
      // ---- the conflict rule (PROTOCOL 5.4) ----------------------------------------------------------------------------------
      if (op.o !== "i" && rules.conflict !== "lww") {
        let expected = op.base;
        if (op.after) {
          const dep = this.db.all<{ ok: number; seq: number }>(`SELECT ok, seq FROM _dd_batch WHERE client_id = ? AND batch_id = ?`, [a.cid, op.after])[0];
          if (!dep || !dep.ok) throw new Reject("dependency", `an earlier write this one builds on (${op.after}) was rejected or never arrived`, i);
          expected = dep.seq;
        }
        if (!before) throw new Reject("not_found", `${op.t}/${key} no longer exists`, i);
        if (curV !== expected) throw new Reject("stale_base", `${op.t}/${key} changed (now v${curV}) since you read it (v${expected})`, i);
      } else if (op.o !== "i" && !before) {
        if (op.o === "d") return; // deleting what is already gone is fine under lww
        throw new Reject("not_found", `${op.t}/${key} no longer exists`, i);
      }
      if (op.o === "i" && before) throw new Reject("unique", `${op.t}/${key} already exists`, i);
      // ---- columns -------------------------------------------------------------------------------------------------------------
      const setCols = op.o === "i" ? Object.keys(op.row ?? {}) : op.o === "u" ? Object.keys(op.set ?? {}) : [];
      const writable = rules.writable ?? cols.filter((c) => c !== pk);
      const meta = this.cfg.rules.schema.meta[op.t];
      // an insert that spells out NULL for a nullable column with no default says nothing the omitted column would not (Drizzle and
      // most ORMs send every column): that is not an attempt to write a server-owned column
      const isDefaultNull = (c: string) => op.o === "i" && (op.row as Row)[c] === null && !!meta?.columns.find((x) => x.name === c && !x.notNull && !x.hasDefault);
      for (const c of setCols) {
        if (!cols.includes(c)) continue; // additive compat: a column this server does not know (yet / any more) is ignored
        if (c !== pk && !writable.includes(c) && !isDefaultNull(c)) throw new Reject("forbidden_column", `${op.t}.${c} is not writable by clients`, i);
      }
      const use = setCols.filter((c) => cols.includes(c));
      const vals = op.o === "i" ? op.row! : op.set ?? {};
      const after: Row | null = op.o === "d" ? null : op.o === "i" ? { ...vals } : { ...before!, ...vals };
      const pctx: PolicyCtx = { principal: a.p, table: op.t, op: op.o, before, after, db: this.db, now: this.host.now(), clientId: a.cid, batchId: m.id, opIndex: i };
      let verdict: true | string = true;
      try { verdict = rules.policy ? rules.policy(pctx) : true; } catch (e) { if (e instanceof Reject) { e.opIndex = i; throw e; } throw e; }
      if (verdict !== true) throw new Reject("policy", verdict, i);
      // ---- execute (constraints are the SQLite ones declared in the Drizzle schema) -------------------------------------------
      try {
        if (op.o === "i") this.db.run(`INSERT INTO ${q(op.t)} (${use.map(q).join(",")}) VALUES (${use.map(() => "?").join(",")})`, use.map((c) => this.scalar(vals[c])));
        else if (op.o === "u") { if (use.length) this.db.run(`UPDATE ${q(op.t)} SET ${use.map((c) => `${q(c)} = ?`).join(",")} WHERE ${q(pk)} = ?`, [...use.map((c) => this.scalar(vals[c])), key]); }
        else this.db.run(`DELETE FROM ${q(op.t)} WHERE ${q(pk)} = ?`, [key]);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const reason: Reason = /UNIQUE/i.test(msg) ? "unique" : /CHECK/i.test(msg) ? "check" : /FOREIGN KEY/i.test(msg) ? "fk" : /NOT NULL/i.test(msg) ? "notnull" : "sql";
        throw new Reject(reason, msg.replace(/^.*?:\s*/, "").slice(0, 200), i);
      }
      // onWrite sees the row as stored (defaults and generated values applied), not as the client sent it
      const stored2 = op.o === "d" || !rules.onWrite ? null : this.db.all<Row>(`SELECT * FROM ${q(op.t)} WHERE ${q(pk)} = ?`, [key])[0] ?? null;
      try { rules.onWrite?.({ ...pctx, after: stored2 }); } catch (e) { if (e instanceof Reject) { e.opIndex = i; throw e; } throw e; }
    });
  }

  /** Values on the wire are JSON scalars; the key in the op must be the key in the row. */
  private checkValues(op: WireOp, pk: string, i: number) {
    if (op.o !== "i" && op.o !== "u" && op.o !== "d") throw new Reject("bad_value", `unknown op ${String(op.o)}`, i);
    if (typeof op.k !== "string" && typeof op.k !== "number") throw new Reject("bad_value", "op.k must be the primary key", i);
    const vals = op.o === "i" ? op.row : op.o === "u" ? op.set : undefined;
    if (op.o !== "d" && (!vals || typeof vals !== "object")) throw new Reject("bad_value", `${op.o === "i" ? "row" : "set"} missing`, i);
    for (const [c, v] of Object.entries(vals ?? {})) if (!(v === null || ["string", "number", "boolean"].includes(typeof v))) throw new Reject("bad_value", `${op.t}.${c} must be a string, number, boolean or null (JSON goes in as text)`, i);
    if (op.o === "i" && String((op.row as Row)[pk]) !== String(op.k)) throw new Reject("bad_value", `row.${pk} must equal the op key`, i);
    if (op.o === "u" && op.set && pk in op.set && String(op.set[pk]) !== String(op.k)) throw new Reject("bad_value", `the primary key ${pk} cannot change`, i);
  }

  // ---- fan-out: send each socket the part of the commit that concerns ITS subscriptions -----------------------------------------------
  protected broadcast(seq: number, changes: Change[], origin: { ws: HubSocket; id: string } | null) {
    for (const ws of this.host.sockets()) {
      const a = ws.get();
      if (!a?.ready) continue;
      const out: RowChange[] = [];
      for (const c of changes) {
        const inOld = c.old !== null && this.inScope(c.t, c.old, a, a.subs);
        const inNew = c.new !== null && this.inScope(c.t, c.new, a, a.subs);
        if (inNew) out.push({ t: c.t, k: c.k, v: seq, d: c.new });          // enters, or stays and changes
        else if (inOld) out.push({ t: c.t, k: c.k, v: seq, d: null });      // leaves the shape, or is deleted
      }
      // every ready socket gets a frame for every seq, even an empty one: the client's gap check (seq == last + 1) stays valid
      this.send(ws, { t: "change", seq, changes: out, ...(origin && origin.ws === ws ? { ack: { id: origin.id, ok: true as const } } : {}) } satisfies ChangeFrame);
    }
  }
}
