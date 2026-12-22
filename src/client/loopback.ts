/**
 * In-process transport between a Replica and a TestHub (src/server/testing.ts), with explicit delivery so tests control ordering:
 * frames queue in both directions until `pump()` delivers them. Used by unit tests, the conformance runner and the example scenarios.
 */
import type { Principal } from "../server/core.ts";
import type { FakeSocket, TestHub } from "../server/testing.ts";
import type { Replica } from "./replica.ts";

export class Loopback {
  online = false;
  ws: FakeSocket | null = null;
  /** frames travelling client -> hub, hub -> client */
  up: string[] = [];
  down: string[] = [];
  /** every frame that crossed, in order, for transcripts */
  log: Array<{ dir: "c2s" | "s2c"; frame: any }> = [];
  constructor(readonly hub: TestHub, readonly replica: Replica, readonly principal: Principal, readonly opts: { auto?: boolean } = {}) {}

  connect() {
    if (this.online) return;
    const ws = this.hub.connect(this.principal);
    this.ws = ws; this.online = true; this.up = []; this.down = []; this.pendingClose = null;
    ws.onFrame = (f) => { if (this.ws === ws) { this.down.push(JSON.stringify(f)); this.log.push({ dir: "s2c", frame: f }); } };
    const prevClosed = ws.onClosed;
    ws.onClosed = (code) => { prevClosed?.(code); if (this.ws === ws) { this.pendingClose = code; this.up = []; if (this.opts.auto) this.pump(); } };
    this.replica.connected((text) => { this.up.push(text); this.log.push({ dir: "c2s", frame: JSON.parse(text) }); if (this.opts.auto) this.pump(); });
    if (this.opts.auto) this.pump();
  }
  lastClose: number | null = null;
  private pendingClose: number | null = null;
  /** lose the connection; local state stays */
  disconnect() {
    if (!this.ws) return;
    const ws = this.ws; this.ws = null; this.online = false; this.up = []; this.down = [];
    this.hub.close(ws);
    this.replica.disconnected();
  }
  /** Deliver queued frames in both directions until nothing is left. Returns the number of frames moved. */
  pump(): number {
    let n = 0;
    for (let guard = 0; guard < 10_000; guard++) {
      if (this.up.length && this.ws) { n++; this.hub.send(this.ws, this.up.shift()!); continue; }
      if (this.down.length && this.online) { n++; this.replica.receive(this.down.shift()!); continue; }
      if (this.pendingClose !== null) { // the hub closed the socket: the client sees the frames it sent first, then the close
        this.lastClose = this.pendingClose; this.pendingClose = null; this.ws = null; this.online = false; this.up = []; this.down = [];
        this.replica.disconnected(); n++; continue;
      }
      break;
    }
    return n;
  }
}

/** Pump several loopbacks until all are quiet (frames from one client make the hub send to the others). */
export function pumpAll(...nets: Loopback[]) {
  for (let i = 0; i < 1000; i++) { let n = 0; for (const x of nets) n += x.pump(); if (!n) return; }
  throw new Error("loopback did not settle");
}
