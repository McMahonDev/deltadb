/**
 * Replica: the client sync engine, independent of the network and of the platform. It owns one local SQLite database (one scope).
 *
 *   The app writes plain SQL through `write()`. Capture triggers journal every row change; the engine turns each transaction into
 *   one wire batch and keeps the local database equal to "server-confirmed state + replay of my pending writes" (rebase). Server
 *   frames are applied through `receive()`. A transport (WebSocket, a test loopback, a Swift port) only moves text.
 *
 * Everything here is synchronous, because every SQLite binding we target (node:sqlite, SQLite WASM in a worker, the C API) is.
 */
import { CONFLICT_DDL, CONFLICT_TABLE, captureSql, coalesce, type LogRow } from "../core/capture.ts";
import { q, type Conn, type Row } from "../core/db.ts";
import { migrate, type Migration } from "../core/migrate.ts";
import { match, sql as predSql } from "../core/predicate.ts";
import { PROTOCOL_VERSION, type RowChange, type ServerFrame, type Sub, type WireOp } from "../core/protocol.ts";
import { beyondSql, cmpKey, inWindow, keyOf, orderSql, specSig, withinSql, wireWindow, type Bound, type WinState } from "../core/window.ts";

export type { Sub, Bound };
export type Status = "offline" | "syncing" | "live";

export interface ReplicaOpts {
  db: Conn;
  migrations: Migration[];
  /** stable per installation and scope; the hub dedupes batches by (clientId, batchId) */
  clientId: string;
  /** the slices to hold; can change later with addSub / removeSub */
  subs?: Sub[];
  /**
   * Slices this database held in an earlier session that are wanted again from the start, before the app has had a chance to ask. A slice
   * that is not wanted when the connection opens is dropped, so without this a slice the app adds only after the first sync would be
   * dropped and downloaded again on every launch. Not applied when the cursor is gone (the first sync should then stay small).
   */
  restore?: (sub: Sub) => boolean;
  /** which schema index to CLAIM in hello (tests impersonate an old client); default: what the database has */
  claimSchema?: number;
  now?: () => number;
  uuid?: () => string;
  /** the engine wants the connection dropped and reopened (a gap in the change stream): the transport should reconnect */
  onReconnect?: () => void;
}

/** What the app knows about one window (DESIGN 23). */
export interface WindowInfo {
  id: string;
  /** rows of the window held locally now */
  held: number;
  /** how many rows the window tries to hold (Infinity: pinned) */
  target: number;
  /** where the window ends: the key of its last row. null = every matching row is held; undefined = not resolved yet */
  bound: Bound | null | undefined;
  /** rows beyond the bound when the hub last said so (a hint: it is not kept current by live changes) */
  remaining: number;
  /** every matching row is held (the hub reached the end of the table) */
  complete: boolean;
  /** a request for more rows is in flight */
  loading: boolean;
  pinned: boolean;
}
/** The persisted runtime state of one window sub. */
interface WinRun { bound: Bound | null | undefined; remaining: number; target: number; pinned: boolean; sig: string; loading?: boolean; shrinkTo?: number; retry?: boolean }

/** The size of the local database file and the part of it that is free pages. `fts` lists its FTS5 tables. */
export interface SpaceInfo { bytes: number; freeBytes: number; fts: string[] }
/** What `vacuum()` did. */
export interface VacuumResult { bytesBefore: number; bytesAfter: number; rebuilt: string[]; ms: number }

export interface Rejection { batchId: string; reason: string; detail: string; conflict?: string; opIndex?: number; tables: string[]; attempted: WireOp[] }

const CLIENT_DDL = [
  `CREATE TABLE IF NOT EXISTS _dd_out (batch_id TEXT PRIMARY KEY, txn INTEGER NOT NULL UNIQUE, at INTEGER NOT NULL) WITHOUT ROWID`,
  // the server-confirmed image of a row that has pending local writes, once a server diff or ack has moved it away from
  // the oldest pending write's `old`. (The journal's old/new stay exactly as captured: they ARE the user's change.)
  `CREATE TABLE IF NOT EXISTS _dd_conf (tbl TEXT NOT NULL, pk TEXT NOT NULL, img TEXT, PRIMARY KEY (tbl, pk)) WITHOUT ROWID`,
];

type Img = Row | null;
const key = (t: string, k: string) => `${t}\u0000${k}`;
/** The same slice: id, table, predicate and (for a window) the order. The size of a window is where it starts, not what it is. */
const same = (a: Sub, b: Sub) => a.id === b.id && a.table === b.table && JSON.stringify(a.where ?? null) === JSON.stringify(b.where ?? null) && specSig(a.window) === specSig(b.window);

export class Replica {
  readonly db: Conn;
  status: Status = "offline";
  lastSeq: number | null = null;
  rejections: Rejection[] = [];
  errors: Array<{ code: string; message: string; need?: number }> = [];
  /** the slices the app wants */
  private wanted: Sub[];
  /** the slices the local database is complete for (persisted; a delta on hello is only valid for these) */
  private synced: Sub[] = [];
  private wins = new Map<string, WinRun>();
  private winListeners = new Set<(id: string) => void>();
  private cols = new Map<string, string[]>();
  private pks = new Map<string, string>();
  private buf: ServerFrame[] = [];
  private subBuf = new Map<string, ServerFrame[]>();
  private sentOnConn = new Set<string>();
  private send: ((text: string) => void) | null = null;
  private listeners = new Set<(tables: Set<string>) => void>();
  private rejectListeners = new Set<(r: Rejection) => void>();
  private statusListeners = new Set<(s: Status) => void>();
  private syncListeners = new Set<() => void>();
  private now: () => number;
  private uuid: () => string;

  constructor(private o: ReplicaOpts) {
    this.db = o.db;
    this.now = o.now ?? Date.now;
    this.uuid = o.uuid ?? (() => crypto.randomUUID());
    this.wanted = [...(o.subs ?? [])];
    migrate(this.db, o.migrations, (fn) => this.db.tx(fn));
    // A partial replica cannot enforce foreign keys: the parent row may simply not be in the slice. UNIQUE/CHECK/NOT NULL still
    // fire locally; FKs (and their cascades) are the server's job, and cascaded deletes reach us as ordinary row diffs.
    this.db.run(`PRAGMA foreign_keys = OFF`);
    for (const s of CLIENT_DDL) this.db.run(s);
    this.db.run(CONFLICT_DDL);
    for (const s of captureSql([CONFLICT_TABLE])) this.db.run(s);
    this.db.run(`INSERT OR IGNORE INTO _dd_meta(k, v) VALUES ('lastSeq', ''), ('epoch', ''), ('subs', '[]'), ('wins', '{}')`);
    const ls = this.meta("lastSeq");
    this.lastSeq = ls === "" ? null : Number(ls);
    try { this.synced = JSON.parse(this.meta("subs") || "[]"); } catch { this.synced = []; }
    try { for (const [id, r] of Object.entries(JSON.parse(this.meta("wins") || "{}") as Record<string, any>)) this.wins.set(id, { ...r, target: r.target === null ? Infinity : r.target }); } catch { this.wins.clear(); }
    this.loadTables();
    if (o.restore && this.lastSeq !== null) for (const s of this.synced) if (o.restore(s) && !this.wanted.some((w) => w.id === s.id)) this.wanted.push(s);
    // a window with no stored state, or whose identity changed since it was stored, starts over: its old bound means nothing
    for (const w of this.wanted) this.freshRun(w);
  }
  private freshRun(sub: Sub) {
    if (!sub.window) return;
    const have = this.wins.get(sub.id);
    if (have && have.sig === specSig(sub.window)) return;
    this.wins.set(sub.id, { bound: undefined, remaining: 0, target: sub.window.whole ? Infinity : sub.window.limit, pinned: !!sub.window.whole, sig: specSig(sub.window) });
  }

  get clientId() { return this.o.clientId; }
  schemaIdx() { return Number(this.meta("schema_idx")); }
  epoch() { return this.meta("epoch") || null; }
  subs(): Sub[] { return [...this.wanted]; }
  /** is the local database complete for this slice? */
  isSynced(id: string) { return this.synced.some((s) => s.id === id); }

  // ---- local database ----------------------------------------------------------------------------------------------------------
  private meta(k: string) { return this.db.all<{ v: string }>(`SELECT v FROM _dd_meta WHERE k = ?`, [k])[0]?.v ?? ""; }
  private setMeta(k: string, v: string) { this.db.run(`INSERT INTO _dd_meta(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, [k, v]); }
  private loadTables() {
    this.cols.clear(); this.pks.clear();
    for (const t of this.db.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_dd\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_\\_drizzle%' ESCAPE '\\' AND name NOT LIKE '%\\_fts%' ESCAPE '\\'`)) {
      const info = this.db.all<{ name: string; pk: number }>(`PRAGMA table_info(${q(t.name)})`);
      const pk = info.find((c) => c.pk > 0);
      if (!pk) continue;
      this.cols.set(t.name, info.map((c) => c.name));
      this.pks.set(t.name, pk.name);
    }
  }

  /**
   * App update: a newer app ships newer migrations. Applied locally with the pending write queue untouched (it lives in the same
   * database), capture triggers regenerated by the migration's capture SQL; reconnect afterwards so hello carries the new schema.
   */
  upgrade(migrations: Migration[]) {
    this.o.migrations = migrations;
    const r = migrate(this.db, migrations, (fn) => this.db.tx(fn));
    this.db.run(`PRAGMA foreign_keys = OFF`);
    for (const s of captureSql([CONFLICT_TABLE])) this.db.run(s);
    this.loadTables();
    this.o.claimSchema = undefined;
    return r;
  }

  // ---- app writes ------------------------------------------------------------------------------------------------------------
  /** The only way the app writes. fn runs plain SQL on `db` in ONE transaction; one call = one atomic batch on the server. */
  write<T>(fn: () => T): T {
    const out = this.db.tx(() => {
      this.db.run(`UPDATE _dd_ctl SET v = v + 1 WHERE k = 'txn'`);
      return fn();
    });
    this.enqueue();
    return out;
  }
  /** Run statements as one atomic write. */
  batch(stmts: Array<{ sql: string; params?: any[] }>) { this.write(() => { for (const s of stmts) this.db.run(s.sql, s.params ?? []); }); }

  all<T = Row>(sql: string, params: any[] = []) { return this.db.all<T>(sql, params); }

  /** Table-level invalidation: tell me when any of these tables changes (locally or from the server). */
  onChange(fn: (tables: Set<string>) => void) { this.listeners.add(fn); return () => void this.listeners.delete(fn); }
  onRejected(fn: (r: Rejection) => void) { this.rejectListeners.add(fn); return () => void this.rejectListeners.delete(fn); }
  /** a slice (or the whole hello) finished syncing */
  onSynced(fn: () => void) { this.syncListeners.add(fn); return () => void this.syncListeners.delete(fn); }
  onStatus(fn: (s: Status) => void) { this.statusListeners.add(fn); return () => void this.statusListeners.delete(fn); }
  private emit(tables: Iterable<string>) { const t = new Set(tables); if (t.size) for (const l of [...this.listeners]) l(t); }
  private setStatus(s: Status) { if (s !== this.status) { this.status = s; for (const l of [...this.statusListeners]) l(s); } }

  /** An observed query: re-runs when a table it READS changes (read set from EXPLAIN, no authorizer needed). */
  observe(sql: string, params: any[], cb: (rows: Row[]) => void) {
    const tables = readSet(this.db, sql);
    const run = () => cb(this.db.all(sql, params));
    run();
    return this.onChange((changed) => { if (tables.some((t) => changed.has(t))) run(); });
  }

  // ---- the pending queue -------------------------------------------------------------------------------------------------------
  private enqueue() {
    const fresh = this.db.all<{ txn: number }>(`SELECT DISTINCT txn FROM _dd_log WHERE txn NOT IN (SELECT txn FROM _dd_out) ORDER BY txn`);
    const touched = new Set<string>();
    for (const f of fresh) {
      this.db.run(`INSERT INTO _dd_out(batch_id, txn, at) VALUES (?, ?, ?)`, [this.uuid(), f.txn, this.now()]);
      for (const r of this.db.all<{ tbl: string }>(`SELECT DISTINCT tbl FROM _dd_log WHERE txn = ?`, [f.txn])) touched.add(r.tbl);
    }
    this.emit(touched);
    this.flush();
  }
  pendingBatches(): number { return this.db.all<{ n: number }>(`SELECT count(*) n FROM _dd_out`)[0].n; }

  /** Send every pending batch (the hub dedupes by (clientId, batchId), so resending after a reconnect is safe). */
  flush() {
    if (this.status !== "live" || !this.send) return;
    const last = new Map<string, string>();
    for (const out of this.db.all<{ batch_id: string; txn: number; at: number }>(`SELECT * FROM _dd_out ORDER BY txn`)) {
      const ops: WireOp[] = coalesce(this.db.all<LogRow>(`SELECT * FROM _dd_log WHERE txn = ? ORDER BY n`, [out.txn]));
      if (!ops.length) { this.db.run(`DELETE FROM _dd_log WHERE txn = ?`, [out.txn]); this.db.run(`DELETE FROM _dd_out WHERE batch_id = ?`, [out.batch_id]); continue; }
      for (const op of ops) {
        const k = key(op.t, op.k), prev = last.get(k);
        if (prev) { op.after = prev; op.base = null; } // builds on my own earlier, not yet acknowledged write
        last.set(k, out.batch_id);
      }
      if (this.sentOnConn.has(out.batch_id)) continue;
      this.sentOnConn.add(out.batch_id);
      this.send(JSON.stringify({ t: "write", id: out.batch_id, at: out.at, ops }));
    }
  }

  // ---- subscriptions -----------------------------------------------------------------------------------------------------------
  /** Hold one more slice. While live this asks the hub for it (a `subsync` snapshot follows); otherwise it is part of the next hello. */
  addSub(sub: Sub) {
    const had = this.wanted.find((s) => s.id === sub.id);
    if (had && same(had, sub)) return;
    if (had) this.removeSub(sub.id);
    this.wanted.push(sub);
    this.wins.delete(sub.id); this.freshRun(sub);
    if (this.status === "live" && this.send) this.send(JSON.stringify({ t: "sub", sub: this.onWire(sub) }));
  }
  /** Stop holding a slice: its rows (that no other slice covers and that have no pending local write) leave the local database. */
  removeSub(id: string) {
    const sub = this.wanted.find((s) => s.id === id);
    this.wanted = this.wanted.filter((s) => s.id !== id);
    if (!sub) return;
    if (this.status === "live" && this.send) this.send(JSON.stringify({ t: "unsub", id }));
    this.db.tx(() => { this.dropSliceRows(sub); this.wins.delete(id); this.saveWins(); this.synced = this.synced.filter((s) => s.id !== id); this.setMeta("subs", JSON.stringify(this.synced)); });
  }
  /** The slice as a SQL condition on its table: the shape's predicate, and for a window the range up to its bound (or, with `beyond`, past it). */
  private sliceSql(sub: Sub, params: Array<string | number>, beyond?: Bound): string {
    const parts = [predSql(sub.where ?? { all: true }, params)];
    const pk = this.pks.get(sub.table);
    if (sub.window && pk) {
      if (beyond) parts.push(beyondSql(sub.window, pk, beyond, params));
      else { const b = this.wins.get(sub.id)?.bound; if (b) parts.push(withinSql(sub.window, pk, b, params)); }
    }
    return parts.join(" AND ");
  }
  /** Does this slice hold the row? (the same answer as sliceSql, for a row in hand) */
  private covers(s: Sub, row: Row): boolean {
    if (!match(row, s.where ?? { all: true })) return false;
    return !s.window || inWindow(row, { ...s.window, bound: this.wins.get(s.id)?.bound }, this.pks.get(s.table)!);
  }
  /**
   * Delete the rows of a slice (or, with `beyond`, the part of a window past a new bound) from the local database, except the rows
   * another slice still covers and the rows with pending local writes. One set-based statement: a window may be thousands of rows.
   */
  private dropSliceRows(sub: Sub, beyond?: Bound): number {
    const pk = this.pks.get(sub.table);
    if (!pk) return 0;
    const params: Array<string | number> = [];
    const parts = [this.sliceSql(sub, params, beyond), `CAST(${q(pk)} AS TEXT) NOT IN (SELECT pk FROM _dd_log WHERE tbl = ?)`];
    params.push(sub.table);
    for (const o of this.wanted.filter((s) => s.table === sub.table && s.id !== sub.id)) parts.push(`NOT COALESCE(${this.sliceSql(o, params)}, 0)`);
    const where = parts.join(" AND ");
    const n = this.db.all<{ n: number }>(`SELECT count(*) n FROM ${q(sub.table)} WHERE ${where}`, params)[0].n;
    if (!n) return 0;
    this.captureOff(() => {
      this.db.run(`DELETE FROM _dd_row WHERE tbl = ? AND pk IN (SELECT CAST(${q(pk)} AS TEXT) FROM ${q(sub.table)} WHERE ${where})`, [sub.table, ...params]);
      this.db.run(`DELETE FROM ${q(sub.table)} WHERE ${where}`, params);
    });
    this.emit([sub.table]);
    return n;
  }

  // ---- windows (DESIGN 23) -------------------------------------------------------------------------------------------------------
  private saveWins() {
    const o: Record<string, any> = {};
    for (const [id, r] of this.wins) { const { loading, shrinkTo, retry, ...keep } = r; o[id] = { ...keep, target: Number.isFinite(r.target) ? r.target : null }; }
    this.setMeta("wins", JSON.stringify(o));
  }
  private winSub(id: string) { const s = this.wanted.find((x) => x.id === id); return s?.window ? s : undefined; }
  /** The slice as the hub gets it: a window carries the size it is asked for and the bound as this client holds it. */
  private onWire(s: Sub): Sub {
    if (!s.window) return s;
    const run = this.wins.get(s.id);
    const limit = run && Number.isFinite(run.target) ? run.target : s.window.limit;
    return { ...s, window: wireWindow(s.window, limit, run && run.sig === specSig(s.window) ? run.bound : undefined) };
  }
  private heldCount(s: Sub): number {
    const params: Array<string | number> = [];
    return this.db.all<{ n: number }>(`SELECT count(*) n FROM ${q(s.table)} WHERE ${this.sliceSql(s, params)}`, params)[0].n;
  }
  windowInfo(id: string): WindowInfo | null {
    const s = this.winSub(id), r = this.wins.get(id);
    if (!s || !r) return null;
    return { id, held: this.heldCount(s), target: r.target, bound: r.bound, remaining: r.remaining, complete: r.bound === null && this.isSynced(id), loading: !!r.loading, pinned: r.pinned };
  }
  windows(): WindowInfo[] { return this.wanted.filter((s) => s.window).map((s) => this.windowInfo(s.id)!); }
  onWindow(fn: (id: string) => void) { this.winListeners.add(fn); return () => void this.winListeners.delete(fn); }
  private winChanged(id: string) { for (const l of [...this.winListeners]) l(id); }

  /** Ask the hub for up to `more` rows beyond the window's bound (default: its page, else its size). False when nothing was asked. */
  extend(id: string, more?: number): boolean {
    const s = this.winSub(id), r = this.wins.get(id);
    if (!s || !r || r.bound === undefined || r.bound === null || r.loading || this.status !== "live" || !this.send || !this.isSynced(id)) return false;
    const n = Math.max(1, Math.floor(more ?? s.window!.page ?? s.window!.limit));
    if (more !== undefined && !r.pinned) r.target = Math.max(r.target, this.heldCount(s) + n);
    r.loading = true; r.retry = false;
    this.send(JSON.stringify({ t: "extend", id, more: n }));
    this.winChanged(id);
    return true;
  }
  /** Make the window n rows again: the rows beyond the n-th leave the local database (rows with pending writes follow once the hub took them). */
  shrink(id: string, n: number) {
    const s = this.winSub(id), r = this.wins.get(id);
    if (!s || !r) return;
    if (r.loading || r.bound === undefined) { r.shrinkTo = n; return; }
    r.pinned = false;
    r.target = Math.max(1, Math.floor(n));
    this.trimTo(s, r);
    this.saveWins();
    this.winChanged(id);
  }
  /** The database file's size and how much of it is free pages (what a trim left behind). */
  spaceInfo(): SpaceInfo {
    const r = this.db.all<{ b: number; f: number }>(`SELECT page_count * page_size AS b, freelist_count * page_size AS f FROM pragma_page_count(), pragma_page_size(), pragma_freelist_count()`)[0];
    return { bytes: r.b, freeBytes: r.f, fts: this.ftsTables() };
  }
  private ftsTables(): string[] {
    return this.db.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%' AND lower(sql) LIKE '%using fts5%'`).map((r) => r.name);
  }
  /**
   * Give back the space a big trim left (after `unpin`, `shrink`, or releasing a large slice): rebuild every FTS5 index (an external-content
   * index keeps the tombstones of deleted rows until it is rebuilt) and VACUUM the file. App-triggered, never automatic: a VACUUM copies the
   * database, so call it when the user is not waiting (about 40 ms at 30,000 rows measured; DESIGN 23.10). Refused while a write batch is open.
   */
  vacuum(): VacuumResult {
    const t0 = Date.now(), before = this.spaceInfo();
    const rebuilt: string[] = [];
    for (const name of before.fts) { this.db.run(`INSERT INTO "${name.replaceAll('"', '""')}"("${name.replaceAll('"', '""')}") VALUES('rebuild')`); rebuilt.push(name); }
    this.db.run("VACUUM");
    const after = this.spaceInfo();
    return { bytesBefore: before.bytes, bytesAfter: after.bytes, rebuilt, ms: Date.now() - t0 };
  }
  /** Keep everything (true) or go back to a sized window (false: it stays as large as it is until the next trim). */
  pin(id: string, on = true) {
    const r = this.wins.get(id);
    if (!r || !this.winSub(id)) return;
    r.pinned = on;
    r.target = on ? Infinity : Math.max(this.heldCount(this.winSub(id)!), this.winSub(id)!.window!.limit);
    this.db.tx(() => this.saveWins());
    this.winChanged(id);
    this.maintain(id);
  }
  /** Narrow the window to its target: the key of the target-th held row becomes the bound; everything past it goes. */
  private trimTo(s: Sub, r: WinRun) {
    const w = s.window!, pk = this.pks.get(s.table);
    if (!pk || !Number.isFinite(r.target)) return;
    const params: Array<string | number> = [];
    const row = this.db.all<Row>(`SELECT * FROM ${q(s.table)} WHERE ${this.sliceSql(s, params)} ORDER BY ${orderSql(w, pk)} LIMIT 1 OFFSET ${r.target - 1}`, params)[0];
    if (!row) return; // fewer rows than the target are held
    const nb = keyOf(row, w, pk);
    if (r.bound && cmpKey(nb, r.bound) === 0) return;
    const cp: Array<string | number> = [];
    const beyond = this.db.all<{ n: number }>(`SELECT count(*) n FROM ${q(s.table)} WHERE ${this.sliceSql(s, cp, nb)}`, cp)[0].n;
    if (!beyond) return; // the target-th row is the last one held
    this.db.tx(() => { this.dropSliceRows(s, nb); r.bound = nb; r.remaining += beyond; this.saveWins(); });
    if (this.status === "live" && this.send) this.send(JSON.stringify({ t: "rebound", id: s.id, bound: nb }));
  }
  /**
   * Keep each window the size it should be: fewer rows than its target and more exist on the hub (rows left it: archived, deleted,
   * moved): ask for exactly the missing number; a pinned window asks for the next page until complete; a window grown past
   * target + slack by live arrivals is trimmed back.
   */
  private maintain(only?: string, tables?: Set<string>) {
    for (const s of this.wanted) {
      if (!s.window || (only && s.id !== only) || (tables && !tables.has(s.table))) continue;
      const r = this.wins.get(s.id);
      if (!r || r.bound === undefined || r.loading || !this.isSynced(s.id)) continue;
      if (r.pinned) { if (r.bound !== null) this.extend(s.id); continue; }
      const held = this.heldCount(s);
      if (held > r.target + (s.window.slack ?? Math.max(20, Math.floor(r.target / 4)))) { this.trimTo(s, r); this.winChanged(s.id); }
      else if (held < r.target && r.bound !== null && !r.retry) this.extend(s.id, r.target - held);
    }
  }
  /** The hub answered for windows: where each one ends now and how many rows lie beyond. */
  private applyWins(list: WinState[] | undefined) {
    for (const w of list ?? []) {
      const r = this.wins.get(w.id);
      if (!r) continue;
      r.bound = w.bound; r.remaining = w.remaining; r.loading = false;
    }
    this.saveWins();
  }
  private settle(ids: string[]) {
    for (const id of ids) {
      const r = this.wins.get(id);
      if (r?.shrinkTo !== undefined) { const n = r.shrinkTo; r.shrinkTo = undefined; this.shrink(id, n); }
      this.winChanged(id);
    }
    this.maintain();
  }

  // ---- connection (driven by a transport) ----------------------------------------------------------------------------------------
  /** The transport is open: say hello. `send` carries text frames to the hub. */
  connected(send: (text: string) => void) {
    this.send = send;
    this.setStatus("syncing");
    this.sentOnConn.clear(); this.buf = []; this.subBuf.clear();
    // The delta the hub computes covers the slices the local database already holds. Slices added since (or changed) are requested
    // after hello with `sub`; slices dropped since are removed here.
    const keep = this.synced.filter((s) => this.wanted.some((w) => same(w, s)));
    for (const s of this.synced.filter((s) => !keep.some((k) => k.id === s.id))) this.db.tx(() => { this.dropSliceRows(s); if (!this.wanted.some((w) => w.id === s.id && same(w, s))) this.wins.delete(s.id); });
    this.synced = keep;
    for (const r of this.wins.values()) { r.loading = false; r.retry = false; } // an extend in flight died with the connection
    // with no cursor the hub answers with a snapshot of everything in hello, so ask for all wanted slices at once
    const hello = (this.lastSeq === null ? [...this.wanted] : keep).map((s) => this.onWire(s));
    this.helloIds = new Set(hello.map((s) => s.id));
    send(JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, clientId: this.o.clientId, schema: this.o.claimSchema ?? this.schemaIdx(), lastSeq: this.lastSeq, epoch: this.epoch(), subs: hello }));
  }
  /** The transport closed (or the app went offline). Local state is kept. */
  disconnected() { this.send = null; this.setStatus("offline"); }
  /** Forget the sync cursor: the next hello asks for a full snapshot (after close code 4408). */
  resetCursor() { this.lastSeq = null; this.setMeta("lastSeq", ""); }

  /** A text frame from the hub. */
  receive(text: string | ServerFrame) {
    const m = (typeof text === "string" ? JSON.parse(text) : text) as ServerFrame;
    if (m.t === "sync") {
      this.buf.push(m);
      if (!m.done) return;
      const frames = this.buf; this.buf = [];
      this.applySync(frames as Array<Extract<ServerFrame, { t: "sync" }>>);
    } else if (m.t === "subsync") {
      const list = this.subBuf.get(m.id) ?? []; list.push(m); this.subBuf.set(m.id, list);
      if (!m.done) return;
      this.subBuf.delete(m.id);
      this.db.tx(() => {
        this.applyRows(list.flatMap((f) => (f as any).changes as RowChange[]), null);
        const sub = this.wanted.find((s) => s.id === m.id);
        if (sub?.window && m.bound !== undefined) this.applyWins([{ id: m.id, bound: m.bound, remaining: m.remaining ?? 0 }]);
        if (sub) { this.synced = [...this.synced.filter((s) => s.id !== m.id), sub]; this.setMeta("subs", JSON.stringify(this.synced)); }
      });
      for (const l of [...this.syncListeners]) l();
      this.settle([m.id]);
    } else if (m.t === "change") {
      if (this.lastSeq !== null && m.seq <= this.lastSeq) return;
      if (this.lastSeq !== null && m.seq !== this.lastSeq + 1) { this.o.onReconnect?.(); return; } // a gap: reconnecting repairs it
      this.db.tx(() => { this.applyRows(m.changes, m); this.lastSeq = m.seq; this.setMeta("lastSeq", String(m.seq)); });
      if (this.wins.size && m.changes.length) this.maintain(undefined, new Set(m.changes.map((c) => c.t)));
    } else if (m.t === "ack") {
      if (m.ok) this.db.tx(() => this.finishBatch(m.id, m.seq, new Map()));
      else this.db.tx(() => this.rejectBatch(m));
      if (this.wins.size) this.maintain();
    } else if (m.t === "error") {
      this.errors.push({ code: m.code, message: m.message, need: m.need });
    } else if (m.t === "suberr") {
      this.errors.push({ code: m.code, message: `subscription ${m.id} refused` });
      const r = this.wins.get(m.id);
      if (r && this.isSynced(m.id) && r.bound !== undefined) {
        // a request for more of a window we hold was refused: the window stays as it is; "too fast" is retried shortly
        r.loading = false;
        if (m.code === "rate_limited") { r.retry = true; setTimeout(() => { r.retry = false; if (this.status === "live") this.maintain(m.id); }, 400); }
        this.winChanged(m.id);
        return;
      }
      this.wanted = this.wanted.filter((s) => s.id !== m.id);
      this.wins.delete(m.id);
    }
  }

  private applySync(frames: Array<Extract<ServerFrame, { t: "sync" }>>) {
    const first = frames[0];
    this.db.tx(() => {
      const reset = frames.some((f) => f.reset);
      const changes = frames.flatMap((f) => f.changes);
      if (reset) this.wipeSynced();
      this.applyRows(changes, null);
      if (reset) for (const kk of this.pendingKeys()) { const [t, k] = kk.split("\u0000"); this.recompute(t, k); }
      this.lastSeq = first.seq;
      this.setMeta("lastSeq", String(first.seq));
      this.setMeta("epoch", first.epoch);
      // everything we put in hello is now complete locally
      this.synced = this.wanted.filter((s) => this.helloIds.has(s.id));
      this.setMeta("subs", JSON.stringify(this.synced));
      this.applyWins(frames[frames.length - 1].wins);
    });
    this.setStatus("live");
    for (const l of [...this.syncListeners]) l();
    // slices added or changed since the last session: ask for them now that we are live
    for (const s of this.wanted) if (!this.synced.some((x) => same(x, s))) this.send?.(JSON.stringify({ t: "sub", sub: s }));
    this.flush(); // resend every pending batch: the hub dedupes by (clientId, batchId)
    this.settle(this.wanted.filter((s) => s.window).map((s) => s.id));
  }
  private helloIds = new Set<string>();

  // ---- applying server state ----------------------------------------------------------------------------------------------------
  private captureOff<T>(fn: () => T): T {
    this.db.run(`UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'`);
    try { return fn(); } finally { this.db.run(`UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'`); }
  }
  private wipeSynced() {
    this.captureOff(() => { for (const t of this.cols.keys()) this.db.run(`DELETE FROM ${q(t)}`); this.db.run(`DELETE FROM _dd_row`); });
  }
  private pendingKeys(): Set<string> {
    return new Set(this.db.all<{ tbl: string; pk: string }>(`SELECT DISTINCT tbl, pk FROM _dd_log`).map((r) => key(r.tbl, r.pk)));
  }
  private writeImage(t: string, k: string, img: Img) {
    const pk = this.pks.get(t);
    if (!pk) return;
    this.captureOff(() => {
      if (img === null) { this.db.run(`DELETE FROM ${q(t)} WHERE ${q(pk)} = ?`, [k]); return; }
      const cols = this.cols.get(t)!.filter((c) => c in img);
      this.db.run(`INSERT INTO ${q(t)} (${cols.map(q).join(",")}) VALUES (${cols.map(() => "?").join(",")}) ON CONFLICT(${q(pk)}) DO UPDATE SET ${cols.filter((c) => c !== pk).map((c) => `${q(c)} = excluded.${q(c)}`).join(",") || `${q(pk)} = excluded.${q(pk)}`}`, cols.map((c) => img[c] as any));
    });
  }
  private setVersion(t: string, k: string, v: number | null) {
    this.captureOff(() => {
      if (v === null) this.db.run(`DELETE FROM _dd_row WHERE tbl = ? AND pk = ?`, [t, k]);
      else this.db.run(`INSERT INTO _dd_row(tbl, pk, v) VALUES (?, ?, ?) ON CONFLICT(tbl, pk) DO UPDATE SET v = excluded.v, del = 0`, [t, k, v]);
    });
  }

  /** Apply changed rows. A row with pending local writes keeps its optimistic value on top of the NEW confirmed image. */
  private applyRows(changes: RowChange[], frame: { ack?: { id: string }; seq?: number } | null) {
    const touched = new Set<string>();
    const pend = this.pendingKeys();
    const byKey = new Map<string, Row | null>();
    const winTables = frame && this.wins.size ? new Set(this.wanted.filter((s) => s.window).map((s) => s.table)) : null;
    for (let c of changes) {
      // a live row beyond the window as I narrowed it (my `rebound` was still on its way to the hub) is not mine: treat it as leaving
      if (winTables && c.d !== null && winTables.has(c.t) && !pend.has(key(c.t, c.k)) && !this.wanted.some((s) => s.table === c.t && this.covers(s, c.d!))) c = { ...c, d: null };
      touched.add(c.t);
      byKey.set(key(c.t, c.k), c.d);
      if (!this.pks.has(c.t)) continue;
      if (pend.has(key(c.t, c.k))) {
        // confirmed image changed under a pending write: remember it, replay the pending writes on top
        this.setConfirmed(c.t, c.k, c.d);
        this.setVersion(c.t, c.k, c.d === null ? null : c.v);
        this.recompute(c.t, c.k);
      } else {
        try { this.writeImage(c.t, c.k, c.d); }
        catch { this.revertApplyReplay(c); }
        this.setVersion(c.t, c.k, c.d === null ? null : c.v);
      }
    }
    if (frame?.ack) this.finishBatch(frame.ack.id, frame.seq!, byKey);
    this.emit(touched);
  }

  /** A server row collides locally (UNIQUE etc.) with an optimistic pending row: put confirmed state first, replay after. */
  private revertApplyReplay(c: { t: string; k: string; d: Row | null }) {
    const keys = [...this.pendingKeys()].map((s) => s.split("\u0000") as [string, string]);
    for (const [t, k] of keys) this.writeImage(t, k, this.confirmedOf(t, k));
    this.writeImage(c.t, c.k, c.d);
    for (const [t, k] of keys) { try { this.recompute(t, k); } catch { /* cannot be replayed locally: the hub will reject it and log why */ } }
  }

  private confirmedOf(t: string, k: string): Img {
    const c = this.db.all<{ img: string | null }>(`SELECT img FROM _dd_conf WHERE tbl = ? AND pk = ?`, [t, k])[0];
    if (c) return c.img === null ? null : JSON.parse(c.img);
    const oldest = this.db.all<{ old: string | null }>(`SELECT old FROM _dd_log WHERE tbl = ? AND pk = ? ORDER BY n LIMIT 1`, [t, k])[0];
    return !oldest || oldest.old === null ? null : JSON.parse(oldest.old);
  }
  private setConfirmed(t: string, k: string, img: Img) { this.db.run(`INSERT INTO _dd_conf(tbl, pk, img) VALUES (?, ?, ?) ON CONFLICT(tbl, pk) DO UPDATE SET img = excluded.img`, [t, k, img === null ? null : JSON.stringify(img)]); }
  private clearConfirmed(t: string, k: string) { this.db.run(`DELETE FROM _dd_conf WHERE tbl = ? AND pk = ?`, [t, k]); }

  /** local row := confirmed image with every pending statement of the key replayed in order (only the columns each statement changed). */
  private recompute(t: string, k: string) {
    const rows = this.db.all<LogRow>(`SELECT * FROM _dd_log WHERE tbl = ? AND pk = ? ORDER BY n`, [t, k]);
    if (!rows.length) return;
    let img: Img = this.confirmedOf(t, k);
    for (const r of rows) {
      if (r.new === null) img = null;
      else if (r.op === "i") img = JSON.parse(r.new);
      else if (img !== null) {
        const o = JSON.parse(r.old!) as Row, n = JSON.parse(r.new) as Row;
        const next = { ...img };
        for (const c of Object.keys(n)) if (JSON.stringify(o[c]) !== JSON.stringify(n[c])) next[c] = n[c];
        img = next;
      } // an update of a row that no longer exists stays "no row"
    }
    this.writeImage(t, k, img);
  }

  /** acknowledged: drop the batch's journal, make its result the confirmed image, replay later pending writes. */
  private finishBatch(batchId: string, seq: number, frameRows: Map<string, Row | null>) {
    const out = this.db.all<{ txn: number }>(`SELECT txn FROM _dd_out WHERE batch_id = ?`, [batchId])[0];
    if (!out) return;
    const log = this.db.all<LogRow>(`SELECT * FROM _dd_log WHERE txn = ? ORDER BY n`, [out.txn]);
    const keys = new Map<string, { t: string; k: string; lastNew: Img }>();
    for (const r of log) keys.set(key(r.tbl, r.pk), { t: r.tbl, k: r.pk, lastNew: r.new === null ? null : JSON.parse(r.new) });
    this.db.run(`DELETE FROM _dd_log WHERE txn = ?`, [out.txn]);
    this.db.run(`DELETE FROM _dd_out WHERE batch_id = ?`, [batchId]);
    const touched = new Set<string>();
    for (const [kk, v] of keys) {
      touched.add(v.t);
      const confirmed: Img = frameRows.has(kk) ? frameRows.get(kk)! : v.lastNew;
      const rest = this.db.all<{ n: number }>(`SELECT n FROM _dd_log WHERE tbl = ? AND pk = ? ORDER BY n LIMIT 1`, [v.t, v.k])[0];
      if (rest) { this.setConfirmed(v.t, v.k, confirmed); this.setVersion(v.t, v.k, confirmed === null ? null : seq); this.recompute(v.t, v.k); continue; }
      this.clearConfirmed(v.t, v.k);
      this.setVersion(v.t, v.k, confirmed === null ? null : seq);
      if (confirmed === null) continue;
      // keep the row only if some slice covers it (the hub's diff did not mention it otherwise)
      const covered = this.wanted.some((s) => s.table === v.t && this.covers(s, confirmed));
      if (!covered) { this.writeImage(v.t, v.k, null); this.setVersion(v.t, v.k, null); }
      else if (!frameRows.has(kk)) this.writeImage(v.t, v.k, confirmed);
    }
    this.emit(touched);
  }

  /** rejected: the write and everything built on it are rolled back locally; the row shows confirmed state plus later writes. */
  private rejectBatch(m: Extract<ServerFrame, { t: "ack" }>) {
    const out = this.db.all<{ txn: number }>(`SELECT txn FROM _dd_out WHERE batch_id = ?`, [m.id])[0];
    if (!out) return;
    const log = this.db.all<LogRow>(`SELECT * FROM _dd_log WHERE txn = ? ORDER BY n`, [out.txn]);
    const attempted = coalesce(log);
    const keys = new Map<string, { t: string; k: string }>();
    for (const r of log) keys.set(key(r.tbl, r.pk), { t: r.tbl, k: r.pk });
    // the confirmed image does not change by rejecting; pin it before the batch's journal rows (maybe its source) go away
    const conf = new Map<string, Img>();
    for (const [kk, v] of keys) conf.set(kk, this.confirmedOf(v.t, v.k));
    this.db.run(`DELETE FROM _dd_log WHERE txn = ?`, [out.txn]);
    this.db.run(`DELETE FROM _dd_out WHERE batch_id = ?`, [m.id]);
    const touched = new Set<string>();
    for (const [kk, v] of keys) {
      touched.add(v.t);
      const next = this.db.all<{ n: number }>(`SELECT n FROM _dd_log WHERE tbl = ? AND pk = ? ORDER BY n LIMIT 1`, [v.t, v.k])[0];
      if (next) { this.setConfirmed(v.t, v.k, conf.get(kk)!); this.recompute(v.t, v.k); }
      else { this.writeImage(v.t, v.k, conf.get(kk)!); this.clearConfirmed(v.t, v.k); }
    }
    const rej: Rejection = { batchId: m.id, reason: m.reason ?? "internal", detail: m.detail ?? "", conflict: m.conflict, opIndex: m.opIndex, tables: [...touched], attempted };
    this.rejections.push(rej);
    this.emit(touched);
    for (const l of [...this.rejectListeners]) l(rej);
  }
}

/** Which tables does a query read? EXPLAIN's OpenRead root pages mapped through sqlite_master. */
export function readSet(db: Conn, sql: string): string[] {
  const roots = db.all<{ opcode: string; p2: number }>(`EXPLAIN ${sql}`).filter((r) => r.opcode === "OpenRead").map((r) => r.p2);
  if (!roots.length) return [];
  return [...new Set(db.all<{ tbl_name: string }>(`SELECT tbl_name FROM sqlite_master WHERE rootpage IN (${roots.join(",")})`).map((r) => r.tbl_name))].sort();
}
