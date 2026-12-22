/** Build the browser test app with esbuild, serve it, and launch Chromium or WebKit (Playwright) with a persistent profile. */
import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { chromium, webkit, type BrowserContext } from "playwright";

const root = new URL("../../", import.meta.url).pathname;
const out = root + ".tmp/web/";

export async function buildApp() {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  await build({ entryPoints: { page: root + "tests/browser/page.ts", worker: root + "tests/browser/worker.ts" }, bundle: true, format: "esm", outdir: out, target: "es2022", logLevel: "error", conditions: ["browser"], sourcemap: false });
  copyFileSync(root + "node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm", out + "sqlite3.wasm");
  copyFileSync(root + "tests/browser/index.html", out + "index.html");
}

export function serve(): Promise<{ url: string; stop(): void }> {
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
  const srv: Server = createServer((req, res) => {
    const p = req.url!.split("?")[0];
    const f = out + (p === "/" ? "index.html" : p.slice(1));
    if (!existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": types[f.slice(f.lastIndexOf("."))] ?? "application/octet-stream", "cache-control": "no-store" });
    res.end(readFileSync(f));
  });
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}/`, stop: () => srv.close() })));
}

export type BrowserName = "chromium" | "webkit";
/** A persistent context: WebKit's OPFS sync access handles do not work in an ephemeral one (UnknownError). */
export async function launch(name: BrowserName): Promise<{ ctx: BrowserContext; close(): Promise<void>; version: string }> {
  const dir = mkdtempSync(tmpdir() + `/dd-${name}-`);
  const exe = process.env.HOME + "/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
  const opts = name === "chromium" && existsSync(exe) ? { executablePath: exe } : {};
  const ctx = await (name === "chromium" ? chromium : webkit).launchPersistentContext(dir, { headless: true, ...opts });
  const version = ctx.browser()?.version() ?? name;
  return { ctx, version, close: async () => { await ctx.close(); rmSync(dir, { recursive: true, force: true }); } };
}
