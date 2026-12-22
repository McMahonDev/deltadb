/**
 * Run a HubCore in plain Node (node:sqlite + fake sockets). The same HubCore runs inside the Durable Object; this lets unit tests,
 * the conformance runner and the example scenarios exercise the whole server without workerd.
 */
import { randomUUID } from "node:crypto";
import { openNodeDb } from "../core/node.ts";
import type { Conn } from "../core/db.ts";
import { HubCore, type Att, type HubConfig, type HubHost, type HubSocket, type Principal } from "./core.ts";

export class FakeSocket implements HubSocket {
  /** frames the hub sent, parsed */
  frames: any[] = [];
  closed: { code: number; reason?: string } | null = null;
  private att: Att | null = null;
  /** called synchronously for every frame the hub sends (a test client's inbox) */
  onFrame: ((f: any) => void) | null = null;
  constructor(readonly principal: Principal) {}
  send(text: string) { const f = JSON.parse(text); this.frames.push(f); this.onFrame?.(f); }
  close(code: number, reason?: string) { this.closed = { code, reason }; this.onClosed?.(code); }
  onClosed: ((code: number) => void) | null = null;
  get() { return this.att; }
  set(a: Att) { this.att = a; }
  take(): any[] { const f = this.frames; this.frames = []; return f; }
}

export interface TestHub {
  core: HubCore;
  db: Conn;
  clock: { now: number };
  alarms: number[];
  /** open a socket for `principal` (like a successful WebSocket upgrade) */
  connect(principal: Principal): FakeSocket;
  /** deliver a client frame (object or raw text) */
  send(ws: FakeSocket, frame: unknown): void;
  close(ws: FakeSocket): void;
  sockets: Set<FakeSocket>;
  /** simulate the object being evicted and woken again: a new HubCore on the same database, sockets re-attached from their attachments */
  restart(cfg?: HubConfig): void;
}

/** `makeConfig` is called again on restart (so a test can ship newer migrations, like a redeploy). */
export function createTestHub(makeConfig: () => HubConfig, opts: { path?: string; start?: number; deterministic?: boolean } = {}): TestHub {
  const db = openNodeDb(opts.path ?? ":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const clock = { now: opts.start ?? 1_700_000_000_000 };
  const sockets = new Set<FakeSocket>();
  const alarms: number[] = [];
  let ids = 0;
  const host: HubHost = {
    db,
    tx: (fn) => db.tx(fn),
    sockets: () => [...sockets],
    now: () => clock.now,
    uuid: () => `id-${(++ids).toString(36).padStart(4, "0")}${opts.deterministic ? "" : "-" + randomUUID().slice(0, 8)}`,
    beforeEvent: () => { const on = (db.all<{ foreign_keys: number }>(`PRAGMA foreign_keys`)[0] as any).foreign_keys === 1; if (!on) db.run(`PRAGMA foreign_keys = ON`); },
    setAlarm: (at) => { alarms.push(at); },
  };
  const t: TestHub = {
    core: undefined as unknown as HubCore, db, clock, alarms, sockets,
    connect(principal) {
      const ws = new FakeSocket(principal);
      sockets.add(ws);
      t.core.open(ws, principal);
      ws.onClosed = () => { sockets.delete(ws); t.core.onClose(ws); };
      return ws;
    },
    send(ws, frame) { t.core.onMessage(ws, typeof frame === "string" ? frame : JSON.stringify(frame)); },
    close(ws) { sockets.delete(ws); t.core.onClose(ws); },
    restart(cfg) { t.core = new HubCore(host, cfg ?? makeConfig()); t.core.init(); },
  };
  t.restart();
  return t;
}
