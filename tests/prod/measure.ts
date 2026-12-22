/**
 * Production measurements of the wake migration and the chunked path on the throwaway Worker (tests/prod). Fake data only.
 * Needs DELTADB_PROD_URL, DELTADB_PROD_KEY, DELTADB_PROD_RUN (see tests/workerd/harness.ts). Deploys three times (MAX_MIGRATION 1, then 2,
 * then 2 with a small budget), because a deployed object only runs new code after it has been evicted.
 */
import { generateLeague } from "../../examples/benchwarmer-league/generate.ts";
import { deployRemote, rpc, upgradeStatus } from "../workerd/harness.ts";

const base = process.env.DELTADB_PROD_URL!;
const now = () => performance.now();
const ms = (x: number) => `${x.toFixed(0)} ms`;
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const timed = async <T>(fn: () => Promise<T>): Promise<[T, number]> => { const t = now(); const r = await fn(); return [r, now() - t]; };
const TEAMS = 100_000, MEMBERS = 20_000;

async function seedEvolve(scope: string) {
  const t0 = now();
  for (let off = 0; off < TEAMS; off += 10_000)
    await rpc(base, "evolve", scope, "ingest", { statements: [{ sql: `WITH RECURSIVE c(i) AS (SELECT ? UNION ALL SELECT i + 1 FROM c WHERE i < ?) INSERT INTO team(id, name) SELECT 't' || i, 'team ' || i FROM c`, params: [off, off + 9_999] }] });
  for (let off = 0; off < MEMBERS; off += 10_000)
    await rpc(base, "evolve", scope, "ingest", { statements: [{ sql: `WITH RECURSIVE c(i) AS (SELECT ? UNION ALL SELECT i + 1 FROM c WHERE i < ?) INSERT INTO member(id, team_id, name, score) SELECT 'm' || i, 't' || i, 'm' || i, i FROM c`, params: [off, off + 9_999] }] });
  const s = now() - t0;
  console.log(`   seeded ${scope}: ${TEAMS} team + ${MEMBERS} member rows in ${ms(s)} (${Math.round(((TEAMS + MEMBERS) / s) * 1000)} rows/s, 10,000 rows per ingest call, capture triggers on)`);
}

console.log("== A. deploy MAX_MIGRATION=1, seed ==");
await deployRemote({ MAX_MIGRATION: "1" });
await seedEvolve("big-m"); await seedEvolve("chunk-m");
const data = generateLeague({ stage: "inseason", teams: 12, rounds: 16, players: 400, weeks: 14, playedWeeks: 8, seed: 7 });
const [, tLeague] = await timed(async () => { for (let i = 0; i < data.rows.length; i += 200) await rpc(base, "league", "cold-m", "ingestRows", { key: `s${i}`, rows: data.rows.slice(i, i + 200) }); });
console.log(`   league: ${data.rows.length} synthetic rows by ingestRows in 200-row calls: ${ms(tLeague)} (${Math.round((data.rows.length / tLeague) * 1000)} rows/s over the internet, ${Math.ceil(data.rows.length / 200)} calls)`);
const warm: number[] = [];
for (let i = 0; i < 12; i++) warm.push((await timed(() => rpc(base, "evolve", "big-m", "info")))[1]);
console.log(`   warm round trip to an awake object: median ${ms(median(warm))} (min ${ms(Math.min(...warm))}, max ${ms(Math.max(...warm))})`);
const warmBase = median(warm);
const before = await rpc(base, "evolve", "big-m", "stats", { tables: ["team", "member"] });

console.log("\n== B. deploy MAX_MIGRATION=2 (a table rebuild of team), then the first request wakes each object ==");
await deployRemote({ MAX_MIGRATION: "2" });
const [coldLeague, tCold] = await timed(() => rpc(base, "league", "cold-m", "info"));
console.log(`   league scope ${data.rows.length} rows, evicted, no migration: first request ${ms(tCold)} (head ${coldLeague.head}, migrations applied ${JSON.stringify(coldLeague.migrationLog?.applied ?? [])}); warm baseline ${ms(warmBase)}`);
const [again] = await timed(() => rpc(base, "league", "cold-m", "info"));
const warm2: number[] = []; for (let i = 0; i < 6; i++) warm2.push((await timed(() => rpc(base, "league", "cold-m", "info")))[1]);
console.log(`   the same scope awake again: median ${ms(median(warm2))} (sockets ${again.sockets})`);
const [info, tMig] = await timed(() => rpc(base, "evolve", "big-m", "info"));
console.log(`   evolve big-m ${TEAMS} team rows: first request ${ms(tMig)} -> schema ${info.schema}, applied ${JSON.stringify(info.migrationLog?.applied)}; rebuild cost over a warm round trip ${ms(tMig - warmBase)} = ${Math.round((TEAMS / Math.max(1, tMig - warmBase)) * 1000)} rebuilt rows/s`);
const after = await rpc(base, "evolve", "big-m", "stats", { tables: ["team", "member"] });
console.log(`   rows and checksums equal before and after: ${JSON.stringify(before) === JSON.stringify(after)}`);
const fk = await rpc(base, "evolve", "big-m", "query", { sql: "PRAGMA foreign_keys" });
console.log(`   foreign_keys after the wake migration: ${fk[0].foreign_keys}`);

console.log("\n== C. deploy MAX_MIGRATION=2 with a 100 ms budget: the estimate is over it, so the object refuses and waits for the chunked path ==");
await deployRemote({ MAX_MIGRATION: "2", BUDGET_MS: "100" });
const [blocked, tBlocked] = await timed(() => rpc(base, "evolve", "chunk-m", "info"));
console.log(`   first request ${ms(tBlocked)}: blocked=${blocked.blocked?.reason}, schema still ${blocked.schema}; estimate ${JSON.stringify(blocked.blocked?.detail ?? {}).slice(0, 160)}`);
const cost = await rpc(base, "evolve", "chunk-m", "cost");
console.log(`   pendingMigrationCost: ${JSON.stringify(cost)}`);
console.log(`   websocket upgrade while blocked: HTTP ${await upgradeStatus(`${base}/evolve/chunk-m/ws?token=u:member`)}`);
try { await rpc(base, "evolve", "chunk-m", "ingest", { statements: [{ sql: "SELECT 1" }] }); console.log("   ingest while blocked: NOT refused"); } catch (e) { console.log(`   ingest while blocked: refused (${(e as Error).message.slice(0, 80)})`); }
let done = false, steps = 0, tTotal = 0; const stepMs: number[] = [];
while (!done && steps < 40) { const [r, t] = await timed(() => rpc(base, "evolve", "chunk-m", "step", { rows: 20_000 })); steps++; tTotal += t; stepMs.push(t); done = r.done; }
console.log(`   chunked path: ${steps} step calls of up to 20,000 rows, ${ms(tTotal)} in total (per call ${stepMs.map(ms).join(", ")}); ${Math.round((TEAMS / (tTotal - steps * warmBase)) * 1000)} rows/s after subtracting a warm round trip per call`);
const info2 = await rpc(base, "evolve", "chunk-m", "info");
const after2 = await rpc(base, "evolve", "chunk-m", "stats", { tables: ["team", "member"] });
console.log(`   after: blocked=${info2.blocked}, schema ${info2.schema}, rows equal to a never-blocked scope: ${JSON.stringify(after2) === JSON.stringify(before)}; upgrade now HTTP ${await upgradeStatus(`${base}/evolve/chunk-m/ws?token=u:member`)}`);
