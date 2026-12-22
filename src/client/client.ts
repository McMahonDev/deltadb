/**
 * DeltaClient: a Replica connected to a hub over a WebSocket, with reconnect (backoff + jitter), keepalive that detects half-open
 * connections, and the close-code policy of PROTOCOL.md section 2. Works anywhere a standard WebSocket exists (browsers, Workers,
 * Node >= 22).
 */
import { CLOSE } from "../core/protocol.ts";
import { Replica, type ReplicaOpts, type Status } from "./replica.ts";

export interface ClientOpts extends Omit<ReplicaOpts, "onReconnect"> {
  /** hub URL (ws:// or wss://), or a function returning a fresh one per attempt (tokens expire) */
  url: string | (() => string | Promise<string>);
  /** send "ping" this often while connected (default 25 s; hubs answer "pong" without waking a hibernated object) */
  keepaliveMs?: number;
  /** reconnect delay bounds in ms (default 500 .. 30000, exponential with jitter) */
  backoff?: { minMs: number; maxMs: number };
  /** give up on a connection attempt that has not opened after this long and retry (default 10 s). A phone changing network, a captive portal or a blackholed route can leave a socket "connecting" for minutes. */
  connectTimeoutMs?: number;
  WebSocket?: typeof WebSocket;
  /** the hub says this client's schema is too old (4401): the app must upgrade (new migrations) before it can sync again */
  onUpgradeRequired?(need: number | undefined): void;
  /** the hub refused this user (4403 or HTTP 401/403 on upgrade): stop and sign in again */
  onForbidden?(): void;
}

export type ConnState = "stopped" | "connecting" | "open" | "backoff" | "blocked";

export class DeltaClient {
  readonly replica: Replica;
  state: ConnState = "stopped";
  closes: Array<{ code: number; at: number }> = [];
  pongs = 0;
  /** why we are blocked: needs an app upgrade or a new sign-in */
  blocked: "upgrade_required" | "forbidden" | "unsupported_version" | null = null;
  private ws: WebSocket | null = null;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ka: ReturnType<typeof setInterval> | null = null;
  private lastPong = 0;
  private WS: typeof WebSocket;
  private wantRunning = false;
  private cursorReset = false;
  private ct: ReturnType<typeof setTimeout> | null = null;
  /** connection attempts abandoned for taking too long (diagnostics) */
  connectTimeouts = 0;
  private opened = 0;

  constructor(private o: ClientOpts) {
    this.WS = o.WebSocket ?? globalThis.WebSocket;
    this.replica = new Replica({ ...o, onReconnect: () => this.reconnectNow() });
    this.replica.onStatus((s) => { if (s === "live") this.attempt = 0; });
  }

  get status(): Status { return this.replica.status; }

  /** Begin (and keep) syncing. */
  start() {
    this.wantRunning = true;
    if (this.state === "stopped" || this.state === "backoff" || this.state === "blocked") this.open();
  }
  /** Stop syncing and close the connection. Local data and the write queue stay. */
  stop() {
    this.wantRunning = false;
    this.clearTimers();
    this.state = "stopped";
    const ws = this.ws; this.ws = null;
    this.replica.disconnected();
    try { ws?.close(1000, "stop"); } catch { /* closed */ }
  }
  /** Drop the connection and connect again at once (network came back, the engine saw a gap). */
  reconnectNow() {
    if (!this.wantRunning) return;
    this.clearTimers();
    const ws = this.ws; this.ws = null;
    this.replica.disconnected();
    try { ws?.close(); } catch { /* closed */ }
    this.attempt = 0;
    this.open();
  }
  /** Tell the client the app moved to a new schema (new migrations were applied): reconnect with it. */
  schemaChanged() { this.blocked = null; this.reconnectNow(); }

  /**
   * The network may have changed (the browser came back online, the tab became visible, the device woke): do not wait for a timer.
   * Not connected: connect now. Connected: check the socket is alive (a live hub answers a ping at once), else reconnect.
   */
  nudge(pingWaitMs = 3000) {
    if (!this.wantRunning || this.state === "blocked") return;
    if (this.state !== "open") return this.reconnectNow();
    const ws = this.ws, before = this.pongs;
    try { ws?.send("ping"); } catch { return this.reconnectNow(); }
    setTimeout(() => { if (this.ws === ws && this.state === "open" && this.pongs === before) this.reconnectNow(); }, pingWaitMs);
  }

  private clearTimers() { if (this.timer) clearTimeout(this.timer); this.timer = null; if (this.ka) clearInterval(this.ka); this.ka = null; if (this.ct) clearTimeout(this.ct); this.ct = null; }

  private async open() {
    if (!this.wantRunning) return;
    this.clearTimers();
    this.state = "connecting";
    let url: string;
    try { url = typeof this.o.url === "function" ? await this.o.url() : this.o.url; } catch { return this.later(); }
    if (!this.wantRunning || this.state !== "connecting") return;
    let ws: WebSocket;
    try { ws = new this.WS(url); } catch { return this.later(); }
    this.ws = ws;
    const id = ++this.opened;
    this.ct = setTimeout(() => {
      if (this.ws !== ws || this.state !== "connecting") return;
      this.connectTimeouts++;
      this.ws = null;
      this.replica.disconnected();
      try { ws.close(); } catch { /* closed */ }
      this.later();
    }, this.o.connectTimeoutMs ?? 10_000);
    ws.onopen = () => {
      if (this.ws !== ws) return;
      if (this.ct) clearTimeout(this.ct); this.ct = null;
      this.state = "open";
      this.lastPong = Date.now();
      const ka = this.o.keepaliveMs ?? 25_000;
      if (ka > 0) this.ka = setInterval(() => {
        if (Date.now() - this.lastPong > ka * 2.5) { this.reconnectSoon(); return; } // half-open: nothing came back for 2.5 intervals
        try { ws.send("ping"); } catch { /* closing */ }
      }, ka);
      if (this.cursorReset) { this.replica.resetCursor(); this.cursorReset = false; }
      this.replica.connected((t) => { try { ws.send(t); } catch { /* closing */ } });
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastPong = Date.now();
      if (ev.data === "pong") { this.pongs++; return; }
      this.replica.receive(String(ev.data));
    };
    ws.onerror = () => { /* onclose follows */ };
    ws.onclose = (ev) => {
      if (id !== this.opened && this.ws !== ws) return;
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      this.closes.push({ code: ev.code, at: Date.now() });
      this.replica.disconnected();
      this.onClose(ev.code);
    };
  }

  private reconnectSoon() { const ws = this.ws; this.ws = null; this.replica.disconnected(); try { ws?.close(); } catch { /* closed */ } this.later(0); }

  private onClose(code: number) {
    if (!this.wantRunning) { this.state = "stopped"; return; }
    switch (code) {
      case CLOSE.upgradeRequired: this.blocked = "upgrade_required"; this.state = "blocked"; this.o.onUpgradeRequired?.(this.replica.errors.findLast((e) => e.code === "upgrade_required")?.need); return;
      case CLOSE.forbidden: this.blocked = "forbidden"; this.state = "blocked"; this.o.onForbidden?.(); return;
      case CLOSE.unsupportedVersion: this.blocked = "unsupported_version"; this.state = "blocked"; return;
      case CLOSE.resyncRequired: this.cursorReset = true; return this.later(0);
      case CLOSE.maintenance: return this.later(Math.max(5_000, (this.o.backoff?.minMs ?? 500)));
      case CLOSE.rateLimited: return this.later(10_000);
      default: return this.later();
    }
  }

  private later(fixed?: number) {
    this.state = "backoff";
    const { minMs, maxMs } = this.o.backoff ?? { minMs: 500, maxMs: 30_000 };
    const base = fixed ?? Math.min(maxMs, minMs * 2 ** this.attempt++);
    const delay = fixed === 0 ? 0 : base * (0.75 + Math.random() * 0.5);
    this.timer = setTimeout(() => this.open(), delay);
  }

  /** Resolve when pred() is true (polls; for tests and startup code). */
  waitFor(pred: () => boolean, ms = 8000): Promise<void> {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const check = () => {
        if (pred()) return resolve();
        if (Date.now() - t0 > ms) return reject(new Error(`timeout waiting for condition; state=${this.state} status=${this.status} errors=${JSON.stringify(this.replica.errors)} rejections=${JSON.stringify(this.replica.rejections.map((r) => r.reason))} closes=${JSON.stringify(this.closes)}`));
        setTimeout(check, 10);
      };
      check();
    });
  }
}
