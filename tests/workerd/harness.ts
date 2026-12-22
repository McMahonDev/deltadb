/** Start `wrangler dev` for the test Worker (local workerd) and talk to it. */
import { spawn, type ChildProcess } from "node:child_process";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createServer } from "node:net";
import { DeltaClient } from "../../src/client/client.ts";
import { openNodeDb } from "../../src/core/node.ts";
import type { Sub } from "../../src/core/protocol.ts";
import type { Migration } from "../../src/core/migrate.ts";

const dir = new URL(".", import.meta.url).pathname;
export const freePort = () => new Promise<number>((res) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => res(p)); }); });

export interface Hub { base: string; stop(): Promise<void>; started: number }

// ---- remote mode: the same tests against a deployed throwaway Worker (tests/prod, phase 1b) ---------------------------------------------
// DELTADB_PROD_URL (the workers.dev address), DELTADB_PROD_KEY (the random key the Worker was deployed with) and DELTADB_PROD_RUN (a suffix
// that makes this run's scope names unique, because a deployed object's data outlives the run). Unset: everything stays local.
const REMOTE = process.env.DELTADB_PROD_URL, KEY = process.env.DELTADB_PROD_KEY ?? "", RUN = process.env.DELTADB_PROD_RUN ?? "";
export const remote = !!REMOTE;
/** Add the key and the run suffix to a hub URL in remote mode; identity locally. */
export function prod(url: string): string {
  if (!REMOTE) return url;
  const u = new URL(url);
  u.pathname = u.pathname.replace(/^\/(todo|evolve|league|user|sport|mail)\/([^/]+)/, (_m, kind, scope) => `/${kind}/${scope}${RUN}`);
  u.searchParams.set("key", KEY);
  return u.toString();
}
let deployed = "";
/** Deploy tests/prod with these vars (a "redeploy" of the tests: MAX_MIGRATION, BUDGET_MS) unless they are already live; wait until the new version answers. */
export async function deployRemote(vars: Record<string, string> = {}): Promise<Hub> {
  const want = JSON.stringify(vars, Object.keys(vars).sort());
  const t0 = Date.now();
  if (want !== deployed) {
    const args = ["wrangler", "deploy", "--config", dir + "../prod/wrangler.jsonc", "--var", `TEST_KEY:${KEY}`];
    for (const [k, v] of Object.entries(vars)) args.push("--var", `${k}:${v}`);
    // the output is captured, not shown: wrangler would print the values of the vars
    const out: string[] = [];
    const code = await new Promise<number>((res) => { const p = spawn("npx", args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } }); p.stdout!.on("data", (d) => out.push(String(d))); p.stderr!.on("data", (d) => out.push(String(d))); p.on("close", (c) => res(c ?? 1)); });
    if (code) throw new Error(`wrangler deploy failed (${code}): ${out.join("").replaceAll(KEY, "<key>").slice(-1500)}`);
    for (let i = 0; ; i++) {
      try { const j: any = await (await fetch(`${REMOTE}/__vars?key=${KEY}`)).json(); if ((j.max ?? undefined) === vars.MAX_MIGRATION && (j.budget ?? undefined) === vars.BUDGET_MS) break; } catch { /* not yet */ }
      if (i > 120) throw new Error("the new deploy never started answering");
      await new Promise((r) => setTimeout(r, 500));
    }
    deployed = want;
    // A deploy does not restart a live Durable Object: it runs the old code until it is evicted (MEASURED: the first run of the migration tests
    // saw the old schema 1 s after the deploy). Wait until the objects the tests touched have gone idle, so their next request wakes them on the new code.
    await new Promise((r) => setTimeout(r, Number(process.env.DELTADB_PROD_SETTLE_MS ?? 30_000)));
  }
  return { base: REMOTE!, started: Date.now() - t0, stop: async () => { /* the Worker stays up until it is deleted on purpose */ } };
}
/** Local wrangler dev, or the deployed throwaway Worker when DELTADB_PROD_URL is set. */
export const startHub = (opts: { persist: string; vars?: Record<string, string> }): Promise<Hub> => (REMOTE ? deployRemote(opts.vars) : startWorkerd(opts));
export async function startWorkerd(opts: { persist: string; vars?: Record<string, string> }): Promise<Hub> {
  const slot = process.env.TEST_SLOT; // fixed ports: several wranglers starting at once race for the same free ones
  const port = slot ? 18100 + Number(slot) : await freePort();
  const base = `http://127.0.0.1:${port}`;
  const args = ["wrangler", "dev", "--config", dir + "wrangler.jsonc", "--port", String(port), "--persist-to", opts.persist, "--log-level", "warn"];
  if (slot) args.push("--inspector-port", String(19100 + Number(slot)));
  for (const [k, v] of Object.entries(opts.vars ?? {})) args.push("--var", `${k}:${v}`);
  const proc: ChildProcess = spawn("npx", args, { stdio: ["ignore", "inherit", "inherit"], detached: true, env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } });
  const kill = (sig: NodeJS.Signals) => { try { process.kill(-proc.pid!, sig); } catch { /* gone */ } };
  process.on("exit", () => kill("SIGKILL"));
  const t0 = Date.now();
  for (let i = 0; i < 240; i++) { try { await fetch(base + "/"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } if (i === 239) { kill("SIGKILL"); throw new Error("wrangler dev did not start"); } }
  return { base, started: Date.now() - t0, stop: async () => { kill("SIGTERM"); await new Promise((r) => setTimeout(r, 800)); kill("SIGKILL"); } };
}

export async function rpc<T = any>(base: string, kind: "todo" | "evolve" | "league" | "user" | "sport" | "mail", scope: string, op: string, body: unknown = {}): Promise<T> {
  const r = await fetch(prod(`${base}/${kind}/${scope}/rpc/${op}`), { method: "POST", body: JSON.stringify(body) });
  const j = await r.json() as any;
  if (!r.ok) throw new Error(`${op}: ${j.error ?? r.status}`);
  return j;
}

export function connect(base: string, kind: "todo" | "evolve" | "league" | "user" | "sport" | "mail", scope: string, token: string, migrations: Migration[], subs: Sub[], clientId: string, extra: Record<string, unknown> = {}) {
  const url = prod(base + `/${kind}/${scope}/ws?token=${encodeURIComponent(token)}`).replace("http", "ws");
  let ids = 0;
  const client = new DeltaClient({ db: openNodeDb(), migrations, url, clientId, subs, uuid: () => `${clientId}-b${++ids}`, backoff: { minMs: 100, maxMs: 500 }, ...extra });
  return client;
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The HTTP status of a WebSocket upgrade request (101 when accepted), without keeping the socket. */
export function upgradeStatus(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const u = prod(url);
    const req = (u.startsWith("https") ? httpsRequest : httpRequest)(u, { headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } });
    req.on("upgrade", (res, socket) => { socket.destroy(); resolve(res.statusCode ?? 0); });
    req.on("response", (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject);
    req.end();
  });
}
