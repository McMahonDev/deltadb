/**
 * THROWAWAY measurement (phase 2 step 1): one sport Durable Object on the throwaway Worker (tests/prod/sport-worker.ts), up to about 1,000 raw
 * WebSocket clients speaking the protocol (hello + narrow subs, no local database), then ingest bursts of live-scoring rows. Fake data only.
 * Needs DELTADB_PROD_URL and DELTADB_PROD_KEY. One attempt, no retry loops: it stops by itself if sockets fail to connect.
 *
 * Per stage (sockets connected so far): (A) live scoring: one commit of 200 stat-line upserts, five times; (B) a whole slate: 900 upserts, twice;
 * (C) the empty change frame: a commit that touches nothing any socket subscribed to (projections of week 15), five times.
 * Latency = from just before the trusted RPC is sent to the moment each socket has received the change frame of that commit (one clock, one machine).
 */
import { writeFileSync } from "node:fs";
import { generateLeague } from "../../examples/benchwarmer-league/generate.ts";
import { migrations } from "../../examples/benchwarmer-league/generated/sport.ts";
import { generateSport } from "../../examples/benchwarmer-league/sport-generate.ts";
import { and, eq, inList, shape } from "../../src/schema/index.ts";
import { game, playerGameStat, proTeam, season } from "../../examples/benchwarmer-league/sport-schema.ts";

const base = process.env.DELTADB_PROD_URL!, key = process.env.DELTADB_PROD_KEY!;
if (!base || !key) throw new Error("DELTADB_PROD_URL and DELTADB_PROD_KEY are needed");
const wsBase = base.replace(/^http/, "ws");
const STAGES = (process.env.STAGES ?? "1,100,500,1000").split(",").map(Number);
const PERIOD = 7, SCOPE = "nfl-" + Date.now().toString(36);
const schemaIdx = migrations.at(-1)!.idx;
const t = () => performance.now();
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0)) + " ms";
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const stat = (a: number[]) => a.length ? `median ${fmt(pct(a, 50))}, p95 ${fmt(pct(a, 95))}, max ${fmt(Math.max(...a))}` : "n/a";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function rpc(op: string, body: unknown = {}) {
  const r = await fetch(`${base}/sport/${SCOPE}/rpc/${op}?key=${key}`, { method: "POST", body: JSON.stringify(body) });
  const j: any = await r.json();
  if (!r.ok) throw new Error(`${op}: ${j.error ?? r.status}`);
  return j;
}

// ---- fake data ----------------------------------------------------------------------------------------------------------------------
const league = generateLeague({ stage: "inseason", teams: 12, rounds: 16, players: 900, weeks: 14, playedWeeks: 6, seed: 7 });
const sport = generateSport(league, { playedWeeks: 6, weeks: 18, seed: 3 });
const players = sport.rows.filter((r) => r.t === "player").map((r) => r.row);
const gameOf = new Map<string, string>();
for (const g of sport.rows.filter((r) => r.t === "game" && r.row.period === PERIOD)) { gameOf.set(String(g.row.home_team_id), String(g.row.id)); gameOf.set(String(g.row.away_team_id), String(g.row.id)); }
let pts = 0;
const scoring = (n: number) => { const b = pts; return Array.from({ length: n }, (_, i) => { const p = players[(i * 7 + b) % players.length]; return { t: "player_game_stat", row: { id: `${p.id}:${gameOf.get(String(p.pro_team_id))}`, player_id: p.id, game_id: gameOf.get(String(p.pro_team_id)), season_id: sport.seasonId, period: PERIOD, stats: JSON.stringify({ pts: ++pts }), updated_at: Date.now() } }; }); };
const projections = (n: number) => Array.from({ length: n }, (_, i) => { const p = players[i]; return { t: "projection", row: { id: `${p.id}:${sport.seasonId}:15:model`, player_id: p.id, season_id: sport.seasonId, period: 15, source: "model", stats: JSON.stringify({ pts: ++pts }), updated_at: Date.now() } }; });

// ---- sockets ------------------------------------------------------------------------------------------------------------------------
interface Got { at: number; bytes: number; rows: number }
class Sock {
  ws: WebSocket; ready!: Promise<number>; got = new Map<number, Got>(); snapshotBytes = 0; snapshotRows = 0; failed = false; opened = 0;
  constructor(readonly i: number) {
    const mine = Array.from({ length: 40 }, (_, k) => String(players[(i * 13 + k * 17) % players.length].id));
    const subs = [
      shape(season).named("seasons").toSub(), shape(proTeam).named("pro-teams").toSub(),
      shape(game).where(and(eq(game.seasonId, sport.seasonId), eq(game.period, PERIOD))).named("games").toSub(),
      shape(playerGameStat).where(and(eq(playerGameStat.seasonId, sport.seasonId), eq(playerGameStat.period, PERIOD), inList(playerGameStat.playerId, mine))).named("my-stats").toSub(),
    ];
    const t0 = t();
    this.ws = new WebSocket(`${wsBase}/sport/${SCOPE}/ws?key=${key}&user=load${i}`);
    this.ready = new Promise<number>((res) => {
      this.ws.onopen = () => { this.opened = t() - t0; this.ws.send(JSON.stringify({ t: "hello", v: 1, clientId: `load-${i}`, schema: schemaIdx, lastSeq: null, epoch: null, subs })); };
      this.ws.onerror = () => { this.failed = true; res(-1); };
      this.ws.onclose = () => { if (!this.failed) { this.failed = true; res(-1); } };
      this.ws.onmessage = (ev) => {
        const s = String(ev.data), f = JSON.parse(s);
        if (f.t === "sync") { this.snapshotBytes += s.length; this.snapshotRows += f.changes.length; if (f.done) res(t() - t0); }
        else if (f.t === "change") this.got.set(f.seq, { at: t(), bytes: s.length, rows: f.changes.length });
        else if (f.t === "error") { console.log("   socket error frame", f.code, f.message); this.failed = true; res(-1); }
      };
    });
  }
}
const socks: Sock[] = [];
async function growTo(n: number) {
  const t0 = t(), fresh: Sock[] = [];
  while (socks.length < n) { const s = new Sock(socks.length); socks.push(s); fresh.push(s); if (fresh.length % 50 === 0) await Promise.race([Promise.all(fresh.slice(-50).map((x) => x.ready)), sleep(60_000)]); }
  const times = await Promise.race([Promise.all(fresh.map((s) => s.ready)), sleep(120_000).then(() => fresh.map(() => -2))]);
  const ok = times.filter((x) => x >= 0), bad = times.length - ok.length;
  const snap = fresh.filter((s) => !s.failed);
  console.log(`   opened ${fresh.length} sockets in ${fmt(t() - t0)}: ready (connect + hello + snapshot) ${stat(ok)}; failed ${bad}; snapshot per socket ${Math.round(snap.reduce((a, s) => a + s.snapshotBytes, 0) / Math.max(1, snap.length) / 1024)} KiB, ${Math.round(snap.reduce((a, s) => a + s.snapshotRows, 0) / Math.max(1, snap.length))} rows`);
  if (bad > fresh.length * 0.05) throw new Error(`${bad} of ${fresh.length} sockets failed: stopping`);
}

const marks: Array<{ stage: number; kind: string; startedAt: string; endedAt: string; seq: number }> = [];
async function burst(stage: number, kind: string, rows: Array<{ t: string; row: any }>) {
  const live = socks.filter((s) => !s.failed);
  const startedAt = new Date().toISOString(), t0 = t();
  const res = await rpc("ingestRows", { rows });
  const tRpc = t() - t0;
  const deadline = t() + 30_000;
  while (t() < deadline && live.some((s) => !s.got.has(res.seq))) await sleep(5);
  const lat = live.filter((s) => s.got.has(res.seq)).map((s) => s.got.get(res.seq)!.at - t0);
  const missing = live.length - lat.length;
  const frames = live.map((s) => s.got.get(res.seq)).filter(Boolean) as Got[];
  marks.push({ stage, kind, startedAt, endedAt: new Date().toISOString(), seq: res.seq });
  return { tRpc, lat, missing, bytes: frames.reduce((a, f) => a + f.bytes, 0) / Math.max(1, frames.length), rowsPer: frames.reduce((a, f) => a + f.rows, 0) / Math.max(1, frames.length), changes: res.changes };
}
async function stage(n: number) {
  console.log(`\n== stage: ${n} sockets ==`);
  if (n > 0) await growTo(n);
  await sleep(1500);
  for (const [name, mk, reps] of [["A live scoring, 200 upserts", () => scoring(200), 5], ["B whole slate, 900 upserts", () => scoring(900), 2], ["C empty frame, 5 upserts nobody subscribes to", () => projections(5), 5]] as const) {
    const rpcs: number[] = [], lats: number[] = []; let bytes = 0, rowsPer = 0, missing = 0, changes = 0;
    for (let r = 0; r < reps; r++) { const b = await burst(n, name[0], mk()); rpcs.push(b.tRpc); lats.push(...b.lat); bytes = b.bytes; rowsPer = b.rowsPer; missing += b.missing; changes = b.changes; await sleep(1000); }
    console.log(`   ${name} x${reps}: RPC round trip ${stat(rpcs)}; delivery to ${n} sockets ${stat(lats)}${missing ? `; MISSING ${missing}` : ""}; frame per socket ${Math.round(bytes)} bytes, ${rowsPer.toFixed(1)} rows (${changes} changed rows in the commit)`);
  }
}

console.log(`== seed: ${sport.rows.length} fake sport rows (${players.length} players) by ingestRows, 500 per call ==`);
const t0 = t();
for (let i = 0; i < sport.rows.length; i += 500) await rpc("ingestRows", { key: `seed:${i}`, rows: sport.rows.slice(i, i + 500) });
console.log(`   seeded in ${fmt(t() - t0)}`);
const warm: number[] = []; for (let i = 0; i < 10; i++) { const a = t(); await rpc("info"); warm.push(t() - a); }
console.log(`   warm round trip to the awake object: ${stat(warm)}`);
const stages = [0, ...STAGES];
for (const n of stages) await stage(n);
writeFileSync(process.env.DELTADB_MARKS ?? "marks.json", JSON.stringify(marks));
for (const s of socks) try { s.ws.close(); } catch { /* gone */ }
await sleep(500);
console.log(`\n   hub after the run: ${JSON.stringify((await rpc("info")).sockets)} sockets, head ${(await rpc("info")).head}`);
process.exit(0);
