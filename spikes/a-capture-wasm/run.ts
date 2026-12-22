/** Spike A (browser): capture in SQLite WASM inside real headless Chromium, OPFS persistence, plain Drizzle calls. */
import { chromium } from "playwright";
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFileSync, existsSync, copyFileSync, mkdirSync } from "node:fs";

const dir = new URL(".", import.meta.url).pathname;
const root = new URL("../../", import.meta.url).pathname;
mkdirSync(dir + "dist", { recursive: true });
await build({ entryPoints: { app: dir + "app.ts", worker: dir + "worker.ts" }, bundle: true, format: "esm", outdir: dir + "dist", target: "es2022", logLevel: "error", conditions: ["browser"] });
copyFileSync(root + "node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm", dir + "dist/sqlite3.wasm");
copyFileSync(dir + "index.html", dir + "dist/index.html");

const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const srv = createServer((req, res) => {
  const p = req.url!.split("?")[0];
  const f = dir + "dist/" + (p === "/" ? "index.html" : p.slice(1));
  if (!existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": types[f.slice(f.lastIndexOf("."))] ?? "application/octet-stream" });
  res.end(readFileSync(f));
}).listen(0);
const port = (srv.address() as any).port;

const exe = process.env.CHROMIUM_PATH ?? process.env.HOME + "/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const browser = await chromium.launch({ headless: true, ...(existsSync(exe) ? { executablePath: exe } : {}) });
const version = browser.version();
const ctx = await browser.newContext();
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail = "") => { results.push([name, ok, detail]); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };
const url = `http://127.0.0.1:${port}/`;
const vdir = root + "conformance/capture/";
const file = JSON.parse(readFileSync(vdir + "vectors.json", "utf8"));
const schema = readFileSync(vdir + file.schema, "utf8"), capture = readFileSync(vdir + file.capture, "utf8");

async function open() {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  page.on("console", (m) => { if (["error"].includes(m.type())) console.log("console." + m.type(), m.text().slice(0, 300)); });
  await page.goto(url);
  await page.waitForFunction("window.ready === true", null, { timeout: 20000 });
  return page;
}

console.log(`Chromium ${version}`);
let page = await open();

// 1. what does this SQLite build offer?
const probe = await page.evaluate("call('probe')") as any;
console.log("probe: version", probe.version, "session fns exposed:", probe.jsCapiSession.filter((k: string) => k.startsWith("sqlite3session_")).length, "changeset fns:", probe.jsCapiSession.filter((k: string) => k.startsWith("sqlite3changeset_")).length);
check("sqlite-wasm: triggers + json_object + FTS5 available", probe.hasFts5, `SQLite ${probe.version}`);
check("sqlite-wasm: session extension is compiled in AND exposed to JS (sqlite3session_*, sqlite3changeset_*, preupdate hook)", probe.hasSessionOption && probe.hasPreupdateOption && probe.jsCapiSession.includes("sqlite3session_create") && probe.jsCapiSession.includes("sqlite3changeset_apply"));
const sw = await page.evaluate("call('sessionWorks')") as any;
console.log("session probe:", JSON.stringify(sw));
check("sqlite-wasm: a session really records writes from JS (changeset is a binary blob, no base versions, no JSON images)", sw.rc === 0 && sw.emptyBefore === 1 && sw.emptyAfter === 0 && sw.changesetBytes > 0, `${sw.changesetBytes} bytes for 2 changed rows`);

// 2. conformance vectors in the browser
const res = await page.evaluate(`call('vectors', ${JSON.stringify({ schema, capture, file })})`) as Array<{ name: string; ok: boolean; detail?: string }>;
for (const r of res) if (!r.ok) console.log("  FAIL vector", r.name, r.detail);
check(`capture vectors in Chromium (SQLite WASM): ${res.filter((r) => r.ok).length}/${res.length}`, res.every((r) => r.ok));

// 3. plain Drizzle calls on an OPFS database -> journal
const o1 = await page.evaluate(`call('openDisk', ${JSON.stringify({ schema, capture })})`) as any;
check("OPFS (opfs-sahpool) database opened, fresh", o1.existed === false, JSON.stringify(o1));
await page.evaluate(`(async () => {
  await db.insert(team).values({ id: 't1', name: 'Taco Corp', abbr: 'TC', waiverPriority: 1 });
  await db.insert(rosterEntry).values([{ id: 'r1', teamId: 't1', playerId: 'p1', slot: 'QB', acquiredAt: 1000 }, { id: 'r2', teamId: 't1', playerId: 'p2', slot: 'RB', acquiredAt: 1000 }]);
  // pretend the server confirmed these rows at versions 11, 12, 13 (the sync engine does this when applying a server diff)
  await call('exec', { mode: 'write', stmts: [{ sql: "UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'", params: [], method: 'run' }, { sql: "DELETE FROM _dd_log", params: [], method: 'run' }, { sql: "INSERT INTO _dd_row(tbl,pk,v) VALUES ('team','t1',11),('roster_entry','r1',12),('roster_entry','r2',13)", params: [], method: 'run' }, { sql: "UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'", params: [], method: 'run' }] });
})()`);
// the app's own code: "put a player on the bench" as one plain Drizzle batch (two statements, one transaction)
await page.evaluate(`db.batch([db.update(rosterEntry).set({ slot: 'BN' }).where(eq(rosterEntry.playerId, 'p1')), db.update(rosterEntry).set({ slot: 'QB' }).where(eq(rosterEntry.playerId, 'p2'))])`);
const j1 = await page.evaluate("call('journal')") as any;
console.log("journal after bench swap:", JSON.stringify(j1.batches));
const lastBatch = j1.batches[j1.batches.length - 1];
check("plain Drizzle db.batch() -> ONE batch of 2 row ops with only changed columns and server bases",
  j1.batches.length === 1 && lastBatch.ops.length === 2 &&
  JSON.stringify(lastBatch.ops[0]) === JSON.stringify({ t: "roster_entry", k: "r1", o: "u", set: { slot: "BN" }, base: 12 }) &&
  JSON.stringify(lastBatch.ops[1]) === JSON.stringify({ t: "roster_entry", k: "r2", o: "u", set: { slot: "QB" }, base: 13 }));
// a failing write (CHECK-less slot is fine; use UNIQUE on player_id) is rolled back and leaves the journal untouched
let uniq = "";
uniq = await page.evaluate(`db.insert(rosterEntry).values({ id: 'r9', teamId: 't1', playerId: 'p1', slot: 'BN', acquiredAt: 1 }).then(() => 'no error', (e) => String(e.cause?.message ?? e.message))`) as string;
const j2 = await page.evaluate("call('journal')") as any;
check("UNIQUE(player_id) violated locally -> error to the app, journal unchanged (instant local feedback)", /UNIQUE/i.test(uniq) && j2.rows === j1.rows, uniq.slice(0, 90));

// 4. observed-query read set
const rs1 = await page.evaluate(`call('readSet', { sql: "select r.id, t.name from roster_entry r join team t on t.id = r.team_id where r.slot = 'BN'" })`) as string[];
const rs2 = await page.evaluate(`call('readSet', { sql: "select * from roster_entry where player_id = 'p1'" })`) as string[];
check("read set of a query via EXPLAIN OpenRead -> tables (join, and index-only lookups)", JSON.stringify(rs1) === '["roster_entry","team"]' && JSON.stringify(rs2) === '["roster_entry"]', `${JSON.stringify(rs1)} ${JSON.stringify(rs2)}`);

// 5. durability: close the page, open a fresh one, the offline write queue is still there
await page.close();
page = await open();
const o2 = await page.evaluate(`call('openDisk', ${JSON.stringify({ schema, capture })})`) as any;
const j3 = await page.evaluate("call('journal')") as any;
check("OPFS journal survives a page reload (offline queue is durable)", o2.existed === true && j3.rows === j1.rows && j3.batches.length === 1, `journal rows ${j3.rows}, reopened existing=${o2.existed}`);

// 6. cost of capture
const bench = await page.evaluate(`call('bench', { n: 20000 })`) as any;
console.log("bench (OPFS, 20000 rows):", JSON.stringify(bench.ms));
check("capture overhead measured", true, `insert 20000 rows: ${bench.ms.insertNoCapture} ms without triggers, ${bench.ms.insertWithCapture} ms with; update 20000 rows with capture ${bench.ms.updateWithCapture} ms`);

await browser.close();
srv.close();
const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} browser checks passed`);
process.exit(failed.length ? 1 : 0);
