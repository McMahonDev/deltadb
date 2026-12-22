/**
 * Records the frame vectors from the real implementation:   node --experimental-transform-types --no-warnings conformance/frames/build.ts
 * Scenarios are written once here; the JSON files are what other implementations replay. `tests/frames.test.ts` rebuilds them in
 * memory and fails when the committed JSON is stale, so a protocol change is a visible diff in the vectors.
 */
import { writeFileSync } from "node:fs";
import { Replica } from "../../src/client/replica.ts";
import { openNodeDb } from "../../src/core/node.ts";
import type { Migration } from "../../src/core/migrate.ts";
import type { Sub } from "../../src/core/protocol.ts";
import type { HubConfig, Principal } from "../../src/server/core.ts";
import { createTestHub, type FakeSocket, type TestHub } from "../../src/server/testing.ts";
import { migrations } from "../../tests/fixtures/todo/generated.ts";
import { rules } from "../../tests/fixtures/todo/rules.ts";
import { observe, type ClientFile, type ClientVector, type HubFile, type HubStep, type HubVector, type Step } from "./runner.ts";
import { migrations as mailMigrations } from "../../examples/mail-proving-ground/generated/mail.ts";
import { windowClientVectors, windowHubConfig, windowHubVectors } from "./windows.ts";

const dir = new URL(".", import.meta.url).pathname;
export const START = 1_700_000_000_000;
export const hubConfig = (limits: Record<string, number> = {}): HubConfig => ({ migrations, rules, limits });
const alice: Principal = { userId: "alice", role: "member" };
const bob: Principal = { userId: "bob", role: "member" };
const root: Principal = { userId: "root", role: "admin" };
const SUBS: Sub[] = [{ id: "lists", table: "list" }, { id: "tasks", table: "task" }, { id: "notes", table: "note" }, { id: "conflicts", table: "dd_conflict" }];
const TABLES = ["list", "task", "note", "dd_conflict"];
const pkOf = () => "id";
const ins = (sql: string, ...params: any[]) => ({ sql, params });

// ---- the recorded client ---------------------------------------------------------------------------------------------------------
export class Rec {
  steps: Step[] = [];
  readonly replica: Replica;
  private emitted: any[] = [];
  private up: any[] = [];
  private inbox: any[] = [];
  private ws: FakeSocket | null = null;
  private reconnect = false;
  private seenRej = 0; private seenErr = 0;
  private ids = 0;
  clock = START;
  readonly uuids: string[] = [];
  constructor(readonly hub: TestHub, readonly principal: Principal, readonly clientId: string, readonly subs: Sub[], readonly tables = TABLES, migs: Migration[] = migrations) {
    this.replica = new Replica({ db: openNodeDb(), migrations: migs, clientId, subs, now: () => this.clock, uuid: () => { const id = `${clientId}-b${++this.ids}`; this.uuids.push(id); return id; }, onReconnect: () => { this.reconnect = true; } });
  }
  private send = (text: string) => { const f = JSON.parse(text); this.emitted.push(f); this.up.push(f); };
  private record(step: Omit<Step, "expect">) {
    const expect = observe(this.replica, this.tables, pkOf, this.emitted, this.reconnect, this.seenRej, this.seenErr);
    this.seenRej = this.replica.rejections.length; this.seenErr = this.replica.errors.length;
    this.emitted = []; this.reconnect = false;
    this.steps.push({ ...step, expect } as Step);
  }
  at(ms: number) { this.clock = ms; this.steps.push({ clock: ms }); return this; }
  connect() { this.replica.connected(this.send); this.record({ connect: true }); return this; }
  disconnect() { if (this.ws) { this.hub.close(this.ws); this.ws = null; } this.up = []; this.inbox = []; this.replica.disconnected(); this.record({ disconnect: true }); return this; }
  write(...stmts: Array<{ sql: string; params?: any[] }>) { this.replica.write(() => { for (const s of stmts) this.replica.db.run(s.sql, s.params ?? []); }); this.record({ write: stmts }); return this; }
  addSub(sub: Sub) { this.replica.addSub(sub); this.record({ addSub: sub }); return this; }
  removeSub(id: string) { this.replica.removeSub(id); this.record({ removeSub: id }); return this; }
  extend(id: string, more?: number) { this.replica.extend(id, more); this.record({ extend: { id, ...(more !== undefined ? { more } : {}) } }); return this; }
  shrink(id: string, n: number) { this.replica.shrink(id, n); this.record({ shrink: { id, n } }); return this; }
  pin(id: string, on = true) { this.replica.pin(id, on); this.record({ pin: { id, on } }); return this; }
  /** the transport: forward what the client sent to the hub (the hub's answers wait in the inbox) */
  toHub() {
    if (!this.ws) { this.ws = this.hub.connect(this.principal); this.ws.onFrame = (f) => this.inbox.push(f); }
    const frames = this.up; this.up = [];
    for (const f of frames) this.hub.send(this.ws, f);
    return this;
  }
  /** deliver hub frames to the client, one recorded step each */
  deliver(n = Infinity, filter?: (f: any) => boolean) {
    const take: any[] = [];
    for (let i = 0; i < this.inbox.length && take.length < n; i++) if (!filter || filter(this.inbox[i])) take.push(this.inbox.splice(i--, 1)[0]);
    for (const f of take) { this.replica.receive(JSON.stringify(f)); this.record({ recv: f }); }
    return this;
  }
  /** drop what the hub sent without delivering it (a lost frame) */
  lose(filter: (f: any) => boolean) { this.inbox = this.inbox.filter((f) => !filter(f)); return this; }
  peek() { return [...this.inbox]; }
  vector(name: string, about: string): ClientVector { return { name, about, clientId: this.clientId, now: START, uuids: this.uuids, subs: this.subs, tables: this.tables, steps: this.steps }; }
}
/** another device acting on the same hub (not recorded) */
function other(hub: TestHub, principal: Principal, clientId: string, subs = SUBS) {
  const r = new Rec(hub, principal, clientId, subs);
  r.connect().toHub().deliver();
  return r;
}
const sync = (r: Rec) => { r.toHub().deliver(); r.toHub().deliver(); return r; };
const hubWith = (limits: Record<string, number> = {}) => createTestHub(() => hubConfig(limits), { deterministic: true, start: START });
const seed = (hub: TestHub, ...stmts: Array<{ sql: string; params?: any[] }>) => hub.core.ingest({ statements: stmts });

export function clientVectors(): ClientVector[] {
  const out: ClientVector[] = [];

  { // 1. first connect: hello without a cursor, snapshot, rows appear
    const hub = hubWith();
    seed(hub, ins(`INSERT INTO list(id, owner_id, name) VALUES (?, ?, ?)`, "l1", "alice", "Groceries"), ins(`INSERT INTO list(id, owner_id, name) VALUES (?, ?, ?)`, "l2", "bob", "Bob's list"), ins(`INSERT INTO task(id, list_id, owner_id, title, qty) VALUES (?, ?, ?, ?, ?)`, "t1", "l1", "alice", "milk", 2), ins(`INSERT INTO audit(id, what) VALUES (?, ?)`, "a1", "server only"));
    const r = new Rec(hub, alice, "dev-a", SUBS);
    r.connect().toHub().deliver();
    out.push(r.vector("first-connect-snapshot", "A new device says hello with no cursor and every wanted slice; the hub answers with one snapshot of what this user may read (bob's list and the server-only audit table never arrive)."));
  }
  { // 2. snapshot in several frames
    const hub = hubWith({ snapshotChunk: 3 });
    seed(hub, ...Array.from({ length: 7 }, (_, i) => ins(`INSERT INTO list(id, owner_id, name) VALUES (?, ?, ?)`, `l${i + 1}`, "alice", `List ${i + 1}`)));
    const r = new Rec(hub, alice, "dev-a", [{ id: "lists", table: "list" }], ["list"]);
    r.connect().toHub().deliver();
    out.push(r.vector("snapshot-in-chunks", "A snapshot of 7 rows arrives as three frames (3, 3, 1; `done` only on the last). Rows are applied when the last chunk arrives, not before."));
  }
  { // 3. a write, its ack, and the fan-out of the same commit
    const hub = hubWith();
    const r = new Rec(hub, alice, "dev-a", SUBS);
    r.connect().toHub().deliver();
    r.at(START + 1000).write(ins(`INSERT INTO list(id, owner_id, name) VALUES (?, ?, ?)`, "l1", "alice", "Groceries"));
    r.toHub().deliver();
    r.write(ins(`UPDATE list SET name = ? WHERE id = ?`, "Groceries (weekly)", "l1"), ins(`UPDATE list SET archived = 1 WHERE id = 'l1'`));
    r.toHub().deliver();
    out.push(r.vector("write-and-ack", "An insert is applied locally at once and sent as one `write` frame (full row, base null); the hub answers with a `change` that carries the ack, whose row version the client stores. A later update of the same row sends only the changed columns with the stored version as `base`; two statements in one local transaction are one batch."));
  }
  { // 4. offline writes, chained, sent after the delta
    const hub = hubWith();
    seed(hub, ins(`INSERT INTO list(id, owner_id, name) VALUES (?, ?, ?)`, "l1", "alice", "Groceries"));
    const r = new Rec(hub, alice, "dev-a", SUBS);
    r.connect().toHub().deliver();
    r.disconnect();
    r.at(START + 5000).write(ins(`UPDATE list SET name = 'one' WHERE id = 'l1'`));
    r.at(START + 6000).write(ins(`UPDATE list SET name = 'two' WHERE id = 'l1'`), ins(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1', 'l1', 'alice', 'milk')`));
    const o = other(hub, alice, "dev-b");
    o.write(ins(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t9', 'l1', 'alice', 'bread')`)); o.toHub();
    r.connect().toHub().deliver(); r.toHub().deliver();
    out.push(r.vector("offline-writes-chained", "Two batches are written offline on the same row. On reconnect hello carries the cursor; the hub answers with a delta (here: another device's task). Only then are the pending batches sent, in order, the second with `after` = the first batch id instead of a base version."));
  }
  { // 5. rejected: the row moved
    const hub = hubWith();
    seed(hub, ins(`INSERT INTO list(id, owner_id, name) VALUES (?, ?, ?)`, "l1", "alice", "Groceries"));
    const r = new Rec(hub, alice, "dev-a", SUBS);
    r.connect().toHub().deliver();
    r.disconnect();
    r.at(START + 1000).write(ins(`UPDATE list SET name = 'mine' WHERE id = 'l1'`));
    const o = other(hub, alice, "dev-b");
    o.write(ins(`UPDATE list SET name = 'theirs' WHERE id = 'l1'`)); o.toHub();
    r.connect().toHub();
    r.deliver(Infinity, (f) => f.t === "sync");     // the delta: the server's change shows under my pending edit
    r.toHub();
    r.deliver(Infinity, (f) => f.t === "ack");       // refused (stale_base): my edit is rolled back
    r.deliver();                                      // the conflict log row (my own) arrives
    out.push(r.vector("rejected-stale-base", "The row moved on the hub while this device was offline. The delta shows the server's name; the pending write is sent with its old base and refused (`ack` ok:false, reason stale_base, conflict id). The device rolls the edit back, records the rejection with the ops it attempted, and receives its own conflict-log row as an ordinary change."));
  }
  { // 6. last-write-wins table merges columns
    const hub = hubWith();
    seed(hub, ins(`INSERT INTO note(id, owner_id, body, color) VALUES (?, ?, ?, ?)`, "n1", "alice", "hello", "red"));
    const r = new Rec(hub, alice, "dev-a", SUBS);
    r.connect().toHub().deliver();
    r.disconnect();
    r.at(START + 1000).write(ins(`UPDATE note SET body = 'edited offline' WHERE id = 'n1'`));
    const o = other(hub, alice, "dev-b");
    o.write(ins(`UPDATE note SET color = 'blue' WHERE id = 'n1'`)); o.toHub();
    r.connect().toHub().deliver(Infinity, (f) => f.t === "sync");
    r.toHub().deliver();
    out.push(r.vector("rebase-and-lww-merge", "A table with the last-write-wins rule: the server changed `color` while this device edited `body` offline. After the delta the local row shows both (server state with my pending edit replayed on top); the write is accepted and the final row has both changes."));
  }
  { // 7. rows leave the slice
    const hub = hubWith();
    seed(hub, ins(`INSERT INTO list(id, owner_id, name) VALUES ('l1','alice','L')`), ins(`INSERT INTO task(id, list_id, owner_id, title, assignee) VALUES ('t1','l1','alice','a','alice')`), ins(`INSERT INTO task(id, list_id, owner_id, title, assignee) VALUES ('t2','l1','alice','b','alice')`));
    const subs: Sub[] = [{ id: "mine", table: "task", where: { f: "assignee", op: "=", v: "alice" } }];
    const r = new Rec(hub, alice, "dev-a", subs, ["task"]);
    r.connect().toHub().deliver();
    const o = other(hub, alice, "dev-b", [{ id: "tasks", table: "task" }, { id: "lists", table: "list" }]);
    o.write(ins(`UPDATE task SET assignee = 'bob' WHERE id = 't1'`)); o.toHub();
    r.deliver();
    o.write(ins(`DELETE FROM task WHERE id = 't2'`)); o.toHub();
    r.deliver();
    out.push(r.vector("rows-leave-the-slice", "A shape `task WHERE assignee = 'alice'`. When a row stops matching, or is deleted, the hub sends the row with `d: null` and the device removes it. The hub never sends a delete tombstone for rows a device was never allowed to see."));
  }
  { // 8. lazy slices
    const hub = hubWith();
    seed(hub, ins(`INSERT INTO list(id, owner_id, name) VALUES ('l1','alice','L1')`), ins(`INSERT INTO list(id, owner_id, name) VALUES ('l2','alice','L2')`), ins(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1','l1','alice','a')`), ins(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t2','l2','alice','b')`));
    const r = new Rec(hub, alice, "dev-a", [{ id: "lists", table: "list" }], ["list", "task"]);
    r.connect().toHub().deliver();
    const slice: Sub = { id: "tasks:l2", table: "task", where: { f: "list_id", op: "=", v: "l2" } };
    r.addSub(slice).toHub().deliver();
    r.removeSub("tasks:l2").toHub();
    out.push(r.vector("lazy-slice-add-and-drop", "A slice added while live is requested with a `sub` frame and answered with a `subsync` snapshot. Dropping it sends `unsub`; its rows leave the local database at once (no rows with pending local writes are dropped)."));
  }
  { // 9. a gap in the change stream
    const hub = hubWith();
    const r = new Rec(hub, alice, "dev-a", SUBS);
    r.connect().toHub().deliver();
    const o = other(hub, alice, "dev-b");
    o.write(ins(`INSERT INTO list(id, owner_id, name) VALUES ('l1','alice','one')`)); o.toHub();
    r.lose((f) => f.t === "change");
    o.write(ins(`INSERT INTO list(id, owner_id, name) VALUES ('l2','alice','two')`)); o.toHub();
    r.deliver();
    out.push(r.vector("gap-triggers-reconnect", "A `change` frame arrives with seq N+2 when the device has N: a frame was lost. The device applies nothing and asks its transport to reconnect (the next hello carries its cursor and the delta repairs the gap). Frames with seq <= its cursor are ignored."));
  }
  { // 10. the hub's history was reset
    const hub = hubWith();
    seed(hub, ins(`INSERT INTO list(id, owner_id, name) VALUES ('l1','alice','before restore')`));
    const r = new Rec(hub, alice, "dev-a", SUBS);
    r.connect().toHub().deliver();
    r.disconnect();
    r.at(START + 1000).write(ins(`INSERT INTO list(id, owner_id, name) VALUES ('mine','alice','written offline')`));
    hub.db.run(`DELETE FROM list`); hub.db.run(`UPDATE _dd_meta SET v = 'restored-epoch' WHERE k = 'epoch'`); hub.restart();
    seed(hub, ins(`INSERT INTO list(id, owner_id, name) VALUES ('l9','alice','after restore')`));
    r.connect().toHub().deliver(); r.toHub().deliver();
    out.push(r.vector("epoch-change-resets-the-replica", "The hub's data was restored from a backup (new epoch). Hello's epoch no longer matches: the answer is a snapshot with `reset: true`. The device drops everything it had synced, loads the snapshot, then replays its pending write on top and sends it."));
  }
  { // 11. delete
    const hub = hubWith();
    seed(hub, ins(`INSERT INTO list(id, owner_id, name) VALUES ('l1','alice','L')`), ins(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1','l1','alice','a')`));
    const r = new Rec(hub, alice, "dev-a", SUBS);
    r.connect().toHub().deliver();
    r.write(ins(`DELETE FROM list WHERE id = 'l1'`));
    r.toHub().deliver();
    out.push(r.vector("delete-cascades-from-the-hub", "A delete is a `d` op with the row's version as base. The hub's foreign key cascade deletes the task too; the device receives the cascaded removal as an ordinary change (it never runs foreign keys itself)."));
  }
  { // 12. server-side constraint refusal and its error classification
    const hub = hubWith();
    seed(hub, ins(`INSERT INTO list(id, owner_id, name) VALUES ('l1','alice','L')`), ins(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1','l1','alice','milk')`));
    const r = new Rec(hub, alice, "dev-a", [{ id: "lists", table: "list" }], ["list", "task"]);
    r.connect().toHub().deliver();
    r.write(ins(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t2','l1','alice','milk')`));  // the duplicate is in a slice this device does not hold
    r.toHub().deliver();
    out.push(r.vector("constraint-violation-the-device-could-not-see", "The device holds only the lists, so its local copy cannot know that `milk` already exists on that list. The hub's UNIQUE constraint refuses the batch (reason `unique`) and the device rolls the insert back."));
  }
  return out;
}

// ---- hub transcripts -------------------------------------------------------------------------------------------------------------
function hubVectors(): HubVector[] {
  const out: HubVector[] = [];
  const mk = (name: string, about: string, limits: Record<string, number> | undefined, seedStmts: any[] | undefined, script: (s: Script) => void): void => {
    const s = new Script();
    script(s);
    out.push({ name, about, ...(limits ? { limits } : {}), ...(seedStmts ? { seed: seedStmts } : {}), steps: s.steps as any });
  };
  class Script {
    steps: Array<Omit<HubStep, "expect">> = [];
    connect(name: string, principal: Principal) { this.steps.push({ connect: name, principal }); return this; }
    send(name: string, frame: any) { this.steps.push({ send: name, frame }); return this; }
    sendRaw(name: string, text: string) { this.steps.push({ sendRaw: name, text }); return this; }
    close(name: string) { this.steps.push({ close: name }); return this; }
    ingest(stmts: any[], key?: string) { this.steps.push({ ingest: { ...(key ? { key } : {}), statements: stmts } }); return this; }
    restart(tamperEpoch = false) { this.steps.push({ restart: true, ...(tamperEpoch ? { tamperEpoch } : {}) }); return this; }
    clock(ms: number) { this.steps.push({ clock: ms }); return this; }
  }
  const hello = (o: Record<string, unknown> = {}) => ({ t: "hello", v: 1, clientId: "c1", schema: 0, lastSeq: null, epoch: null, subs: [{ id: "lists", table: "list" }, { id: "tasks", table: "task" }, { id: "conflicts", table: "dd_conflict" }], ...o });
  const write = (id: string, ops: any[], at = START) => ({ t: "write", id, at, ops });
  const L = (id: string, owner: string, name: string) => ({ sql: `INSERT INTO list(id, owner_id, name) VALUES (?, ?, ?)`, params: [id, owner, name] });

  mk("hello-snapshot-respects-read-policy", "Hello without a cursor gets a snapshot of each slice, filtered by the read policy of THIS principal (alice sees her lists, bob his, the admin all). Every row carries `v`, the commit seq that last changed it.", undefined, [L("l1", "alice", "A"), L("l2", "bob", "B")], (s) => s.connect("A", alice).send("A", hello()).connect("B", bob).send("B", hello()).connect("R", root).send("R", hello()));
  mk("write-fan-out-and-ack", "A write is applied in one commit with one seq. The writer receives the commit with `ack`; other sockets receive only the rows that concern THEIR slices (bob's socket gets nothing for alice's list).", undefined, undefined,
    (s) => s.connect("A", alice).send("A", hello()).connect("A2", alice).send("A2", hello()).connect("B", bob).send("B", hello())
      .send("A", write("b1", [{ t: "list", k: "l1", o: "i", row: { id: "l1", owner_id: "alice", name: "Groceries", archived: 0 }, base: null }])));
  mk("duplicate-batch-is-acknowledged-again", "Sending the same (clientId, batch id) twice applies it once: the second answer is an ack with `duplicate: true` and the original seq. Reconnecting clients resend unacknowledged batches, so this is the idempotency guarantee.", undefined, undefined,
    (s) => s.connect("A", alice).send("A", hello()).send("A", write("b1", [{ t: "list", k: "l1", o: "i", row: { id: "l1", owner_id: "alice", name: "once", archived: 0 }, base: null }]))
      .close("A").connect("A", alice).send("A", hello({ lastSeq: 1, epoch: "id-0001" })).send("A", write("b1", [{ t: "list", k: "l1", o: "i", row: { id: "l1", owner_id: "alice", name: "once", archived: 0 }, base: null }])));
  mk("refusals-are-logged-and-classified", "Each refusal is an `ack` with ok:false, a `reason` and, for conflicts, a conflict-log id; the log row is a normal change to `dd_conflict`. Reasons covered: stale_base (the row moved), policy (twice: a rule said no; an onWrite hook threw), unique, check, not_found (also what a row the principal may not read looks like), forbidden (server-only table).", undefined,
    [L("l1", "alice", "A"), { sql: `INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1','l1','alice','milk')` }],
    (s) => s.connect("A", alice).send("A", hello({ subs: [{ id: "lists", table: "list" }, { id: "tasks", table: "task" }, { id: "conflicts", table: "dd_conflict" }] }))
      .ingest([{ sql: `UPDATE list SET name = 'moved' WHERE id = 'l1'` }])
      .send("A", write("r1", [{ t: "list", k: "l1", o: "u", set: { name: "late" }, base: 1 }]))
      .send("A", write("r2", [{ t: "task", k: "t3", o: "i", row: { id: "t3", list_id: "l1", owner_id: "bob", title: "not mine", done: 0, assignee: null, qty: 0 }, base: null }]))
      .send("A", write("r3", [{ t: "task", k: "t2", o: "i", row: { id: "t2", list_id: "l1", owner_id: "alice", title: "milk", done: 0, assignee: null, qty: 0 }, base: null }]))
      .send("A", write("r4", [{ t: "task", k: "t1", o: "u", set: { qty: -1 }, base: 1 }]))
      .send("A", write("r5", [{ t: "list", k: "nope", o: "u", set: { name: "x" }, base: 1 }]))
      .send("A", write("r6", [{ t: "audit", k: "a1", o: "i", row: { id: "a1", what: "x" }, base: null }]))
      .send("A", write("r7", [{ t: "task", k: "t4", o: "i", row: { id: "t4", list_id: "l1", owner_id: "alice", title: "boom", done: 0, assignee: null, qty: 0 }, base: null }])));
  mk("shapes-and-subscription-errors", "`sub` adds a slice (answered by `subsync`), `unsub` drops it. A slice the principal may not have is answered with `suberr` and a code: not_synced (no read rule), unknown_table, bad_predicate, unknown_column, too_many_subs.", { maxSubs: 3 }, [L("l1", "alice", "A"), L("l2", "alice", "B")],
    (s) => s.connect("A", alice).send("A", hello({ subs: [] }))
      .send("A", { t: "sub", sub: { id: "one", table: "list", where: { f: "name", op: "=", v: "A" } } })
      .send("A", { t: "sub", sub: { id: "audit", table: "audit" } })
      .send("A", { t: "sub", sub: { id: "nope", table: "nonexistent" } })
      .send("A", { t: "sub", sub: { id: "col", table: "list", where: { f: "no_such_column", op: "=", v: 1 } } })
      .send("A", { t: "sub", sub: { id: "two", table: "task" } })
      .send("A", { t: "sub", sub: { id: "three", table: "note" } })
      .send("A", { t: "sub", sub: { id: "four", table: "list" } })
      .send("A", { t: "unsub", id: "one" }));
  mk("delta-after-reconnect", "Hello with the previous cursor and epoch gets a delta: the rows changed since, as complete states (`d` null for rows that left the slice or were deleted). Changes the client was not allowed to read never appear.", undefined, [L("l1", "alice", "A"), L("l2", "bob", "B")],
    (s) => s.connect("A", alice).send("A", hello()).close("A")
      .ingest([{ sql: `UPDATE list SET name = 'A2' WHERE id = 'l1'` }, { sql: `UPDATE list SET name = 'B2' WHERE id = 'l2'` }])
      .ingest([{ sql: `DELETE FROM list WHERE id = 'l1'` }])
      .connect("A", alice).send("A", hello({ lastSeq: 1, epoch: "id-0001" })));
  mk("hello-gates", "Hello is checked before anything is sent: an unsupported protocol version closes with 4400; a client whose schema is AHEAD of the hub closes with 4402 (the hub has not deployed it yet); no hello within the first frame closes with 1003; garbage is refused.", undefined, undefined,
    (s) => s.connect("A", alice).send("A", hello({ v: 99 }))
      .connect("B", alice).send("B", hello({ schema: 7 }))
      .connect("C", alice).send("C", write("early", []))
      .connect("D", alice).sendRaw("D", "not json"));
  mk("epoch-mismatch-resets", "A hello whose epoch is not the hub's (the hub was restored or rebuilt) gets a snapshot with `reset: true` instead of a delta, whatever its cursor says.", undefined, [L("l1", "alice", "A")],
    (s) => s.connect("A", alice).send("A", hello()).close("A").restart(true).connect("A", alice).send("A", hello({ lastSeq: 1, epoch: "id-0001" })));
  mk("conflict-log-visibility", "The writer sees their own conflict-log entries; an admin sees everyone's; a third user sees none. The log never contains a row the writer could not have read (`current` is null for rows outside their read policy).", undefined, [L("l1", "bob", "bob's list")],
    (s) => s.connect("A", alice).send("A", hello()).connect("B", bob).send("B", hello()).connect("R", root).send("R", hello())
      .send("A", write("c1", [{ t: "list", k: "l1", o: "u", set: { name: "hijack" }, base: 1 }])));
  mk("too-large-and-bad-values", "Limits are enforced per batch: more ops than `maxOpsPerBatch` is refused as too_large; values must be JSON scalars (an object where a scalar belongs is bad_value).", { maxOpsPerBatch: 2 }, undefined,
    (s) => s.connect("A", alice).send("A", hello())
      .send("A", write("big", [1, 2, 3].map((i) => ({ t: "list", k: `l${i}`, o: "i", row: { id: `l${i}`, owner_id: "alice", name: "x", archived: 0 }, base: null }))))
      .send("A", write("odd", [{ t: "list", k: "l1", o: "i", row: { id: "l1", owner_id: "alice", name: { not: "a scalar" }, archived: 0 }, base: null }])));
  return out;
}

/** record the transcripts: replay each script against the real hub once, writing down what every socket received */
function recordHub(vectors: HubVector[], config: (limits: Record<string, number>) => HubConfig = hubConfig): HubVector[] {
  return vectors.map((v) => {
    const hub = createTestHub(() => config(v.limits ?? {}), { deterministic: true, start: START });
    if (v.seed) hub.core.ingest({ statements: v.seed });
    const socks = new Map<string, FakeSocket>();
    const take = () => { const o: Record<string, { frames: any[]; closed?: { code: number } }> = {}; for (const [n, ws] of socks) { const frames = ws.take(); const closed = ws.closed; ws.closed = null; if (frames.length || closed) o[n] = { frames, ...(closed ? { closed: { code: closed.code } } : {}) }; } return o; };
    return { ...v, steps: v.steps.map((s: any) => {
      if ("clock" in s) { hub.clock.now = s.clock; return s; }
      take();
      if ("connect" in s) socks.set(s.connect, hub.connect(s.principal));
      else if ("send" in s) hub.send(socks.get(s.send)!, s.frame);
      else if ("sendRaw" in s) hub.send(socks.get(s.sendRaw)!, s.text);
      else if ("close" in s) hub.close(socks.get(s.close)!);
      else if ("ingest" in s) hub.core.ingest(s.ingest);
      else if ("restart" in s) { if (s.tamperEpoch) hub.db.run(`UPDATE _dd_meta SET v = 'epoch-after-restore' WHERE k = 'epoch'`); hub.restart(); }
      return { ...s, expect: take() };
    }) } as HubVector;
  });
}

export function buildAll(): { client: ClientFile; hub: HubFile; migrations: unknown; windowClient: ClientFile; windowHub: HubFile; mailMigrations: unknown } {
  return {
    mailMigrations: { version: 1, about: "The client schema the window vectors run on: the migrations `deltadb generate` produced for examples/mail-proving-ground (statements, capture statements, hashes). Includes an FTS5 virtual table and its triggers: the runner needs SQLite built with FTS5.", migrations: mailMigrations },
    windowClient: { version: 1, migrations: "mail.migrations.json", vectors: windowClientVectors() },
    windowHub: { version: 1, config: "examples/mail-proving-ground (rules: rules.ts)", start: START, vectors: recordHub(windowHubVectors(), windowHubConfig) },
    migrations: { version: 1, about: "The client schema the vectors run on: the migrations `deltadb generate` produced for tests/fixtures/todo (statements, capture statements, hashes). A client applies them in order, then runs its own system DDL.", migrations },
    client: { version: 1, migrations: "todo.migrations.json", vectors: clientVectors() },
    hub: { version: 1, config: "tests/fixtures/todo (rules: tests/fixtures/todo/rules.ts)", start: START, vectors: recordHub(hubVectors()) },
  };
}

if (import.meta.main) {
  const all = buildAll();
  const w = (f: string, o: unknown) => writeFileSync(dir + f, JSON.stringify(o, null, 1) + "\n");
  w("todo.migrations.json", all.migrations);
  w("client.json", all.client);
  w("hub.json", all.hub);
  w("mail.migrations.json", all.mailMigrations);
  w("window-client.json", all.windowClient);
  w("window-hub.json", all.windowHub);
  console.log(`wrote ${all.client.vectors.length} client vectors and ${all.hub.vectors.length} hub vectors to conformance/frames/`);
}
void bob;
