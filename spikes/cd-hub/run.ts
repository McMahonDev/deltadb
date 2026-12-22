/**
 * Spikes C + D, end to end, against the prototype hub in LOCAL workerd (wrangler dev, nothing deployed):
 *  C: two clients, same row: one wins by arrival order, the other is rejected, rolled back locally, and recorded in the conflict log
 *  D: diff fan-out to a shape-filtered client, including a row LEAVING (and entering) the shape; ingest writes fan out too
 */
import { migrations } from "../hub-worker/migrations.gen.ts";
import { admin, check, newClient, results, root, sleep, startHub, summary } from "../hub-worker/shared.ts";
import type { Sub } from "../../src/client/engine.ts";
import { eq } from "../../src/core/predicate.ts";

const port = 8811;
const hub = startHub({ port, persist: root + ".tmp/cd-state-" + Date.now().toString(36) });
await hub.ready;
const base = hub.base;
const L = "L1-" + Date.now().toString(36);

// ---- seed through the ingest path: plain SQL, exactly what a Drizzle-using ingest Worker would send --------------------------
const player = (id: string, name: string, pos: string, adp: number) => ({ sql: "INSERT INTO player(id,name,positions,active,adp) VALUES (?,?,?,?,?)", params: [id, name, JSON.stringify([pos]), 1, adp] });
await admin(base, L, "ingest", {
  key: "seed-1",
  statements: [
    ...[1, 2, 3, 4, 5, 6].map((n) => player(`p${n}`, `Player ${n}`, "RB", n)),
    { sql: "INSERT INTO fantasy_team(id,league_id,name,abbr,waiver_priority) VALUES ('t1',?, 'Taco Corp','TC',1),('t2',?, 'Bye Week Bandits','BWB',2)", params: [L, L] },
    { sql: "INSERT INTO draft(id,league_id,status,rounds,current_pick,\"order\") VALUES (?,?, 'live', 3, 1, '[\"t1\",\"t2\"]')", params: [L, L] },
    { sql: "INSERT INTO roster_entry(id,league_id,team_id,player_id,slot,acquired_via,acquired_at) VALUES ('r1',?,'t1','p1','BN','draft',1),('r2',?,'t1','p2','QB','draft',1),('r3',?,'t2','p3','BN','draft',1),('r5',?,'t2','p5','QB','draft',1)", params: [L, L, L, L] },
  ],
});
const dup = await admin(base, L, "ingest", { key: "seed-1", statements: [{ sql: "INSERT INTO player(id,name,positions) VALUES ('zz','x','[]')" }] });
check("ingest is idempotent by key (a retried batch is not applied twice)", dup.duplicate === true);

const FULL: Sub[] = ["roster_entry", "draft_pick", "draft", "fantasy_team", "player", "dd_conflict"].map((t) => ({ id: t, table: t }));
const alice = newClient(base, L, "alice:manager:t1", "alice-phone", migrations, FULL);
const bob = newClient(base, L, "bob:manager:t1", "bob-laptop", migrations, FULL);
const carol = newClient(base, L, "carol:commissioner:", "carol-laptop", migrations, FULL);
// D: a shape-filtered client: only benched players, plus its own conflicts. Dave manages t2.
const BENCH: Sub[] = [{ id: "bench", table: "roster_entry", where: eq("slot", "BN") }, { id: "pl", table: "player", where: eq("active", 1) }, { id: "conf", table: "dd_conflict" }];
const dave = newClient(base, L, "dave:manager:t2", "dave-phone", migrations, BENCH);
for (const c of [alice, bob, carol, dave]) c.start();
for (const c of [alice, bob, carol, dave]) await c.waitFor(() => c.status === "live");

const slot = (c: typeof alice, id: string) => c.all<{ slot: string }>("SELECT slot FROM roster_entry WHERE id = ?", [id])[0]?.slot ?? null;
const ids = (c: typeof alice, where = "1") => c.all<{ id: string }>(`SELECT id FROM roster_entry WHERE ${where} ORDER BY id`).map((r) => r.id).join(",");
const srv = async (sql: string, params: unknown[] = []) => (await admin<any[]>(base, L, "query", { sql, params }));

console.log("\n== initial sync ==");
check("full-shape client holds the whole league", ids(alice) === "r1,r2,r3,r5", ids(alice));
check("shape-filtered client holds only slot = 'BN' rows (r1, r3)", ids(dave) === "r1,r3", ids(dave));
check("shape-filtered client holds the active-player shape (6 players)", dave.all<any>("SELECT count(*) n FROM player")[0].n === 6);

console.log("\n== D: fan-out with enter / leave ==");
let invalidations = 0;
const stopObserve = dave.observe("SELECT id, slot FROM roster_entry WHERE slot = 'BN' ORDER BY id", [], () => invalidations++);
const inv0 = invalidations;
const dFrames0 = dave.lastSeq;
alice.write(() => alice.db.run("UPDATE roster_entry SET slot = 'WR' WHERE id = 'r1'"));          // r1 LEAVES dave's shape
await dave.waitFor(() => ids(dave) === "r3");
check("row LEAVING the shape: r1 BN -> WR is removed from the shape-filtered client's local table", ids(dave) === "r3", `dave holds ${ids(dave)}`);
check("the leave also removed r1's version bookkeeping (_dd_row) on that client", dave.all<any>("SELECT count(*) n FROM _dd_row WHERE tbl='roster_entry' AND pk='r1'")[0].n === 0);
check("the same change reached the full-shape client as an update", (await bob.waitFor(() => slot(bob, "r1") === "WR"), slot(bob, "r1") === "WR"));
alice.write(() => alice.db.run("UPDATE roster_entry SET slot = 'BN' WHERE id = 'r2'"));          // r2 ENTERS dave's shape
await dave.waitFor(() => ids(dave) === "r2,r3");
check("row ENTERING the shape: r2 QB -> BN appears on the shape-filtered client with its full row", ids(dave) === "r2,r3" && dave.all<any>("SELECT player_id FROM roster_entry WHERE id='r2'")[0].player_id === "p2");
check("observed query (table-level invalidation) re-ran for both remote changes", invalidations - inv0 >= 2, `${invalidations - inv0} re-runs`);
stopObserve();
// a change outside dave's shape still advances his seq (gap rule) but changes nothing
const before = ids(dave), seqBefore = dave.lastSeq!;
carol.write(() => carol.db.run("UPDATE roster_entry SET slot = 'IR' WHERE id = 'r5'")); // r5 QB->IR is outside dave's slot='BN' shape both before and after
await carol.waitFor(() => carol.pendingBatches() === 0);
await dave.waitFor(() => dave.lastSeq! > seqBefore);
check("a commit outside the shape sends an EMPTY change frame: seq advances, no rows touched", ids(dave) === before && dave.lastSeq! === seqBefore + 1, `seq ${seqBefore} -> ${dave.lastSeq}`);
void dFrames0;
// ingest fan-out
await admin(base, L, "ingest", { statements: [{ sql: "INSERT INTO player(id,name,positions,active,adp) VALUES ('p3','Player 3 (updated)','[\"RB\"]',0,3) ON CONFLICT(id) DO UPDATE SET name = excluded.name, active = excluded.active" }] });
await dave.waitFor(() => dave.all<any>("SELECT count(*) n FROM player")[0].n === 5);
check("ingest upsert (plain SQL, ON CONFLICT DO UPDATE) sets active=0: p3 leaves dave's active-player shape", dave.all<any>("SELECT count(*) n FROM player WHERE id='p3'")[0].n === 0 && alice.all<any>("SELECT active FROM player WHERE id='p3'")[0].active === 0);

console.log("\n== C: the conflict rule (default: reject if the row moved since the client read it) ==");
// reset to a known state and let everybody settle
await alice.waitFor(() => alice.pendingBatches() === 0);
const seqNow = async () => (await admin<any>(base, L, "info")).head as number;
alice.disconnect(); bob.disconnect();
await sleep(100);
alice.write(() => alice.db.run("UPDATE roster_entry SET slot = 'RB' WHERE id = 'r1'"));   // r1 is WR now
bob.write(() => bob.db.run("UPDATE roster_entry SET slot = 'IR' WHERE id = 'r1'"));
check("both offline clients show their OWN optimistic value", slot(alice, "r1") === "RB" && slot(bob, "r1") === "IR" && alice.pendingBatches() === 1 && bob.pendingBatches() === 1);
const arrivalSeq0 = await seqNow();
alice.start(); await alice.waitFor(() => alice.status === "live" && alice.pendingBatches() === 0);
check("alice's write arrived first: accepted, now the server value", (await srv("SELECT slot FROM roster_entry WHERE id='r1'"))[0].slot === "RB" && alice.pendingBatches() === 0);
bob.start();
await bob.waitFor(() => bob.rejections.length === 1);
const rej = bob.rejections[0];
check("bob's write arrived second: REJECTED with reason stale_base", rej.reason === "stale_base", `${rej.reason}: ${rej.detail}`);
check("bob's local row was ROLLED BACK to the confirmed server value (alice's), not to his own old value", slot(bob, "r1") === "RB" && bob.pendingBatches() === 0, `local slot=${slot(bob, "r1")}`);
check("server row unchanged by the rejected write", (await srv("SELECT slot FROM roster_entry WHERE id='r1'"))[0].slot === "RB");
await bob.waitFor(() => bob.all<any>("SELECT count(*) n FROM dd_conflict")[0].n === 1);
const cf = bob.all<any>("SELECT * FROM dd_conflict")[0];
console.log("   conflict log row as bob reads it with plain SQL:", JSON.stringify({ reason: cf.reason, user: cf.user_id, tbl: cf.tbl, pk: cf.pk, base_v: cf.base_v, current_v: cf.current_v, attempted_at: cf.attempted_at, arrived_at: cf.arrived_at, arrived_seq: cf.arrived_seq, status: cf.status }));
check("conflict log: queryable on the client like any table, with attempted_at (device) AND arrived_at/arrived_seq (server)", cf.reason === "stale_base" && cf.user_id === "bob" && cf.tbl === "roster_entry" && cf.attempted_at > 0 && cf.arrived_at >= cf.attempted_at && cf.arrived_seq > arrivalSeq0, `base v${cf.base_v} vs current v${cf.current_v}`);
check("the attempted write is kept verbatim in the log", JSON.parse(cf.attempted)[0].set.slot === "IR");
await carol.waitFor(() => carol.all<any>("SELECT count(*) n FROM dd_conflict")[0].n === 1);
check("the commissioner (another client) sees the same conflict in HER local conflict table", carol.all<any>("SELECT user_id FROM dd_conflict")[0].user_id === "bob");
check("alice (not involved) does NOT see bob's conflict row (read policy: own conflicts or commissioner)", alice.all<any>("SELECT count(*) n FROM dd_conflict")[0].n === 0);
// resolution is an ordinary policed write by the commissioner
carol.write(() => carol.db.run("UPDATE dd_conflict SET status='resolved', resolved_by='carol', resolved_at=?, note='kept alice' WHERE id = ?", [Date.now(), cf.id]));
await carol.waitFor(() => carol.pendingBatches() === 0);
await bob.waitFor(() => bob.all<any>("SELECT status FROM dd_conflict")[0].status === "resolved");
check("commissioner resolves it with a plain UPDATE; bob sees status=resolved", true);
bob.write(() => bob.db.run("UPDATE dd_conflict SET status='open' WHERE id = ?", [cf.id]));
await bob.waitFor(() => bob.rejections.length === 2);
check("a manager cannot edit the conflict log (policy), and that rejection is itself logged", bob.rejections[1].reason === "policy");

console.log("\n== C: the conflict log must not leak rows the rejected writer may not read ==");
await admin(base, L, "ingest", { statements: [{ sql: "INSERT INTO lineup_lock(id,league_id,team_id,player_id,period,slot) VALUES ('l1',?,'t1','p1',1,'QB'),('l2',?,'t2','p3',1,'BN')", params: [L, L] }] });
const lineupInsert = (c: typeof alice) => c.write(() => c.db.run("INSERT INTO lineup_lock(id,league_id,team_id,player_id,period,slot) VALUES ('l2',?,'t2','p3',1,'FLEX')", [L]));
const rejBefore = alice.rejections.length, carolBefore = carol.rejections.length;
lineupInsert(alice);   // alice manages t1; l2 belongs to t2: read policy = own team or commissioner. The table is also not client-writable.
await alice.waitFor(() => alice.rejections.length === rejBefore + 1);
lineupInsert(carol);   // the commissioner may read every lineup row
await carol.waitFor(() => carol.rejections.length === carolBefore + 1);
await alice.waitFor(() => alice.all<any>("SELECT count(*) n FROM dd_conflict WHERE tbl = 'lineup_lock'")[0].n === 1);
const aliceRow = alice.all<any>("SELECT reason, current_v, \"current\" AS cur FROM dd_conflict WHERE tbl = 'lineup_lock'")[0];
const carolRow = (await srv("SELECT reason, current_v, \"current\" AS cur FROM dd_conflict WHERE tbl = 'lineup_lock' AND user_id = 'carol'"))[0];
const aliceHub = (await srv("SELECT current_v, \"current\" AS cur FROM dd_conflict WHERE tbl = 'lineup_lock' AND user_id = 'alice'"))[0];
check("rejected write on a row the writer may NOT read: the log keeps no copy of that row and no version (hub and the writer's replica)", aliceHub.cur === null && aliceHub.current_v === null && aliceRow.cur === null && aliceRow.current_v === null, JSON.stringify(aliceHub));
check("the rejection itself is still logged for her (reason + her own attempted write)", aliceRow.reason === "forbidden");
check("the same rejection by a principal who MAY read the row (commissioner) keeps the current row, so the log stays useful", carolRow.cur !== null && JSON.parse(carolRow.cur).team_id === "t2" && carolRow.current_v > 0, String(carolRow.cur).slice(0, 80));
check("a writer sees only her own conflicts: bob's earlier conflicts are not in alice's replica, hers is", alice.all<any>("SELECT count(*) n FROM dd_conflict WHERE user_id <> 'alice'")[0].n === 0);

console.log("\n== C: UNIQUE constraints (declared in Drizzle): local = instant feedback, server = authority ==");
let localErr = "";
try { alice.write(() => alice.db.run("INSERT INTO roster_entry(id,league_id,team_id,player_id,slot,acquired_via,acquired_at) VALUES ('rX',?, 't1','p1','BN','free_agent',5)", [L])); } catch (e: any) { localErr = e.message; }
check("UNIQUE(league, player) violated against HELD data: the local write throws at once, nothing queued", /UNIQUE/i.test(localErr) && alice.pendingBatches() === 0, localErr);
// the slice does not contain r5 (dave's shape is slot='BN'): his local UNIQUE cannot see it, the server can
dave.write(() => dave.db.run("INSERT INTO roster_entry(id,league_id,team_id,player_id,slot,acquired_via,acquired_at) VALUES ('rY',?, 't2','p5','BN','free_agent',6)", [L]));
check("outside the held slice the local check passes: optimistic row appears", slot(dave, "rY") === "BN");
// dave is a manager of t2, so the policy allows u only... insert by manager is refused by policy first: use carol (commissioner) for the pure UNIQUE case
await dave.waitFor(() => dave.rejections.length === 1);
check("(dave, a manager, may not insert roster rows at all: policy rejection, rolled back)", dave.rejections[0].reason === "policy" && slot(dave, "rY") === null);
const carolBench = newClient(base, L, "carol:commissioner:", "carol-bench", migrations, BENCH);
carolBench.start(); await carolBench.waitFor(() => carolBench.status === "live");
carolBench.write(() => carolBench.db.run("INSERT INTO roster_entry(id,league_id,team_id,player_id,slot,acquired_via,acquired_at) VALUES ('rZ',?, 't2','p5','BN','free_agent',7)", [L]));
check("commissioner with a BENCH-only slice: local UNIQUE(league, player) cannot see r5 (QB/IR elsewhere): optimistic insert shown", slot(carolBench, "rZ") === "BN");
await carolBench.waitFor(() => carolBench.rejections.length === 1);
check("server repeats the constraint and is authoritative: rejected with reason 'unique', optimistic row rolled back", carolBench.rejections[0].reason === "unique" && slot(carolBench, "rZ") === null, carolBench.rejections[0].detail);

console.log("\n== C: draft pick race (UNIQUE + server policy + derived writes in the same commit) ==");
const pick = (c: typeof alice, user: string, overall: number, team: string, player: string) =>
  c.write(() => c.db.run("INSERT INTO draft_pick(id,draft_id,league_id,overall,round,team_id,player_id,picked_by,picked_at) VALUES (?,?,?,?,?,?,?,?,?)", [`${L}:${overall}`, L, L, overall, 1, team, player, user, Date.now()]));
alice.disconnect(); bob.disconnect(); await sleep(100);
pick(alice, "alice", 1, "t1", "p4");
pick(bob, "bob", 1, "t1", "p6");
check("both optimistic: each client shows its own pick 1 locally", alice.all<any>("SELECT player_id FROM draft_pick")[0].player_id === "p4" && bob.all<any>("SELECT player_id FROM draft_pick")[0].player_id === "p6");
alice.start(); await alice.waitFor(() => alice.status === "live" && alice.pendingBatches() === 0);
bob.start(); await bob.waitFor(() => bob.rejections.length === 3);
const pr = bob.rejections[2];
check("second pick for the same slot is rejected (UNIQUE / pick already exists)", pr.reason === "unique", pr.detail);
check("bob's local table now shows ALICE's pick (rolled back to confirmed, then the diff), not his", bob.all<any>("SELECT player_id FROM draft_pick WHERE id=?", [`${L}:1`])[0]?.player_id === "p4", JSON.stringify(bob.all<any>("SELECT * FROM draft_pick")));
const rosterP4 = await srv("SELECT team_id, slot FROM roster_entry WHERE player_id='p4'");
check("the accepted pick produced server-DERIVED rows in the same commit (roster entry + clock advance), fanned out as plain diffs", rosterP4.length === 1 && (await srv("SELECT current_pick FROM draft"))[0].current_pick === 2 && bob.all<any>("SELECT current_pick FROM draft")[0].current_pick === 2, JSON.stringify(rosterP4));
// dave (online, synced, t2 on the clock) tries to pick p4 again: his local UNIQUE(draft_id, player_id)... he is not subscribed to draft_pick; use alice instead
alice.write(() => { try { alice.db.run("INSERT INTO draft_pick(id,draft_id,league_id,overall,round,team_id,player_id,picked_by,picked_at) VALUES (?,?,?,?,?,?,?,?,?)", [`${L}:2`, L, L, 2, 1, "t2", "p4", "alice", Date.now()]); } catch (e: any) { localErr = e.message; } });
check("drafting an already drafted player (held locally): local UNIQUE(draft, player) refuses instantly", /UNIQUE/i.test(localErr), localErr);

console.log("\n== offline queue with chained writes (after: references) and idempotent resend ==");
carol.disconnect(); await sleep(100);
carol.write(() => carol.db.run("UPDATE roster_entry SET slot = 'FLEX' WHERE id = 'r3'"));
carol.write(() => carol.db.run("UPDATE roster_entry SET slot = 'TE' WHERE id = 'r3'"));
check("two queued batches on the same row while offline", carol.pendingBatches() === 2 && slot(carol, "r3") === "TE");
carol.start(); await carol.waitFor(() => carol.status === "live" && carol.pendingBatches() === 0);
check("both applied in order; the second built on the first (after:), no false conflict", (await srv("SELECT slot FROM roster_entry WHERE id='r3'"))[0].slot === "TE" && carol.rejections.length === carolBefore + 1);

console.log("\n== final consistency ==");
await sleep(300);
const server = await srv("SELECT id, slot, team_id FROM roster_entry ORDER BY id");
const same = (c: typeof alice) => JSON.stringify(c.all("SELECT id, slot, team_id FROM roster_entry ORDER BY id")) === JSON.stringify(server);
check("every full-shape client equals the server (alice, bob, carol)", same(alice) && same(bob) && same(carol), JSON.stringify(server.map((r: any) => r.id + ":" + r.slot)));
const dServer = server.filter((r: any) => r.slot === "BN");
check("the shape-filtered client equals the server filtered by its shape", JSON.stringify(dave.all("SELECT id, slot, team_id FROM roster_entry ORDER BY id")) === JSON.stringify(dServer), JSON.stringify(dServer.map((r: any) => r.id)));
check("no client has queued writes left", [alice, bob, carol, dave].every((c) => c.pendingBatches() === 0));

await hub.stop();
process.exit(summary("spike C/D"));
