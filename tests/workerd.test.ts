/** Integration tests against the real Durable Object runtime: local workerd (wrangler dev), or the throwaway deployed Worker when DELTADB_PROD_URL is set (tests/prod). */
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { migrations as todoMigrations } from "./fixtures/todo/generated.ts";
import { migrations as evolveMigrations } from "./fixtures/evolve/generated.ts";
import { migrations as leagueMigrations } from "../examples/benchwarmer-league/generated/league.ts";
import { generateLeague } from "../examples/benchwarmer-league/generate.ts";
import { coreSubs, draftSubs } from "../examples/benchwarmer-league/subs.ts";
import { createApp } from "../examples/benchwarmer-league/app.ts";
import { generateSport } from "../examples/benchwarmer-league/sport-generate.ts";
import { openNodeDb } from "../src/core/node.ts";
import { migrations as mailMigrations } from "../examples/mail-proving-ground/generated/mail.ts";
import { mailboxPlan, messageBatches, smallSpec } from "../examples/mail-proving-ground/generate.ts";
import { baseSubs, folder, messagesById } from "../examples/mail-proving-ground/shapes.ts";
import { connect, rpc, sleep, startHub, upgradeStatus, type Hub } from "./workerd/harness.ts";

const persist = new URL("../.tmp/workerd-state", import.meta.url).pathname;
const subs = [{ id: "lists", table: "list" }, { id: "tasks", table: "task" }, { id: "c", table: "dd_conflict" }];
const mine = (c: ReturnType<typeof connect>) => c.replica.all<any>(`SELECT id, name FROM list ORDER BY id`).map((r) => `${r.id}=${r.name}`);

describe("workerd: the hub as a Durable Object", () => {
  let hub: Hub;
  before(async () => { rmSync(persist, { recursive: true, force: true }); mkdirSync(persist, { recursive: true }); hub = await startHub({ persist }); });
  after(async () => { await hub.stop(); });

  test("two clients sync over real WebSockets: write, fan-out, offline queue, conflict log", async () => {
    const A = connect(hub.base, "todo", "s1", "alice:member", todoMigrations, subs, "A");
    const B = connect(hub.base, "todo", "s1", "alice:member", todoMigrations, subs, "B");
    const R = connect(hub.base, "todo", "s1", "root:admin", todoMigrations, subs, "R");
    for (const c of [A, B, R]) { c.start(); await c.waitFor(() => c.status === "live"); }
    A.replica.write(() => A.replica.db.run(`INSERT INTO list(id, owner_id, name) VALUES ('l1','alice','Groceries')`));
    await B.waitFor(() => mine(B).length === 1);
    await A.waitFor(() => A.replica.pendingBatches() === 0);
    assert.deepEqual(mine(B), ["l1=Groceries"]);
    // both edit the same row from the same base while B is offline: B arrives second and is rejected
    B.stop();
    A.replica.write(() => A.replica.db.run(`UPDATE list SET name = 'from A' WHERE id = 'l1'`));
    B.replica.write(() => B.replica.db.run(`UPDATE list SET name = 'from B' WHERE id = 'l1'`));
    await A.waitFor(() => A.replica.pendingBatches() === 0);
    B.start(); await B.waitFor(() => B.replica.rejections.length === 1 && B.replica.pendingBatches() === 0);
    assert.equal(B.replica.rejections[0].reason, "stale_base");
    assert.deepEqual(mine(B), ["l1=from A"], "B shows the confirmed state again");
    await R.waitFor(() => R.replica.all(`SELECT * FROM dd_conflict`).length === 1);
    assert.equal(R.replica.all<any>(`SELECT user_id, reason FROM dd_conflict`)[0].reason, "stale_base");
    for (const c of [A, B, R]) c.stop();
  });

  test("hibernation: sockets idle long enough for the object to be evicted still receive changes, with and without pings", async () => {
    const ping = connect(hub.base, "todo", "hib", "alice:member", todoMigrations, subs, "P", { keepaliveMs: 3000 });
    const quiet = connect(hub.base, "todo", "hib", "alice:member", todoMigrations, subs, "Q", { keepaliveMs: 0 });
    for (const c of [ping, quiet]) { c.start(); await c.waitFor(() => c.status === "live"); }
    const before = await rpc(hub.base, "todo", "hib", "info");
    await sleep(14_000); // workerd hibernates an object with only idle hibernatable sockets after ~10 s
    await rpc(hub.base, "todo", "hib", "ingest", { statements: [{ sql: `INSERT INTO list(id, owner_id, name) VALUES ('h1','alice','after sleep')` }] });
    for (const c of [ping, quiet]) await c.waitFor(() => mine(c).length === 1, 5000);
    const after = await rpc(hub.base, "todo", "hib", "info");
    assert.equal(after.sockets, 2);
    assert.ok(ping.pongs >= 1, "ping/pong answered by the platform's auto-response");
    assert.equal(before.head + 1, after.head);
    // a write from a client whose socket slept
    ping.replica.write(() => ping.replica.db.run(`UPDATE list SET name = 'edited' WHERE id = 'h1'`));
    await quiet.waitFor(() => mine(quiet)[0] === "h1=edited");
    for (const c of [ping, quiet]) c.stop();
  });

  test("RPC for trusted Workers: ingest is idempotent by key, import resumes by cursor and verifies by checksum, export pages", async () => {
    const s = "rpc1";
    const row = (i: number) => ({ t: "list", row: { id: `i${String(i).padStart(3, "0")}`, owner_id: "alice", name: `n${i}` } });
    const i1 = await rpc(hub.base, "todo", s, "ingest", { key: "k1", statements: [{ sql: `INSERT INTO list(id, owner_id, name) VALUES ('x','alice','one')` }] });
    const i2 = await rpc(hub.base, "todo", s, "ingest", { key: "k1", statements: [{ sql: `INSERT INTO list(id, owner_id, name) VALUES ('x','alice','one')` }] });
    assert.equal(i1.duplicate, false); assert.equal(i2.duplicate, true); assert.equal(i2.seq, i1.seq);
    const batch1 = Array.from({ length: 50 }, (_, i) => row(i)), batch2 = Array.from({ length: 50 }, (_, i) => row(50 + i));
    assert.equal((await rpc(hub.base, "todo", s, "import", { job: "j", cursor: 1, rows: batch1 })).applied, 50);
    assert.equal((await rpc(hub.base, "todo", s, "import", { job: "j", cursor: 1, rows: batch1 })).stale, true);
    assert.equal((await rpc(hub.base, "todo", s, "importCursor", { job: "j" })), 1);
    await rpc(hub.base, "todo", s, "import", { job: "j", cursor: 2, rows: batch2 });
    const stats = await rpc(hub.base, "todo", s, "stats", { tables: ["list"] });
    assert.equal(stats.list.count, 101);
    assert.match(stats.list.checksum, /^[0-9a-f]{16}$/);
    let after: string | null = null, got = 0;
    do { const p: { rows: unknown[]; next: string | null } = await rpc(hub.base, "todo", s, "export", { table: "list", after, limit: 40 }); got += p.rows.length; after = p.next; } while (after);
    assert.equal(got, 101);
    // 100-column-wide rows and 100 bound parameters are fine; the Durable Object limit is on parameters per statement
    const info = await rpc(hub.base, "todo", s, "info");
    assert.equal(info.head, 3, "one ingest + two import batches = three commits");
  });

  test("foreign keys are enforced in every event, and a rejected FK violation is classified", async () => {
    const A = connect(hub.base, "todo", "fk", "alice:member", todoMigrations, subs, "A");
    A.start(); await A.waitFor(() => A.status === "live");
    A.replica.write(() => A.replica.db.run(`INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1','nolist','alice','x')`));
    await A.waitFor(() => A.replica.rejections.length === 1);
    assert.equal(A.replica.rejections[0].reason, "fk");
    const fk = await rpc(hub.base, "todo", "fk", "query", { sql: "PRAGMA foreign_keys" });
    assert.equal(fk[0].foreign_keys, 1);
    A.stop();
  });

  test("disconnectUser closes that user's sockets with 4403 and the client stops until the app signs in again", async () => {
    const A = connect(hub.base, "todo", "dc", "alice:member", todoMigrations, subs, "A");
    A.start(); await A.waitFor(() => A.status === "live");
    const n = await rpc(hub.base, "todo", "dc", "disconnect", { userId: "alice" });
    assert.equal(n, 1);
    await A.waitFor(() => A.closes.some((c) => c.code === 4403));
    assert.equal(A.blocked, "forbidden", "4403 is a stop: the app must sign in again");
    A.stop();
  });

  test("unauthorised upgrade is refused with 401", async () => {
    assert.equal(await upgradeStatus(`${hub.base}/todo/auth/ws`), 401);
    assert.equal(await upgradeStatus(`${hub.base}/todo/auth/ws?token=alice:member`), 101);
  });
  test("the Benchwarmer league as real Durable Objects: members only, the draft pick hook runs on the hub, managers see each other's picks", async () => {
    const data = generateLeague({ stage: "predraft", teams: 4, rounds: 3, players: 40 });
    for (let i = 0; i < data.rows.length; i += 200) await rpc(hub.base, "league", "lg1", "ingestRows", { key: `seed:${i}`, rows: data.rows.slice(i, i + 200) });
    assert.equal(await upgradeStatus(hub.base + "/league/lg1/ws?token=stranger"), 401, "not a member of this league");
    assert.equal(await upgradeStatus(hub.base + "/league/lg1/ws"), 401);
    const sub = [...coreSubs(), ...draftSubs()];
    const A = connect(hub.base, "league", "lg1", "u1", leagueMigrations, sub, "L1");
    const B = connect(hub.base, "league", "lg1", "u2", leagueMigrations, sub, "L2");
    for (const c of [A, B]) { c.start(); await c.waitFor(() => c.status === "live"); }
    assert.equal(B.replica.all<any>(`SELECT COUNT(*) n FROM fantasy_team`)[0].n, 4);
    assert.equal(B.replica.all<any>(`SELECT COUNT(*) n FROM league_secret`)[0].n, 0);
    // the commissioner starts the draft, then pick 1 (team 1) is a plain INSERT
    A.replica.write(() => A.replica.db.run(`UPDATE draft SET status = 'live' WHERE id = 'lg1'`));
    await B.waitFor(() => B.replica.all<any>(`SELECT status FROM draft`)[0].status === "live");
    const pick = (c: typeof A, overall: number, team: string, player: string, user: string) => c.replica.write(() => c.replica.db.run(`INSERT INTO draft_pick(id, draft_id, league_id, overall, round, team_id, player_id, picked_by, auto, picked_at) VALUES (?, 'lg1', 'lg1', ?, 1, ?, ?, ?, 0, 0)`, [`lg1:${overall}`, overall, team, player, user]));
    pick(A, 1, data.teamIds[0], data.playerIds[0], "u1");
    await B.waitFor(() => B.replica.all<any>(`SELECT current_pick FROM draft`)[0].current_pick === 2);
    await B.waitFor(() => B.replica.all<any>(`SELECT COUNT(*) n FROM roster_entry`)[0].n === 1);
    assert.ok(B.replica.all<any>(`SELECT picked_at FROM draft_pick`)[0].picked_at > 1_000_000_000_000, "the hub stamped picked_at with its clock");
    // out of turn: refused on the hub with the policy's reason
    pick(B, 3, data.teamIds[2], data.playerIds[5], "u3");
    await B.waitFor(() => B.replica.rejections.length === 1 && B.replica.pendingBatches() === 0);
    assert.match(B.replica.rejections[0].detail, /it is pick 2|not 3|not your team/);
    for (const c of [A, B]) c.stop();
  });
});

describe("workerd: the Benchwarmer client, three kinds of scope, and a real alarm", () => {
  const persist3 = new URL("../.tmp/workerd-state-league", import.meta.url).pathname;
  let h: Hub;
  before(async () => { rmSync(persist3, { recursive: true, force: true }); mkdirSync(persist3, { recursive: true }); h = await startHub({ persist: persist3 }); });
  after(async () => { await h.stop(); });

  test("a draft autopick fires from a real Durable Object alarm with nobody connected, and the notification reaches the manager's own scope", async () => {
    const data = generateLeague({ stage: "predraft", teams: 4, rounds: 3, players: 40, leagueId: "lg9" });
    for (let i = 0; i < data.rows.length; i += 200) await rpc(h.base, "league", "lg9", "ingestRows", { key: `seed:${i}`, rows: data.rows.slice(i, i + 200) });
    await rpc(h.base, "league", "lg9", "ingest", { key: "fast-clock", statements: [{ sql: `UPDATE draft SET pick_seconds = 2 WHERE id = 'lg9'`, params: [] }] });
    const dbs = new Map<string, ReturnType<typeof openNodeDb>>();
    const device = (user: string) => createApp({
      userId: user, deviceId: `${user}-d`, openDb: (k) => { if (!dbs.has(user + k)) dbs.set(user + k, openNodeDb()); return dbs.get(user + k)!; }, closeDb: () => {},
      url: (kind, id) => `${h.base.replace("http", "ws")}/${kind}/${id}/ws`,
    });
    const commissioner = device("u1");
    const room = await commissioner.open("draftRoom", { sport: "nfl" }, { league: "lg9", sport: "nfl" });
    await room.league!.synced;
    await room.actions.league!.draft.start();
    const draftOf = async () => (await rpc(h.base, "league", "lg9", "query", { sql: `SELECT status, current_pick, pick_deadline_at FROM draft` }))[0];
    for (let i = 0; i < 40 && (await draftOf()).status !== "live"; i++) await sleep(100);
    assert.equal((await draftOf()).status, "live", "the hub stamped the clock");
    room.release(); await commissioner.mgr.closeAll(); // nobody is connected from here on
    let picks: any[] = [];
    for (let i = 0; i < 80 && !picks.length; i++) { await sleep(250); picks = await rpc(h.base, "league", "lg9", "query", { sql: `SELECT overall, team_id, auto FROM draft_pick` }); }
    assert.equal(picks.length >= 1, true, "the Durable Object's alarm made the pick");
    assert.equal(picks[0].auto, 1);
    assert.equal((await draftOf()).current_pick >= 2, true, "and moved the clock on");
    // the outbox is delivered by the same alarm to the managers' own Durable Objects
    let n = 0;
    for (let i = 0; i < 40 && !n; i++) { await sleep(250); n = (await rpc(h.base, "user", "u2", "query", { sql: `SELECT COUNT(*) n FROM notification` }))[0].n; }
    assert.ok(n >= 1, "u2 was notified in its own scope");
  });

  test("one device holds a league, a sport and a user scope over real sockets: slices arrive, a plain write is ruled on by the league hub", async () => {
    const data = generateLeague({ stage: "inseason", teams: 4, rounds: 4, players: 120, leagueId: "lg8", playedWeeks: 2 });
    for (let i = 0; i < data.rows.length; i += 200) await rpc(h.base, "league", "lg8", "ingestRows", { key: `seed:${i}`, rows: data.rows.slice(i, i + 200) });
    const sport = generateSport(data);
    for (let i = 0; i < sport.rows.length; i += 500) await rpc(h.base, "sport", "nfl", "ingestRows", { key: `sport8:${i}`, rows: sport.rows.slice(i, i + 500) });
    const app = createApp({ userId: "u2", deviceId: "u2-phone", openDb: () => openNodeDb(), closeDb: () => {}, url: (kind, id) => `${h.base.replace("http", "ws")}/${kind}/${id}/ws` });
    const s = await app.open("lineup", { seasonId: sport.seasonId, period: 3 }, { league: "lg8", sport: "nfl" });
    await Promise.all([s.league!.synced, s.sport!.synced]);
    const count = async (hh: typeof s.league, t: string) => (await hh!.query<any>(`SELECT COUNT(*) n FROM ${t}`))[0].n;
    assert.equal(await count(s.league, "roster_entry"), 16);
    assert.equal(await count(s.sport, "game"), 16, "this week's games only");
    assert.equal(await count(s.sport, "player_game_stat"), 0);
    assert.deepEqual(app.mgr.open().sort(), ["league:lg8", "sport:nfl"], "the user scope is not opened by the lineup screen");
    const mine = (await s.league!.query<any>(`SELECT r.player_id, r.slot, p.position FROM roster_entry r JOIN player p ON p.id = r.player_id WHERE r.team_id = 'lg8-t2'`));
    const bench = mine.find((r) => r.slot === "BN"), starter = bench && mine.find((r) => r.slot !== "BN" && r.position === bench.position);
    if (bench && starter) {
      await s.actions.league!.lineup.move(bench.player_id, starter.slot);
      let slot = ""; for (let i = 0; i < 40 && slot !== starter.slot; i++) { await sleep(100); slot = (await rpc(h.base, "league", "lg8", "query", { sql: `SELECT slot FROM roster_entry WHERE player_id = ?`, params: [bench.player_id] }))[0].slot; }
      assert.equal(slot, starter.slot, "the swap reached the league hub and was accepted");
    }
    s.release(); await app.mgr.closeAll();
  });
});

describe("workerd: windows over a mailbox in a real Durable Object", () => {
  const persistMail = new URL("../.tmp/workerd-state-mail", import.meta.url).pathname;
  let h: Hub;
  before(async () => { rmSync(persistMail, { recursive: true, force: true }); mkdirSync(persistMail, { recursive: true }); h = await startHub({ persist: persistMail }); });
  after(async () => { await h.stop(); });

  test("a window syncs over a real socket, grows on arrival, scrolls back, refills after an archive; the hub's FTS5 finds messages outside the window", async () => {
    const spec = smallSpec(4000, 11);
    const plan = mailboxPlan(spec);
    await rpc(h.base, "mail", "casey", "ingestAccounts", { key: "acc", t: "account", rows: plan.accounts });
    await rpc(h.base, "mail", "casey", "ingestAccounts", { key: "box", t: "mailbox", rows: plan.mailboxes });
    let i = 0;
    for (const batch of messageBatches(spec, 500)) await rpc(h.base, "mail", "casey", "ingestMessages", { key: `m${i++}`, rows: batch });
    const inbox = folder("work:inbox", 60);
    const c = connect(h.base, "mail", "casey", "casey", mailMigrations, [...baseSubs(), inbox], "dev-1");
    try {
      c.start(); await c.waitFor(() => c.status === "live" && c.replica.windowInfo(inbox.id)?.bound !== undefined);
      const info = c.replica.windowInfo(inbox.id)!;
      assert.equal(info.held, 60);
      assert.ok(info.remaining > 100);
      const top = await rpc(h.base, "mail", "casey", "query", { sql: `SELECT id FROM message WHERE mailbox_id = 'work:inbox' ORDER BY date DESC, id DESC LIMIT 60` });
      assert.deepEqual(c.replica.all<any>(`SELECT id FROM message WHERE mailbox_id = 'work:inbox' ORDER BY date DESC, id DESC`).map((r: any) => r.id), top.map((r: any) => r.id));
      // a message arrives through the ingest Worker's RPC and is on the device
      const fresh = { ...spec, seed: 1 };
      const row = { ...messageBatches(fresh, 1).next().value![0], id: "work:inbox:900001", mailbox_id: "work:inbox", role: "inbox", account_id: "work", date: spec.endAt + 5000, subject: "zebracrossing arrival", snippet: "zebracrossing", unread: true };
      await rpc(h.base, "mail", "casey", "ingestMessages", { key: "live1", rows: [row] });
      await c.waitFor(() => c.replica.all<any>(`SELECT 1 FROM message WHERE id = 'work:inbox:900001'`).length === 1);
      // scroll back
      assert.equal(c.replica.extend(inbox.id, 40), true);
      await c.waitFor(() => c.replica.windowInfo(inbox.id)!.held === 101 && !c.replica.windowInfo(inbox.id)!.loading);
      // archive three on this device: the window refills from the hub
      const gone = c.replica.all<any>(`SELECT id FROM message WHERE mailbox_id = 'work:inbox' ORDER BY date DESC LIMIT 3 OFFSET 1`).map((r: any) => r.id); // (not the new arrival: it is searched for below)
      c.replica.write(() => { for (const id of gone) c.replica.db.run(`UPDATE message SET mailbox_id = 'work:archive', role = 'archive' WHERE id = ?`, [id]); });
      await c.waitFor(() => c.replica.pendingBatches() === 0 && c.replica.windowInfo(inbox.id)!.held === 101 && !c.replica.windowInfo(inbox.id)!.loading);
      assert.equal(c.replica.rejections.length, 0);
      const onHub = await rpc(h.base, "mail", "casey", "query", { sql: `SELECT id, unread_count u, total_count t FROM mailbox WHERE id IN ('work:inbox','work:archive') ORDER BY id` });
      assert.equal(onHub.length, 2);
      // local search covers what the device holds; the hub's index covers everything
      const local = c.replica.all<any>(`SELECT m.id FROM message_fts f JOIN message m ON m.rowid = f.rowid WHERE message_fts MATCH 'zebracrossing'`);
      assert.deepEqual(local.map((r: any) => r.id), ["work:inbox:900001"]);
      const word = c.replica.all<any>(`SELECT subject FROM message WHERE mailbox_id = 'work:inbox' LIMIT 1`)[0].subject.split(" ")[0];
      const server = await rpc(h.base, "mail", "casey", "search", { q: word, limit: 200 });
      const heldIds = new Set(c.replica.all<any>(`SELECT id FROM message`).map((r: any) => r.id));
      assert.ok(server.length > 0 && server.some((r: any) => !heldIds.has(r.id)), "the server finds messages that are not on this device");
      // "search the server too": hold the answers with an id slice
      const ids = server.slice(0, 10).map((r: any) => r.id);
      c.replica.addSub(messagesById("search", ids));
      await c.waitFor(() => c.replica.isSynced("found:search"));
      assert.equal(ids.every((id: string) => c.replica.all<any>(`SELECT 1 FROM message WHERE id = ?`, [id]).length === 1), true);
    } finally { c.stop(); }
  });
});

describe("workerd: migrations on wake, with a budget", () => {
  const persist2 = new URL("../.tmp/workerd-state-mig", import.meta.url).pathname;
  const seed = async (base: string, scope: string, teams: number) => {
    const rows: any[] = [];
    for (let t = 0; t < teams; t++) { rows.push({ t: "team", row: { id: `t${t}`, name: `team ${t}` } }); rows.push({ t: "member", row: { id: `m${t}`, team_id: `t${t}`, name: `m${t}`, score: t } }); }
    for (let i = 0; i < rows.length; i += 100) await rpc(base, "evolve", scope, "ingestRows", { rows: rows.slice(i, i + 100) });
  };

  test("a redeploy with a table-rebuild migration migrates the sleeping object on its next wake without losing child rows", async () => {
    rmSync(persist2, { recursive: true, force: true }); mkdirSync(persist2, { recursive: true });
    let h = await startHub({ persist: persist2, vars: { MAX_MIGRATION: "1" } });
    try {
      await seed(h.base, "w1", 300);
      const before = await rpc(h.base, "evolve", "w1", "stats", { tables: ["team", "member"] });
      assert.equal((await rpc(h.base, "evolve", "w1", "info")).schema, 1);
      await h.stop();
      h = await startHub({ persist: persist2, vars: { MAX_MIGRATION: "2" } }); // the new deploy
      const info = await rpc(h.base, "evolve", "w1", "info");
      assert.equal(info.schema, 2);
      assert.deepEqual(info.migrationLog.applied, ["0002_step3"]);
      const after = await rpc(h.base, "evolve", "w1", "stats", { tables: ["team", "member"] });
      assert.deepEqual(after, before, "no row lost: foreign keys were off during the rebuild");
      // the first event after the wake-migration can write, with foreign keys enforced again
      const fk = await rpc(h.base, "evolve", "w1", "query", { sql: "PRAGMA foreign_keys" });
      assert.equal(fk[0].foreign_keys, 1);
      await rpc(h.base, "evolve", "w1", "ingestRows", { rows: [{ t: "team", row: { id: "late" } }] });
      assert.equal((await rpc(h.base, "evolve", "w1", "query", { sql: "SELECT name FROM team WHERE id = 'late'" }))[0].name, "unnamed");
      // the chunk-capture triggers survived the rebuild: the late write got a version
      assert.equal((await rpc(h.base, "evolve", "w1", "query", { sql: "SELECT count(*) n FROM _dd_row WHERE tbl = 'team' AND pk = 'late'" }))[0].n, 1);
    } finally { await h.stop(); }
  });

  test("a migration over the budget is refused (503 for sockets, RPC writes throw) and finished by the chunked path", async () => {
    rmSync(persist2, { recursive: true, force: true }); mkdirSync(persist2, { recursive: true });
    let h = await startHub({ persist: persist2, vars: { MAX_MIGRATION: "1" } });
    try {
      await seed(h.base, "w2", 400);
      const before = await rpc(h.base, "evolve", "w2", "stats", { tables: ["team", "member"] });
      await h.stop();
      h = await startHub({ persist: persist2, vars: { MAX_MIGRATION: "2", BUDGET_MS: "0.5" } });
      const info = await rpc(h.base, "evolve", "w2", "info");
      assert.equal(info.blocked.reason, "migration_over_budget");
      assert.equal(info.schema, 1, "nothing was attempted");
      const cost = await rpc(h.base, "evolve", "w2", "cost");
      assert.ok(cost.totalMs > 0.5);
      assert.equal(await upgradeStatus(`${h.base}/evolve/w2/ws?token=u:member`), 503);
      await assert.rejects(rpc(h.base, "evolve", "w2", "ingest", { statements: [{ sql: "SELECT 1" }] }), /not serving writes/);
      let r: any, steps = 0;
      do { r = await rpc(h.base, "evolve", "w2", "step", { rows: 150 }); steps++; assert.ok(steps < 20); } while (!r.done);
      assert.ok(steps >= 3, `finished in ${steps} slices`);
      const after = await rpc(h.base, "evolve", "w2", "stats", { tables: ["team", "member"] });
      assert.deepEqual(after, before);
      const info2 = await rpc(h.base, "evolve", "w2", "info");
      assert.equal(info2.blocked, null);
      assert.equal(info2.schema, 2);
      assert.equal(await upgradeStatus(`${h.base}/evolve/w2/ws?token=u:member`), 101);
    } finally { await h.stop(); }
  });

});
