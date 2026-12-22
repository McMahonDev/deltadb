/**
 * Import by data (the Benchwarmer move-to-Cloudflare path): stream rows into a scope in batches with a cursor, survive a crash
 * in the middle (resume from the stored cursor), reject a replayed batch, then verify count + checksum against the source.
 * Local workerd only. Also measures rows/s over HTTP (the ingest path adds HTTP JSON overhead that real RPC would not have).
 */
import { migrations } from "../hub-worker/migrations.gen.ts";
import { admin, check, newClient, root, startHub, summary } from "../hub-worker/shared.ts";
import { rowHash } from "../../src/core/checksum.ts";

const hub = startHub({ port: 8815, persist: root + ".tmp/imp-" + Date.now().toString(36) });
await hub.ready;
const L = "IMP-" + Date.now().toString(36);
const N = 12_000, BATCH = 500;
const source = Array.from({ length: N }, (_, i) => ({ id: `p${String(i).padStart(5, "0")}`, name: `Player ${i} é中 "q"`, positions: JSON.stringify([["QB", "RB", "WR", "TE"][i % 4]]), pro_team_id: i % 7 ? `T${i % 32}` : null, active: i % 5 ? 1 : 0, adp: i % 3 ? i : null }));
// checksum computed the same way on the SOURCE side (the exporter) as on the destination
let a = 0, b = 0;
for (const r of source) { const [x, y] = rowHash(r.id, r); a = (a + x) >>> 0; b = (b + y) >>> 0; }
const want = a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");

const send = (from: number, to: number) => admin<any>(hub.base, L, "import", { job: "players-1", cursor: to, rows: source.slice(from, to).map((row) => ({ t: "player", row })) });
const t0 = performance.now();
let done = 0;
for (let i = 0; i < N / 2; i += BATCH) { await send(i, i + BATCH); done = i + BATCH; }
console.log(`   imported ${done} rows, then the importer "crashes" and a new run starts from the stored cursor`);
const replay = await send(0, BATCH); // a naive retry from the start
check("a replayed (already applied) batch is a no-op", replay.stale === true && replay.applied === 0);
const resumeAt = (await send(done - BATCH, done)).cursor; // ask by replaying the last batch: server answers with its cursor
check("the server's stored cursor tells the importer where to resume", resumeAt === done, `cursor=${resumeAt}`);
for (let i = resumeAt; i < N; i += BATCH) await send(i, Math.min(N, i + BATCH));
const secs = (performance.now() - t0) / 1000;
const st = (await admin<any>(hub.base, L, "stats", { tables: ["player"] })).player;
check("count matches the source", st.count === N, `${st.count} of ${N}`);
check("checksum (order independent, over every column) matches the source", st.checksum === want, `${st.checksum} vs ${want}`);
console.log(`   ${N} rows in ${secs.toFixed(1)} s = ${(N / secs).toFixed(0)} rows/s over local HTTP in batches of ${BATCH}`);

// a client that connects afterwards gets the data as a snapshot, with server versions
const c = newClient(hub.base, L, "alice:manager:t1", "imp-client", migrations, [{ id: "pl", table: "player", where: { f: "active", op: "=", v: 1 } }]);
const t1 = performance.now();
c.start(); await c.waitFor(() => c.status === "live", 30000);
const held = c.all<any>("SELECT count(*) n FROM player")[0].n;
check("a new client receives the imported rows it subscribes to as a snapshot (shape: active = 1)", held === source.filter((r) => r.active === 1).length, `${held} rows in ${(performance.now() - t1).toFixed(0)} ms`);
const sample = c.all<any>("SELECT * FROM player WHERE id = 'p00006'")[0];
check("sample row equal to source row", sample.name === source[6].name && sample.pro_team_id === source[6].pro_team_id && sample.adp === source[6].adp, JSON.stringify(sample));
await hub.stop();
process.exit(summary("import"));
