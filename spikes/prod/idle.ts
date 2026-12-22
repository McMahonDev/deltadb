/**
 * Idle WebSocket survival against a deployed Worker (or local, for comparison). N sockets with no traffic from the client and N sockets
 * with a client "ping" every 30 s (answered by the hub's auto-response, which does not wake a hibernated object). At each checkpoint a
 * server-side ingest changes a row; every socket must receive the diff. Also a client write at the end. Logs one line per event.
 */
import { appendFileSync } from "node:fs";
import { migrations } from "../hub-worker/migrations.gen.ts";
import { admin, check, newClient, REMOTE, root, sleep, startHub, summary } from "../hub-worker/shared.ts";
import type { Sub } from "../../src/client/engine.ts";

const minutes = (process.env.IDLE_CHECKPOINTS ?? "1,5,10,20,30,35").split(",").map(Number);
const logFile = root + (process.env.IDLE_LOG ?? ".tmp/prod/idle.log");
const log = (s: string) => { const line = `${new Date().toISOString()}  ${s}`; console.log(line); appendFileSync(logFile, line + "\n"); };
const hub = startHub({ port: 8830, persist: root + ".tmp/idle-" + Date.now().toString(36) });
await hub.ready;
const L = "IDLE-" + Date.now().toString(36);
await admin(hub.base, L, "ingest", { statements: [
  { sql: "INSERT INTO fantasy_team(id,league_id,name,abbr,waiver_priority) VALUES ('t1',?,'A','A',1)", params: [L] },
  { sql: "INSERT INTO roster_entry(id,league_id,team_id,player_id,slot,acquired_via,acquired_at) VALUES ('r1',?,'t1','p1','BN','draft',1)", params: [L] },
] });
const SUBS: Sub[] = [{ id: "re", table: "roster_entry" }];
const SLOTS = ["QB", "RB", "WR", "TE", "FLEX", "BN", "IR"];
const mk = (name: string, keep?: number) => newClient(hub.base, L, "alice:manager:t1", name, migrations, SUBS, undefined, keep ? { keepaliveMs: keep } : {});
const quiet = [1, 2, 3].map((i) => mk(`quiet-${i}`));
const pinged = [1, 2, 3].map((i) => mk(`ping30-${i}`, 30_000));
const all = [...quiet, ...pinged];
for (const c of all) c.start();
await Promise.all(all.map((c) => c.waitFor(() => c.status === "live", 20000)));
const info0 = await admin(hub.base, L, "info");
log(`connected ${all.length} sockets (3 silent, 3 with a 30 s ping); hub reports sockets=${info0.sockets}, wokeAt=${info0.migrationLog.wokeAt}`);
const t0 = Date.now();
let step = 0;
let prevWoke = info0.migrationLog.wokeAt as number;
for (const m of minutes) {
  const wait = t0 + m * 60_000 - Date.now();
  if (wait > 0) await sleep(wait);
  step++;
  const before = await admin(hub.base, L, "info");
  const slot = SLOTS[step % SLOTS.length];
  const sent = performance.now();
  await admin(hub.base, L, "ingest", { statements: [{ sql: "UPDATE roster_entry SET slot = ? WHERE id = 'r1'", params: [slot] }] });
  const got: Record<string, number | null> = {};
  await Promise.all(all.map(async (c) => {
    try { await c.waitFor(() => c.all<any>("SELECT slot FROM roster_entry WHERE id='r1'")[0]?.slot === slot, 15000); got[c.o_clientId()] = Math.round(performance.now() - sent); } catch { got[c.o_clientId()] = null; }
  }));
  const after = await admin(hub.base, L, "info");
  const lost = all.filter((c) => got[c.o_clientId()] === null).map((c) => c.o_clientId());
  log(`t=${m} min: diff delivered to ${all.length - lost.length}/${all.length} sockets (ms after ingest: ${all.map((c) => got[c.o_clientId()]).join(",")}); hub sockets=${after.sockets}; object re-created (hibernated and woken) since the previous checkpoint: ${before.migrationLog.wokeAt !== prevWoke}; wokeAt=${after.migrationLog.wokeAt}`);
  prevWoke = after.migrationLog.wokeAt;
  check(`t=${m} min: every socket still receives diffs`, lost.length === 0, lost.join(","));
}
const closes = all.flatMap((c) => c.closes.map((x) => `${c.o_clientId()}:${x.code}@${new Date(x.at).toISOString()}`));
check("no socket was closed by the platform during the whole run (silent or pinged)", closes.length === 0, closes.join(" "));
log(`pongs received: ${pinged.map((c) => c.pongs).join(",")} (expected about ${Math.floor(minutes[minutes.length - 1] * 2)} each)`);
const w = quiet[0];
const sent = performance.now();
w.write(() => w.db.run("UPDATE roster_entry SET slot = 'IR' WHERE id = 'r1'"));
await w.waitFor(() => w.pendingBatches() === 0, 15000);
check("a client write after the long idle is acknowledged", w.rejections.length === 0, `${Math.round(performance.now() - sent)} ms`);
for (const c of all) c.disconnect();
await hub.stop();
process.exit(summary("idle survival"));
