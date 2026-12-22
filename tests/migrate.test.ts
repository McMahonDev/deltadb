import assert from "node:assert/strict";
import { test } from "node:test";
import { openNodeDb } from "../src/core/node.ts";
import { MigrationHistoryError, MigrationOverBudget, estimateCost, migrate } from "../src/core/migrate.ts";
import { CLOSE } from "../src/core/protocol.ts";
import { defineRules } from "../src/schema/index.ts";
import { createTestHub } from "../src/server/testing.ts";
import type { HubAlert } from "../src/server/core.ts";
import { migrations as all } from "./fixtures/evolve/generated.ts";
import { schema } from "./fixtures/evolve/schema.ts";

const rules = defineRules(schema, { team: { read: true, clientWrites: true }, member: { read: true, clientWrites: true } });
/** `hub.deploy(n)` = redeploy the code with migrations 0..n, then the object restarts (wakes) */
const mkHub = (upTo: number, extra: Record<string, unknown> = {}) => {
  const state = { migrations: all.slice(0, upTo + 1), extra };
  const hub = createTestHub(() => ({ migrations: state.migrations, rules, ...state.extra }));
  return Object.assign(hub, { deploy(n: number, more: Record<string, unknown> = {}) { state.migrations = all.slice(0, n + 1); Object.assign(state.extra, more); hub.restart(); }, state });
};
const seed = (hub: ReturnType<typeof mkHub>, teams: number, perTeam: number) => {
  const stmts: Array<{ sql: string; params: any[] }> = [];
  for (let t = 0; t < teams; t++) {
    stmts.push({ sql: `INSERT INTO team(id, name) VALUES (?, ?)`, params: [`t${t}`, `team ${t}`] });
    for (let m = 0; m < perTeam; m++) stmts.push({ sql: `INSERT INTO member(id, team_id, name, score) VALUES (?, ?, ?, ?)`, params: [`t${t}-m${m}`, `t${t}`, `m${m}`, m] });
  }
  for (let i = 0; i < stmts.length; i += 500) hub.core.ingest({ statements: stmts.slice(i, i + 500) });
};
const sums = (hub: ReturnType<typeof mkHub>) => hub.core.stats(["team", "member"]);

test("classification: new tables and columns are additive, a table rebuild is breaking", () => {
  assert.deepEqual(all.map((m) => m.compat), ["additive", "additive", "breaking"]);
});

test("a table rebuild on a woken hub keeps the child rows (foreign keys are switched off for it) and keeps capturing afterwards", () => {
  const hub = mkHub(1);
  seed(hub, 3, 4);
  const before = sums(hub);
  const head = hub.core.head();
  hub.restart(); // same code, nothing to do
  assert.equal(hub.core.migrationLog?.applied.length, 0);
  hub.deploy(2); // redeploy with the third migration
  assert.deepEqual(hub.core.migrationLog?.applied, ["0002_step3"]);
  assert.deepEqual(sums(hub), before, "every team and member survived the DROP TABLE of the parent");
  assert.equal(hub.core.head(), head, "a migration is not a user write: no seq, nothing to fan out");
  assert.equal(hub.core.schemaIdx(), 2);
  assert.equal(hub.db.all<any>(`SELECT count(*) n FROM _dd_migrations`)[0].n, 3);
  assert.equal(hub.db.all<any>(`PRAGMA foreign_keys`)[0].foreign_keys, 1, "foreign keys are back on for normal operation");
  // capture still works on the rebuilt table
  hub.core.ingest({ statements: [{ sql: `INSERT INTO team(id) VALUES ('after')` }] });
  assert.equal(hub.core.head(), head + 1);
  assert.equal(hub.db.all<any>(`SELECT name FROM team WHERE id = 'after'`)[0].name, "unnamed");
  // ... and the schema gate now protects old clients
  assert.equal(hub.core.minClientSchema(), 2);
});

test("a hub that is already up to date writes nothing on a warm wake (so foreign keys can be switched back on in the same event)", () => {
  const hub = mkHub(2);
  seed(hub, 1, 1);
  const calls: string[] = [];
  const orig = hub.db.run.bind(hub.db);
  hub.db.run = (sql: string, params?: any[]) => { if (!/^\s*(PRAGMA|CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS)/i.test(sql)) calls.push(sql); return orig(sql, params as any); };
  hub.restart();
  assert.deepEqual(calls, [], "no inserts, updates or trigger rebuilds on a warm wake");
});

test("a migration whose estimated rebuild cost is over the budget is refused with an alert, serves nobody, and loses nothing", () => {
  const alerts: HubAlert[] = [];
  const hub = mkHub(1, { limits: { migrationBudgetMs: 5, rebuildUsPerRow: 5 }, onAlert: (a: HubAlert) => alerts.push(a) });
  seed(hub, 3000, 1);
  const ws = hub.connect({ userId: "u", role: "member" });
  hub.deploy(2);
  assert.equal(hub.core.blocked?.reason, "migration_over_budget");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, "migration_over_budget");
  assert.match(alerts[0].message, /rebuild of team/);
  assert.equal(ws.closed?.code, CLOSE.maintenance, "connected sockets are closed with 4503 so clients back off");
  assert.throws(() => hub.core.ingest({ statements: [{ sql: `INSERT INTO team(id) VALUES ('x')` }] }), /not serving writes/);
  assert.equal(hub.core.schemaIdx(), 1, "still on the old schema, data untouched");
  assert.equal(hub.db.all<any>(`SELECT count(*) n FROM member`)[0].n, 3000);
  const ws2 = hub.connect({ userId: "u", role: "member" });
  hub.send(ws2, { t: "hello", v: 1, clientId: "c", schema: 1, lastSeq: null, epoch: null, subs: [] });
  assert.equal(ws2.closed?.code, CLOSE.maintenance);
});

test("the chunked path finishes an over-budget migration in slices, survives a restart in the middle, and ends identical", () => {
  const hub = mkHub(1);
  seed(hub, 40, 5); // 40 team rows rebuilt (parent), 240 rows overall
  const before = sums(hub);
  hub.deploy(2, { limits: { migrationBudgetMs: 0.1, rebuildUsPerRow: 5 } });
  assert.equal(hub.core.blocked?.reason, "migration_over_budget");
  let steps = 0, copied = 0;
  let r = hub.core.migrateStep({ rows: 15 }); steps++; copied += r.copied;
  assert.equal(r.done, false);
  assert.equal(hub.core.schemaIdx(), 1);
  hub.restart(); // the object is evicted between slices
  assert.equal(hub.core.blocked?.reason, "migrating", "a restart in the middle resumes as 'migrating', not as a fresh attempt");
  while (!r.done) { r = hub.core.migrateStep({ rows: 15 }); steps++; copied += r.copied; assert.ok(steps < 20); }
  assert.equal(copied, 40);
  assert.ok(steps >= 3);
  assert.equal(hub.core.blocked, null);
  assert.equal(hub.core.schemaIdx(), 2);
  assert.deepEqual(sums(hub), before);
  assert.equal(hub.db.all<any>(`SELECT count(*) n FROM sqlite_master WHERE name = '__new_team'`)[0].n, 0);
  hub.core.ingest({ statements: [{ sql: `UPDATE team SET name = 'renamed' WHERE id = 't1'` }] });
  assert.equal(hub.db.all<any>(`SELECT count(*) n FROM _dd_log`)[0].n, 0);
});

test("estimateCost counts rebuilds and index builds from live row counts", () => {
  const hub = mkHub(1);
  seed(hub, 10, 10);
  const e = estimateCost(hub.db, all.filter((m) => m.idx === 2), 5);
  assert.equal(e.items[0].kind, "rebuild");
  assert.equal(e.items[0].rows, 10);
  assert.ok(Math.abs(e.totalMs - 0.05) < 1e-9);
});

test("history is verified: an applied migration that was edited afterwards, or a database ahead of the code, is refused", () => {
  const db = openNodeDb();
  const run = <T>(fn: () => T) => db.tx(fn);
  migrate(db, all, run);
  const edited = all.map((m) => (m.idx === 1 ? { ...m, hash: "edited" } : m));
  assert.throws(() => migrate(db, edited, run), MigrationHistoryError);
  assert.throws(() => migrate(db, all.slice(0, 2), run), /newer database/);
});

test("a migration that changes data bumps the epoch so clients resync", () => {
  const hub = mkHub(1);
  const epoch = hub.core.meta("epoch");
  hub.state.migrations = [...all, { idx: 3, tag: "0003_data", hash: "d", statements: ["UPDATE member SET score = score + 1"], capture: all[2].capture, compat: "breaking", data: true }];
  hub.restart();
  assert.notEqual(hub.core.meta("epoch"), epoch);
});

test("an over-budget estimate does not apply to a client (no budget given) and migrations are idempotent", () => {
  const db = openNodeDb();
  const r1 = migrate(db, all, (fn) => db.tx(fn));
  assert.deepEqual(r1.applied, ["0000_step1", "0001_step2", "0002_step3"]);
  const r2 = migrate(db, all, (fn) => db.tx(fn));
  assert.deepEqual(r2.applied, []);
  assert.throws(() => migrate(openNodeDb(), all, (fn) => fn(), { budgetMs: -1 }).from, (e: unknown) => e instanceof Error);
  void MigrationOverBudget;
});

test("withoutTables: drops the statements that build, index, rebuild or fill the named tables, and only those", async () => {
  const { withoutTables } = await import("../src/core/generate.ts");
  const st = [
    "CREATE TABLE `secret` (\n\t`id` text PRIMARY KEY NOT NULL\n)",
    "CREATE TABLE `secretary` (`id` text)",
    "CREATE UNIQUE INDEX `secret_id` ON `secret` (`id`)",
    "CREATE INDEX `secretary_idx` ON `secretary` (`id`)",
    "-- a comment\nALTER TABLE `secret` ADD `x` text",
    "CREATE TABLE `__new_secret` (`id` text)",
    "INSERT INTO `__new_secret`(`id`) SELECT `id` FROM `secret`",
    "DROP TABLE `secret`",
    "ALTER TABLE `__new_secret` RENAME TO `secret`",
    "CREATE TABLE `keep` (`id` text)",
    "INSERT INTO `keep` (`id`) VALUES ('a')",
  ];
  const left = withoutTables(st, ["secret"]);
  assert.deepEqual(left, [st[1], st[3], st[9], st[10]], "secretary is a different table");
  assert.deepEqual(withoutTables(st, []), st);
});
