/**
 * Two small measurements against the local hub (workerd via wrangler dev, nothing deployed):
 *  1. Does a scope survive WebSocket hibernation (object evicted from memory while sockets stay open)?
 *  2. Rough fan-out cost: N connected clients with a full-table shape, one commit, time until every client has the diff.
 * Numbers are from local workerd on one machine: they say whether the design works, not what production costs.
 */
import { migrations } from "../hub-worker/migrations.gen.ts";
import { admin, check, newClient, root, sleep, startHub, summary } from "../hub-worker/shared.ts";
import type { Sub } from "../../src/client/engine.ts";
import { eq } from "../../src/core/predicate.ts";

const hub = startHub({ port: 8814, persist: root + ".tmp/hib-" + Date.now().toString(36) });
await hub.ready;
const L = "H-" + Date.now().toString(36);
await admin(hub.base, L, "ingest", { statements: [
  { sql: "INSERT INTO fantasy_team(id,league_id,name,abbr,waiver_priority) VALUES ('t1',?,'A','A',1)", params: [L] },
  { sql: "INSERT INTO roster_entry(id,league_id,team_id,player_id,slot,acquired_via,acquired_at) VALUES ('r1',?,'t1','p1','BN','draft',1)", params: [L] },
] });
const SUBS: Sub[] = [{ id: "re", table: "roster_entry" }];
const SLOTS = ["QB", "RB", "WR", "TE", "FLEX", "BN", "IR"];

console.log("== 1. hibernation ==");
const c = newClient(hub.base, L, "alice:manager:t1", "hib-1", migrations, SUBS);
c.start(); await c.waitFor(() => c.status === "live");
const woke0 = (await admin(hub.base, L, "info")).migrationLog.wokeAt;
console.log("   idle for 20 s with the socket open (workerd hibernates a DO with only hibernatable sockets after about 10 s) ...");
await sleep(20_000);
await admin(hub.base, L, "ingest", { statements: [{ sql: "UPDATE roster_entry SET slot = 'IR' WHERE id = 'r1'" }] });
await c.waitFor(() => c.all<any>("SELECT slot FROM roster_entry WHERE id='r1'")[0].slot === "IR");
const woke1 = (await admin(hub.base, L, "info")).migrationLog.wokeAt;
check("a diff reaches a client whose socket sat through an idle period", true);
check("the object was re-created in between (wokeAt changed): sockets, subscriptions and the version gate came back from the socket attachment", woke1 !== woke0, `wokeAt ${woke0} -> ${woke1}`);
check("client write after the wake is accepted", (c.write(() => c.db.run("UPDATE roster_entry SET slot = 'BN' WHERE id = 'r1'")), await c.waitFor(() => c.pendingBatches() === 0), c.rejections.length === 0));
c.disconnect();

console.log("\n== 2. fan-out ==");
for (const N of [10, 50, 100]) {
  const cs = Array.from({ length: N }, (_, i) => newClient(hub.base, L, "alice:manager:t1", `fan-${N}-${i}`, migrations, SUBS));
  for (const x of cs) x.start();
  await Promise.all(cs.map((x) => x.waitFor(() => x.status === "live")));
  const writer = cs[0];
  const t0 = performance.now();
  writer.write(() => writer.db.run("UPDATE roster_entry SET slot = ? WHERE id = 'r1'", [SLOTS[(N + 1) % 7]]));
  await Promise.all(cs.map((x) => x.waitFor(() => x.all<any>("SELECT slot FROM roster_entry WHERE id='r1'")[0].slot === SLOTS[(N + 1) % 7] && x.pendingBatches() === 0)));
  const ms = performance.now() - t0;
  console.log(`   ${String(N).padStart(3)} clients: write -> every client holds the diff in ${ms.toFixed(0)} ms (one commit, ${N} socket sends)`);
  // 20 sequential commits = rate
  const t1 = performance.now();
  for (let i = 0; i < 20; i++) { writer.write(() => writer.db.run("UPDATE roster_entry SET slot = ? WHERE id = 'r1'", [SLOTS[(i + 1) % 7]])); await writer.waitFor(() => writer.pendingBatches() === 0); }
  console.log(`        20 sequential round-trip commits (write, ack) with ${N} listeners: ${((performance.now() - t1) / 20).toFixed(1)} ms each`);
  for (const x of cs) x.disconnect();
  await sleep(300);
}
await hub.stop();
process.exit(summary("hibernation"));
