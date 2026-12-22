/**
 * When does `PRAGMA foreign_keys = OFF` take effect inside a Durable Object? (local workerd; each case wakes the object from
 * persisted storage in a fresh wrangler process, the way a deploy does). Drizzle's table-rebuild migrations depend on it.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const dir = fileURLToPath(new URL(".", import.meta.url));
const persist = fileURLToPath(new URL("../../.tmp/fk-pragma-" + Date.now(), import.meta.url));
const port = 8804;
async function boot() {
  const proc = spawn("npx", ["wrangler", "dev", "--config", dir + "wrangler.jsonc", "--port", String(port), "--persist-to", persist, "--log-level", "warn"], { stdio: "ignore", detached: true });
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await new Promise((r) => setTimeout(r, 300)); } }
  return proc;
}
const stop = async (p: ReturnType<typeof spawn>) => { process.kill(-p.pid!); await new Promise((r) => setTimeout(r, 1500)); };
let proc = await boot();
for (const kind of ["none", "select", "create_if_not_exists", "insert_or_ignore", "update"]) await fetch(`http://127.0.0.1:${port}/fk3?phase=setup&kind=${kind}`);
await stop(proc);
const rows: any[] = [];
for (const kind of ["none", "select", "create_if_not_exists", "insert_or_ignore", "update"]) {
  proc = await boot();
  rows.push(await (await fetch(`http://127.0.0.1:${port}/fk3?phase=probe&kind=${kind}`)).json());
  await stop(proc);
}
console.log("statement run earlier in the same event -> value of foreign_keys after PRAGMA foreign_keys = OFF (it started at 1)");
for (const r of rows) console.log(`  ${r.kind.padEnd(22)} ${r.afterOff === 0 ? "OFF took effect" : "IGNORED (still ON)"}`);
process.exit(0);
