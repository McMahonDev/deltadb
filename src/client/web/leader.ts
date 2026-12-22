/**
 * The page side of the browser client. Many tabs, ONE database owner.
 *
 * The OPFS pool is exclusive (a second context cannot open it), and SharedWorker cannot use synchronous access handles (verified in
 * Chromium: the API is not exposed; in WebKit: InvalidStateError), so ownership is elected with the Web Locks API instead:
 *
 *   - every tab asks for the exclusive lock `deltadb:<name>`; the holder is the LEADER and runs the owner Worker (SQLite + sockets);
 *   - all other tabs are FOLLOWERS and talk to the leader over a BroadcastChannel (queries, writes, observers, events);
 *   - when the leader closes or crashes the browser releases the lock and the next tab in the queue becomes leader, starts its own
 *     Worker on the same OPFS files, and every tab re-attaches its open scopes and observers by itself;
 *   - a leader page that is merely frozen (it still holds the lock) is detected by missing heartbeats; a follower confirms with a
 *     direct ping, then STEALS the lock. A leader releases the lock and kills its Worker on `pagehide`, so a page going into the
 *     back/forward cache does not keep the database hostage.
 *
 * Writes in flight when leadership changes reject with LeaderChangedError (they may or may not have been applied; re-read and retry).
 * Reads, subscriptions and observers are re-established transparently.
 */
import type { Row } from "../../core/db.ts";
import type { Sub } from "../../core/protocol.ts";
import type { DeltaDb, Rejection, ScopeHandle, ScopeInfo, SpaceInfo, Status, Stmt, VacuumResult, WindowInfo } from "../api.ts";
import type { Chan, Op, WorkerEvent, WorkerMsg } from "./protocol.ts";

export class LeaderChangedError extends Error { constructor() { super("the database owner changed while this call was in flight; it may or may not have been applied"); this.name = "LeaderChangedError"; } }

export interface WebDeltaOpts {
  /** your app's name: the lock and the channel are `deltadb:<name>` (one database owner per origin and name) */
  name: string;
  /** create the owner Worker (a module worker whose entry calls startOwner) */
  createWorker(): Worker;
  /** leader heartbeat (default 2000 ms) */
  beatMs?: number;
  /** followers consider the leader gone after this much silence and then ping it (default 7000 ms) */
  staleMs?: number;
  /** how long a call waits for an owner before failing (default 20000 ms) */
  callTimeoutMs?: number;
  /**
   * A leader tab that stays hidden this long while other tabs exist hands the database over (default 2000 ms; 0 = never). iOS Safari
   * suspends background tabs without any event, and a suspended page keeps its OPFS handles, which would lock every other tab out.
   */
  handoffMs?: number;
}

type Pending = { resolve(v: any): void; reject(e: Error): void; op: Op; timer: ReturnType<typeof setTimeout>; retry: boolean };
const IDEMPOTENT = new Set(["use", "release", "query", "observe", "unobserve", "subscribe", "unsubscribe", "info", "window", "stats", "dropTab", "nudge"]);

export class WebDelta {
  readonly tabId = crypto.randomUUID();
  role: "starting" | "leader" | "follower" | "closed" = "starting";
  leaderId: string | null = null;
  /** how many times THIS tab became leader */
  leads = 0;
  private gen = 0;
  private chan: BroadcastChannel;
  private lockName: string;
  private worker: Worker | null = null;
  private workerReady = false;
  private abort: AbortController | null = null;
  private release: (() => void) | null = null;
  private beat: ReturnType<typeof setInterval> | null = null;
  private watch: ReturnType<typeof setInterval> | null = null;
  private lastHeard = Date.now();
  private seq = 0;
  private pending = new Map<number, Pending>();
  /** worker request id -> where the answer goes (a follower's request, or this tab's own pending id) */
  private fwd = new Map<number, { to: string; id: number } | { own: number }>();
  private wid = 0;
  private waiting: Array<() => void> = [];
  private pingWait: ((n: number) => void) | null = null;
  private pingN = 0;
  private knownTabs = new Set<string>();
  private sweeper: ReturnType<typeof setInterval> | null = null;
  private handles = new Map<string, RemoteScope>();
  private roleListeners = new Set<(role: string) => void>();
  private closed = false;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private onHide = () => this.pagehide();
  /** the browser says the network is back, or the tab is in front again: make every scope check its connection now */
  private onNet = () => { void this.nudge().catch(() => { /* no owner yet, or it changed: the next event or the client's own timers cover it */ }); };
  private onVis = () => {
    if (document.visibilityState === "visible") this.onNet();
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    if (document.visibilityState === "hidden" && this.role === "leader" && (this.o.handoffMs ?? 2000) > 0) this.hideTimer = setTimeout(() => this.handoff(), this.o.handoffMs ?? 2000);
  };
  /** page lifecycle: a frozen page keeps its handles, so give the database up first, and take part again on resume */
  private onFreeze = () => this.handoff(true);
  private onResume = () => { if (this.role === "follower" || this.role === "starting") this.contend(); };
  private onShow = (e: PageTransitionEvent) => { if (e.persisted) this.pageshow(); this.onNet(); };

  constructor(private o: WebDeltaOpts) {
    this.lockName = `deltadb:${o.name}`;
    this.chan = new BroadcastChannel(this.lockName);
    this.chan.onmessage = (ev) => this.onChan(ev.data as Chan);
    // a lock that lives as long as this tab: the leader sweeps handles of tabs whose lock is gone (crashed, killed)
    void navigator.locks.request(`${this.lockName}:tab:${this.tabId}`, { mode: "shared" }, () => new Promise<void>(() => {}));
    addEventListener("pagehide", this.onHide);
    addEventListener("pageshow", this.onShow as any);
    addEventListener("online", this.onNet);
    document.addEventListener("visibilitychange", this.onVis);
    document.addEventListener("freeze", this.onFreeze);
    document.addEventListener("resume", this.onResume);
    this.chan.postMessage({ k: "who", from: this.tabId } satisfies Chan);
    this.contend();
    this.watch = setInterval(() => this.checkLeader(), 1000);
  }

  onRole(cb: (role: string) => void) { this.roleListeners.add(cb); return () => void this.roleListeners.delete(cb); }
  private setRole(r: WebDelta["role"]) { if (this.role === r) return; this.role = r; for (const l of [...this.roleListeners]) l(r); }

  /** Open a scope (lazily activated in the owner). Release the handle when the screen goes away. */
  async use(scope: string, subs: Sub[] = [], opts: { priority?: number } = {}): Promise<ScopeHandle> {
    const h = new RemoteScope(this, `${this.tabId}:${++this.seq}`, scope, subs, opts.priority);
    this.handles.set(h.handleId, h);
    await h.attach();
    return h;
  }
  /** Tell the owner the network may have changed: scopes that are not connected connect now, connected ones verify their socket. Called by the page on `online`, on becoming visible and on pageshow. */
  nudge(): Promise<any> { return this.call({ op: "nudge" }); }
  /** Diagnostics from the owner (open scopes, pool capacity and files). */
  stats(): Promise<any> { return this.call({ op: "stats" }); }

  close() {
    if (this.closed) return;
    this.closed = true;
    removeEventListener("pagehide", this.onHide); removeEventListener("pageshow", this.onShow as any); removeEventListener("online", this.onNet);
    document.removeEventListener("visibilitychange", this.onVis); document.removeEventListener("freeze", this.onFreeze); document.removeEventListener("resume", this.onResume);
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.chan.postMessage({ k: "bye", tab: this.tabId } satisfies Chan);
    for (const h of this.handles.values()) h.dead();
    this.stopLeading();
    this.abort?.abort();
    if (this.watch) clearInterval(this.watch);
    this.chan.close();
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error("closed")); }
    this.pending.clear();
    this.setRole("closed");
  }

  // ---- election -----------------------------------------------------------------------------------------------------------------
  private queued = false;
  private contend(steal = false) {
    if (this.closed) return;
    if (this.queued && !steal) return; // already waiting in the lock queue
    this.abort?.abort();
    const abort = (this.abort = new AbortController());
    this.queued = true;
    const run = async () => { this.queued = false; if (!(await this.lead())) return; await new Promise<void>((res) => { this.release = res; }); this.release = null; };
    const p = steal
      ? navigator.locks.request(this.lockName, { mode: "exclusive", steal: true }, run)
      : navigator.locks.request(this.lockName, { mode: "exclusive", signal: abort.signal }, run);
    p.catch((e: any) => {
      // AbortError: our queued request was cancelled (we stole it), or the lock we hold was stolen from us
      if (e?.name === "AbortError" && this.role === "leader" && !this.closed) { this.stopLeading(); this.setRole("follower"); this.leaderId = null; this.contend(); }
    });
    if (this.role !== "leader") this.setRole("follower");
  }

  /** Start the owner Worker. Returns false when it could not take the database (the lock is then given back and retried). */
  private async lead(): Promise<boolean> {
    this.leads++;
    this.gen = Date.now();
    this.leaderId = this.tabId;
    this.workerReady = false;
    this.setRole("leader");
    const w = this.o.createWorker();
    this.worker = w;
    const ready = new Promise<void>((resolve, reject) => {
      w.onmessage = (ev: MessageEvent<WorkerMsg>) => {
        const m = ev.data;
        if ("ready" in m) { resolve(); return; }
        if ("fatal" in m) { reject(new Error(m.fatal)); return; }
        this.onWorker(m);
      };
      w.onerror = (e) => reject(new Error(e.message || "worker error"));
    });
    try { await ready; }
    catch (e) {
      // could not take the database (an old owner still holds it?): give the lock back, try again shortly
      console.warn("[deltadb] owner failed to start:", e);
      this.stopLeading(); this.leaderId = null; this.setRole("follower");
      setTimeout(() => this.contend(), 1500);
      return false;
    }
    this.workerReady = true;
    this.chan.postMessage({ k: "leader", id: this.tabId, gen: this.gen } satisfies Chan);
    this.beat = setInterval(() => this.chan.postMessage({ k: "beat", id: this.tabId, gen: this.gen } satisfies Chan), this.o.beatMs ?? 2000);
    this.sweeper = setInterval(() => void this.sweepTabs(), 10_000);
    this.knownTabs.add(this.tabId);
    await this.reattach();
    this.flushWaiting();
    return true;
  }

  private stopLeading() {
    if (this.beat) clearInterval(this.beat); this.beat = null;
    if (this.sweeper) clearInterval(this.sweeper); this.sweeper = null;
    if (this.worker) { try { this.worker.terminate(); } catch { /* gone */ } this.worker = null; }
    this.workerReady = false;
    this.rejectInFlight();
  }

  /** Give the database up (kill the Worker, release the lock) and queue for it again. `force`: even if no other tab is known. */
  private handoff(force = false) {
    if (this.role !== "leader" || this.closed) return;
    if (!force && !(this.knownTabs.size > 1) ) return; // nobody to serve: keep the database
    this.stopLeading();
    this.release?.();
    this.leaderId = null;
    this.setRole("follower");
    if (!force) this.contend(); // stay in the queue; on freeze the resume event re-queues
  }

  private pagehide() {
    if (this.role === "leader") { this.stopLeading(); this.release?.(); this.leaderId = null; this.setRole("follower"); }
    else this.chan.postMessage({ k: "bye", tab: this.tabId } satisfies Chan);
  }
  private pageshow() {
    // back from the bfcache: our sockets and locks are gone, contend again and re-attach what the page still shows
    this.chan.postMessage({ k: "who", from: this.tabId } satisfies Chan);
    if (this.role !== "closed") { this.contend(); void this.reattach(); }
  }

  private async sweepTabs() {
    try {
      const q = await navigator.locks.query();
      const alive = new Set((q.held ?? []).map((h) => h.name));
      for (const t of [...this.knownTabs]) if (t !== this.tabId && !alive.has(`${this.lockName}:tab:${t}`)) { this.knownTabs.delete(t); this.sendWorker({ op: "dropTab" }, t); }
    } catch { /* locks.query unsupported: followers send bye on pagehide */ }
  }

  private checkLeader() {
    if (this.closed || this.role === "leader") return;
    const stale = this.o.staleMs ?? 7000;
    if (Date.now() - this.lastHeard < stale) return;
    if (this.pingWait) return;
    // silence: ask the leader directly before taking over (a hidden tab's timers run late; its message handling does not)
    const n = ++this.pingN;
    this.chan.postMessage({ k: "who", from: this.tabId } satisfies Chan);
    if (this.leaderId) this.chan.postMessage({ k: "ping", to: this.leaderId, from: this.tabId, n } satisfies Chan);
    const timer = setTimeout(() => { this.pingWait = null; if (Date.now() - this.lastHeard >= stale && !this.closed && this.role !== "leader") this.contend(true); }, 2500);
    this.pingWait = (got) => { if (got === n) { clearTimeout(timer); this.pingWait = null; this.lastHeard = Date.now(); } };
  }

  // ---- messages ---------------------------------------------------------------------------------------------------------------
  private onChan(m: Chan) {
    if (this.closed) return;
    switch (m.k) {
      case "who": if (this.role === "leader" && this.workerReady) this.chan.postMessage({ k: "leader", id: this.tabId, gen: this.gen } satisfies Chan); return;
      case "leader": case "beat":
        if (m.id === this.tabId || this.role === "leader") return; // a leader only steps down when its lock is taken (AbortError)
        this.lastHeard = Date.now();
        if (this.leaderId !== m.id || this.gen !== m.gen) { this.chan.postMessage({ k: "hi", tab: this.tabId } satisfies Chan); this.leaderId = m.id; this.gen = m.gen; this.rejectInFlight(); this.setRole("follower"); void this.reattach().then(() => this.flushWaiting()); }
        else this.flushWaiting();
        return;
      case "req": if (m.to === this.tabId && this.role === "leader") { this.lastHeard = Date.now(); this.knownTabs.add(m.from); this.sendWorker(m.call, m.from, m.id); } return;
      case "res": if (m.to === this.tabId) { this.lastHeard = Date.now(); this.settle(m.id, m.ok, m.result, m.error); } return;
      case "ev": if (m.to === this.tabId) { this.lastHeard = Date.now(); this.deliver(m.ev); } return;
      case "ping": if (m.to === this.tabId && this.role === "leader") this.chan.postMessage({ k: "pong", to: m.from, n: m.n } satisfies Chan); return;
      case "pong": if (m.to === this.tabId) this.pingWait?.(m.n); return;
      case "hi": if (this.role === "leader") this.knownTabs.add(m.tab); return;
      case "bye": if (this.role === "leader" && m.tab !== this.tabId) { this.knownTabs.delete(m.tab); this.sendWorker({ op: "dropTab" }, m.tab); } return;
    }
  }

  private sendWorker(call: Op, tab: string, replyId?: number, own?: number) {
    if (!this.worker || !this.workerReady) { if (replyId !== undefined) this.chan.postMessage({ k: "res", to: tab, id: replyId, ok: false, error: "owner not ready" } satisfies Chan); return; }
    const id = ++this.wid;
    if (own !== undefined) this.fwd.set(id, { own }); else if (replyId !== undefined) this.fwd.set(id, { to: tab, id: replyId });
    this.worker.postMessage({ id, tab, call });
  }

  private onWorker(m: Exclude<WorkerMsg, { ready: true } | { fatal: string }>) {
    if ("ev" in m) { if (m.tab === this.tabId) this.deliver(m); else this.chan.postMessage({ k: "ev", to: m.tab, ev: m } satisfies Chan); return; }
    const dest = this.fwd.get(m.id);
    if (!dest) return;
    this.fwd.delete(m.id);
    if ("own" in dest) this.settle(dest.own, m.ok, m.ok ? m.result : undefined, m.ok ? undefined : m.error);
    else this.chan.postMessage({ k: "res", to: dest.to, id: dest.id, ok: m.ok, result: m.ok ? m.result : undefined, error: m.ok ? undefined : m.error } satisfies Chan);
  }

  private deliver(ev: WorkerEvent) {
    if (ev.ev === "obs") { for (const h of this.handles.values()) if (h.deliverObs(ev.obs, ev.rows)) return; return; }
    this.handles.get(ev.handle)?.deliverEvent(ev);
  }

  private settle(id: number, ok: boolean, result?: any, error?: string) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id); clearTimeout(p.timer);
    if (ok) p.resolve(result); else p.reject(new Error(error ?? "failed"));
  }

  /** In flight when the owner changed: reads are asked again, writes are reported (they may have been applied). */
  private rejectInFlight() {
    for (const [id, p] of [...this.pending]) {
      this.pending.delete(id); clearTimeout(p.timer);
      if (p.retry) void this.call(p.op).then(p.resolve, p.reject); else p.reject(new LeaderChangedError());
    }
    this.fwd.clear();
  }

  private ready(): Promise<void> {
    if ((this.role === "leader" && this.workerReady) || (this.role === "follower" && this.leaderId)) return Promise.resolve();
    return new Promise<void>((res) => this.waiting.push(res));
  }
  private flushWaiting() { if ((this.role === "leader" && this.workerReady) || (this.role === "follower" && this.leaderId)) for (const w of this.waiting.splice(0)) w(); }

  /** Call the owner (this tab's Worker, or the leader tab's). */
  async call(op: Op): Promise<any> {
    const timeoutMs = this.o.callTimeoutMs ?? 20_000;
    await Promise.race([this.ready(), new Promise((_, rej) => setTimeout(() => rej(new Error("no database owner became available")), timeoutMs))]);
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`owner did not answer ${op.op} in ${timeoutMs} ms`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, op, timer, retry: IDEMPOTENT.has(op.op) });
      if (this.role === "leader") this.sendWorker(op, this.tabId, undefined, id);
      else this.chan.postMessage({ k: "req", to: this.leaderId!, from: this.tabId, id, call: op } satisfies Chan);
    });
  }

  private async reattach() { for (const h of [...this.handles.values()]) { try { await h.attach(); } catch (e) { console.warn("[deltadb] re-attach failed", e); } } }
  forget(handle: string) { this.handles.delete(handle); }
}

/** A scope as seen from a tab: every call goes to the owner. */
class RemoteScope implements ScopeHandle {
  readonly synced: Promise<void>;
  private resolveSynced!: () => void;
  private observers = new Map<string, { sql: string; params: any[]; cb: (rows: any[]) => void }>();
  private rejectedCbs = new Set<(r: Rejection) => void>();
  private statusCbs = new Set<(s: Status) => void>();
  private winCbs = new Set<(i: WindowInfo) => void>();
  private released = false;
  private n = 0;
  readonly key: string;

  constructor(private d: WebDelta, readonly handleId: string, readonly scope: string, private subs: Sub[], private priority?: number) {
    this.key = scope;
    this.synced = new Promise<void>((r) => { this.resolveSynced = r; });
  }
  /** (Re)create this scope in the current owner, with its observers. */
  async attach() {
    if (this.released) return;
    await this.d.call({ op: "use", handle: this.handleId, scope: this.scope, subs: this.subs, priority: this.priority });
    for (const [obs, o] of this.observers) await this.d.call({ op: "observe", handle: this.handleId, obs, sql: o.sql, params: o.params });
  }
  dead() { this.released = true; }
  deliverObs(obs: string, rows: any[]) { const o = this.observers.get(obs); if (!o) return false; o.cb(rows); return true; }
  deliverEvent(ev: Exclude<WorkerEvent, { ev: "obs" }>) {
    if (ev.ev === "rejected") for (const cb of [...this.rejectedCbs]) cb(ev.r);
    else if (ev.ev === "status") for (const cb of [...this.statusCbs]) cb(ev.s);
    else if (ev.ev === "synced") this.resolveSynced();
    else if (ev.ev === "win") for (const cb of [...this.winCbs]) cb(ev.info);
  }

  execute(sql: string, params: any[] = []): Promise<any[][]> { return this.d.call({ op: "execute", handle: this.handleId, sql, params }); }
  batch(stmts: Stmt[]): Promise<any[][][]> { return this.d.call({ op: "batch", handle: this.handleId, stmts }); }
  query<T = Row>(sql: string, params: any[] = []): Promise<T[]> { return this.d.call({ op: "query", handle: this.handleId, sql, params }); }
  observe<T = Row>(sql: string, params: any[] = [], cb: (rows: T[]) => void) {
    const obs = `${this.handleId}:o${++this.n}`;
    this.observers.set(obs, { sql, params, cb });
    void this.d.call({ op: "observe", handle: this.handleId, obs, sql, params }).catch(() => { /* re-sent on re-attach */ });
    return () => { this.observers.delete(obs); void this.d.call({ op: "unobserve", obs }).catch(() => {}); };
  }
  async subscribe(sub: Sub) { this.subs = [...this.subs.filter((s) => s.id !== sub.id), sub]; await this.d.call({ op: "subscribe", handle: this.handleId, sub }); }
  async unsubscribe(id: string) { this.subs = this.subs.filter((s) => s.id !== id); await this.d.call({ op: "unsubscribe", handle: this.handleId, id }); }
  info(): Promise<ScopeInfo> { return this.d.call({ op: "info", handle: this.handleId }); }
  windowInfo(id: string): Promise<WindowInfo | null> { return this.d.call({ op: "window", handle: this.handleId, id }); }
  extend(id: string, more?: number): Promise<boolean> { return this.d.call({ op: "extend", handle: this.handleId, id, more }); }
  shrink(id: string, n: number): Promise<void> { return this.d.call({ op: "shrink", handle: this.handleId, id, n }); }
  pin(id: string, on?: boolean): Promise<void> { return this.d.call({ op: "pin", handle: this.handleId, id, on }); }
  spaceInfo(): Promise<SpaceInfo> { return this.d.call({ op: "space", handle: this.handleId }); }
  vacuum(): Promise<VacuumResult> { return this.d.call({ op: "vacuum", handle: this.handleId }); }
  onWindow(cb: (i: WindowInfo) => void) { this.winCbs.add(cb); return () => void this.winCbs.delete(cb); }
  onRejected(cb: (r: Rejection) => void) { this.rejectedCbs.add(cb); return () => void this.rejectedCbs.delete(cb); }
  onStatus(cb: (s: Status) => void) { this.statusCbs.add(cb); return () => void this.statusCbs.delete(cb); }
  release() {
    if (this.released) return;
    this.released = true;
    this.d.forget(this.handleId);
    void this.d.call({ op: "release", handle: this.handleId }).catch(() => {});
  }
}

export async function openDeltaWeb(o: WebDeltaOpts): Promise<WebDelta> { return new WebDelta(o); }
