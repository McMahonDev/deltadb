/**
 * An in-process network for the whole client app: a `WebSocket` class that connects `DeltaClient`s (the real client, with its reconnect logic,
 * keepalive and scope manager) to in-memory hubs by URL, so a test can open a league, a sport and a user scope on one device like an app
 * does. Frames are delivered asynchronously (a microtask), like a socket would.
 */
import type { Principal } from "../../src/server/core.ts";
import type { FakeSocket, TestHub } from "../../src/server/testing.ts";

export interface Route { hub: TestHub; principal(userId: string): Principal | null }

export class HubNetwork {
  /** `league/lg1`, `sport/nfl`, `user/u2` -> the hub behind it */
  routes = new Map<string, Route>();
  /** sockets opened per route, for assertions */
  opened: string[] = [];
  /** when false, connection attempts fail (the device is offline) */
  up = true;
  readonly WebSocket: typeof WebSocket;
  constructor() {
    const net = this;
    this.WebSocket = class FakeWebSocket {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
      readyState = 0;
      onopen: ((e: any) => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      onclose: ((e: { code: number }) => void) | null = null;
      private sock: FakeSocket | null = null;
      constructor(readonly url: string) {
        queueMicrotask(() => {
          const u = new URL(url.replace(/^ws/, "http"));
          const [kind, id] = u.pathname.split("/").filter(Boolean);
          const route = net.routes.get(`${kind}/${id}`);
          const principal = route?.principal(u.searchParams.get("user") ?? "");
          if (!net.up || !route || !principal) { this.readyState = 3; this.onerror?.({}); this.onclose?.({ code: 1006 }); return; }
          net.opened.push(`${kind}/${id}`);
          const sock = route.hub.connect(principal);
          this.sock = sock;
          sock.onFrame = (f) => queueMicrotask(() => { if (this.sock === sock && this.readyState === 1) this.onmessage?.({ data: JSON.stringify(f) }); });
          const prev = sock.onClosed;
          sock.onClosed = (code) => { prev?.(code); queueMicrotask(() => { if (this.sock === sock) { this.sock = null; this.readyState = 3; this.onclose?.({ code }); } }); };
          this.readyState = 1;
          this.onopen?.({});
        });
      }
      send(text: string) { const s = this.sock; if (s) queueMicrotask(() => { if (this.sock === s) route(this, s, text); }); }
      close(code = 1000) { const s = this.sock; if (!s) return; this.sock = null; this.readyState = 3; const r = net.routes.get(new URL(this.url.replace(/^ws/, "http")).pathname.split("/").filter(Boolean).slice(0, 2).join("/")); r?.hub.close(s); queueMicrotask(() => this.onclose?.({ code })); }
    } as unknown as typeof WebSocket;
    const route = (ws: { url: string }, s: FakeSocket, text: string) => {
      const u = new URL(ws.url.replace(/^ws/, "http"));
      net.routes.get(u.pathname.split("/").filter(Boolean).slice(0, 2).join("/"))?.hub.send(s, text);
    };
  }
  /** wait until nothing is in flight (microtasks drain) */
  async settle(rounds = 20) { for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setTimeout(r, 0)); }
}
