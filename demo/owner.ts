/**
 * The owner Worker of one device: SQLite WASM on OPFS, the replica and the WebSocket live here. Each device name gets its own
 * lock, its own OPFS directory and its own client id, so two devices can run side by side in one browser.
 *
 * Demo only: a WebSocket wrapper lets the page switch this device offline (close the socket, refuse new ones) and back.
 */
import { startOwner } from "../src/client/web/owner.ts";
import { migrations } from "./generated.ts";

const q = new URL(self.location.href).searchParams;
const device = q.get("device") ?? "A", user = q.get("user") ?? "alice", role = q.get("role") ?? "member";

const RealWS = self.WebSocket;
const live = new Set<WebSocket>();
let offline = false;
const chan = new BroadcastChannel("demo-net:" + device);
const say = (m: string) => chan.postMessage({ log: m });
class DemoWS extends RealWS {
  constructor(url: string | URL, protocols?: string | string[]) {
    // while offline the attempt either fails at once (the default) or, with ?net=hang, goes to an address that never answers
    try { super(offline ? (q.get("net") === "hang" ? "ws://203.0.113.1:81/offline" : "ws://127.0.0.1:9/offline") : url, protocols); }
    catch (e) { say(`socket refused by the browser: ${(e as Error).name}${offline ? " (offline switch)" : ""}`); throw e; }
    live.add(this);
    this.addEventListener("open", () => say("socket open"));
    this.addEventListener("close", (ev) => { live.delete(this); say(`socket closed, code ${ev.code}${offline ? " (offline switch)" : ""}`); });
  }
}
(self as any).WebSocket = DemoWS;
// the page repeats its switch every second, so a new owner (after a tab change) learns the state too
chan.onmessage = (e) => {
  if (!e.data || typeof e.data.offline !== "boolean" || e.data.offline === offline) return;
  offline = e.data.offline;
  say(offline ? "offline switch on: closing the socket" : "offline switch off: next retry connects");
  // switching on closes the live socket; switching off also drops a stand-in socket that is still "connecting" (not in ?net=hang, which
  // leaves it hanging on purpose: the client must recover by itself, from its connect timeout or from the browser's online event)
  if (offline || q.get("net") !== "hang") for (const ws of [...live]) ws.close();
};

void startOwner({
  migrations,
  url: (scope) => `${self.location.origin.replace(/^http/, "ws")}/board/${scope}/ws?token=${user}:${role}`,
  clientId: (scope) => `${device}:${scope}`,
  maxActive: 2,
  directory: ".dd-" + device,
  client: { backoff: { minMs: 300, maxMs: 2000 }, keepaliveMs: 5000 },
  wasmUrl: new URL("sqlite3.wasm", self.location.href).href,
});
