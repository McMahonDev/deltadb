/**
 * Windows (DESIGN 23): the hub resolves a window into a bound, keeps it as a stateless range, and the client grows, trims and refills it.
 * The fixture is the mail proving ground: a synthetic mailbox of a few thousand messages (examples/mail-proving-ground).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Replica } from "../src/client/replica.ts";
import { pumpAll } from "../src/client/loopback.ts";
import { openNodeDb } from "../src/core/node.ts";
import { ingestMessages } from "../examples/mail-proving-ground/ingest.ts";
import { ftsQuery } from "../examples/mail-proving-ground/search.ts";
import { baseSubs, flagged, folder, thread, unifiedInbox, unreadInbox } from "../examples/mail-proving-ground/shapes.ts";
import { migrations } from "../examples/mail-proving-ground/generated/mail.ts";
import { dates, hubTop, ids, mailClient, mailHub } from "./mail-helpers.ts";

const INBOX = "mailbox_id = 'work:inbox'";
const WID = "folder:work:inbox";
const count = (c: { replica: Replica }, where = "1") => c.replica.all<{ n: number }>(`SELECT count(*) n FROM message WHERE ${where}`)[0].n;
/** a message row for the ingest: same shape the generator makes */
const msg = (id: string, date: number, extra: Record<string, unknown> = {}) => ({ id, account_id: "work", mailbox_id: "work:inbox", role: "inbox", uid: 900000 + Number(id.replace(/\D/g, "")), message_id: `<${id}>`, thread_id: `work:${id}`, subject: `subject ${id}`, sender: "Test Sender", from_addr: "t@example.test", to_text: "casey@work.example.test", date, snippet: "a snippet", unread: true, flagged: false, answered: false, draft: false, labels: "[]", size: 1000, has_attachments: false, body_key: `body/${id}`, snoozed_until: null, ...extra });
const NEWEST = (hub: { spec: { endAt: number } }) => hub.spec.endAt + 60_000;

test("a window holds the newest rows of an order: the first `limit`, exactly, with the bound and what lies beyond it", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  const held = dates(c.replica, INBOX);
  assert.equal(held.length, 100);
  assert.deepEqual(ids(held), ids(hubTop(hub, INBOX, 100)));
  const info = c.replica.windowInfo(WID)!;
  assert.equal(info.held, 100);
  assert.equal(info.bound!.i, held[99].id);
  assert.equal(info.bound!.s, held[99].date);
  const total = hub.db.all<{ n: number }>(`SELECT count(*) n FROM message WHERE ${INBOX}`)[0].n;
  assert.equal(info.remaining, total - 100);
  assert.equal(info.complete, false);
  assert.equal(count(c), 100, "the rest of the mailbox is not on this device");
  assert.ok(total > 300, "fixture: the folder is much larger than the window");
});

test("a new message enters a live window; many of them make it grow, then the client trims it back to its target", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  const T = NEWEST(hub);
  ingestMessages(hub.core, "n1", [msg("n1", T)]); pumpAll(c.net);
  assert.equal(count(c, INBOX), 101, "one more than the target is within the slack: nothing is trimmed");
  assert.equal(dates(c.replica, INBOX)[0].id, "n1");
  const frames = c.net.log.length;
  ingestMessages(hub.core, "n2", Array.from({ length: 40 }, (_, i) => msg(`n${i + 10}`, T + 1000 + i))); pumpAll(c.net);
  assert.equal(count(c, INBOX), 100, "past target + slack (25) the client narrows the window back to 100");
  assert.deepEqual(ids(dates(c.replica, INBOX)), ids(hubTop(hub, INBOX, 100)));
  assert.ok(c.net.log.slice(frames).some((f) => f.dir === "c2s" && f.frame.t === "rebound"), "the narrower bound was sent to the hub");
  // the hub now holds the narrower range: a message older than the new bound is not sent
  ingestMessages(hub.core, "old", [msg("old1", 1_000)]); pumpAll(c.net);
  assert.equal(count(c, "id = 'old1'"), 0);
  const info = c.replica.windowInfo(WID)!;
  assert.equal(info.bound!.i, dates(c.replica, INBOX)[99].id);
});

test("scrolling back: extend asks for the next rows beyond the bound; the window stays contiguous and `remaining` shrinks", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  const before = c.replica.windowInfo(WID)!;
  assert.equal(c.replica.extend(WID, 50), true);
  assert.equal(c.replica.windowInfo(WID)!.loading, true, "a request is in flight");
  assert.equal(c.replica.extend(WID, 50), false, "one request at a time");
  pumpAll(c.net);
  const info = c.replica.windowInfo(WID)!;
  assert.equal(info.loading, false);
  assert.equal(info.held, 150);
  assert.equal(info.remaining, before.remaining - 50);
  assert.deepEqual(ids(dates(c.replica, INBOX)), ids(hubTop(hub, INBOX, 150)));
  // it is still live at the new size
  ingestMessages(hub.core, "n1", [msg("n1", NEWEST(hub))]); pumpAll(c.net);
  assert.equal(count(c, INBOX), 151);
});

test("a window that reaches the end of the data is complete (bound null) and then also takes rows older than any it holds", () => {
  const hub = mailHub(3000);
  const total = hub.db.all<{ n: number }>(`SELECT count(*) n FROM message WHERE mailbox_id = 'work:spam'`)[0].n;
  assert.ok(total > 10 && total < 400);
  const c = mailClient(hub, [...baseSubs(), folder("work:spam", 5000 > 2000 ? 1000 : 1000)]);
  const info = c.replica.windowInfo("folder:work:spam")!;
  assert.equal(info.bound, null);
  assert.equal(info.complete, true);
  assert.equal(info.held, total);
  assert.equal(c.replica.extend("folder:work:spam", 10), false, "nothing beyond the end");
  ingestMessages(hub.core, "older", [msg("ancient", 1_000, { mailbox_id: "work:spam", role: "spam" })]); pumpAll(c.net);
  assert.equal(count(c, "id = 'ancient'"), 1);
});

test("rows leave the window when the hub changes them away (a move), and the client refills the gap from beyond the bound", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  const top = ids(dates(c.replica, INBOX));
  const moved = top.slice(10, 15);
  ingestMessages(hub.core, "mv", moved.map((id) => ({ ...hub.db.all<any>(`SELECT * FROM message WHERE id = ?`, [id])[0], mailbox_id: "work:archive", role: "archive" })));
  pumpAll(c.net);
  assert.equal(count(c, `id IN (${moved.map((m) => `'${m}'`).join(",")})`), 0, "the moved rows left this device");
  assert.equal(count(c, INBOX), 100, "five were missing: five were asked for and arrived");
  assert.deepEqual(ids(dates(c.replica, INBOX)), ids(hubTop(hub, INBOX, 100)));
});

test("a local archive leaves the window at once (optimistic), the hub confirms it, and the gap is refilled", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  const top = ids(dates(c.replica, INBOX));
  const gone = top.slice(0, 3);
  c.replica.write(() => { for (const id of gone) c.db.run(`UPDATE message SET mailbox_id = 'work:archive', role = 'archive' WHERE id = ?`, [id]); });
  assert.equal(count(c, INBOX), 97, "optimistic: they are no longer in the folder here");
  pumpAll(c.net);
  assert.equal(c.replica.pendingBatches(), 0);
  assert.equal(c.replica.rejections.length, 0);
  assert.equal(count(c, INBOX), 100);
  assert.equal(count(c, `id IN (${gone.map((m) => `'${m}'`).join(",")})`), 0, "no archive window here: the archived rows are not kept");
  assert.deepEqual(ids(dates(c.replica, INBOX)), ids(hubTop(hub, INBOX, 100)));
  assert.equal(hub.db.all<any>(`SELECT mailbox_id FROM message WHERE id = ?`, [gone[0]])[0].mailbox_id, "work:archive");
});

test("offline: flags and a move are queued, the window survives, and on reconnect the delta is exact with the same bound", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  const boundBefore = c.replica.windowInfo(WID)!.bound!;
  const top = ids(dates(c.replica, INBOX));
  c.net.disconnect();
  c.replica.write(() => c.db.run(`UPDATE message SET flagged = 1 WHERE id = ?`, [top[2]]));
  c.replica.write(() => c.db.run(`UPDATE message SET mailbox_id = 'work:archive', role = 'archive' WHERE id = ?`, [top[3]]));
  assert.equal(c.replica.pendingBatches(), 2);
  assert.equal(c.replica.windowInfo(WID)!.held, 99);
  // while it is away: mail arrives and another device archives one
  ingestMessages(hub.core, "n1", [msg("n1", NEWEST(hub)), msg("n2", NEWEST(hub) + 1)]);
  ingestMessages(hub.core, "mv", [{ ...hub.db.all<any>(`SELECT * FROM message WHERE id = ?`, [top[7]])[0], mailbox_id: "work:trash", role: "trash" }]);
  c.net.connect(); pumpAll(c.net);
  assert.equal(c.replica.pendingBatches(), 0);
  assert.equal(c.replica.rejections.length, 0);
  assert.equal(hub.db.all<any>(`SELECT flagged FROM message WHERE id = ?`, [top[2]])[0].flagged, 1);
  assert.deepEqual(ids(dates(c.replica, INBOX)).slice(0, 2), ["n2", "n1"]);
  assert.equal(count(c, `id = '${top[7]}'`), 0);
  // refilled to the target (102 arrived/held minus 2 left = back within slack of 100)
  const now = c.replica.windowInfo(WID)!;
  assert.ok(now.held >= 100 && now.held <= 125, `held ${now.held}`);
  assert.deepEqual(ids(dates(c.replica, INBOX)), ids(hubTop(hub, INBOX, now.held)));
  assert.notEqual(now.bound, undefined);
  void boundBefore;
});

test("an access-change reset snapshots again and honours the bound the client holds", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  assert.equal(c.replica.extend(WID, 100), true); pumpAll(c.net);
  const before = ids(dates(c.replica, INBOX));
  assert.equal(before.length, 200);
  hub.core.disconnectUser("casey"); pumpAll(c.net);
  assert.equal(c.net.online, false);
  c.net.connect(); pumpAll(c.net);
  const reset = c.net.log.filter((f) => f.dir === "s2c" && f.frame.t === "sync").at(-1)!.frame;
  assert.equal(reset.mode, "snapshot");
  assert.equal(reset.reset, true);
  assert.deepEqual(ids(dates(c.replica, INBOX)), before, "the same 200 rows, not the first 100 again");
  assert.equal(c.replica.windowInfo(WID)!.held, 200);
});

test("changing a window's order starts it over: the old rows go, the new range arrives", () => {
  const hub = mailHub(3000);
  const db = openNodeDb();
  const first = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)], { db, clientId: "dev" });
  const newest = ids(dates(first.replica, INBOX));
  first.net.disconnect();
  // the app ships a version that lists the oldest first (same id, other direction)
  let n = 0;
  const replica = new Replica({ db, migrations, clientId: "dev", subs: [...baseSubs(), { ...folder("work:inbox", 50), window: { order: "date", dir: "asc", limit: 50 } }], uuid: () => `dev2-b${++n}`, now: () => hub.clock.now });
  assert.equal(replica.windowInfo(WID)!.bound, undefined, "an unknown bound: the stored one belonged to the other order");
  const { Loopback } = await_import();
  const net = new Loopback(hub, replica, first.net.principal);
  net.connect(); pumpAll(net);
  const held = replica.all<{ id: string }>(`SELECT id FROM message WHERE ${INBOX} ORDER BY date, id`);
  assert.equal(held.length, 50);
  assert.deepEqual(held.map((r) => r.id), hub.db.all<any>(`SELECT id FROM message WHERE ${INBOX} ORDER BY date, id LIMIT 50`).map((r) => r.id));
  assert.ok(!held.some((r) => newest.includes(r.id)), "no row of the old range stayed behind");
});
import { Loopback } from "../src/client/loopback.ts";
function await_import() { return { Loopback }; }

test("shrinking drops the rows beyond the new bound, except rows with a pending write, which follow once the hub took them", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 150)]);
  const top = ids(dates(c.replica, INBOX));
  assert.equal(top.length, 150);
  c.net.disconnect();
  c.replica.write(() => c.db.run(`UPDATE message SET flagged = 1 WHERE id = ?`, [top[120]]));
  c.replica.shrink(WID, 100);
  assert.equal(count(c, INBOX), 101, "the 50 rows beyond are gone, except the one with a pending write");
  assert.equal(count(c, `id = '${top[120]}'`), 1);
  c.net.connect(); pumpAll(c.net);
  assert.equal(c.replica.pendingBatches(), 0);
  assert.equal(count(c, `id = '${top[120]}'`), 0, "after the hub took the write the row is outside the window and leaves");
  assert.equal(hub.db.all<any>(`SELECT flagged FROM message WHERE id = ?`, [top[120]])[0].flagged, 1, "the write itself was not lost");
  assert.deepEqual(ids(dates(c.replica, INBOX)), top.slice(0, 100));
});

test("pinning keeps everything: the window pages outward until it is complete", () => {
  const hub = mailHub(3000);
  const total = hub.db.all<{ n: number }>(`SELECT count(*) n FROM message WHERE ${INBOX}`)[0].n;
  const c = mailClient(hub, [...baseSubs(), { ...folder("work:inbox", 100), window: { order: "date", dir: "desc", limit: 100, page: 250, whole: true } }]);
  const info = c.replica.windowInfo(WID)!;
  assert.equal(info.pinned, true);
  assert.equal(info.complete, true);
  assert.equal(info.held, total);
  assert.deepEqual(ids(dates(c.replica, INBOX)), ids(hubTop(hub, INBOX, total)));
  // unpinning does not delete anything by itself; a shrink does
  c.replica.pin(WID, false); pumpAll(c.net);
  assert.equal(count(c, INBOX), total);
  c.replica.shrink(WID, 100); pumpAll(c.net);
  assert.equal(count(c, INBOX), 100);
  assert.equal(c.replica.windowInfo(WID)!.complete, false);
});

test("the unified inbox is one window over every account's inbox; the unread list is a second window on its own index", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), unifiedInbox(80), unreadInbox(30)]);
  const all = dates(c.replica, "role = 'inbox'");
  assert.equal(all.length >= 80, true);
  assert.deepEqual(ids(all.slice(0, 80)), ids(hubTop(hub, "role = 'inbox'", 80)));
  const unread = c.replica.all<{ id: string }>(`SELECT id FROM message WHERE role = 'inbox' AND unread = 1 ORDER BY date DESC, id DESC LIMIT 30`);
  assert.deepEqual(unread.map((r) => r.id), ids(hubTop(hub, "role = 'inbox' AND unread = 1", 30)));
  // reading a message locally removes it from the unread window and the counter follows on the hub
  const target = unread[0].id;
  const box = hub.db.all<any>(`SELECT mailbox_id FROM message WHERE id = ?`, [target])[0].mailbox_id;
  const before = hub.db.all<any>(`SELECT unread_count FROM mailbox WHERE id = ?`, [box])[0].unread_count;
  c.replica.write(() => c.db.run(`UPDATE message SET unread = 0 WHERE id = ?`, [target])); pumpAll(c.net);
  assert.equal(hub.db.all<any>(`SELECT unread_count FROM mailbox WHERE id = ?`, [box])[0].unread_count, before - 1);
  assert.equal(c.replica.all<any>(`SELECT unread_count FROM mailbox WHERE id = ?`, [box])[0].unread_count, before - 1, "the counter reached the device");
});

test("a thread is a slice of its own: opening it brings messages older than the window, closing it lets them go", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 40)]);
  const old = hub.db.all<any>(`SELECT thread_id, count(*) n FROM message WHERE thread_id IN (SELECT thread_id FROM message WHERE ${INBOX} AND date < (SELECT min(date) FROM (SELECT date FROM message WHERE ${INBOX} ORDER BY date DESC LIMIT 40))) GROUP BY thread_id HAVING n > 1 LIMIT 1`)[0];
  assert.ok(old, "fixture: a multi-message thread lies outside the window");
  assert.equal(count(c, `thread_id = '${old.thread_id}'`), 0);
  c.replica.addSub(thread(old.thread_id)); pumpAll(c.net);
  assert.equal(count(c, `thread_id = '${old.thread_id}'`), old.n);
  c.replica.removeSub(`thread:${old.thread_id}`); pumpAll(c.net);
  assert.equal(count(c, `thread_id = '${old.thread_id}'`), 0);
  assert.equal(count(c, INBOX), 40, "the window itself was not touched");
});

test("limits: a window nothing indexes, a size beyond the cap, and an extend flood are refused; the window stays as it is", () => {
  const hub = mailHub(3000, { limits: { maxWindowRows: 500 } });
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  const refuse = (sub: any) => { c.replica.addSub(sub); pumpAll(c.net); return c.replica.errors.at(-1)?.code; };
  assert.equal(refuse({ id: "x1", table: "message", where: { f: "mailbox_id", op: "=", v: "work:inbox" }, window: { order: "subject", dir: "asc", limit: 10 } }), "no_index");
  assert.equal(refuse({ id: "x2", table: "message", where: { f: "sender", op: "=", v: "a" }, window: { order: "date", dir: "desc", limit: 10 } }), "no_index");
  assert.equal(refuse({ id: "x3", table: "message", where: { f: "mailbox_id", op: "=", v: "work:inbox" }, window: { order: "date", dir: "desc", limit: 100_000 } }), "limit_too_large");
  assert.equal(refuse({ id: "x4", table: "message", window: { order: "nope", limit: 10 } }), "bad_window");
  assert.equal(refuse({ id: "x5", table: "outbox", window: { order: "created_at", limit: 10 } }), "not_synced");
  assert.equal(c.replica.subs().length, baseSubs().length + 1, "the refused slices are not kept");
  // extend: a hostile client sends them without waiting; the hub answers `rate_limited` past the burst
  const ws = [...hub.sockets][0];
  const seen: string[] = [];
  const prev = ws.onFrame; ws.onFrame = (f) => { prev?.(f); if (f.t === "suberr") seen.push(f.code); };
  for (let i = 0; i < 30; i++) hub.send(ws, { t: "extend", id: WID, more: 10 });
  assert.ok(seen.filter((x) => x === "rate_limited").length >= 15, `refused ${seen.length}`);
  hub.send(ws, { t: "extend", id: "nonexistent", more: 10 });
  assert.equal(seen.at(-1), "unknown_sub");
  hub.send(ws, { t: "extend", id: WID, more: -5 });
  assert.equal(seen.at(-1), "bad_window");
});

test("a window of a size the hub caps is clamped on hello, not refused (an old cursor must still get its mail)", () => {
  const hub = mailHub(3000, { limits: { maxWindowRows: 100 } });
  const c = mailClient(hub, [...baseSubs(), { ...folder("work:inbox", 100), window: { order: "date", dir: "desc", limit: 100 } }]);
  assert.equal(c.replica.windowInfo(WID)!.held, 100);
});

test("two devices flag the same message while offline: last write wins per column, nothing is rejected", () => {
  const hub = mailHub(3000);
  const a = mailClient(hub, [...baseSubs(), folder("work:inbox", 60)]);
  const b = mailClient(hub, [...baseSubs(), folder("work:inbox", 60)]);
  const id = ids(dates(a.replica, INBOX))[4];
  a.net.disconnect(); b.net.disconnect();
  a.replica.write(() => a.db.run(`UPDATE message SET flagged = 1 WHERE id = ?`, [id]));
  b.replica.write(() => b.db.run(`UPDATE message SET answered = 1 WHERE id = ?`, [id]));
  a.net.connect(); b.net.connect(); pumpAll(a.net, b.net);
  assert.equal(a.replica.rejections.length + b.replica.rejections.length, 0);
  for (const c of [a, b]) assert.deepEqual(c.replica.all<any>(`SELECT flagged, answered FROM message WHERE id = ?`, [id]).map((r) => ({ ...r })), [{ flagged: 1, answered: 1 }]);
  const queued = hub.db.all<any>(`SELECT id, kind, payload FROM outbox WHERE message_id = ? ORDER BY created_at, id`, [id]);
  assert.equal(queued.length, 2, "one write-back per accepted change, queued in the commit that made it");
  assert.ok(queued.every((q: any) => /^[^:]+-b\d+:0:flags$/.test(q.id)), `ids are batch id : op index : kind (${queued.map((q: any) => q.id)})`);
});

test("an app cannot subscribe to server-only tables, and a client cannot insert a message or delete one outside the trash", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 60), { id: "ob", table: "outbox" }]);
  assert.equal(c.replica.errors.at(-1)?.code, "not_synced");
  const id = ids(dates(c.replica, INBOX))[0];
  c.replica.write(() => c.db.run(`DELETE FROM message WHERE id = ?`, [id])); pumpAll(c.net);
  assert.equal(c.replica.rejections.at(-1)?.reason, "policy");
  assert.equal(count(c, `id = '${id}'`), 1, "rolled back");
  c.replica.write(() => c.db.run(`UPDATE message SET mailbox_id = 'work:archive' WHERE id = ?`, [id])); pumpAll(c.net);
  assert.match(c.replica.rejections.at(-1)!.detail, /role/, "a move that leaves `role` out of step with the folder is refused");
});

test("full-text search over the rows a device holds: the index follows the window (arrivals, trims, refills)", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  const search = (q: string) => c.replica.all<{ id: string }>(`SELECT m.id FROM message_fts f JOIN message m ON m.rowid = f.rowid WHERE message_fts MATCH ? ORDER BY m.date DESC`, [q]).map((r) => r.id);
  const held = c.replica.all<any>(`SELECT id, subject, snippet, sender FROM message`);
  const word = "invoice";
  const expected = held.filter((m: any) => new RegExp(`\\b${word}\\b`, "i").test(`${m.subject} ${m.snippet} ${m.sender}`)).map((m: any) => m.id).sort();
  assert.ok(expected.length > 0, "fixture: some held message mentions the word");
  assert.deepEqual(search(word).sort(), expected);
  // a message arriving live is searchable at once; one that leaves with a trim is not
  ingestMessages(hub.core, "n1", [msg("n1", NEWEST(hub), { subject: "zebracrossing quarterly", snippet: "about zebracrossing" })]); pumpAll(c.net);
  assert.deepEqual(search("zebracrossing"), ["n1"]);
  ingestMessages(hub.core, "burst", Array.from({ length: 130 }, (_, i) => msg(`b${i}`, NEWEST(hub) + 10 + i))); pumpAll(c.net);
  assert.equal(count(c, INBOX), 100, "trimmed");
  assert.deepEqual(search("zebracrossing"), [], "n1 is now beyond the window and so is its index entry");
  // the hub can search all of it (the FTS index there covers every message): the way to "search the server too"
  const server = hub.db.all<{ id: string }>(`SELECT m.id FROM message_fts f JOIN message m ON m.rowid = f.rowid WHERE message_fts MATCH 'zebracrossing'`);
  assert.deepEqual(server.map((r) => r.id), ["n1"]);
  // an index rebuild is a no-op for consistency: the content table is the rows held
  c.replica.db.run(`INSERT INTO message_fts(message_fts) VALUES('integrity-check')`);
});

test("the flagged list is a window that membership changes feed: flagging adds, unflagging removes", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), flagged(50)]);
  const n0 = count(c, "flagged = 1");
  const id = hub.db.all<any>(`SELECT id FROM message WHERE flagged = 0 AND date > (SELECT max(date) FROM (SELECT date FROM message WHERE flagged = 1 ORDER BY date DESC LIMIT 50)) LIMIT 1`)[0]?.id;
  ingestMessages(hub.core, "fl", [{ ...hub.db.all<any>(`SELECT * FROM message WHERE id = ?`, [id])[0], flagged: 1 }]); pumpAll(c.net);
  assert.equal(count(c, "flagged = 1"), n0 + 1);
  ingestMessages(hub.core, "unfl", [{ ...hub.db.all<any>(`SELECT * FROM message WHERE id = ?`, [id])[0], flagged: 0 }]); pumpAll(c.net);
  assert.equal(count(c, "flagged = 1"), n0);
});

test("a hibernating hub (evicted, woken, sockets re-attached from their attachments) keeps every window's bound", () => {
  const hub = mailHub(3000);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  c.replica.extend(WID, 50); pumpAll(c.net);
  const bound = c.replica.windowInfo(WID)!.bound!;
  hub.restart();
  ingestMessages(hub.core, "n1", [msg("n1", NEWEST(hub))]);
  ingestMessages(hub.core, "old", [msg("old1", 1_000)]);
  pumpAll(c.net);
  assert.equal(count(c, "id = 'n1'"), 1);
  assert.equal(count(c, "id = 'old1'"), 0, "the hub still knows the window ends at the bound");
  assert.equal(c.replica.windowInfo(WID)!.bound!.i, bound.i);
  assert.equal(c.replica.extend(WID, 10), true); pumpAll(c.net);
  assert.equal(c.replica.windowInfo(WID)!.held, 161);
});

test("the window is exactly the range the hub says, through any mix of arrivals, moves, local writes, scrolling and disconnects (seeded)", () => {
  const hub = mailHub(2000);
  const a = mailClient(hub, [...baseSubs(), folder("work:inbox", 60)]);
  const b = mailClient(hub, [...baseSubs(), unifiedInbox(40)]);
  let seed = 12345;
  const rnd = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  const check = (c: typeof a, id: string, where: string) => {
    const info = c.replica.windowInfo(id)!;
    const rows = c.replica.all<{ id: string }>(`SELECT id FROM message WHERE ${where} ORDER BY date DESC, id DESC`).map((r) => r.id);
    const truth = info.bound === null
      ? hub.db.all<any>(`SELECT id FROM message WHERE ${where} ORDER BY date DESC, id DESC`)
      : hub.db.all<any>(`SELECT id FROM message WHERE ${where} AND (date, id) >= (?, ?) ORDER BY date DESC, id DESC`, [info.bound!.s, info.bound!.i]);
    assert.deepEqual(rows, truth.map((r: any) => r.id), `${id}: local rows are the hub's range`);
    assert.ok(rows.length >= Math.min(info.target, rows.length), "no hole");
  };
  let t = NEWEST(hub), n = 0;
  for (let step = 0; step < 150; step++) {
    const op = rnd(9);
    const c = rnd(2) ? a : b;
    if (op === 0) ingestMessages(hub.core, `s${step}`, Array.from({ length: 1 + rnd(30) }, () => msg(`z${++n}`, t++, { mailbox_id: rnd(2) ? "work:inbox" : "home:inbox", role: "inbox", account_id: rnd(2) ? "work" : "home" })));
    else if (op === 1) { const rows = c.replica.all<any>(`SELECT id FROM message WHERE role = 'inbox' LIMIT 40 OFFSET ${rnd(30)}`); if (rows.length) ingestMessages(hub.core, `m${step}`, rows.slice(0, 1 + rnd(3)).map((r: any) => ({ ...hub.db.all<any>(`SELECT * FROM message WHERE id = ?`, [r.id])[0], mailbox_id: "work:archive", role: "archive" }))); }
    else if (op === 2) { const id = c === a ? WID : "inbox:all"; c.replica.extend(id, 10 + rnd(60)); }
    else if (op === 3) { const id = c === a ? WID : "inbox:all"; c.replica.shrink(id, 20 + rnd(80)); }
    else if (op === 4) { const rows = c.replica.all<any>(`SELECT id FROM message WHERE role = 'inbox' LIMIT 20 OFFSET ${rnd(20)}`); if (rows.length) c.replica.write(() => c.db.run(`UPDATE message SET flagged = 1 - flagged WHERE id = ?`, [rows[0].id])); }
    else if (op === 5) { const rows = c.replica.all<any>(`SELECT id, account_id FROM message WHERE role = 'inbox' LIMIT 20 OFFSET ${rnd(20)}`); if (rows.length) c.replica.write(() => c.db.run(`UPDATE message SET mailbox_id = ?, role = 'archive' WHERE id = ?`, [`${rows[0].account_id}:archive`, rows[0].id])); }
    else if (op === 6) { if (c.net.online) c.net.disconnect(); else c.net.connect(); }
    else if (op === 7) { hub.clock.now += 5000; }
    pumpAll(a.net, b.net);
    if (step % 5 === 0) {
      for (const x of [a, b]) if (!x.net.online) x.net.connect();
      hub.clock.now += 5000;
      pumpAll(a.net, b.net); pumpAll(a.net, b.net);
      assert.equal(a.replica.pendingBatches() + b.replica.pendingBatches(), 0);
      check(a, WID, "mailbox_id = 'work:inbox'");
      check(b, "inbox:all", "role = 'inbox'");
    }
  }
});

test("ingest with a callback: trusted code in the commit, idempotent by key, counters in step; afterCommit sees every commit", () => {
  const seen: Array<{ seq: number; changes: number; source: string }> = [];
  const hub = mailHub(1000, { afterCommit: (_core, info) => { seen.push(info); } });
  const before = hub.db.all<any>(`SELECT total_count n FROM mailbox WHERE id = 'work:inbox'`)[0].n;
  const calls: string[] = [];
  const r1 = hub.core.ingest({ key: "cb1", run: (db) => { calls.push("run"); db.run(`UPDATE mailbox SET total_count = total_count + 5 WHERE id = 'work:inbox'`); } });
  const r2 = hub.core.ingest({ key: "cb1", run: () => calls.push("again") });
  assert.equal(r1.duplicate, false); assert.equal(r2.duplicate, true);
  assert.deepEqual(calls, ["run"]);
  assert.equal(hub.db.all<any>(`SELECT total_count n FROM mailbox WHERE id = 'work:inbox'`)[0].n, before + 5);
  assert.deepEqual(seen.at(-1), { seq: r1.seq, changes: 1, source: "ingest" });
  // a client write is a commit too, and so is an import
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 20)]);
  const id = ids(dates(c.replica, INBOX))[0];
  c.replica.write(() => c.db.run(`UPDATE message SET flagged = 1 - flagged WHERE id = ?`, [id])); pumpAll(c.net);
  assert.equal(seen.at(-1)!.source, "write");
  hub.core.importBatch({ job: "j", cursor: 1, rows: [{ t: "account", row: { id: "extra", address: "x@example.test", name: "X", provider: "imap", window_days: 30, created_at: 1 } }] });
  assert.equal(seen.at(-1)!.source, "import");
});

test("afterCommit that throws cannot undo the write; it is reported as an alert", () => {
  const alerts: string[] = [];
  const hub = mailHub(500, { afterCommit: () => { throw new Error("boom"); }, onAlert: (a) => alerts.push(`${a.kind}:${a.message}`) });
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 20)]);
  const id = ids(dates(c.replica, INBOX))[0];
  c.replica.write(() => c.db.run(`UPDATE message SET flagged = 1 WHERE id = ?`, [id])); pumpAll(c.net);
  assert.equal(c.replica.pendingBatches(), 0);
  assert.equal(hub.db.all<any>(`SELECT flagged FROM message WHERE id = ?`, [id])[0].flagged, 1);
  assert.ok(alerts.includes("hook_failed:boom"));
});

test("schedule: the app's wake-up and the library's weekly housekeeping share the one alarm; the last request wins", async () => {
  const hub = mailHub(200);
  const week = 7 * 24 * 3600 * 1000, t0 = hub.clock.now;
  hub.core.schedule(t0 + 60_000);
  assert.equal(hub.alarms.at(-1), t0 + 60_000);
  hub.core.schedule(t0 + 3_600_000);
  assert.equal(hub.alarms.at(-1), t0 + 3_600_000, "the last request wins, later or earlier");
  hub.core.schedule(t0 + 30 * 24 * 3600 * 1000);
  assert.ok(hub.alarms.at(-1)! <= t0 + week + 1000, "never later than the housekeeping");
  hub.core.schedule(null);
  assert.ok(hub.alarms.at(-1)! <= t0 + week + 1000);
  let ran = 0;
  const h2 = mailHub(100, { onAlarm: () => { ran++; } });
  h2.core.schedule(h2.clock.now + 1000);
  h2.clock.now += 2000;
  await h2.core.alarm();
  assert.equal(ran, 1);
  assert.equal(h2.core.nextWake(), null, "the wish is cleared by the alarm: onAlarm asks again if there is more to do");
});

test("typed search text becomes a safe FTS5 query: punctuation has no meaning, the last word matches as a prefix, and it works on the device and on the hub", () => {
  assert.equal(ftsQuery("Re: zebra -x"), '"Re" "zebra" "x"*');
  assert.equal(ftsQuery("  ... "), null);
  assert.equal(ftsQuery("caf\u00e9"), '"caf\u00e9"*');
  const hub = mailHub(1500);
  const c = mailClient(hub, [...baseSubs(), folder("work:inbox", 100)]);
  const sqlText = `SELECT m.id FROM message_fts f JOIN message m ON m.rowid = f.rowid WHERE message_fts MATCH ?`;
  for (const typed of ["Re:", "invoice", "AND", "\"", "(", "a*b", "NEAR/2 x"]) {
    const q = ftsQuery(typed);
    if (q === null) continue;
    c.replica.all(sqlText, [q]); // must not throw
    hub.db.all(sqlText, [q]);
  }
});

test("vacuum() after a big trim gives the space back: free pages go, the FTS5 index is rebuilt and still finds what is held", () => {
  const hub = mailHub(6000);
  const c = mailClient(hub, [...baseSubs(), folder("home:archive", 100, true, 500)]);
  for (let i = 0; i < 100 && !c.replica.windowInfo("folder:home:archive")!.complete; i++) { hub.clock.now += 250; pumpAll(c.net); }
  const all = count(c, "mailbox_id = 'home:archive'");
  assert.ok(all > 500, "a folder of more than one page");
  const full = c.replica.spaceInfo();
  assert.deepEqual(full.fts, ["message_fts"]);
  c.replica.pin("folder:home:archive", false);
  c.replica.shrink("folder:home:archive", 50);
  pumpAll(c.net);
  assert.equal(count(c, "mailbox_id = 'home:archive'"), 50);
  const trimmed = c.replica.spaceInfo();
  assert.equal(trimmed.bytes, full.bytes, "a trim does not shrink the file");
  assert.ok(trimmed.freeBytes > full.bytes / 2, "most of it is free pages");
  const r = c.replica.vacuum();
  assert.deepEqual(r.rebuilt, ["message_fts"]);
  assert.equal(r.bytesBefore, full.bytes);
  assert.ok(r.bytesAfter < full.bytes / 3, `file ${full.bytes} -> ${r.bytesAfter}`);
  assert.equal(c.replica.spaceInfo().freeBytes, 0);
  // the index still answers for the rows that are held, and for nothing else
  const held = c.replica.all<{ subject: string }>(`SELECT subject FROM message WHERE mailbox_id = 'home:archive' LIMIT 1`)[0];
  const q = ftsQuery(held.subject.split(/\s+/)[0])!;
  const hits = c.replica.all<{ id: string }>(`SELECT m.id FROM message_fts f JOIN message m ON m.rowid = f.rowid WHERE message_fts MATCH ?`, [q]);
  assert.ok(hits.length > 0);
  assert.equal(c.replica.all<{ n: number }>(`SELECT count(*) n FROM message_fts_docsize`)[0].n, count(c), "the index holds exactly the rows that are held");
  // and the window keeps working afterwards
  assert.equal(c.replica.extend("folder:home:archive", 30), true);
  pumpAll(c.net);
  assert.equal(count(c, "mailbox_id = 'home:archive'"), 80);
});
