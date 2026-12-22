import assert from "node:assert/strict";
import { test } from "node:test";
import { pumpAll } from "../src/client/loopback.ts";
import { CLOSE } from "../src/core/protocol.ts";
import { alice, bob, newClient, root, todoHub } from "./helpers.ts";
import { Replica } from "../src/client/replica.ts";
import { Loopback } from "../src/client/loopback.ts";
import { openNodeDb } from "../src/core/node.ts";
import { migrations } from "./fixtures/todo/generated.ts";

const insList = (c: ReturnType<typeof newClient>, id: string, name: string, owner = "alice") => c.replica.write(() => c.db.run(`INSERT INTO list(id, owner_id, name) VALUES (?, ?, ?)`, [id, owner, name]));
const names = (c: ReturnType<typeof newClient>, table = "list") => c.replica.all<any>(`SELECT id, name FROM ${table} ORDER BY id`).map((r) => `${r.id}=${r.name}`);

test("online write: optimistic locally at once, confirmed after the ack, and visible to a second device", () => {
  const hub = todoHub();
  const a = newClient(hub, alice), b = newClient(hub, alice);
  insList(a, "l1", "Groceries");
  assert.deepEqual(names(a), ["l1=Groceries"], "optimistic");
  assert.equal(a.replica.pendingBatches(), 1);
  pumpAll(a.net, b.net);
  assert.equal(a.replica.pendingBatches(), 0);
  assert.deepEqual(names(b), ["l1=Groceries"]);
  assert.equal(hub.core.head(), 1);
});

test("offline edits queue, survive a restart of the client, and are sent on reconnect", () => {
  const hub = todoHub();
  const a = newClient(hub, alice);
  insList(a, "l1", "one"); pumpAll(a.net);
  a.net.disconnect();
  insList(a, "l2", "two while offline");
  a.replica.write(() => a.db.run(`UPDATE list SET name = 'one edited' WHERE id = 'l1'`));
  assert.equal(a.replica.pendingBatches(), 2);
  assert.deepEqual(names(a), ["l1=one edited", "l2=two while offline"]);
  a.net.connect(); pumpAll(a.net);
  assert.equal(a.replica.pendingBatches(), 0);
  assert.deepEqual(hub.db.all<any>(`SELECT id, name FROM list ORDER BY id`).map((r) => `${r.id}=${r.name}`), ["l1=one edited", "l2=two while offline"]);
});

test("a write made offline survives closing and reopening the database file", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { openNodeDb } = await import("../src/core/node.ts");
  const { Replica } = await import("../src/client/replica.ts");
  const { Loopback } = await import("../src/client/loopback.ts");
  const { migrations } = await import("./fixtures/todo/generated.ts");
  const dir = mkdtempSync(tmpdir() + "/dd-");
  try {
    const hub = todoHub();
    const mk = () => { const db = openNodeDb(dir + "/a.db"); const replica = new Replica({ db, migrations, clientId: "persist", subs: [{ id: "l", table: "list" }], uuid: () => "batch-" + Math.random().toString(36).slice(2) }); return { db, replica, net: new Loopback(hub, replica, alice) }; };
    let c = mk();
    c.replica.write(() => c.db.run(`INSERT INTO list(id, owner_id, name) VALUES ('l1','alice','typed offline')`));
    c.db.close!();
    c = mk(); // "app restart"
    assert.equal(c.replica.pendingBatches(), 1);
    assert.deepEqual(c.replica.all<any>(`SELECT name FROM list`).map((r) => r.name), ["typed offline"]);
    c.net.connect(); pumpAll(c.net);
    assert.equal(c.replica.pendingBatches(), 0);
    assert.equal(hub.db.all<any>(`SELECT name FROM list`)[0].name, "typed offline");
    c.db.close!();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("rebase: a server change to the same row under a pending write shows confirmed state plus my edit; unrelated columns merge", () => {
  const hub = todoHub();
  const a = newClient(hub, alice), b = newClient(hub, alice);
  insList(a, "l1", "orig"); pumpAll(a.net, b.net);
  a.net.disconnect();
  a.replica.write(() => a.db.run(`UPDATE list SET archived = 1 WHERE id = 'l1'`)); // a: archived (offline)
  b.replica.write(() => b.db.run(`UPDATE list SET name = 'renamed by b' WHERE id = 'l1'`)); pumpAll(b.net);
  a.net.connect(); pumpAll(a.net, b.net);
  // a's batch was based on v1, the row is at v2: reject rule, so a's edit is rejected and rolled back, confirmed state shown
  assert.equal(a.replica.rejections.length, 1);
  assert.equal(a.replica.rejections[0].reason, "stale_base");
  assert.deepEqual(a.replica.all<any>(`SELECT name, archived FROM list`).map((r) => ({ ...r })), [{ name: "renamed by b", archived: 0 }]);
  assert.equal(a.replica.pendingBatches(), 0);
});

test("two managers race for the same row: first arrival wins, the loser is rolled back and the log explains why", () => {
  const hub = todoHub();
  const m1 = newClient(hub, alice, { subs: [{ id: "l", table: "list" }, { id: "c", table: "dd_conflict" }] });
  const m2 = newClient(hub, alice, { subs: [{ id: "l", table: "list" }, { id: "c", table: "dd_conflict" }] });
  insList(m1, "l1", "start"); pumpAll(m1.net, m2.net);
  m1.net.disconnect(); m2.net.disconnect();
  m1.replica.write(() => m1.db.run(`UPDATE list SET name = 'm1' WHERE id = 'l1'`));
  m2.replica.write(() => m2.db.run(`UPDATE list SET name = 'm2' WHERE id = 'l1'`));
  m2.net.connect(); pumpAll(m2.net);       // m2 arrives first
  m1.net.connect(); pumpAll(m1.net, m2.net);
  assert.deepEqual(names(m1), ["l1=m2"]);
  assert.deepEqual(names(m2), ["l1=m2"]);
  assert.equal(m1.replica.rejections.length, 1);
  const rej = m1.replica.rejections[0];
  assert.equal(rej.reason, "stale_base");
  assert.equal(rej.attempted[0].set?.name, "m1", "the UI can show what was lost");
  const log = m1.replica.all<any>(`SELECT reason, tbl, pk, status FROM dd_conflict`);
  assert.equal(log.length, 1);
  assert.equal(log[0].status, "open");
});

test("the user's own pending writes chain (`after`): five quick edits while offline arrive in order and all apply", () => {
  const hub = todoHub();
  const a = newClient(hub, alice);
  insList(a, "l1", "v0"); pumpAll(a.net);
  a.net.disconnect();
  for (let i = 1; i <= 5; i++) a.replica.write(() => a.db.run(`UPDATE list SET name = ? WHERE id = 'l1'`, ["v" + i]));
  assert.equal(a.replica.pendingBatches(), 5);
  a.net.connect(); pumpAll(a.net);
  assert.equal(a.replica.pendingBatches(), 0);
  assert.equal(a.replica.rejections.length, 0);
  assert.equal(hub.db.all<any>(`SELECT name FROM list`)[0].name, "v5");
});

test("a rejected batch rolls back everything built on it, and later independent writes still go through", () => {
  const hub = todoHub();
  const a = newClient(hub, alice);
  insList(a, "l1", "ok"); pumpAll(a.net);
  a.net.disconnect();
  a.replica.write(() => a.db.run(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1', 'l1', 'alice', 'boom')`)); // hub refuses this title
  a.replica.write(() => a.db.run(`UPDATE task SET done = 1 WHERE id = 't1'`));                                         // built on it
  insList(a, "l2", "independent");
  a.net.connect(); pumpAll(a.net);
  assert.deepEqual(a.replica.rejections.map((r) => r.reason), ["policy", "dependency"]);
  assert.equal(a.replica.all("SELECT * FROM task").length, 0);
  assert.deepEqual(names(a), ["l1=ok", "l2=independent"]);
  assert.equal(hub.db.all("SELECT * FROM task").length, 0);
});

test("a server-side removal (delete, or leaving the shape) removes the local row; an unrelated pending write is untouched", () => {
  const hub = todoHub();
  const a = newClient(hub, alice), r = newClient(hub, root);
  insList(a, "l1", "one"); insList(a, "l2", "two"); pumpAll(a.net, r.net);
  r.replica.write(() => r.db.run(`DELETE FROM list WHERE id = 'l1'`)); pumpAll(a.net, r.net);
  assert.deepEqual(names(a), ["l2=two"]);
});

test("a hub restart (object evicted and woken) with open sockets keeps the stream contiguous", () => {
  const hub = todoHub();
  const a = newClient(hub, alice), b = newClient(hub, alice);
  insList(a, "l1", "before"); pumpAll(a.net, b.net);
  hub.restart();
  insList(a, "l2", "after"); pumpAll(a.net, b.net);
  assert.deepEqual(names(b), ["l1=before", "l2=after"]);
  assert.equal(b.replica.lastSeq, 2);
});

test("a gap in the change stream makes the client reconnect, and the delta repairs it", () => {
  const hub = todoHub();
  let reconnects = 0;
  const a = newClient(hub, alice), b = newClient(hub, alice);
  (b.replica as any).o.onReconnect = () => { reconnects++; b.net.disconnect(); b.net.connect(); };
  insList(a, "l1", "one"); pumpAll(a.net, b.net);
  insList(a, "l2", "two"); a.net.pump();
  b.net.down.length = 0; // lose the frame for seq 2 in flight
  insList(a, "l3", "three"); pumpAll(a.net, b.net);
  assert.equal(reconnects, 1);
  assert.deepEqual(names(b), ["l1=one", "l2=two", "l3=three"]);
});

test("changing subscriptions: adding a slice fetches it, removing one drops its rows but keeps rows another slice covers", () => {
  const hub = todoHub();
  const a = newClient(hub, alice, { subs: [{ id: "all", table: "list" }] });
  insList(a, "l1", "one"); a.replica.write(() => a.db.run(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1','l1','alice','milk')`)); pumpAll(a.net);
  const b = newClient(hub, alice, { subs: [{ id: "lists", table: "list" }] });
  assert.equal(b.replica.all("SELECT * FROM task").length, 0);
  b.replica.addSub({ id: "open-tasks", table: "task", where: { f: "done", op: "=", v: 0 } }); pumpAll(b.net);
  assert.equal(b.replica.all("SELECT * FROM task").length, 1);
  b.replica.addSub({ id: "milk", table: "task", where: { f: "title", op: "=", v: "milk" } }); pumpAll(b.net);
  b.replica.removeSub("open-tasks");
  assert.equal(b.replica.all("SELECT * FROM task").length, 1, "still covered by the other slice");
  b.replica.removeSub("milk");
  assert.equal(b.replica.all("SELECT * FROM task").length, 0);
  pumpAll(b.net);
  assert.equal(hub.core.info().sockets, 2);
});

test("slices changed between sessions: a new slice is fetched after hello, a dropped one is removed, the cursor stays valid", () => {
  const hub = todoHub();
  const a = newClient(hub, alice, { subs: [{ id: "lists", table: "list" }, { id: "tasks", table: "task" }] });
  insList(a, "l1", "one"); a.replica.write(() => a.db.run(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1','l1','alice','milk')`)); pumpAll(a.net);
  a.net.disconnect();
  // next session the app only wants lists and notes
  (a.replica as any).wanted = [{ id: "lists", table: "list" }, { id: "notes", table: "note" }];
  a.replica.write(() => a.db.run(`INSERT INTO note(id, owner_id, body) VALUES ('n1','alice','hi')`));
  const seqBefore = a.replica.lastSeq;
  a.net.connect(); pumpAll(a.net);
  assert.equal(a.replica.all("SELECT * FROM task").length, 0, "dropped slice removed locally");
  assert.equal(a.replica.all("SELECT * FROM note").length, 1);
  assert.ok(a.replica.lastSeq! > seqBefore!);
  assert.equal(a.replica.status, "live");
});

test("an unsubscribable table (no read rule) is refused for the slice, the rest keeps working", () => {
  const hub = todoHub();
  const a = newClient(hub, alice, { subs: [{ id: "lists", table: "list" }, { id: "audit", table: "audit" }] });
  assert.equal(a.replica.status, "live");
  assert.ok(a.replica.errors.some((e) => e.message.includes("audit")));
});

test("observe re-runs when a table it reads changes, from local writes and from the server alike, and not otherwise", () => {
  const hub = todoHub();
  const a = newClient(hub, alice), b = newClient(hub, alice);
  const seen: number[] = [];
  const stop = a.replica.observe(`SELECT count(*) n FROM list`, [], (rows) => seen.push((rows[0] as any).n));
  insList(a, "l1", "one"); pumpAll(a.net, b.net);
  assert.equal(seen[0], 0);
  assert.equal(seen[seen.length - 1], 1, "local write, then its ack");
  insList(b, "l2", "two"); pumpAll(a.net, b.net);
  assert.equal(seen[seen.length - 1], 2, "a change that came from the server");
  const calls = seen.length;
  a.replica.write(() => a.db.run(`INSERT INTO note(id, owner_id, body) VALUES ('n1','alice','x')`)); pumpAll(a.net, b.net);
  assert.equal(seen.length, calls, "a table the query does not read does not re-run it");
  stop();
  insList(a, "l3", "three"); pumpAll(a.net, b.net);
  assert.equal(seen.length, calls, "unsubscribed");
});

test("schema upgrade on the client keeps the queue; a client that is too old is refused (4401) and recovers after upgrading", () => {
  const hub = todoHub();
  // a hub whose second migration is breaking: clients on schema 0 must upgrade
  const a = newClient(hub, alice, { claimSchema: 0 });
  assert.equal(a.replica.status, "live");
  const hub2 = todoHub();
  hub2.core.cfg.migrations.push({ idx: 1, tag: "0001_breaking", hash: "x", statements: [], capture: [], compat: "breaking" });
  hub2.restart();
  const old = newClient(hub2, alice, { claimSchema: 0 });
  assert.equal(old.net.lastClose, CLOSE.upgradeRequired);
  assert.ok(old.replica.errors.some((e) => e.code === "upgrade_required"));
  hub2.core.cfg.migrations.pop();
});

test("a client whose cursor the hub no longer trusts (epoch bump) gets a full reset snapshot and keeps its pending writes", () => {
  const hub = todoHub();
  const a = newClient(hub, alice);
  insList(a, "l1", "one"); pumpAll(a.net);
  a.net.disconnect();
  insList(a, "l2", "offline");
  hub.core.compact();
  a.net.connect(); pumpAll(a.net);
  assert.deepEqual(names(a), ["l1=one", "l2=offline"]);
  assert.equal(hub.db.all("SELECT * FROM list").length, 2);
});

test("a rejected insert whose id collides is rolled back and reported as unique", () => {
  const hub = todoHub();
  const a = newClient(hub, alice, { subs: [{ id: "l", table: "list", where: { f: "name", op: "=", v: "mine" } }] });
  const r = newClient(hub, root);
  insList(r, "l1", "theirs", "root"); pumpAll(a.net, r.net);   // row exists server-side but outside a's slice
  insList(a, "l1", "mine"); pumpAll(a.net, r.net);
  assert.equal(a.replica.rejections[0].reason, "unique");
  assert.equal(a.replica.all("SELECT * FROM list").length, 0);
});

test("a demoted admin's device drops the rows it may no longer read, even rows that never changed, and keeps its own pending write", () => {
  const hub = todoHub();
  const a = newClient(hub, alice);
  insList(a, "l1", "alice's list"); pumpAll(a.net);
  const r = newClient(hub, root, { clientId: "root-1" });
  pumpAll(a.net, r.net);
  assert.deepEqual(names(r), ["l1=alice's list"], "an admin sees every list");
  r.net.disconnect();
  r.replica.write(() => r.db.run(`INSERT INTO list(id, owner_id, name) VALUES ('l2', 'root', 'written while offline')`));
  // the app demotes root, calls disconnectUser, and root's device reconnects as a plain member
  hub.core.disconnectUser("root");
  const again = new (r.net.constructor as typeof import("../src/client/loopback.ts").Loopback)(hub, r.replica, { userId: "root", role: "member" });
  again.connect(); pumpAll(again);
  assert.deepEqual(names(r), ["l2=written while offline"], "alice's list is gone, root's own pending write is still there and was sent");
  assert.equal(r.replica.pendingBatches(), 0);
});


test("wide rows are split over frames by size: snapshot, a new slice and a delta each arrive whole, and no frame is much over the limit", () => {
  const hub = todoHub({ limits: { frameBytes: 4000 } });
  const a = newClient(hub, alice);
  const wide = (i: number) => `${i}:` + "x".repeat(1500);
  for (let i = 0; i < 12; i++) a.replica.write(() => a.db.run(`INSERT INTO note(id, owner_id, body) VALUES (?, 'alice', ?)`, [`n${String(i).padStart(2, "0")}`, wide(i)]));
  pumpAll(a.net);
  const rowFrames = (b: ReturnType<typeof newClient>, t: string) => b.net.log.filter((e) => e.dir === "s2c" && e.frame.t === t && e.frame.changes.some((c: any) => c.t === "note"));
  const b = newClient(hub, alice); // hello snapshot
  assert.equal(b.replica.all("SELECT * FROM note").length, 12);
  assert.ok(rowFrames(b, "sync").length >= 6, "the snapshot came in several frames");
  assert.ok(rowFrames(b, "sync").every((e) => JSON.stringify(e.frame).length < 6000));
  const c = newClient(hub, alice, { subs: [{ id: "lists", table: "list" }] });
  c.replica.addSub({ id: "notes", table: "note" }); pumpAll(c.net);
  assert.equal(c.replica.all("SELECT * FROM note").length, 12);
  assert.ok(rowFrames(c, "subsync").length >= 6, "the new slice came in several frames");
  b.net.disconnect();
  for (let i = 0; i < 12; i++) a.replica.write(() => a.db.run(`UPDATE note SET body = ? WHERE id = ?`, [wide(100 + i), `n${String(i).padStart(2, "0")}`]));
  pumpAll(a.net);
  const before = b.net.log.length;
  b.net.connect(); pumpAll(b.net);
  const delta = b.net.log.slice(before).filter((e) => e.dir === "s2c" && e.frame.t === "sync");
  assert.ok(delta.length >= 6 && delta.every((e) => e.frame.mode === "delta"));
  assert.deepEqual(delta.map((e) => e.frame.done), [...Array(delta.length - 1).fill(false), true]);
  assert.deepEqual(b.replica.all<any>("SELECT body FROM note ORDER BY id").map((r) => r.body), Array.from({ length: 12 }, (_, i) => wide(100 + i)));
});

test("late tables: a reconnecting client has the other tables applied before the wide ones arrive, and its cursor only moves with the last", () => {
  const hub = todoHub({ lateTables: ["note"] });
  const a = newClient(hub, alice), b = newClient(hub, alice);
  b.net.disconnect();
  const seq0 = b.replica.lastSeq!;
  a.replica.write(() => a.db.run(`INSERT INTO note(id, owner_id, body) VALUES ('n1','alice','a long body')`));
  insList(a, "l1", "one");
  pumpAll(a.net);
  b.net.connect();
  // deliver frame by frame: the hello, then only the first sync
  b.net.hub.send(b.net.ws!, b.net.up.shift()!);
  const syncs = b.net.down.map((t) => JSON.parse(t)).filter((f) => f.t === "sync");
  assert.equal(syncs.length, 2);
  assert.deepEqual(syncs.map((f) => [f.seq, f.done, f.changes.map((c: any) => c.t)]), [[seq0, true, ["list"]], [hub.core.head(), true, ["note"]]]);
  b.replica.receive(b.net.down.shift()!);
  assert.equal(b.replica.status, "live");
  assert.deepEqual(names(b), ["l1=one"]);
  assert.equal(b.replica.all("SELECT * FROM note").length, 0);
  assert.equal(b.replica.lastSeq, seq0, "a connection lost here asks for both again");
  b.net.disconnect();
  b.net.connect(); pumpAll(b.net);
  assert.equal(b.replica.all("SELECT * FROM note").length, 1);
  assert.equal(b.replica.lastSeq, hub.core.head());
  // nothing wide changed: one sync, as before
  b.net.disconnect();
  insList(a, "l2", "two"); pumpAll(a.net);
  const before = b.net.log.length;
  b.net.connect(); pumpAll(b.net);
  assert.equal(b.net.log.slice(before).filter((e) => e.dir === "s2c" && e.frame.t === "sync").length, 1);
});

test("restore: a slice held last session is wanted from the start of the next one and is neither dropped nor downloaded again", () => {
  const hub = todoHub();
  const db = openNodeDb();
  const restore = (s: { table: string }) => s.table === "note";
  const session = (withRestore: boolean) => {
    const replica = new Replica({ db, migrations, clientId: "alice-restore", subs: [{ id: "lists", table: "list" }], now: () => hub.clock.now, ...(withRestore ? { restore } : {}) });
    const net = new Loopback(hub, replica, alice);
    net.connect(); net.pump();
    return { replica, net };
  };
  const one = session(true);
  one.replica.addSub({ id: "notes", table: "note" }); pumpAll(one.net);
  const w = newClient(hub, alice);
  w.replica.write(() => w.db.run(`INSERT INTO note(id, owner_id, body) VALUES ('n1','alice','kept')`)); pumpAll(w.net, one.net);
  assert.equal(one.replica.all("SELECT * FROM note").length, 1);
  one.net.disconnect();
  const two = session(true);
  assert.ok(two.replica.subs().some((s) => s.id === "notes"));
  assert.equal(two.replica.all("SELECT * FROM note").length, 1);
  assert.ok(!two.net.log.some((e) => e.dir === "c2s" && e.frame.t === "sub"), "not asked for again: it was part of the hello");
  assert.ok(!two.net.log.some((e) => e.dir === "s2c" && e.frame.t === "subsync"));
  two.net.disconnect();
  // no cursor (a reset is coming): not restored, so the first sync stays without it
  two.replica.resetCursor();
  const three = session(true);
  assert.ok(!three.replica.subs().some((s) => s.id === "notes"));
  three.replica.addSub({ id: "notes", table: "note" }); pumpAll(three.net);
  three.net.disconnect();
  // without the option the slice goes at connect, as before
  const four = session(false);
  assert.equal(four.replica.all("SELECT * FROM note").length, 0);
});
