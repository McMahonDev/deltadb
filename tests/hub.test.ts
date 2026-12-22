import assert from "node:assert/strict";
import { test } from "node:test";
import { CLOSE } from "../src/core/protocol.ts";
import { alice, bob, root, todoHub } from "./helpers.ts";

const hello = (over: Record<string, unknown> = {}) => ({ t: "hello", v: 1, clientId: "c1", schema: 0, lastSeq: null, epoch: null, subs: [{ id: "lists", table: "list" }, { id: "tasks", table: "task" }, { id: "conflicts", table: "dd_conflict" }], ...over });
const write = (id: string, ops: any[], at = 1_700_000_000_000) => ({ t: "write", id, at, ops });
const ins = (t: string, row: Record<string, unknown>) => ({ t, k: String(row.id), o: "i", row, base: null });
const upd = (t: string, k: string, set: Record<string, unknown>, base: number | null) => ({ t, k, o: "u", set, base });

function open(hub: ReturnType<typeof todoHub>, principal = alice, h = hello()) {
  const ws = hub.connect(principal);
  hub.send(ws, h);
  const first = ws.take();
  return { ws, first };
}

test("hello with no cursor gets a snapshot with reset and the schema index", () => {
  const hub = todoHub();
  const { first } = open(hub);
  assert.equal(first.length, 1);
  assert.equal(first[0].t, "sync");
  assert.equal(first[0].mode, "snapshot");
  assert.equal(first[0].reset, true);
  assert.equal(first[0].done, true);
  assert.equal(first[0].seq, 0);
  assert.equal(first[0].schema, 0);
  assert.deepEqual(first[0].changes, []);
});

test("a write is applied, versioned with the commit seq, acked with the change frame and fanned out by shape", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" })), b = open(hub, bob, hello({ clientId: "b" })), r = open(hub, root, hello({ clientId: "r" }));
  hub.send(a.ws, write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "Groceries" })]));
  const af = a.ws.take();
  assert.equal(af.length, 1);
  assert.equal(af[0].t, "change");
  assert.equal(af[0].seq, 1);
  assert.deepEqual(af[0].ack, { id: "w1", ok: true });
  assert.deepEqual(af[0].changes, [{ t: "list", k: "l1", v: 1, d: { id: "l1", owner_id: "alice", name: "Groceries", archived: 0 } }]);
  // bob may not read alice's list: he gets the seq (contiguity) but no rows
  const bf = b.ws.take();
  assert.deepEqual(bf, [{ t: "change", seq: 1, changes: [] }]);
  // an admin sees everything
  assert.equal(r.ws.take()[0].changes.length, 1);
});

test("an update leaves a shape: the subscriber receives a removal, and an entering row arrives complete", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a", subs: [{ id: "open", table: "list", where: { f: "archived", op: "=", v: 0 } }] }));
  hub.send(a.ws, write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "x" })])); a.ws.take();
  hub.send(a.ws, write("w2", [upd("list", "l1", { archived: 1 }, 1)]));
  const f = a.ws.take();
  assert.deepEqual(f[0].changes, [{ t: "list", k: "l1", v: 2, d: null }]);
  hub.send(a.ws, write("w3", [upd("list", "l1", { archived: 0 }, 2)]));
  assert.deepEqual(a.ws.take()[0].changes, [{ t: "list", k: "l1", v: 3, d: { id: "l1", owner_id: "alice", name: "x", archived: 0 } }]);
});

test("resending a batch is idempotent: same outcome, nothing applied twice", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  const w = write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "x" })]);
  hub.send(a.ws, w); a.ws.take();
  hub.send(a.ws, w);
  const f = a.ws.take();
  assert.equal(f.length, 1);
  assert.deepEqual(f[0], { t: "ack", id: "w1", ok: true, seq: 1, duplicate: true });
  assert.equal(hub.core.head(), 1);
});

test("stale base is rejected, the whole batch rolls back, and the rejection is logged in dd_conflict", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" })), a2 = open(hub, alice, hello({ clientId: "a2" }));
  hub.send(a.ws, write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "v1" })])); a.ws.take(); a2.ws.take();
  hub.send(a.ws, write("w2", [upd("list", "l1", { name: "from a" }, 1)])); a.ws.take(); a2.ws.take();
  // a2 still thinks the row is at v1
  hub.send(a2.ws, write("w3", [ins("list", { id: "l2", owner_id: "alice", name: "side effect" }), upd("list", "l1", { name: "from a2" }, 1)]));
  const f = a2.ws.take();
  const ack = f.find((x) => x.t === "ack");
  assert.equal(ack.ok, false);
  assert.equal(ack.reason, "stale_base");
  assert.equal(ack.opIndex, 1);
  assert.ok(ack.conflict);
  assert.equal(hub.db.all(`SELECT * FROM list WHERE id = 'l2'`).length, 0, "the first op of the rejected batch rolled back");
  const log = hub.db.all<any>(`SELECT * FROM dd_conflict`)[0];
  assert.equal(log.user_id, "alice");
  assert.equal(log.reason, "stale_base");
  assert.equal(log.tbl, "list");
  assert.equal(log.pk, "l1");
  assert.equal(log.base_v, 1);
  assert.equal(log.current_v, 2);
  assert.equal(JSON.parse(log.current).name, "from a");
  assert.equal(JSON.parse(log.attempted).length, 2);
  // the log row itself is a normal change: the rejected writer receives it
  assert.ok(f.some((x) => x.t === "change" && x.changes.some((c: any) => c.t === "dd_conflict")));
});

test("conflict log read policy: the writer may not learn a row they cannot read", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  hub.send(a.ws, write("w1", [ins("list", { id: "secret", owner_id: "alice", name: "private" })])); a.ws.take();
  const b = open(hub, bob, hello({ clientId: "b" }));
  hub.send(b.ws, write("wb", [upd("list", "secret", { name: "hijack" }, 0)]));
  const ack = b.ws.take().find((x) => x.t === "ack");
  assert.equal(ack.ok, false);
  assert.equal(ack.reason, "not_found", "a row bob cannot read does not exist as far as he can tell (no existence oracle)");
  const log = hub.db.all<any>(`SELECT * FROM dd_conflict WHERE user_id = 'bob'`)[0];
  assert.equal(log.current, null);
  assert.equal(log.current_v, null);
  assert.equal(hub.db.all(`SELECT name FROM list WHERE id = 'secret'`)[0] && (hub.db.all<any>(`SELECT name FROM list WHERE id = 'secret'`)[0].name), "private");
});

test("who sees conflict rows: the writer and admins, nobody else", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" })), b = open(hub, bob, hello({ clientId: "b" })), r = open(hub, root, hello({ clientId: "r" }));
  hub.send(a.ws, write("w1", [upd("list", "nope", { name: "x" }, 1)]));
  assert.ok(a.ws.take().some((x) => x.t === "change" && x.changes.some((c: any) => c.t === "dd_conflict")));
  assert.ok(r.ws.take().some((x) => x.t === "change" && x.changes.some((c: any) => c.t === "dd_conflict")));
  assert.ok(!b.ws.take().some((x) => x.t === "change" && x.changes.some((c: any) => c.t === "dd_conflict")));
  // a late subscriber's snapshot respects the same rule
  const b2 = open(hub, bob, hello({ clientId: "b2" }));
  assert.equal(b2.first[0].changes.filter((c: any) => c.t === "dd_conflict").length, 0);
  const r2 = open(hub, root, hello({ clientId: "r2" }));
  assert.equal(r2.first[0].changes.filter((c: any) => c.t === "dd_conflict").length, 1);
});

test("only an admin resolves a conflict (policy on the log table)", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" })), r = open(hub, root, hello({ clientId: "r" }));
  hub.send(a.ws, write("w1", [upd("list", "nope", { name: "x" }, 1)]));
  const id = hub.db.all<any>(`SELECT id FROM dd_conflict`)[0].id;
  a.ws.take(); r.ws.take();
  const base = hub.db.all<any>(`SELECT v FROM _dd_row WHERE tbl='dd_conflict' AND pk = ?`, [id])[0].v;
  hub.send(a.ws, write("w2", [upd("dd_conflict", id, { status: "resolved" }, base)]));
  assert.equal(a.ws.take().find((x) => x.t === "ack").reason, "policy");
  hub.send(r.ws, write("w3", [upd("dd_conflict", id, { status: "resolved", resolved_by: "root", note: "kept alice" }, base)]));
  assert.ok(r.ws.take().some((x) => x.t === "change" && x.ack?.ok));
  assert.equal(hub.db.all<any>(`SELECT status FROM dd_conflict WHERE id = ?`, [id])[0].status, "resolved");
});

test("policy, forbidden columns, read-only tables, bad values and unknown tables are refused with their own reason", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  const reasonOf = (ops: any[]) => { hub.send(a.ws, write(`w${Math.random()}`, ops)); return a.ws.take().find((x) => x.t === "ack").reason; };
  assert.equal(reasonOf([ins("list", { id: "x", owner_id: "bob", name: "not mine" })]), "policy");
  assert.equal(reasonOf([ins("audit", { id: "x", what: "y" })]), "forbidden");
  assert.equal(reasonOf([ins("nothing", { id: "x" })]), "unknown_table");
  assert.equal(reasonOf([ins("list", { id: "x", owner_id: "alice", name: "ok", archived: 0, created: 1 }), { ...ins("note", { id: "n1", owner_id: "alice" }), o: "q" }]), "bad_value");
  assert.equal(reasonOf([ins("list", { id: "x", owner_id: "alice", name: { nested: true } })]), "bad_value");
  assert.equal(reasonOf([ins("list", { id: "y", owner_id: "alice", name: "z" }), { t: "list", k: "y", o: "u", set: { id: "other" }, base: null, after: undefined }]), "bad_value");
  // forbidden column: dd_conflict.reason is not in its writable list (a real conflict row, read by an admin)
  const r = open(hub, root, hello({ clientId: "r" }));
  hub.send(a.ws, write("stale", [upd("list", "nope", { name: "x" }, 1)])); a.ws.take(); r.ws.take();
  const id = hub.db.all<any>(`SELECT id FROM dd_conflict`)[0].id;
  const v = hub.db.all<any>(`SELECT v FROM _dd_row WHERE tbl='dd_conflict' AND pk = ?`, [id])[0].v;
  hub.send(r.ws, write("w-r", [upd("dd_conflict", id, { reason: "x" }, v)]));
  assert.equal(r.ws.take().find((x) => x.t === "ack").reason, "forbidden_column");
});

test("SQLite constraints from the Drizzle schema are enforced and classified: unique, check, not null, foreign key", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  const reasonOf = (ops: any[]) => { hub.send(a.ws, write(`w${Math.random()}`, ops)); const f = a.ws.take(); return f.find((x) => x.t === "ack") ?? f.find((x) => x.t === "change" && x.ack)?.ack; };
  assert.equal(reasonOf([ins("list", { id: "l1", owner_id: "alice", name: "L" })]).ok, true);
  assert.equal(reasonOf([ins("task", { id: "t1", list_id: "l1", owner_id: "alice", title: "milk" })]).ok, true);
  assert.equal(reasonOf([ins("task", { id: "t2", list_id: "l1", owner_id: "alice", title: "milk" })]).reason, "unique");
  assert.equal(reasonOf([ins("task", { id: "t3", list_id: "l1", owner_id: "alice", title: "" })]).reason, "check");
  assert.equal(reasonOf([ins("task", { id: "t4", list_id: "l1", owner_id: "alice", title: "x", qty: -1 })]).reason, "check");
  assert.equal(reasonOf([ins("task", { id: "t5", list_id: "missing", owner_id: "alice", title: "x" })]).reason, "fk");
  assert.equal(reasonOf([ins("task", { id: "t6", list_id: "l1", owner_id: "alice" })]).reason, "notnull");
});

test("onWrite runs in the same commit: derived rows fan out together; a Reject from it rolls the whole batch back", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  hub.send(a.ws, write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "L" }), ins("task", { id: "t1", list_id: "l1", owner_id: "alice", title: "milk" })])); a.ws.take();
  hub.send(a.ws, write("w2", [upd("task", "t1", { done: 1 }, 1)])); a.ws.take();
  assert.equal(hub.db.all<any>(`SELECT what FROM audit`)[0].what, "task t1 finished");
  assert.equal(hub.core.head(), 2, "the derived audit row is part of commit 2, not its own");
  hub.send(a.ws, write("w3", [ins("task", { id: "t2", list_id: "l1", owner_id: "alice", title: "boom" })]));
  const ack = a.ws.take().find((x) => x.t === "ack");
  assert.equal(ack.reason, "policy");
  assert.equal(hub.db.all(`SELECT * FROM task WHERE id = 't2'`).length, 0);
});

test("dependent batches (`after`) apply in order, and fail together when the first one failed", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  hub.send(a.ws, write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "v1" })])); a.ws.take();
  hub.send(a.ws, write("w2", [upd("list", "l1", { name: "v2" }, 1)])); a.ws.take();
  hub.send(a.ws, write("w3", [{ ...upd("list", "l1", { name: "v3" }, null), after: "w2" }]));
  assert.ok(a.ws.take().some((x) => x.t === "change" && x.ack?.ok));
  // a batch built on a rejected one is refused as a dependency
  hub.send(a.ws, write("bad", [upd("list", "l1", { name: "stale" }, 1)]));
  assert.equal(a.ws.take().find((x) => x.t === "ack").reason, "stale_base");
  hub.send(a.ws, write("dep", [{ ...upd("list", "l1", { name: "after bad" }, null), after: "bad" }]));
  assert.equal(a.ws.take().find((x) => x.t === "ack").reason, "dependency");
});

test("last-write-wins tables accept a stale write per column", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a", subs: [{ id: "n", table: "note" }] })), a2 = open(hub, alice, hello({ clientId: "a2", subs: [{ id: "n", table: "note" }] }));
  hub.send(a.ws, write("w1", [ins("note", { id: "n1", owner_id: "alice", body: "one", color: "red" })])); a.ws.take(); a2.ws.take();
  hub.send(a.ws, write("w2", [upd("note", "n1", { body: "two" }, 1)])); a.ws.take(); a2.ws.take();
  hub.send(a2.ws, write("w3", [upd("note", "n1", { color: "blue" }, 1)])); // stale base, different column: both survive
  assert.ok(a2.ws.take().some((x) => x.t === "change" && x.ack?.ok));
  assert.deepEqual({ ...hub.db.all<any>(`SELECT body, color FROM note`)[0] }, { body: "two", color: "blue" });
});

test("hostile input: batch size, op count, subscription count, predicate depth and unknown tables are bounded", () => {
  const hub = todoHub({ limits: { maxOpsPerBatch: 3, maxSubs: 2 } });
  const a = open(hub, alice, hello({ clientId: "a", subs: [{ id: "x", table: "list" }] }));
  hub.send(a.ws, write("big", [1, 2, 3, 4].map((i) => ins("list", { id: `l${i}`, owner_id: "alice", name: "x" }))));
  assert.equal(a.ws.take().find((x) => x.t === "ack").reason, "too_large");
  hub.send(a.ws, { t: "sub", sub: { id: "s2", table: "task" } }); assert.equal(a.ws.take()[0].t, "subsync");
  hub.send(a.ws, { t: "sub", sub: { id: "s3", table: "note" } }); assert.deepEqual(a.ws.take(), [{ t: "suberr", id: "s3", code: "too_many_subs" }]);
  hub.send(a.ws, { t: "sub", sub: { id: "s2", table: "audit" } }); assert.deepEqual(a.ws.take(), [{ t: "suberr", id: "s2", code: "not_synced" }]);
  hub.send(a.ws, { t: "sub", sub: { id: "s2", table: "ghost" } }); assert.equal(a.ws.take()[0].code, "unknown_table");
  hub.send(a.ws, { t: "sub", sub: { id: "s2", table: "list", where: { f: "nonexistent", op: "=", v: 1 } } }); assert.equal(a.ws.take()[0].code, "bad_predicate");
  let deep: any = { f: "name", op: "=", v: "x" };
  for (let i = 0; i < 12; i++) deep = { not: deep };
  hub.send(a.ws, { t: "sub", sub: { id: "s2", table: "list", where: deep } }); assert.equal(a.ws.take()[0].code, "bad_predicate");
  hub.send(a.ws, "not json"); assert.equal(a.ws.closed?.code, CLOSE.unsupportedData);
});

test("write rate limit closes an abusive socket with 4429", () => {
  const hub = todoHub({ limits: { writesPerSecond: 2 } });
  const a = open(hub, alice, hello({ clientId: "a" }));
  for (let i = 0; i < 10; i++) hub.send(a.ws, write(`w${i}`, [ins("list", { id: `l${i}`, owner_id: "alice", name: "x" })]));
  assert.equal(a.ws.closed?.code, CLOSE.rateLimited);
  hub.clock.now += 5000;
});

test("schema gate: a newer client is told to retry (4402), a protocol mismatch is refused (4400)", () => {
  const hub = todoHub();
  const a = hub.connect(alice); hub.send(a, hello({ schema: 7 }));
  assert.equal(a.closed?.code, CLOSE.serverBehind);
  const b = hub.connect(alice); hub.send(b, hello({ v: 99 }));
  assert.equal(b.closed?.code, CLOSE.unsupportedVersion);
  const c = hub.connect(alice); hub.send(c, write("w", []));
  assert.equal(c.take()[0].code, "not_ready");
});

test("a cursor from another epoch, or from the future, gets a reset snapshot instead of a delta", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  hub.send(a.ws, write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "x" })])); a.ws.take();
  const epoch = hub.core.meta("epoch");
  const ok = open(hub, alice, hello({ clientId: "b", lastSeq: 1, epoch }));
  assert.equal(ok.first[0].mode, "delta");
  const wrong = open(hub, alice, hello({ clientId: "c", lastSeq: 1, epoch: "other" }));
  assert.equal(wrong.first[0].reset, true);
  const future = open(hub, alice, hello({ clientId: "d", lastSeq: 99, epoch }));
  assert.equal(future.first[0].reset, true);
});

test("delta: a row that left the shape or was deleted while offline arrives as a removal", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  hub.send(a.ws, write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "x" }), ins("list", { id: "l2", owner_id: "alice", name: "y" })])); a.ws.take();
  const epoch = hub.core.meta("epoch");
  hub.send(a.ws, write("w2", [{ t: "list", k: "l1", o: "d", base: 1 }])); a.ws.take();
  const back = open(hub, alice, hello({ clientId: "a", lastSeq: 1, epoch }));
  assert.deepEqual(back.first[0].changes, [{ t: "list", k: "l1", v: 2, d: null }]);
});

test("compact() forgets tombstones and bumps the epoch so every client resyncs", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  hub.send(a.ws, write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "x" })])); a.ws.take();
  hub.send(a.ws, write("w2", [{ t: "list", k: "l1", o: "d", base: 1 }])); a.ws.take();
  const before = hub.core.meta("epoch");
  assert.equal(hub.core.compact().tombstones, 1);
  assert.notEqual(hub.core.meta("epoch"), before);
  assert.equal(hub.db.all(`SELECT * FROM _dd_row WHERE del = 1`).length, 0);
  assert.equal(open(hub, alice, hello({ clientId: "a", lastSeq: 2, epoch: before })).first[0].reset, true);
});

test("disconnectUser closes that user's sockets so they reconnect and are re-authorised", () => {
  const hub = todoHub();
  const a = open(hub, alice), b = open(hub, bob);
  assert.equal(hub.core.disconnectUser("alice"), 1);
  assert.equal(a.ws.closed?.code, CLOSE.forbidden);
  assert.equal(b.ws.closed, null);
});

test("an old write (older than the retention horizon) is refused as expired and logged", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  hub.send(a.ws, write("old", [ins("list", { id: "l1", owner_id: "alice", name: "x" })], hub.clock.now - 31 * 24 * 3600 * 1000));
  const ack = a.ws.take().find((x) => x.t === "ack");
  assert.equal(ack.reason, "expired");
  assert.equal(hub.db.all<any>(`SELECT reason FROM dd_conflict`)[0].reason, "expired");
  assert.equal(hub.db.all(`SELECT * FROM list`).length, 0);
});

test("housekeeping forgets batch outcomes past the retention horizon and keeps recent ones", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  hub.send(a.ws, write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "x" })])); a.ws.take();
  hub.clock.now += 20 * 24 * 3600 * 1000;
  hub.send(a.ws, write("w2", [ins("list", { id: "l2", owner_id: "alice", name: "y" })])); a.ws.take();
  hub.clock.now += 15 * 24 * 3600 * 1000;
  assert.equal(hub.core.housekeeping().batchesForgotten, 1);
  assert.deepEqual(hub.db.all<any>(`SELECT batch_id FROM _dd_batch ORDER BY batch_id`).map((r) => r.batch_id), ["w2"]);
});

test("an access change resets the user's cursor: rows they may no longer read but that never changed are dropped on reconnect", () => {
  const hub = todoHub();
  const a = open(hub, alice, hello({ clientId: "a" }));
  hub.send(a.ws, write("w1", [ins("list", { id: "l1", owner_id: "alice", name: "Groceries" })]));
  const r = open(hub, root, hello({ clientId: "r" }));
  assert.deepEqual(r.first[0].changes.map((c: any) => c.k), ["l1"], "an admin sees every list");
  const seq = hub.core.head();
  // root is demoted to a plain member; the app calls disconnectUser right after committing that change
  assert.equal(hub.core.disconnectUser("root"), 1);
  assert.deepEqual(r.ws.closed, { code: CLOSE.forbidden, reason: "reauthorize" });
  // coming back as a member with the old cursor and epoch: a snapshot with reset (the delta would have said nothing about l1)
  const back = open(hub, { userId: "root", role: "member" }, hello({ clientId: "r", lastSeq: seq, epoch: r.first[0].epoch }));
  assert.equal(back.first[0].mode, "snapshot");
  assert.equal(back.first[0].reset, true);
  assert.deepEqual(back.first[0].changes, [], "l1 belongs to alice: a member does not receive it");
  // other users are not affected, and the marker does not reset a client that is past it
  const other = open(hub, alice, hello({ clientId: "a", lastSeq: seq, epoch: r.first[0].epoch }));
  assert.equal(other.first[0].mode, "delta");
  hub.send(a.ws, write("w2", [upd("list", "l1", { name: "Food" }, 1)]));
  const later = open(hub, { userId: "root", role: "member" }, hello({ clientId: "r", lastSeq: hub.core.head(), epoch: r.first[0].epoch }));
  assert.equal(later.first[0].mode, "delta");
  // compact() clears the markers (the epoch change resets everyone anyway)
  hub.core.compact();
  assert.equal(hub.core.meta("acl:root"), "");
});
