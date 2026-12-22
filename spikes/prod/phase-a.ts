/** Phase A (deployed Worker, migrations capped at 1): probes, FK setup objects, and big/small scopes to be migrated by the next deploy. Fake data only. */
import { admin, REMOTE } from "../hub-worker/shared.ts";
if (!REMOTE) throw new Error("set HUB_URL and HUB_KEY");
const q = `key=${encodeURIComponent(REMOTE.key)}`;
const get = async (path: string) => { const t0 = performance.now(); const r = await fetch(`${REMOTE!.base}${path}${path.includes("?") ? "&" : "?"}${q}`); const j = await r.json(); return { j, ms: Math.round(performance.now() - t0) }; };
const run = Date.now().toString(36);

console.log("== production DO SQLite probe ==");
const probe = (await get(`/probe?run=${run}`)).j as Record<string, unknown>;
for (const [k, v] of Object.entries(probe)) console.log(k.padEnd(52), JSON.stringify(v).slice(0, 190));
console.log("\n== capture vectors inside PRODUCTION Durable Objects (one fresh DO per vector) ==");
const vec = (await get(`/vectors?run=${run}`)).j as Array<{ name: string; ok: boolean; detail?: string }>;
for (const r of vec) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  " + r.detail : ""}`);
console.log(`${vec.filter((r) => r.ok).length}/${vec.length} capture vectors passed in production Durable Object SQLite`);

console.log("\n== FK pragma objects: setup now, probe after eviction ==");
const kinds = ["none", "select", "create_if_not_exists", "insert_or_ignore", "update"];
const boots: Record<string, string> = {};
for (const kind of kinds) { const r = (await get(`/fk3?phase=setup&kind=${kind}&run=${run}`)).j as { boot: string }; boots[kind] = r.boot; }
console.log(JSON.stringify({ run, boots }));
await Bun_write(`.tmp/prod/fk-run.json`, JSON.stringify({ run, boots }));

console.log("\n== seed small scopes at migration 1 (fantasy_team parents with roster_entry children, ON DELETE CASCADE) ==");
for (const L of [`PM1-${run}`, `PM2-${run}`]) {
  await admin(REMOTE.base, L, "ingest", { statements: [
    { sql: "INSERT INTO fantasy_team(id,league_id,name,abbr,waiver_priority) VALUES ('t1',?,'Taco Corp','TC',1),('t2',?,'Bandits','BB',2)", params: [L, L] },
    { sql: "INSERT INTO roster_entry(id,league_id,team_id,player_id,slot,acquired_via,acquired_at) VALUES ('r1',?,'t1','p1','BN','draft',1),('r2',?,'t1','p2','QB','draft',1),('r3',?,'t2','p3','BN','draft',1)", params: [L, L, L] },
  ] });
  const i = await admin(REMOTE.base, L, "info");
  console.log(L, JSON.stringify(i.migrationLog));
}
await Bun_write(`.tmp/prod/scopes.json`, JSON.stringify({ run, pm1: `PM1-${run}`, pm2: `PM2-${run}` }));

async function seedBig(scope: string, n: number) {
  const CH = 10_000, t0 = performance.now();
  for (let off = 0; off < n; off += CH) {
    const rows = Math.min(CH, n - off);
    await admin(REMOTE!.base, scope, "ingest", { key: `seed-${off}`, statements: [{
      sql: `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?)
            INSERT INTO player(id, name, positions, pro_team_id, active, adp)
            SELECT printf('p%08d', x + ?), 'Player ' || (x + ?), '["QB"]', 'T' || (x % 32), x % 5 != 0, x FROM c`,
      params: [rows, off, off] }] });
  }
  const s = (performance.now() - t0) / 1000;
  const st = (await admin(REMOTE!.base, scope, "stats", { tables: ["player"] })).player;
  console.log(`${scope}: ${st.count} player rows seeded in ${s.toFixed(1)} s (${Math.round(n / s)} rows/s, 10,000-row ingest calls with capture triggers on)`);
}
const sizes = (process.argv[2] ?? "100000,300000").split(",").map(Number);
const names: string[] = [];
for (const n of sizes) { const name = `BIG${n / 1000}k-${run}`; names.push(name); console.log("\n== seed " + name); await seedBig(name, n); }
await Bun_write(`.tmp/prod/scopes.json`, JSON.stringify({ run, pm1: `PM1-${run}`, pm2: `PM2-${run}`, big: names }));

async function Bun_write(path: string, text: string) { const { writeFileSync } = await import("node:fs"); writeFileSync(new URL("../../" + path, import.meta.url), text); }
