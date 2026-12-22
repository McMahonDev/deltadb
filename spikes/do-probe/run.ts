/** Starts `wrangler dev` (local workerd, nothing deployed), runs the vectors and the SQLite probe inside Durable Objects. */
import { spawn } from "node:child_process";
const port = 8801, base = `http://127.0.0.1:${port}`;
const dir = new URL(".", import.meta.url).pathname;
const proc = spawn("npx", ["wrangler", "dev", "--config", dir + "wrangler.jsonc", "--port", String(port), "--persist-to", dir + "../../.tmp/probe-state", "--log-level", "warn"], { stdio: ["ignore", "inherit", "inherit"], detached: true });
const stop = () => { try { process.kill(-proc.pid!); } catch {} };
process.on("exit", stop);
for (let i = 0; i < 120; i++) { try { await fetch(base); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const run = Date.now().toString(36);
const probe = await (await fetch(`${base}/probe?run=${run}`)).json() as Record<string, unknown>;
console.log("== DO SQLite probe (workerd " + "local) ==");
for (const [k, v] of Object.entries(probe)) console.log(k.padEnd(52), JSON.stringify(v));
const res = await (await fetch(`${base}/vectors?run=${run}`)).json() as Array<{ name: string; ok: boolean; detail?: string }>;
console.log("\n== capture vectors inside Durable Objects (one fresh DO per vector) ==");
for (const r of res) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  " + r.detail : ""}`);
const bad = res.filter((r) => !r.ok).length;
console.log(`${res.length - bad}/${res.length} capture vectors passed in Durable Object SQLite`);
stop();
process.exit(0);
