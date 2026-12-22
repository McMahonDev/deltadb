/** The client's connection handling when the network misbehaves: an attempt that never answers, a socket that died silently, a nudge from the browser. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { DeltaClient } from "../src/client/client.ts";
import { openNodeDb } from "../src/core/node.ts";
import { migrations } from "./fixtures/todo/generated.ts";
import { mySubs } from "./helpers.ts";

type Mode = "hang" | "open-silent" | "open-pong";
class FakeWS {
  static made: FakeWS[] = [];
  static mode: Mode = "hang";
  readyState = 0; onopen: any = null; onclose: any = null; onmessage: any = null; onerror: any = null; sent: string[] = [];
  constructor(public url: string) {
    FakeWS.made.push(this);
    if (FakeWS.mode !== "hang") queueMicrotask(() => { this.readyState = 1; this.onopen?.({}); });
  }
  send(d: string) { this.sent.push(d); if (d === "ping" && FakeWS.mode === "open-pong") queueMicrotask(() => this.onmessage?.({ data: "pong" })); }
  close() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.onclose?.({ code: 1006 })); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const make = (mode: Mode, extra: Partial<ConstructorParameters<typeof DeltaClient>[0]> = {}) => {
  FakeWS.made = []; FakeWS.mode = mode;
  return new DeltaClient({ db: openNodeDb(), migrations, clientId: "c1", subs: mySubs(), url: "ws://hub.invalid/ws", WebSocket: FakeWS as any, keepaliveMs: 0, ...extra });
};

test("a connection attempt that never answers is abandoned after connectTimeoutMs and retried", async () => {
  const c = make("hang", { connectTimeoutMs: 30, backoff: { minMs: 5, maxMs: 10 } });
  c.start();
  await sleep(300);
  c.stop();
  assert.ok(FakeWS.made.length >= 3, `retried (${FakeWS.made.length} attempts)`);
  assert.ok(c.connectTimeouts >= 2, `timeouts counted (${c.connectTimeouts})`);
});

test("after hanging attempts the next attempt that opens is used", async () => {
  const c = make("hang", { connectTimeoutMs: 30, backoff: { minMs: 5, maxMs: 10 } });
  c.start();
  await sleep(120);
  FakeWS.mode = "open-silent";                       // the network is back
  await sleep(200);
  assert.equal(c.state, "open");
  c.stop();
});

test("nudge skips a long backoff: the client reconnects at once", async () => {
  const c = make("hang", { connectTimeoutMs: 20, backoff: { minMs: 5000, maxMs: 5000 } });
  c.start();
  await sleep(100);
  assert.equal(c.state, "backoff");
  assert.equal(FakeWS.made.length, 1);
  c.nudge();
  await sleep(40);
  assert.equal(FakeWS.made.length, 2, "a new attempt started without waiting for the 5 s backoff");
  c.stop();
});

test("nudge on a socket that died silently reconnects; on a live one it does not", async () => {
  const dead = make("open-silent");
  dead.start(); await sleep(30);
  assert.equal(dead.state, "open");
  dead.nudge(60); await sleep(150);
  assert.equal(FakeWS.made.length, 2, "no pong: replaced");
  dead.stop();

  const live = make("open-pong");
  live.start(); await sleep(30);
  live.nudge(60); await sleep(150);
  assert.equal(FakeWS.made.length, 1, "pong came back: kept");
  live.stop();
});

test("nudge does nothing for a stopped client", async () => {
  const c = make("hang");
  c.nudge();
  await sleep(30);
  assert.equal(FakeWS.made.length, 0);
});
