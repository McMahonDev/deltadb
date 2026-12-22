/**
 * ScopeManager: many scopes (a league, a user's mailbox, a project) per app, each its own local database and its own hub, opened
 * LAZILY. `use(key)` opens the database and connects; `release()` lets it cool; a scope idle for `idleMs` (and with nothing left to
 * send) closes its socket and its database, so a user who belongs to 40 scopes pays for the 3 on screen (measured: DESIGN 10.6).
 *
 *  - refcounted: two screens using the same scope share one replica and one socket
 *  - a scope nobody uses keeps its slices and their rows, on the way to closing and in its closed database, so the next `use` shows them
 *    at once, also offline. A released slice leaves the device only while somebody uses the scope without it, and the hub is reachable
 *  - bounded: at most `maxActive` scopes stay open, idle ones are evicted first (LRU)
 *  - connects are queued by priority with a small concurrency: browsers open WebSockets to one host serially (about 120 ms each
 *    over the internet), so the scope on screen must not wait behind background scopes
 */
import type { Conn } from "../core/db.ts";
import type { Migration } from "../core/migrate.ts";
import type { Sub } from "../core/protocol.ts";
import type { ScopeHandle } from "./api.ts";
import { DeltaClient, type ClientOpts } from "./client.ts";
import { LocalScope } from "./local.ts";

export interface ScopeManagerOpts {
  /** the client schema of the scopes: one list for all, or a function of the scope key when one app has scopes of different kinds (a league, a sport, a user) */
  migrations: Migration[] | ((key: string) => Migration[]);
  /** open (or create) the local database of a scope */
  openDb(key: string): Promise<Conn> | Conn;
  /** called when a scope goes cold, after its client stopped */
  closeDb?(key: string, conn: Conn): Promise<void> | void;
  url(key: string): ClientOpts["url"];
  /** stable per installation and scope (the hub dedupes batches by it) */
  clientId(key: string): string;
  /** how long a scope with no users stays warm (default 30 s) */
  idleMs?: number;
  /** open scopes at most (default 8) */
  maxActive?: number;
  /** sockets being established at once (default 2) */
  maxConnecting?: number;
  /** false: never connect (offline-only tests) */
  connect?: boolean;
  client?: Partial<Pick<ClientOpts, "keepaliveMs" | "backoff" | "WebSocket" | "onUpgradeRequired" | "onForbidden" | "now" | "uuid" | "restore">>;
}

interface Active {
  key: string;
  conn: Conn;
  client: DeltaClient;
  local: LocalScope;
  refs: number;
  subRefs: Map<string, number>;
  /** slices whose last user released them, still held: see `sweep` */
  released: Set<string>;
  sweeping: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  lastUsed: number;
  firstSync: Promise<void>;
}

export class ScopeManager {
  private active = new Map<string, Active>();
  private opening = new Map<string, Promise<Active>>();
  private connecting = 0;
  private queue: Array<{ key: string; priority: number; seq: number; run: () => void }> = [];
  private seq = 0;
  /** counters for tests and diagnostics */
  stats = { opened: 0, closed: 0, evicted: 0 };

  constructor(private o: ScopeManagerOpts) {}

  /** Names of the scopes currently open. */
  open(): string[] { return [...this.active.keys()]; }
  refs(key: string): number { return this.active.get(key)?.refs ?? 0; }

  async use(key: string, subs: Sub[] = [], opts: { priority?: number } = {}): Promise<ScopeHandle> {
    let a = this.active.get(key);
    if (!a) {
      let p = this.opening.get(key);
      if (!p) { p = this.activate(key, subs, opts.priority ?? 0).finally(() => this.opening.delete(key)); this.opening.set(key, p); }
      a = await p;
    }
    a.refs++;
    if (a.idleTimer) { clearTimeout(a.idleTimer); a.idleTimer = null; }
    a.lastUsed = Date.now();
    for (const s of subs) { a.subRefs.set(s.id, (a.subRefs.get(s.id) ?? 0) + 1); a.released.delete(s.id); a.local.replica.addSub(s); }
    this.sweep(a);
    return this.handle(a, subs);
  }

  private handle(a: Active, subs: Sub[]): ScopeHandle {
    let released = false;
    const l = a.local;
    return Object.assign(Object.create(l) as LocalScope, {
      key: a.key,
      synced: a.firstSync,
      subscribe: (sub: Sub) => { a.released.delete(sub.id); return l.subscribe(sub); },
      release: () => {
        if (released) return;
        released = true;
        for (const s of subs) { const n = (a.subRefs.get(s.id) ?? 1) - 1; if (n <= 0) { a.subRefs.delete(s.id); a.released.add(s.id); } else a.subRefs.set(s.id, n); }
        if (--a.refs <= 0) this.cool(a); else this.sweep(a);
      },
    }) as ScopeHandle;
  }

  /**
   * Drop the released slices, if the scope is in use and live. Not when nobody uses it: its rows are what the next `use` shows. Not while
   * it is offline: they could not be fetched again (it runs again once live). A microtask later, so that users who leave or arrive
   * together count as one change, in whatever order they do.
   */
  private sweep(a: Active) {
    if (a.sweeping || !a.released.size) return;
    a.sweeping = true;
    queueMicrotask(() => {
      a.sweeping = false;
      if (a.refs <= 0 || a.client.status !== "live" || this.active.get(a.key) !== a) return;
      const ids = [...a.released];
      a.released.clear();
      for (const id of ids) a.local.replica.removeSub(id);
    });
  }

  private async activate(key: string, subs: Sub[], priority: number): Promise<Active> {
    await this.makeRoom(key);
    const conn = await this.o.openDb(key);
    const client = new DeltaClient({ ...this.o.client, db: conn, migrations: typeof this.o.migrations === "function" ? this.o.migrations(key) : this.o.migrations, clientId: this.o.clientId(key), subs: [...subs], url: this.o.url(key) });
    const local = new LocalScope(client);
    const a: Active = { key, conn, client, local, refs: 0, subRefs: new Map(), released: new Set(), sweeping: false, idleTimer: null, lastUsed: Date.now(), firstSync: Promise.resolve() };
    a.firstSync = new Promise<void>((resolve) => { const off = client.replica.onSynced(() => { off(); resolve(); }); });
    client.replica.onStatus((s) => { if (s === "live") this.sweep(a); });
    this.active.set(key, a);
    this.stats.opened++;
    if (this.o.connect !== false) this.enqueueConnect(a, priority);
    return a;
  }

  private enqueueConnect(a: Active, priority: number) {
    const run = () => {
      this.connecting++;
      let done = false;
      const finish = () => { if (done) return; done = true; this.connecting--; off(); clearTimeout(t); this.pump(); };
      const off = a.client.replica.onStatus((s) => { if (s === "live") finish(); });
      const t = setTimeout(finish, 5000); // a slow or dead hub must not hold the queue
      a.client.start();
    };
    this.queue.push({ key: a.key, priority, seq: this.seq++, run });
    this.queue.sort((x, y) => y.priority - x.priority || x.seq - y.seq);
    this.pump();
  }
  private pump() {
    while (this.connecting < (this.o.maxConnecting ?? 2) && this.queue.length) this.queue.shift()!.run();
  }

  private cool(a: Active) {
    if (a.idleTimer) clearTimeout(a.idleTimer);
    const idle = this.o.idleMs ?? 30_000;
    const check = () => {
      a.idleTimer = null;
      if (a.refs > 0) return;
      // do not close a scope that still has writes to send: it stays warm until the hub took them
      if (a.client.status === "live" && a.local.replica.pendingBatches() > 0) { a.idleTimer = setTimeout(check, Math.min(idle, 5000)); return; }
      void this.close(a);
    };
    a.idleTimer = setTimeout(check, idle);
  }

  private async close(a: Active) {
    if (this.active.get(a.key) !== a) return;
    this.active.delete(a.key);
    if (a.idleTimer) clearTimeout(a.idleTimer);
    this.queue = this.queue.filter((q) => q.key !== a.key);
    a.client.stop();
    await this.o.closeDb?.(a.key, a.conn);
    this.stats.closed++;
  }

  /** Evict idle scopes (oldest first) until there is room for one more. Scopes in use are never evicted. */
  private async makeRoom(self: string) {
    const max = this.o.maxActive ?? 8;
    const others = () => this.active.size + [...this.opening.keys()].filter((k) => k !== self).length;
    while (others() + 1 > max) {
      const idle = [...this.active.values()].filter((x) => x.refs === 0).sort((x, y) => x.lastUsed - y.lastUsed)[0];
      if (!idle) return; // everything is in use: go over the limit rather than break a screen
      this.stats.evicted++;
      await this.close(idle);
    }
  }

  /** The network may have changed (online, visible again): every open scope reconnects at once if it is not connected, or checks its socket is alive. */
  nudge() { for (const a of this.active.values()) a.client.nudge(); }

  /** Close everything now (app shutdown, tests). */
  async closeAll() {
    for (const a of [...this.active.values()]) await this.close(a);
  }
}
