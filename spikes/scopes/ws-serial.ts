/** Does a browser open N WebSockets to the same host in parallel? Times each socket's open event, in Chromium and in Node. */
import { chromium } from "playwright";
import { existsSync, readFileSync } from "node:fs";
import { REMOTE } from "../hub-worker/shared.ts";
if (!REMOTE) throw new Error("set HUB_URL and HUB_KEY");
const R = REMOTE;
const names: string[] = JSON.parse(readFileSync(new URL("../../.tmp/scopes-seed.private.json", import.meta.url), "utf8")).names;
const exe = process.env.CHROMIUM_PATH ?? process.env.HOME + "/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const urls = names.map((n) => `${R.base.replace("http", "ws")}/ws/${n}?token=${encodeURIComponent("alice:manager:t1")}&key=${encodeURIComponent(R.key)}`);
const opener = `(urls) => new Promise((resolve) => { const t0 = performance.now(), out = []; const socks = urls.map((u) => { const w = new WebSocket(u); w.onopen = () => { out.push(Math.round(performance.now() - t0)); if (out.length === urls.length) { resolve(out); socks.forEach((s) => s.close()); } }; return w; }); })`;
const browser = await chromium.launch({ headless: true, ...(existsSync(exe) ? { executablePath: exe } : {}) });
const page = await browser.newPage(); await page.goto("about:blank");
for (let i = 0; i < 3; i++) console.log("Chromium, 10 sockets, ms until each open event:", JSON.stringify(await page.evaluate(`(${opener})(${JSON.stringify(urls)})`)));
await browser.close();
for (let i = 0; i < 3; i++) {
  const t0 = performance.now(); const out: number[] = [];
  await new Promise<void>((res) => { const socks = urls.map((u) => { const w = new WebSocket(u); w.onopen = () => { out.push(Math.round(performance.now() - t0)); if (out.length === urls.length) { socks.forEach((s) => s.close()); res(); } }; return w; }); });
  console.log("Node (undici), 10 sockets, ms until each open event:", JSON.stringify(out));
}
process.exit(0);
