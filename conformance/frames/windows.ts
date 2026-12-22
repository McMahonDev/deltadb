/**
 * Frame vectors for WINDOWS (PROTOCOL 7.2): a client holding the newest rows of an order, and the hub serving it. The schema is the mail
 * proving ground's (`mail.migrations.json`), the data a dozen invented messages. Same format as client.json / hub.json (PROTOCOL 12.1).
 */
import type { Sub } from "../../src/core/protocol.ts";
import type { Principal } from "../../src/server/core.ts";
import { createTestHub, type FakeSocket, type TestHub } from "../../src/server/testing.ts";
import { migrations } from "../../examples/mail-proving-ground/generated/mail.ts";
import { mailConfig } from "../../examples/mail-proving-ground/config.ts";
import type { ClientVector, HubStep, HubVector } from "./runner.ts";
import { Rec, START } from "./build.ts";

const casey: Principal = { userId: "casey", role: "owner" };
export const windowHubConfig = (limits: Record<string, number> = {}) => mailConfig({ limits });
const hubWith = (limits: Record<string, number> = {}) => createTestHub(() => windowHubConfig(limits), { deterministic: true, start: START });

const MSG = (id: string, date: number, box = "box1", role = "inbox") => ({
  sql: `INSERT INTO message(id, account_id, mailbox_id, role, uid, thread_id, subject, date) VALUES (?, 'a', ?, ?, ?, ?, ?, ?)`,
  params: [id, box, role, Number(id.slice(1)), `t-${id}`, `subject ${id}`, date],
});
const BOXES = [
  { sql: `INSERT INTO mailbox(id, account_id, name, role) VALUES ('box1', 'a', 'Inbox', 'inbox')`, params: [] },
  { sql: `INSERT INTO mailbox(id, account_id, name, role) VALUES ('box2', 'a', 'Archive', 'archive')`, params: [] },
];
/** m01..m10 in box1 at dates 100..1000, m11 and m12 in box2 */
const SEED = [...BOXES, ...Array.from({ length: 10 }, (_, i) => MSG(`m${String(i + 1).padStart(2, "0")}`, (i + 1) * 100)), MSG("m11", 1100, "box2", "archive"), MSG("m12", 1200, "box2", "archive")];
const inbox = (limit = 4, extra: Record<string, unknown> = {}): Sub => ({ id: "inbox", table: "message", where: { f: "mailbox_id", op: "=", v: "box1" }, window: { order: "date", dir: "desc", limit, ...extra } });
const TABLES = ["message"];

const mk = (hub: TestHub, subs: Sub[], id = "dev-a") => new Rec(hub, casey, id, subs, TABLES, migrations);
const seedHub = (stmts = SEED, limits: Record<string, number> = {}) => { const hub = hubWith(limits); hub.core.ingest({ statements: stmts }); return hub; };
const sync = (r: Rec) => { r.toHub().deliver(); r.toHub().deliver(); return r; };

export function windowClientVectors(): ClientVector[] {
  const out: ClientVector[] = [];
  const done = (r: Rec, name: string, about: string) => out.push(r.vector(name, about));

  { const hub = seedHub(); const r = mk(hub, [inbox()]);
    r.connect().toHub().deliver();
    done(r, "window-opens-and-reports-its-bound", "A window is a slice with an order and a size. The hello carries it WITHOUT a bound; the snapshot answers with the newest 4 rows of the folder (m10..m07), and on its last frame `wins` says where the window now ends (`bound` is the key of m07) and how many rows lie beyond it. The rows of the other folder are not held."); }

  { const hub = seedHub(); const r = mk(hub, [inbox(4, { slack: 1 })]);
    r.connect().toHub().deliver();
    hub.core.ingest({ statements: [MSG("m13", 1300)] });
    r.toHub().deliver();
    hub.core.ingest({ statements: [{ sql: `UPDATE message SET mailbox_id = 'box2', role = 'archive' WHERE id = 'm13'`, params: [] }] });
    r.toHub().deliver();
    done(r, "window-live-enter-and-leave", "A new message newer than everything enters the window (the window holds 5, one more than its size: within the slack, nothing is trimmed); when it is moved to another folder the hub sends `d: null` and the row leaves."); }

  { const hub = seedHub(); const r = mk(hub, [inbox(4, { slack: 1 })]);
    r.connect().toHub().deliver();
    hub.core.ingest({ statements: [MSG("m13", 1300), MSG("m14", 1400), MSG("m15", 1500)] });
    r.toHub().deliver();
    r.toHub().deliver();
    hub.core.ingest({ statements: [MSG("m00", 50)] });   // older than the narrowed window: the hub no longer sends it
    r.toHub().deliver();
    done(r, "window-grows-then-trims-and-sends-the-new-bound", "Three arrivals make the window hold 7 rows, more than its size 4 plus the slack (1). The client narrows the window to its 4 newest rows, deletes the other three and sends `rebound` with the key of its new last row. A message older than that bound arrives afterwards and the hub does not send it."); }

  { const hub = seedHub(); const r = mk(hub, [inbox(4)]);
    r.connect().toHub().deliver();
    hub.core.ingest({ statements: [{ sql: `UPDATE message SET mailbox_id = 'box2', role = 'archive' WHERE id = 'm09'`, params: [] }] });
    r.toHub().deliver();
    sync(r);
    done(r, "window-refills-what-left", "A message leaves the window (it was archived on another device): the client now holds 3 of its 4 and more exist beyond the bound, so it sends `extend` for exactly 1 row; the answer is a `subsync` with the next row, the new bound and the new remaining."); }

  { const hub = seedHub(); const r = mk(hub, [inbox(4)]);
    r.connect().toHub().deliver();
    r.extend("inbox", 3); sync(r);
    r.extend("inbox", 3); sync(r);
    done(r, "window-scroll-back-extends-to-the-end", "The app scrolls back: `extend` of 3 sends `{t: extend, more: 3}`, the answer brings the next 3 rows and moves the bound. The second `extend` finds only 3 rows left: fewer than asked means the end of the data, so the bound is `null` (complete)."); }

  { const hub = seedHub(); const r = mk(hub, [inbox(4)]);
    r.connect().toHub().deliver();
    r.disconnect();
    hub.core.ingest({ statements: [MSG("m13", 1300), { sql: `UPDATE message SET subject = 'edited' WHERE id = 'm08'`, params: [] }, { sql: `UPDATE message SET mailbox_id = 'box2', role = 'archive' WHERE id = 'm07'`, params: [] }] });
    r.connect(); sync(r); sync(r);
    done(r, "window-reconnect-resumes-with-the-bound", "After a disconnect the hello lists the window WITH the bound the client holds, so the hub serves the same range: a delta that carries the arrival, the edit and the departure (the row that left the window comes as `d: null`), and `wins` with the same bound and a fresh `remaining`. The client then refills the gap."); }

  { const hub = seedHub(); const r = mk(hub, [inbox(8)]);
    r.connect().toHub().deliver();
    r.disconnect();
    r.at(START + 5000).write({ sql: `UPDATE message SET flagged = 1 WHERE id = 'm04'`, params: [] });
    r.shrink("inbox", 3);
    r.connect(); sync(r); sync(r);
    done(r, "window-shrink-keeps-a-row-with-a-pending-write", "Offline, the user flags a message and the app shrinks the window to 3 rows. Rows beyond the new bound are deleted, except the one with a pending write. On reconnect the hello carries the narrower bound; once the hub acknowledged the write the row is outside the window and leaves, and the flag was not lost on the hub."); }

  { const hub = seedHub(); const r = mk(hub, [inbox(3, { page: 3 })]);
    r.connect().toHub().deliver();
    r.pin("inbox", true); sync(r); sync(r); sync(r);
    done(r, "window-pinned-pages-until-complete", "Keep everything: a pinned window asks for one page (3 rows) at a time, as soon as the previous answer arrived, until the hub says the bound is `null`. The window is then complete: every matching row is held."); }
  return out;
}

export function windowHubVectors(): HubVector[] {
  const out: HubVector[] = [];
  class Script {
    steps: Array<Omit<HubStep, "expect">> = [];
    connect(name: string, principal: Principal = casey) { this.steps.push({ connect: name, principal }); return this; }
    send(name: string, frame: any) { this.steps.push({ send: name, frame }); return this; }
    close(name: string) { this.steps.push({ close: name }); return this; }
    ingest(stmts: any[]) { this.steps.push({ ingest: { statements: stmts } }); return this; }
    restart(tamperEpoch = false) { this.steps.push({ restart: true, ...(tamperEpoch ? { tamperEpoch } : {}) }); return this; }
    clock(ms: number) { this.steps.push({ clock: ms }); return this; }
  }
  const mkv = (name: string, about: string, limits: Record<string, number> | undefined, script: (s: Script) => void) => { const s = new Script(); script(s); out.push({ name, about, ...(limits ? { limits } : {}), seed: SEED, steps: s.steps as any }); };
  const hello = (subs: Sub[], o: Record<string, unknown> = {}) => ({ t: "hello", v: 1, clientId: "c1", schema: 1, lastSeq: null, epoch: null, subs, ...o });
  const move = (id: string, box: string, role: string) => ({ sql: `UPDATE message SET mailbox_id = '${box}', role = '${role}' WHERE id = '${id}'`, params: [] });

  mkv("window-open-resolves-the-bound", "A hello with a window and no bound: the hub reads the first `limit` rows of the order (`date` descending, ties by primary key), takes the key of the last as the bound and reports it with `remaining` on the last frame of the snapshot. A second window in the same hello that holds fewer rows than asked is `bound: null` (complete).", undefined,
    (s) => s.connect("A").send("A", hello([inbox(4), { id: "archive", table: "message", where: { f: "mailbox_id", op: "=", v: "box2" }, window: { order: "date", dir: "desc", limit: 50 } }])));

  mkv("window-extend-and-rebound", "`extend` returns the next rows beyond the stored bound in a `subsync` with the new bound and `remaining`; `rebound` narrows the stored bound (no answer) and from then on a change beyond it is not sent; a bound that would WIDEN the window is refused.", undefined,
    (s) => s.connect("A").send("A", hello([inbox(4)]))
      .send("A", { t: "extend", id: "inbox", more: 3 })
      .send("A", { t: "rebound", id: "inbox", bound: { s: 800, i: "m08" } })
      .ingest([MSG("m13", 1300), MSG("m00", 50), { sql: `UPDATE message SET subject = 'seen' WHERE id = 'm08'`, params: [] }, { sql: `UPDATE message SET subject = 'unseen' WHERE id = 'm07'`, params: [] }])
      .send("A", { t: "rebound", id: "inbox", bound: { s: 100, i: "m01" } }));

  mkv("window-membership-is-per-row", "Membership is decided per changed row from its old and new image: a newer row enters, a row moved to another folder leaves (`d: null`), a row whose order value changes across the bound moves in or out, and an older row is not sent.", undefined,
    (s) => s.connect("A").send("A", hello([inbox(4)]))
      .ingest([MSG("m13", 1300)])
      .ingest([move("m13", "box2", "archive")])
      .ingest([{ sql: `UPDATE message SET date = 50 WHERE id = 'm10'`, params: [] }])
      .ingest([{ sql: `UPDATE message SET date = 950 WHERE id = 'm01'`, params: [] }]));

  mkv("window-refusals", "A window nothing indexes (`no_index`), a size over `maxWindowRows` (`limit_too_large`), an order column that does not exist or a size that is not a positive integer (`bad_window`), `extend` and `rebound` for a window the socket does not have (`unknown_sub`), a malformed `extend` (`bad_window`), and more than the burst of `extend` frames (`rate_limited`; `extendsPerSecond` is 1 here, so the burst is 2).", { maxWindowRows: 20, extendsPerSecond: 1 },
    (s) => s.connect("A").send("A", hello([inbox(4)]))
      .send("A", { t: "sub", sub: { id: "w1", table: "message", where: { f: "mailbox_id", op: "=", v: "box1" }, window: { order: "subject", limit: 3 } } })
      .send("A", { t: "sub", sub: { id: "w2", table: "message", window: { order: "date", dir: "desc", limit: 21 } } })
      .send("A", { t: "sub", sub: { id: "w3", table: "message", window: { order: "nope", limit: 3 } } })
      .send("A", { t: "sub", sub: { id: "w4", table: "message", window: { order: "date", limit: 0 } } })
      .send("A", { t: "extend", id: "nothing", more: 3 })
      .send("A", { t: "rebound", id: "nothing", bound: { s: 1, i: "x" } })
      .send("A", { t: "extend", id: "inbox", more: -1 })
      .send("A", { t: "extend", id: "inbox", more: 1 })
      .send("A", { t: "extend", id: "inbox", more: 1 })
      .send("A", { t: "extend", id: "inbox", more: 1 }));

  mkv("window-hello-resumes-and-reset-honours-the-bound", "A hello with a cursor and the bound the client holds is answered with a delta for exactly that range plus `wins`. After the hub's epoch changed (a restore) the answer is a snapshot with `reset` that honours the bound: the same range again, not the first `limit` rows.", undefined,
    (s) => s.connect("A").send("A", hello([inbox(4)])).send("A", { t: "extend", id: "inbox", more: 2 }).close("A")
      .ingest([MSG("m13", 1300), move("m10", "box2", "archive")])
      .connect("A").send("A", hello([{ ...inbox(4), window: { order: "date", dir: "desc", limit: 4, bound: { s: 500, i: "m05" } } }], { lastSeq: 1, epoch: "id-0001" })).close("A")
      .restart(true)
      .connect("A").send("A", hello([{ ...inbox(4), window: { order: "date", dir: "desc", limit: 4, bound: { s: 500, i: "m05" } } }], { lastSeq: 2, epoch: "id-0001" })));
  return out;
}
export type { FakeSocket };
