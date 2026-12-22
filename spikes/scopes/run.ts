/**
 * Scope overhead on the web: what does it cost a client to hold 1, 3 or 10 scopes (one SQLite file + one socket each)?
 * Headless Chromium, SQLite WASM on OPFS (sahpool), real sockets to a hub (local workerd or the deployed throwaway Worker).
 */
import { chromium } from "playwright";
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFileSync, existsSync, copyFileSync, mkdirSync, readdirSync, readlinkSync } from "node:fs";
import { execSync } from "node:child_process";
import { REMOTE } from "../hub-worker/shared.ts";

if (!REMOTE) throw new Error("set HUB_URL and HUB_KEY");
const dir = new URL(".", import.meta.url).pathname, root = new URL("../../", import.meta.url).pathname;
const names: string[] = JSON.parse(readFileSync(root + ".tmp/scopes-seed.private.json", "utf8")).names;
mkdirSync(dir + "dist", { recursive: true });
await build({ entryPoints: { app: dir + "app.ts", worker: dir + "worker.ts" }, bundle: true, format: "esm", outdir: dir + "dist", target: "es2022", logLevel: "error", conditions: ["browser"] });
copyFileSync(root + "node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm", dir + "dist/sqlite3.wasm");
copyFileSync(dir + "index.html", dir + "dist/index.html");
const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const srv = createServer((req, res) => {
  const p = req.url!.split("?")[0]; const f = dir + "dist/" + (p === "/" ? "index.html" : p.slice(1));
  if (!existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": types[f.slice(f.lastIndexOf("."))] ?? "application/octet-stream" }); res.end(readFileSync(f));
}).listen(0);
const url = `http://127.0.0.1:${(srv.address() as any).port}/`;

const exe = process.env.CHROMIUM_PATH ?? process.env.HOME + "/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fmt = (o: unknown) => JSON.stringify(o);
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const subs = [{ id: "p", table: "player", where: { f: "active", op: "=", v: 1 } }, { id: "r", table: "roster_entry" }, { id: "t", table: "fantasy_team" }];

/** Memory and descriptors of the browser we started: all its processes, renderer (where the page, the worker and SQLite WASM live) separately. */
function snap(profile: string) {
  const procs = readdirSync("/proc").filter((x) => /^\d+$/.test(x)).map(Number);
  const parent = new Map<number, number>(); let rootPid = 0;
  for (const p of procs) { try { const st = readFileSync(`/proc/${p}/stat`, "utf8"); parent.set(p, Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[1])); if (!rootPid && readFileSync(`/proc/${p}/cmdline`, "utf8").includes("--user-data-dir=" + profile)) rootPid = p; } catch {} }
  const mine = new Set<number>(); const walk = (p: number) => { mine.add(p); for (const [c, pp] of parent) if (pp === p && !mine.has(c)) walk(c); };
  if (rootPid) walk(rootPid);
  let all = 0, renderer = 0, sockets = 0, files = 0, other = 0;
  for (const p of mine) {
    try {
      const kb = Number(/VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${p}/status`, "utf8"))?.[1] ?? 0); all += kb;
      if (readFileSync(`/proc/${p}/cmdline`, "utf8").includes("--type=renderer")) renderer += kb;
      for (const f of readdirSync(`/proc/${p}/fd`)) { try { const l = readlinkSync(`/proc/${p}/fd/${f}`); if (l.startsWith("socket:")) sockets++; else if (l.startsWith("/")) files++; else other++; } catch {} }
    } catch {}
  }
  return { allMB: Math.round(all / 1024), rendererMB: Math.round(renderer / 1024), sockets, files, other, procs: mine.size };
}

const settle = async (page: any) => { await page.evaluate(`call('gc')`); await page.evaluate(`(window.gc && window.gc(), true)`); await sleep(1200); };
async function oneRun(N: number | "single") {
  const profile = root + ".tmp/scopes-profile-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
  const ctx = await chromium.launchPersistentContext(profile, { headless: true, args: ["--js-flags=--expose-gc"], ...(existsSync(exe) ? { executablePath: exe } : {}) });
  const newPage = async () => { const page = await ctx.newPage(); page.on("pageerror", (e) => console.log("pageerror", e.message)); await page.goto(url); await page.waitForFunction("window.ready === true", null, { timeout: 20000 }); return page; };
  const r: any = {};
  try {
    let page = await newPage(); await sleep(500);
    const b = snap(profile);
    const init = await page.evaluate(`call('init', { clear: true })`) as any;
    if (N === "single") {
      const s = await page.evaluate(`call('single', { rows: 23000 })`) as any;
      await page.evaluate(`call('query', { name: 'single' })`); await settle(page);
      const a = snap(profile); const m = await page.evaluate(`call('mem')`) as any;
      return { openMs: Math.round(s.migrateMs), rendererMB: a.rendererMB - b.rendererMB, allMB: a.allMB - b.allMB, sockets: a.sockets - b.sockets, files: a.files - b.files, wasmHeapMB: m.wasmHeapMB, poolCapacity: m.poolCapacity };
    }
    const scopes = names.slice(0, N);
    const opens: any[] = []; for (const n of scopes) opens.push(await page.evaluate(`call('open', ${fmt({ name: n })})`));
    const t0 = Date.now();
    const synced = await page.evaluate(`Promise.all(${fmt(scopes)}.map((n, i) => connect(i, n, ${fmt(REMOTE!.base)}, ${fmt(REMOTE!.key)}, { lastSeq: null, epoch: null }, ${fmt(subs)})))`) as any[];
    const coldLive = Date.now() - t0;
    for (const n of scopes) await page.evaluate(`call('query', ${fmt({ name: n })})`);
    const w = await page.evaluate(`call('write', ${fmt({ name: scopes[0] })})`) as any;
    const aBefore = snap(profile); await settle(page);
    const a = snap(profile); const m = await page.evaluate(`call('mem')`) as any;
    Object.assign(r, { openMsEach: Math.round(opens.reduce((x, o) => x + o.ms, 0) / N), coldLiveMs: coldLive, rows: synced[0].rows, kb: synced[0].kb,
      rendererMBBeforeGc: aBefore.rendererMB - b.rendererMB, rendererMB: a.rendererMB - b.rendererMB, allMB: a.allMB - b.allMB, sockets: a.sockets - b.sockets, files: a.files - b.files, wasmHeapMB: m.wasmHeapMB, poolCapacity: m.poolCapacity, poolFiles: m.poolFiles, filesDuringWrite: w.filesDuringWrite });
    await page.evaluate(`closeSockets()`); await page.evaluate(`call('closeAll')`); await page.close(); await sleep(500);
    // warm start: new tab, files already there, sockets resume at lastSeq
    page = await newPage();
    const wb = snap(profile);
    await page.evaluate(`call('init', { clear: false })`);
    const tw = Date.now();
    const wopens: any[] = []; for (const n of scopes) wopens.push(await page.evaluate(`call('open', ${fmt({ name: n })})`));
    const wOpen = Date.now() - tw;
    const tw1 = Date.now();
    const ws = await page.evaluate(`Promise.all(${fmt(scopes)}.map((n, i) => connect(i, n, ${fmt(REMOTE!.base)}, ${fmt(REMOTE!.key)}, ${fmt(wopens.map((o) => ({ lastSeq: o.lastSeq, epoch: o.epoch })))}[i], ${fmt(subs)})))`) as any[];
    r.warmOpenMs = wOpen; r.warmLiveMs = Date.now() - tw1; r.warmMode = ws[0].mode; r.warmDeltaRows = ws[0].rows; r.warmExisted = wopens.every((o) => o.existed);
    await page.evaluate(`closeSockets()`); await page.evaluate(`call('closeAll')`);
    return r;
  } finally { await ctx.close(); try { execSync(`rm -rf ${profile}`); } catch {} }
}

console.log(`hub: ${REMOTE.base.includes("127.0.0.1") ? "local workerd" : "deployed throwaway Worker (workers.dev)"}; per scope about 2,300 rows (2,000 players held by a shape + 300 roster rows + 12 teams); medians of ${process.env.REPS ?? 3} fresh browsers; MB are deltas of the browser we started (renderer = page + worker + SQLite WASM)`);
const reps = Number(process.env.REPS ?? 3);
const table: any[] = [];
for (const N of [1, 3, 10, "single"] as const) {
  const runs: any[] = []; for (let i = 0; i < reps; i++) runs.push(await oneRun(N));
  const row: any = { config: N === "single" ? "ONE db, 10x rows" : `${N} scope(s)` };
  for (const k of Object.keys(runs[0])) if (typeof runs[0][k] === "number") row[k] = med(runs.map((x) => x[k])); else row[k] = runs[0][k];
  table.push(row); console.log(JSON.stringify(row));
}
srv.close();
process.exit(0);
