/** Two tabs of one origin on the same OPFS sahpool: does the second tab get to open the databases? (builds on spikes/scopes/dist from run.ts) */
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
const dir = new URL(".", import.meta.url).pathname;
const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const srv = createServer((req, res) => { const p = req.url!.split("?")[0]; const f = dir + "dist/" + (p === "/" ? "index.html" : p.slice(1)); if (!existsSync(f)) { res.writeHead(404); return res.end(); } res.writeHead(200, { "content-type": types[f.slice(f.lastIndexOf("."))] ?? "application/octet-stream" }); res.end(readFileSync(f)); }).listen(0);
const url = `http://127.0.0.1:${(srv.address() as any).port}/`;
const exe = process.env.HOME + "/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const ctx = await chromium.launchPersistentContext("/tmp/claude-1000/s/639266607529/scratchpad/twotabs-" + Date.now(), { headless: true, ...(existsSync(exe) ? { executablePath: exe } : {}) });
const open = async () => { const p = await ctx.newPage(); await p.goto(url); await p.waitForFunction("window.ready === true"); return p; };
const a = await open(), b = await open();
console.log("tab A init:", JSON.stringify(await a.evaluate(`call('init', { clear: true }).then((r) => ({ ok: true, capacity: r.poolCapacity }), (e) => ({ ok: false, error: String(e.message).slice(0, 140) }))`)));
console.log("tab B init while A holds the pool:", JSON.stringify(await b.evaluate(`call('init', { clear: false }).then((r) => ({ ok: true, capacity: r.poolCapacity }), (e) => ({ ok: false, error: String(e.message).slice(0, 140) }))`)));
await a.close();
await new Promise((r) => setTimeout(r, 3000));
console.log("tab B init 3 s after A closed:", JSON.stringify(await b.evaluate(`call('init', { clear: false }).then((r) => ({ ok: true, capacity: r.poolCapacity }), (e) => ({ ok: false, error: String(e.message).slice(0, 140) }))`)));
await ctx.close(); srv.close(); process.exit(0);
