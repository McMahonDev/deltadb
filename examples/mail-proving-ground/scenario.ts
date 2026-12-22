/**
 * The mail scenario, end to end, in one process (hub and devices over the in-memory transport; no network, no real mail):
 *   node --experimental-transform-types --no-warnings examples/mail-proving-ground/scenario.ts [messages]
 * A synthetic mailbox of 200,000 messages (or `messages`) in three accounts. Device A opens the unified inbox and one folder as WINDOWS,
 * scrolls back, receives a message live, sees a flag set on device B, goes offline and flags and archives, reconnects, searches locally,
 * searches the server too, and finally keeps a whole folder. Every step prints what it cost in frames, bytes and milliseconds and asserts
 * what must be true.
 */
import assert from "node:assert/strict";
import { Loopback, pumpAll } from "../../src/client/loopback.ts";
import { Replica } from "../../src/client/replica.ts";
import { openNodeDb } from "../../src/core/node.ts";
import { createTestHub } from "../../src/server/testing.ts";
import { migrations } from "./generated/mail.ts";
import { mailConfig, ownerOf } from "./config.ts";
import { DEFAULT_SPEC, mailboxPlan, messageBatches, smallSpec } from "./generate.ts";
import { ingestMessages, ingestRowsOf } from "./ingest.ts";
import { baseSubs, folder, messagesById, unifiedInbox } from "./shapes.ts";

const total = Number(process.argv[2] ?? DEFAULT_SPEC.accounts.reduce((n, a) => n + a.messages, 0));
const spec = total === 200_000 ? DEFAULT_SPEC : smallSpec(total);
const kb = (n: number) => (n / 1024 >= 1024 ? `${(n / 1048576).toFixed(1)} MiB` : `${(n / 1024).toFixed(1)} KiB`);

// ---- the hub with the whole mailbox -------------------------------------------------------------------------------------------------
let t0 = performance.now();
const hub = createTestHub(() => mailConfig());
const plan = mailboxPlan(spec);
ingestRowsOf(hub.core, "accounts", "account", plan.accounts);
ingestRowsOf(hub.core, "mailboxes", "mailbox", plan.mailboxes);
let n = 0;
for (const batch of messageBatches(spec, 1000)) ingestMessages(hub.core, `m${n++}`, batch);
const count = (sql: string, p: any[] = []) => hub.db.all<{ n: number }>(sql, p)[0].n;
console.log(`hub: ${count("SELECT count(*) n FROM message").toLocaleString()} messages in ${plan.mailboxes.length} folders of ${plan.accounts.length} accounts, ingested in ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// ---- devices --------------------------------------------------------------------------------------------------------------------
function device(name: string, subs: ReturnType<typeof folder>[]) {
  let ids = 0;
  const replica = new Replica({ db: openNodeDb(), migrations, clientId: name, subs, uuid: () => `${name}-b${++ids}`, now: () => hub.clock.now });
  const net = new Loopback(hub, replica, ownerOf("casey"));
  return { name, replica, net };
}
type Dev = ReturnType<typeof device>;
const mark = (d: Dev) => d.net.log.length;
/** frames and bytes that crossed since `m` (the transport log), by direction */
function since(d: Dev, m: number) {
  let down = 0, up = 0, frames = 0;
  for (const e of d.net.log.slice(m)) { const b = JSON.stringify(e.frame).length; if (e.dir === "s2c") down += b; else up += b; frames++; }
  return { frames, down, up };
}
const step = (title: string, d: Dev, m: number, t: number, extra = "") => { const c = since(d, m); console.log(`  ${title.padEnd(44)} ${String(c.frames).padStart(4)} frames  down ${kb(c.down).padStart(10)}  up ${kb(c.up).padStart(9)}  ${(performance.now() - t).toFixed(0).padStart(5)} ms  ${extra}`); return c; };
const held = (d: Dev, where = "1") => d.replica.all<{ n: number }>(`SELECT count(*) n FROM message WHERE ${where}`)[0].n;
const topUnified = hub.db.all<{ id: string }>(`SELECT id FROM message WHERE role = 'inbox' ORDER BY date DESC, id DESC LIMIT 5`).map((r) => r.id);

console.log("\ndevice A (phone): open the unified inbox and one folder as windows");
const A = device("A", [...baseSubs(), unifiedInbox(100), folder("work:inbox", 100)]);
let m = mark(A), t = performance.now();
A.net.connect(); pumpAll(A.net);
step("first sync: 2 windows of 100 + small tables", A, m, t, `holds ${held(A).toLocaleString()} of ${count("SELECT count(*) n FROM message").toLocaleString()} messages`);
assert.ok(held(A) <= 200);
assert.equal(A.replica.windowInfo("inbox:all")!.held, 100);
console.log(`    unified inbox: held ${A.replica.windowInfo("inbox:all")!.held}, ${A.replica.windowInfo("inbox:all")!.remaining.toLocaleString()} more on the hub; work inbox: ${A.replica.windowInfo("folder:work:inbox")!.remaining.toLocaleString()} more`);

console.log("\nscroll back (three times, 100 more each)");
for (let i = 1; i <= 3; i++) { m = mark(A); t = performance.now(); A.replica.extend("inbox:all", 100); pumpAll(A.net); step(`extend ${i}`, A, m, t, `unified inbox now holds ${A.replica.windowInfo("inbox:all")!.held}`); }
assert.equal(A.replica.windowInfo("inbox:all")!.held, 400);

console.log("\na message arrives (the ingest worker), live on A");
const sample = hub.db.all<any>(`SELECT * FROM message WHERE mailbox_id = 'work:inbox' ORDER BY date DESC LIMIT 1`)[0];
m = mark(A); t = performance.now();
ingestMessages(hub.core, "live-1", [{ ...sample, id: "work:inbox:live1", uid: 999999, subject: "quarterly zebracrossing review", snippet: "about the zebracrossing", date: spec.endAt + 60_000, unread: 1, thread_id: "work:tlive" }]);
pumpAll(A.net);
step("one new message", A, m, t);
assert.equal(A.replica.all<any>(`SELECT id FROM message WHERE role = 'inbox' ORDER BY date DESC LIMIT 1`)[0].id, "work:inbox:live1");

console.log("\ndevice B (laptop) flags it; A sees the change; counters follow");
const B = device("B", [...baseSubs(), folder("work:inbox", 50)]);
B.net.connect(); pumpAll(A.net, B.net);
const unreadBefore = count(`SELECT unread_count n FROM mailbox WHERE id = 'work:inbox'`);
m = mark(A); t = performance.now();
B.replica.write(() => B.replica.db.run(`UPDATE message SET flagged = 1, unread = 0 WHERE id = 'work:inbox:live1'`)); pumpAll(A.net, B.net);
step("flag + read on B, delivered to A", A, m, t, `work inbox unread ${unreadBefore} -> ${A.replica.all<any>(`SELECT unread_count n FROM mailbox WHERE id = 'work:inbox'`)[0].n} on A`);
assert.equal(A.replica.all<any>(`SELECT flagged FROM message WHERE id = 'work:inbox:live1'`)[0].flagged, 1);
assert.equal(A.replica.all<any>(`SELECT unread_count n FROM mailbox WHERE id = 'work:inbox'`)[0].n, unreadBefore - 1);
console.log(`    write-back queue on the hub: ${count("SELECT count(*) n FROM outbox WHERE message_id = 'work:inbox:live1'")} entries (flags), invisible to every client`);

console.log("\nA goes offline; flags two messages and archives one; mail keeps arriving; A reconnects");
A.net.disconnect();
const [x, y] = A.replica.all<{ id: string }>(`SELECT id FROM message WHERE mailbox_id = 'work:inbox' ORDER BY date DESC LIMIT 2 OFFSET 5`).map((r) => r.id);
A.replica.write(() => A.replica.db.run(`UPDATE message SET flagged = 1 WHERE id = ?`, [x]));
A.replica.write(() => A.replica.db.run(`UPDATE message SET mailbox_id = 'work:archive', role = 'archive' WHERE id = ?`, [y]));
ingestMessages(hub.core, "live-2", Array.from({ length: 3 }, (_, i) => ({ ...sample, id: `work:inbox:late${i}`, uid: 999990 + i, date: spec.endAt + 120_000 + i, thread_id: `work:tl${i}` })));
const before = held(A, "mailbox_id = 'work:inbox'");
m = mark(A); t = performance.now();
A.net.connect(); pumpAll(A.net, B.net);
step("reconnect: delta + 2 queued writes + refill", A, m, t, `inbox held ${before} -> ${held(A, "mailbox_id = 'work:inbox'")}, rejected ${A.replica.rejections.length}`);
assert.equal(A.replica.rejections.length, 0);
assert.equal(hub.db.all<any>(`SELECT mailbox_id FROM message WHERE id = ?`, [y])[0].mailbox_id, "work:archive");
assert.equal(held(A, `id = '${y}'`), 0, "the archived message left the window here");
assert.equal(A.replica.pendingBatches(), 0);

console.log("\nsearch: this device first, then the server");
const local = (q: string) => A.replica.all<any>(`SELECT m.id, m.subject FROM message_fts f JOIN message m ON m.rowid = f.rowid WHERE message_fts MATCH ? ORDER BY m.date DESC`, [q]);
t = performance.now();
const word = "invoice";
const hereN = local(word).length;
console.log(`  local FTS5 "${word}": ${hereN} hits among ${held(A).toLocaleString()} held messages in ${(performance.now() - t).toFixed(1)} ms (windowInfo: ${A.replica.windowInfo("inbox:all")!.remaining.toLocaleString()} more on the server)`);
t = performance.now();
const server = hub.db.all<{ id: string }>(`SELECT m.id FROM message_fts f JOIN message m ON m.rowid = f.rowid WHERE message_fts MATCH ? ORDER BY m.date DESC, m.id DESC LIMIT 50`, [word]);
console.log(`  server FTS5 "${word}": ${server.length} hits (first 50) in ${(performance.now() - t).toFixed(1)} ms over ${count("SELECT count(*) n FROM message").toLocaleString()} messages`);
m = mark(A); t = performance.now();
A.replica.addSub(messagesById("invoice", server.map((r) => r.id))); pumpAll(A.net);
step("hold the 50 server hits on A", A, m, t, `A now finds ${local(word).length} (was ${hereN})`);
assert.ok(local(word).length >= server.length);
A.replica.removeSub("found:invoice"); pumpAll(A.net);
assert.equal(local(word).length, hereN, "closing the result list releases them");

console.log("\nkeep everything for ONE folder (opt-in): Home / Archive");
const homeArchive = count(`SELECT count(*) n FROM message WHERE mailbox_id = 'home:archive'`);
A.replica.addSub(folder("home:archive", 200, true, 1000)); m = mark(A); t = performance.now();
// a pinned window pages outward, one request of 1,000 rows at a time; the hub allows a burst of ten and then five a second (the client
// backs off 400 ms on `rate_limited`): this loop gives the hub's clock and the client's timers real time to pass
for (let guard = 0; !A.replica.windowInfo("folder:home:archive")?.complete; guard++) {
  assert.ok(guard < 400, "the pin did not finish");
  hub.clock.now += 250; pumpAll(A.net); await new Promise((r) => setTimeout(r, 25));
}
step(`pin home:archive (${homeArchive.toLocaleString()} messages)`, A, m, t, `${A.replica.windowInfo("folder:home:archive")!.held.toLocaleString()} held, complete=${A.replica.windowInfo("folder:home:archive")!.complete}`);
assert.equal(held(A, "mailbox_id = 'home:archive'"), homeArchive);
A.replica.pin("folder:home:archive", false); A.replica.shrink("folder:home:archive", 100); pumpAll(A.net);
assert.equal(held(A, "mailbox_id = 'home:archive'"), 100);
console.log(`    shrunk back to 100; device holds ${held(A).toLocaleString()} messages in all`);

console.log("\nOK: the scenario passed");
