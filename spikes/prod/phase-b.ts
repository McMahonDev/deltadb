/** Phase B (after the deploy that adds migrations 2 and 3): cold-wake times of scopes with 0, 100k and 300k rows, FK behaviour, FK pragma after a deploy-triggered wake. */
import { readFileSync } from "node:fs";
import { admin, check, REMOTE, summary } from "../hub-worker/shared.ts";
if (!REMOTE) throw new Error("set HUB_URL and HUB_KEY");
const sc = JSON.parse(readFileSync(new URL("../../.tmp/prod/scopes.json", import.meta.url), "utf8")) as { run: string; pm1: string; pm2: string; big: string[] };
const fk = JSON.parse(readFileSync(new URL("../../.tmp/prod/fk-run.json", import.meta.url), "utf8")) as { run: string; boots: Record<string, string> };
const q = `key=${encodeURIComponent(REMOTE.key)}`;
const t = async <T,>(f: () => Promise<T>) => { const t0 = performance.now(); const r = await f(); return { r, ms: Math.round(performance.now() - t0) }; };

console.log("== warm round-trip baseline to a scope that is already awake (HTTP info call from this machine) ==");
const warm: number[] = [];
for (let i = 0; i < 9; i++) warm.push((await t(() => admin(REMOTE!.base, sc.pm1, "info"))).ms);
const warmMed = warm.sort((a, b) => a - b)[4];
console.log(`   median ${warmMed} ms (min ${warm[0]}, max ${warm[8]}); the wake below is measured as cold request time minus this`);
// PM1 was just touched by the loop above: use PM2 (never touched since the deploy) for the small cold wake
console.log("\n== the first request after the deploy wakes each scope and runs its lazy migration inside blockConcurrencyWhile ==");
const cold: Array<{ scope: string; rows: number; ms: number; log: any }> = [];
for (const [scope, rows] of [[sc.pm2, 0], [sc.big[0], 100_000], [sc.big[1], 300_000]] as Array<[string, number]>) {
  const { r, ms } = await t(() => admin(REMOTE!.base, scope, "info"));
  cold.push({ scope, rows, ms, log: r.migrationLog });
  console.log(`   ${scope.padEnd(22)} ${String(rows).padStart(7)} player rows: first request ${String(ms).padStart(6)} ms  (migrations applied: ${r.migrationLog.applied.join(", ")}; the scope's own clock reads ${r.migrationLog.ms} ms because Date.now() does not advance during synchronous code in a Worker)`);
}
for (const c of cold.slice(1)) console.log(`   => ${c.rows} rows: migration cost about ${c.ms - warmMed} ms over a warm round trip`);
check("100k-row table rebuilt on wake inside blockConcurrencyWhile (well under the 30 s limit)", cold[1].ms < 30_000, `${cold[1].ms} ms`);
const big = sc.big[0];
const stats = (await admin(REMOTE.base, big, "stats", { tables: ["player"] })).player;
check("every row survived the rebuild", stats.count === 100_000, `${stats.count}`);
const tsql = (await admin<any[]>(REMOTE.base, big, "query", { sql: "SELECT sql FROM sqlite_master WHERE name = 'player'" }))[0].sql as string;
check("the rebuilt table has the new CHECK and the index was recreated", /adp_nonneg/.test(tsql) && (await admin<any[]>(REMOTE.base, big, "query", { sql: "SELECT count(*) n FROM sqlite_master WHERE name = 'player_pro_team'" }))[0].n === 1);
check("foreign_keys is ON again after the migration (ensureFk at the start of the next event)", (await admin<any[]>(REMOTE.base, big, "query", { sql: "PRAGMA foreign_keys" }))[0].foreign_keys === 1);
const trig = (await admin<any[]>(REMOTE.base, big, "query", { sql: "SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND name LIKE '\\_dd\\_player\\_%' ESCAPE '\\'" }))[0].n;
check("capture triggers for the rebuilt table exist again", trig === 4, `${trig} triggers`);

console.log("\n== FK ON DELETE CASCADE children across the parent-table rebuild (migration 2 rebuilds fantasy_team) ==");
for (const [name, scope] of [["PM1 (touched only after the deploy)", sc.pm1], ["PM2", sc.pm2]] as const) {
  const kids = (await admin<any[]>(REMOTE.base, scope, "query", { sql: "SELECT count(*) n FROM roster_entry" }))[0].n;
  const fkc = await admin<any[]>(REMOTE.base, scope, "query", { sql: "PRAGMA foreign_key_check" });
  const info = await admin(REMOTE.base, scope, "info");
  check(`${name}: migrated ${info.migrationLog.from} -> ${info.migrationLog.to}; the 3 roster_entry children survived; foreign_key_check clean`, kids === 3 && fkc.length === 0 && info.schema === 3, `${kids} children`);
}

console.log("\n== FK pragma on objects that woke from storage after the deploy (fresh instance: boot id changed) ==");
const rows: any[] = [];
for (const kind of Object.keys(fk.boots)) rows.push(await (await fetch(`${REMOTE.base}/fk3?phase=probe&kind=${kind}&run=${fk.run}&${q}`)).json());
for (const r of rows) console.log(`   ${r.kind.padEnd(22)} start=${r.start}  after PRAGMA foreign_keys = OFF: ${r.afterOff === 0 ? "OFF took effect" : "IGNORED (still ON)"}   new instance: ${r.boot !== fk.boots[r.kind]}`);
const expect: Record<string, number> = { none: 0, select: 0, create_if_not_exists: 1, insert_or_ignore: 1, update: 1 };
check("FK pragma behaviour in production equals local workerd for all five cases", rows.every((r) => r.afterOff === expect[r.kind] && r.start === 1 && r.boot !== fk.boots[r.kind]));
process.exit(summary("production phase B"));
