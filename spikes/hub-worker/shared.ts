/** Helpers shared by the spike runners: start/stop wrangler dev (local), a node:sqlite client connection, admin calls. */
import { spawn, type ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { nodeDb } from "../../src/core/db.ts";
import { DeltaClient, type Conn, type Sub } from "../../src/client/engine.ts";
import type { Migration } from "../../src/core/migrate.ts";

export const dir = new URL(".", import.meta.url).pathname;
export const root = new URL("../../", import.meta.url).pathname;

/** HUB_URL + HUB_KEY: run the same spike against a deployed throwaway Worker instead of local workerd */
export const REMOTE = process.env.HUB_URL ? { base: process.env.HUB_URL.replace(/\/$/, ""), key: process.env.HUB_KEY ?? "" } : null;
const keyQ = (first: boolean) => (REMOTE ? `${first ? "?" : "&"}key=${encodeURIComponent(REMOTE.key)}` : "");

export function startHub(opts: { port: number; maxMigration?: number; persist: string }): { stop(): Promise<void>; base: string; ready: Promise<void> } {
  if (REMOTE) return { stop: async () => {}, base: REMOTE.base, ready: Promise.resolve() };
  const base = `http://127.0.0.1:${opts.port}`;
  const args = ["wrangler", "dev", "--config", dir + "wrangler.jsonc", "--port", String(opts.port), "--persist-to", opts.persist, "--log-level", "warn"];
  if (opts.maxMigration !== undefined) args.push("--var", `MAX_MIGRATION:${opts.maxMigration}`);
  const proc: ChildProcess = spawn("npx", args, { stdio: ["ignore", "ignore", "inherit"], detached: true, env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } });
  const stop = async () => { try { process.kill(-proc.pid!, "SIGTERM"); } catch {} await new Promise((r) => setTimeout(r, 800)); };
  process.on("exit", () => { try { process.kill(-proc.pid!, "SIGKILL"); } catch {} });
  const ready = (async () => { for (let i = 0; i < 160; i++) { try { await fetch(base + "/"); return; } catch { await new Promise((r) => setTimeout(r, 250)); } } throw new Error("wrangler dev did not start"); })();
  return { stop, base, ready };
}

export function makeConn(): Conn {
  const d = new DatabaseSync(":memory:");
  const db = nodeDb(d);
  let depth = 0;
  return {
    ...db,
    exec: (s: string) => d.exec(s),
    tx<T>(fn: () => T): T {
      if (depth > 0) return fn();
      depth++; d.exec("BEGIN");
      try { const r = fn(); d.exec("COMMIT"); return r; } catch (e) { d.exec("ROLLBACK"); throw e; } finally { depth--; }
    },
  };
}

export function newClient(base: string, league: string, token: string, clientId: string, migrations: Migration[], subs: Sub[], claimSchema?: number, extra: { keepaliveMs?: number } = {}) {
  const url = base.replace("http", "ws") + `/ws/${league}?token=${encodeURIComponent(token)}` + keyQ(false);
  return new DeltaClient({ db: makeConn(), migrations, url, clientId, subs, claimSchema, ...extra });
}

export async function admin<T = any>(base: string, league: string, op: string, body: unknown = {}): Promise<T> {
  const r = await fetch(`${base}/admin/${league}/${op}` + keyQ(true), { method: "POST", body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`admin ${op}: ${r.status} ${await r.text()}`);
  return r.json() as Promise<T>;
}

export const results: Array<[string, boolean, string]> = [];
export function check(name: string, ok: boolean, detail = "") {
  results.push([name, ok, detail]);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export function summary(label: string) {
  const failed = results.filter((r) => !r[1]);
  console.log(`\n${results.length - failed.length}/${results.length} ${label} checks passed`);
  return failed.length ? 1 : 0;
}
