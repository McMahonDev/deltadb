/**
 * Latency percentiles with real WebSocket clients: one writer commits a row update locally; we time (a) write -> ack at the writer and
 * (b) write -> the update applied in every listener's local SQLite (median listener and slowest listener), for several fan-out sizes.
 * Same script against local workerd or the deployed throwaway Worker (HUB_URL / HUB_KEY). All clients run in this one process.
 */
import { migrations } from "../hub-worker/migrations.gen.ts";
import { admin, newClient, REMOTE, root, sleep, startHub } from "../hub-worker/shared.ts";
import type { Sub } from "../../src/client/engine.ts";

const sizes = (process.env.LAT_SIZES ?? "1,10,50,100").split(",").map(Number);
const writes = Number(process.env.LAT_WRITES ?? 100);
const hub = startHub({ port: 8831, persist: root + ".tmp/lat-" + Date.now().toString(36) });
await hub.ready;
const SUBS: Sub[] = [{ id: "re", table: "roster_entry" }];
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const fmt = (a: number[]) => `p50 ${pct(a, 50).toFixed(0).padStart(4)}  p90 ${pct(a, 90).toFixed(0).padStart(4)}  p99 ${pct(a, 99).toFixed(0).padStart(4)}  max ${Math.max(...a).toFixed(0).padStart(4)} ms`;
console.log(`target: ${REMOTE ? REMOTE.base : "local workerd (wrangler dev)"}; ${writes} sequential writes per size`);
for (const N of sizes) {
  const L = `LAT${N}-` + Date.now().toString(36);
  await admin(hub.base, L, "ingest", { statements: [
    { sql: "INSERT INTO fantasy_team(id,league_id,name,abbr,waiver_priority) VALUES ('t1',?,'A','A',1)", params: [L] },
    { sql: "INSERT INTO roster_entry(id,league_id,team_id,player_id,slot,acquired_via,acquired_at) VALUES ('r1',?,'t1','p1','BN','draft',1)", params: [L] },
  ] });
  const writer = newClient(hub.base, L, "alice:manager:t1", "w", migrations, SUBS);
  const listeners = Array.from({ length: N }, (_, i) => newClient(hub.base, L, "alice:manager:t1", `l${i}`, migrations, SUBS));
  const tConn = performance.now();
  for (const c of [writer, ...listeners]) c.start();
  await Promise.all([writer, ...listeners].map((c) => c.waitFor(() => c.status === "live", 60000)));
  const connectMs = performance.now() - tConn;
  let token = -1, t0 = 0;
  let ackAt = 0; const seen = new Map<number, number>();
  const note = (c: typeof writer) => c.all<any>("SELECT note FROM roster_entry WHERE id='r1'")[0]?.note;
  writer.onChange(() => { if (ackAt === 0 && note(writer) === String(token) && writer.pendingBatches() === 0) ackAt = performance.now(); });
  listeners.forEach((c, i) => c.onChange(() => { if (!seen.has(i) && note(c) === String(token)) seen.set(i, performance.now()); }));
  const ack: number[] = [], med: number[] = [], slow: number[] = [];
  for (let k = -10; k < writes; k++) {                       // 10 warm-up writes are not counted
    token = k; ackAt = 0; seen.clear();
    t0 = performance.now();
    writer.write(() => writer.db.run("UPDATE roster_entry SET note = ? WHERE id = 'r1'", [String(k)]));
    await writer.waitFor(() => ackAt > 0 && seen.size === N, 20000);
    if (k >= 0) { ack.push(ackAt - t0); const t = [...seen.values()].map((x) => x - t0).sort((a, b) => a - b); med.push(t[Math.floor(t.length / 2)]); slow.push(t[t.length - 1]); }
  }
  console.log(`\n${String(N).padStart(3)} listeners (connect + initial sync of all ${N + 1} sockets: ${connectMs.toFixed(0)} ms)`);
  console.log(`   write -> ack at writer              ${fmt(ack)}`);
  console.log(`   write -> applied, median listener   ${fmt(med)}`);
  console.log(`   write -> applied, slowest listener  ${fmt(slow)}`);
  for (const c of [writer, ...listeners]) c.disconnect();
  await sleep(500);
}
await hub.stop();
process.exit(0);
