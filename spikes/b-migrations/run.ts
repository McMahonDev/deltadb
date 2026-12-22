/**
 * Spike B: Drizzle-generated migrations on (1) a client database and (2) Durable Object SQLite, applied LAZILY per scope when
 * the object wakes, across three "deploys" on persisted state; client schema versioning and the additive/breaking gate.
 * Local workerd only (wrangler dev), nothing deployed.
 */
import { migrations as allMigrations } from "../hub-worker/migrations.gen.ts";
// this spike plays three deploys (migrations 0..2); migration 3 (rebuild of a large table) belongs to the production spike
const migrations = allMigrations.slice(0, 3);
import { admin, check, makeConn, newClient, root, sleep, startHub, summary } from "../hub-worker/shared.ts";
import { DeltaClient, type Sub } from "../../src/client/engine.ts";

const persist = root + ".tmp/b-state-" + Date.now().toString(36);
const M1 = "M1-" + Date.now().toString(36), M2 = "M2-" + Date.now().toString(36);
const ALL: Sub[] = ["roster_entry", "fantasy_team", "dd_conflict"].map((t) => ({ id: t, table: t }));

console.log("== Drizzle output classified by `deltadb generate` ==");
for (const m of migrations) console.log(`   ${m.tag}: ${m.statements.length} statements, compat=${m.compat}${m.statements.some((s) => /PRAGMA foreign_keys/i.test(s)) ? " (contains Drizzle's table-rebuild PRAGMA foreign_keys dance)" : ""}`);
check("0001 (new table + ADD COLUMN) is classified additive, 0002 (table rebuild) breaking", migrations[1].compat === "additive" && migrations[2].compat === "breaking");

console.log("\n== client database (node:sqlite) ==");
const schemaOf = (db: ReturnType<typeof makeConn>) => JSON.stringify(db.all<{ name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE '\\_dd\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND type IN ('table','index') ORDER BY name").map((r) => [r.name, r.sql.replace(/\s+/g, " ")]));
const fresh = new DeltaClient({ db: makeConn(), migrations, url: "ws://unused", clientId: "x", subs: [] });
const stepwise = new DeltaClient({ db: makeConn(), migrations: migrations.slice(0, 1), url: "ws://unused", clientId: "y", subs: [] });
stepwise.upgrade(migrations.slice(0, 2)); stepwise.upgrade(migrations);
check("applying the generated migrations from scratch == applying them one deploy at a time (same tables and indexes)", schemaOf(fresh.db as any) === schemaOf(stepwise.db as any));
const trig = (c: DeltaClient) => c.all<{ n: number }>("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND name LIKE '\\_dd\\_%' ESCAPE '\\'")[0].n;
check("capture triggers exist for every synced table after the table-rebuild migration (a rebuild drops them; the capture SQL re-creates them)", trig(fresh) === trig(stepwise) && trig(fresh) >= 4 * 8, `${trig(fresh)} triggers`);
stepwise.write(() => stepwise.db.run("INSERT INTO fantasy_team(id,league_id,name,abbr,waiver_priority) VALUES ('t9','L','X','X',1)"));
check("a write after the rebuild is captured", stepwise.pendingBatches() === 1);

// ------------------------------------------------------------------------------------------------------------------------------
console.log("\n== DEPLOY 1: server code knows migration 0 only ==");
let hub = startHub({ port: 8812, maxMigration: 0, persist });
await hub.ready;
for (const L of [M1, M2]) {
  await admin(hub.base, L, "ingest", { statements: [
    { sql: "INSERT INTO fantasy_team(id,league_id,name,abbr,waiver_priority) VALUES ('t1',?,'Taco Corp','TC',1),('t2',?,'Bandits','BB',2)", params: [L, L] },
    { sql: "INSERT INTO roster_entry(id,league_id,team_id,player_id,slot,acquired_via,acquired_at) VALUES ('r1',?,'t1','p1','BN','draft',1),('r2',?,'t1','p2','QB','draft',1),('r3',?,'t2','p3','BN','draft',1)", params: [L, L, L] },
  ] });
}
const i1 = await admin(hub.base, M1, "info");
check("scope M1 woke and migrated 'from nothing' to 0 on first touch", i1.migrationLog.from === -1 && i1.migrationLog.to === 0, JSON.stringify(i1.migrationLog));
// an installed app at schema 0 (offline copy of M1)
const oldApp = newClient(hub.base, M1, "alice:manager:t1", "alice-old-app", migrations.slice(0, 1), ALL);
oldApp.start(); await oldApp.waitFor(() => oldApp.status === "live");
check("old client (schema 0) syncs M1", oldApp.all<any>("SELECT count(*) n FROM roster_entry")[0].n === 3);
oldApp.disconnect();
oldApp.write(() => oldApp.db.run("UPDATE roster_entry SET slot = 'FLEX' WHERE id = 'r2'")); // made OFFLINE under the old app
await hub.stop();

// ------------------------------------------------------------------------------------------------------------------------------
console.log("\n== DEPLOY 2 (additive: new table + ADD COLUMN): old clients keep working, scope M1 migrates when touched, M2 not touched ==");
hub = startHub({ port: 8812, maxMigration: 1, persist });
await hub.ready;
const t2start = Date.now();
oldApp.start(); await oldApp.waitFor(() => oldApp.status === "live" && oldApp.pendingBatches() === 0);
const i2 = await admin(hub.base, M1, "info");
check("M1 migrated lazily on the first connection after the deploy: 0 -> 1", i2.migrationLog.from === 0 && i2.migrationLog.to === 1 && i2.migrationLog.applied.join() === "0001_step1" && i2.migrationLog.wokeAt >= t2start - 5000, JSON.stringify(i2.migrationLog));
check("old client (schema 0) was ACCEPTED by the newer server and its OFFLINE write (made before the deploy) was applied", (await admin<any[]>(hub.base, M1, "query", { sql: "SELECT slot FROM roster_entry WHERE id='r2'" }))[0].slot === "FLEX");
const newApp = newClient(hub.base, M1, "carol:commissioner:", "carol-new-app", migrations.slice(0, 2), [...ALL, { id: "ll", table: "lineup_lock" }]);
newApp.start(); await newApp.waitFor(() => newApp.status === "live");
newApp.write(() => newApp.db.run("UPDATE roster_entry SET note = 'new column', slot = 'WR' WHERE id = 'r1'"));
await newApp.waitFor(() => newApp.pendingBatches() === 0);
await oldApp.waitFor(() => oldApp.all<any>("SELECT slot FROM roster_entry WHERE id='r1'")[0].slot === "WR");
check("row with a column the old client does not have syncs to it: old client applies the columns it knows and ignores 'note'", !oldApp.all<any>("PRAGMA table_info(roster_entry)").some((c: any) => c.name === "note") && oldApp.all<any>("SELECT slot FROM roster_entry WHERE id='r1'")[0].slot === "WR");
await admin(hub.base, M1, "ingest", { statements: [{ sql: "INSERT INTO lineup_lock(id,league_id,team_id,player_id,period,slot) VALUES ('l1',?,'t1','p1',1,'QB'),('l2',?,'t2','p3',1,'BN')", params: [M1, M1] }] });
await newApp.waitFor(() => newApp.all<any>("SELECT count(*) n FROM lineup_lock")[0].n === 2);
const aliceNew = newClient(hub.base, M1, "alice:manager:t1", "alice-new-app", migrations.slice(0, 2), [{ id: "ll", table: "lineup_lock" }]);
aliceNew.start(); await aliceNew.waitFor(() => aliceNew.status === "live");
check("row-level READ policy on the new table: commissioner holds 2 lineup_lock rows, manager of t1 only her own", aliceNew.all<any>("SELECT count(*) n FROM lineup_lock")[0].n === 1 && aliceNew.all<any>("SELECT team_id FROM lineup_lock")[0].team_id === "t1");
for (const c of [newApp, aliceNew]) c.disconnect();
oldApp.disconnect();
// an OLD client edits offline again, across the next (breaking) deploy
oldApp.write(() => oldApp.db.run("UPDATE roster_entry SET slot = 'TE' WHERE id = 'r2'"));
await hub.stop();

// ------------------------------------------------------------------------------------------------------------------------------
console.log("\n== DEPLOY 3 (breaking: Drizzle rebuilds the PARENT table fantasy_team; foreign_keys=ON in Durable Objects) ==");
hub = startHub({ port: 8812, maxMigration: 2, persist });
await hub.ready;
const t3start = Date.now();
const rowsBefore = 3;
const i3 = await admin(hub.base, M1, "info");
check("M1 migrated 1 -> 2 on first touch (table rebuild with PRAGMA foreign_keys handled outside the transaction)", i3.migrationLog.from === 1 && i3.migrationLog.to === 2 && i3.migrationLog.applied.join() === "0002_step2", JSON.stringify(i3.migrationLog));
const kids = await admin<any[]>(hub.base, M1, "query", { sql: "SELECT count(*) n FROM roster_entry" });
check("child rows (roster_entry, ON DELETE CASCADE to fantasy_team) SURVIVED the parent rebuild", kids[0].n === rowsBefore, `${kids[0].n} rows`);
const fkcheck = await admin<any[]>(hub.base, M1, "query", { sql: "PRAGMA foreign_key_check" });
check("PRAGMA foreign_key_check is clean after the rebuild", fkcheck.length === 0);
const stillThere = await admin<any[]>(hub.base, M1, "query", { sql: "SELECT sql FROM sqlite_master WHERE name='fantasy_team'" });
check("the new CHECK (faab_remaining >= 0) is in the rebuilt table", /faab_nonneg/.test(stillThere[0].sql));
const i4 = await admin(hub.base, M2, "info");
check("M2, untouched during deploy 2, migrates 0 -> 2 in one step when first touched after deploy 3 (lazy, per scope)", i4.migrationLog.from === 0 && i4.migrationLog.to === 2 && i4.migrationLog.applied.length === 2 && i4.migrationLog.wokeAt >= t3start - 5000, JSON.stringify(i4.migrationLog));
const p1 = newClient(hub.base, M1, "alice:manager:t1", "probe-new", migrations, ALL);
p1.start(); await p1.waitFor(() => p1.status === "live");
await admin(hub.base, M1, "ingest", { statements: [{ sql: "UPDATE fantasy_team SET name = 'Renamed after rebuild' WHERE id = 't1'" }] });
await p1.waitFor(() => p1.all<any>("SELECT name FROM fantasy_team WHERE id='t1'")[0].name === "Renamed after rebuild");
check("server capture triggers were re-created by the migration: an ingest write after the rebuild still fans out", true);
// the version gate
oldApp.start();
await sleep(1200);
check("old client (schema 0, behind a BREAKING migration) is refused: error upgrade_required + close 4401, local data untouched", oldApp.errors.some((e) => e.code === "upgrade_required") && oldApp.closeCodes.includes(4401) && oldApp.pendingBatches() === 1, JSON.stringify(oldApp.errors));
const gate = newClient(hub.base, M1, "alice:manager:t1", "claims-future", migrations, ALL, 7);
gate.start(); await sleep(800);
check("a client claiming a schema NEWER than the server is told 'server_behind' (retry later: the scope has not been deployed to yet)", gate.errors.some((e) => e.code === "server_behind") && gate.closeCodes.includes(4402));
// the app update arrives: local migrate (same Drizzle SQL), queue preserved, reconnect
const up = oldApp.upgrade(migrations);
check("app update: the SAME Drizzle SQL migrates the old client's local database (0 -> 2) with its pending write queue intact", up.to === 2 && oldApp.pendingBatches() === 1, JSON.stringify(up));
oldApp.disconnect(); oldApp.errors.length = 0; oldApp.start();
await oldApp.waitFor(() => oldApp.status === "live" && oldApp.pendingBatches() === 0);
check("after the update the queued offline write (made 2 deploys ago, under schema 0) is accepted by the schema-2 server", (await admin<any[]>(hub.base, M1, "query", { sql: "SELECT slot FROM roster_entry WHERE id='r2'" }))[0].slot === "TE" && oldApp.rejections.length === 0, `rejections=${oldApp.rejections.length}`);
oldApp.write(() => oldApp.db.run("UPDATE fantasy_team SET name = 'after local rebuild' WHERE id = 't1'"));
await oldApp.waitFor(() => oldApp.pendingBatches() === 0);
check("local triggers were re-created by the local migration: a write after the rebuild is captured and synced", (await admin<any[]>(hub.base, M1, "query", { sql: "SELECT name FROM fantasy_team WHERE id='t1'" }))[0].name === "after local rebuild");
await hub.stop();
process.exit(summary("spike B"));
