/**
 * Drives the demo in a real browser (Chromium or WebKit via Playwright) against the running local server and asserts the
 * story: live sync between two devices, an offline edit that loses a conflict, a unique violation, a policy refusal, an
 * admin reading the conflict log, reload persistence, a second tab on one device, and 100 rows at once.
 *   BASE=http://127.0.0.1:8792 BROWSER=chromium node --experimental-transform-types --no-warnings demo/check.ts
 */
import { launch, type BrowserName } from "../tests/browser/harness.ts";
import type { FrameLocator, Page } from "playwright";

const base = process.env.BASE ?? "http://127.0.0.1:8792";
const name = (process.env.BROWSER ?? "chromium") as BrowserName;
const board = "t" + Math.random().toString(36).slice(2, 8);
const results: Array<{ step: string; ms?: number; note?: string }> = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | false | null | undefined>, ms = 8000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => false);
    if (v) return v as T;
    if (Date.now() - t0 > ms) throw new Error("timeout: " + what);
    await sleep(40);
  }
}
const ok = (step: string, ms?: number, note?: string) => { results.push({ step, ms, note }); console.log(`  ok  ${step}${ms != null ? `  (${ms} ms)` : ""}${note ? `  ${note}` : ""}`); };

const text = async (f: FrameLocator, id: string) => (await f.locator(`[data-testid=${id}]`).first().textContent())?.trim() ?? "";
const online = (f: FrameLocator) => until("online", async () => (await text(f, "status")) === "Online", 15000);
const row = (f: FrameLocator, title: string) => f.locator(`tr[data-testid=card][data-title="${title}"]`);
const hasRow = (f: FrameLocator, title: string) => until(`row ${title}`, async () => (await row(f, title).count()) > 0);
const noRow = (f: FrameLocator, title: string) => until(`no row ${title}`, async () => (await row(f, title).count()) === 0);
const count = async (f: FrameLocator) => Number(await text(f, "count"));
async function addCard(f: FrameLocator, title: string) { await f.locator("[data-testid=add-title]").fill(title); await f.locator("[data-testid=add-title]").press("Enter"); }
const rejs = (f: FrameLocator, reason: string) => f.locator(`[data-testid=rej-item][data-reason="${reason}"]`);
const pending = async (f: FrameLocator) => Number(await text(f, "pending"));

const { ctx, close, version } = await launch(name);
console.log(`${name} ${version}  board ${board}`);
const anchor = await ctx.newPage();   // WebKit's context closes with its last page
try {
  const page: Page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/?board=${board}`);
  await page.bringToFront();   // a background page gets no animation frames, so Playwright's "stable" check never passes
  const A = page.frameLocator("[data-testid=frame-a]"), B = page.frameLocator("[data-testid=frame-b]");
  await online(A); await online(B);
  ok("two devices open, both online");

  // 1. live sync both ways
  let t0 = Date.now(); await addCard(A, "Draft Smith"); await hasRow(B, "Draft Smith"); ok("A adds a card, B sees it", Date.now() - t0);
  t0 = Date.now(); await row(B, "Draft Smith").locator(".t-status").selectOption("done");
  await until("A sees done", async () => (await row(A, "Draft Smith").locator(".t-status").inputValue()) === "done"); ok("B changes status, A sees it", Date.now() - t0);

  // 2. an offline edit loses to an online edit of the same row
  const nb = A.locator("[data-testid=net]");
  await nb.click({ force: true });
  await until("A offline", async () => (await text(A, "status")) === "Offline", 8000); ok("A goes offline");
  await row(B, "Draft Smith").locator(".t-title").fill("Draft Smith (B)"); await row(B, "Draft Smith").locator(".t-title").press("Enter");
  await row(A, "Draft Smith").locator(".t-assignee").fill("alice"); await row(A, "Draft Smith").locator(".t-assignee").press("Enter");
  await until("A has a pending write", async () => (await pending(A)) === 1); ok("A edits offline: 1 write pending, shown locally");
  t0 = Date.now(); await A.locator("[data-testid=net]").click({ force: true });
  await until("stale_base on A", async () => (await rejs(A, "stale_base").count()) > 0, 12000);
  await until("A pending 0", async () => (await pending(A)) === 0);
  await hasRow(A, "Draft Smith (B)");
  const assignee = await row(A, "Draft Smith (B)").locator(".t-assignee").inputValue();
  if (assignee !== "") throw new Error("A's rejected assignee edit was not rolled back: " + assignee);
  ok("A reconnects: its stale edit is rejected (stale_base) and rolled back to B's version", Date.now() - t0);

  // 3. a unique violation found only at the hub
  await A.locator("[data-testid=net]").click({ force: true }); await until("A offline 2", async () => (await text(A, "status")) === "Offline", 8000);
  await addCard(A, "Same Title"); await addCard(B, "Same Title"); await hasRow(A, "Same Title");
  await A.locator("[data-testid=net]").click({ force: true });
  await until("unique on A", async () => (await rejs(A, "unique").count()) > 0, 12000);
  await until("A pending 0 again", async () => (await pending(A)) === 0);
  ok("A offline adds a title B already added: rejected (unique) on reconnect");

  // 4. a policy refusal: B may not delete alice's card
  await row(B, "Draft Smith (B)").locator(".t-del").click({ force: true });
  await until("policy on B", async () => (await rejs(B, "policy").count()) > 0, 8000);
  await hasRow(B, "Draft Smith (B)"); ok("B deletes a card alice created: refused (policy), card stays");

  if (process.env.SHOT) { await sleep(400); await page.screenshot({ path: process.env.SHOT }); }

  // 5. an admin sees every device's rejections, a member only their own
  const host = await ctx.newPage(); await host.goto(`${base}/device.html?device=H&user=host&role=admin&board=${board}`);
  const H = host.locator("html") as unknown as FrameLocator;
  const hostRows = async () => host.locator("[data-testid=log-row]").count();
  await until("host sees the log", async () => (await hostRows()) >= 3, 12000);
  const bobRows = await B.locator("[data-testid=log-row]").count();
  ok("host (admin) reads the conflict log", undefined, `host sees ${await hostRows()} entries, bob sees ${bobRows} (his own)`);
  if (bobRows >= (await hostRows())) throw new Error("a member sees as many conflicts as the admin");
  await host.close(); await page.bringToFront(); void H;

  // 6. a second tab on the same device shares the one database
  const tab2 = await ctx.newPage();
  await tab2.goto(`${base}/device.html?device=A&user=alice&role=member&board=${board}`);
  const A2 = tab2.locator("html") as unknown as FrameLocator;
  await until("tab2 shows the cards", async () => Number(await tab2.locator("[data-testid=count]").textContent()) >= 2, 12000);
  const role2 = (await tab2.locator("[data-testid=role]").textContent())?.trim();
  await tab2.locator("[data-testid=add-title]").fill("From tab two"); await tab2.locator("[data-testid=add-title]").press("Enter");
  await hasRow(B, "From tab two"); await hasRow(A, "From tab two"); ok("a second tab on device A (a " + role2 + ") adds a card; tab one and device B see it"); void A2;
  await tab2.close(); await page.bringToFront();

  // 7. 100 rows at once
  const before = await count(B); t0 = Date.now();
  await A.locator("[data-testid=bulk-btn]").click({ force: true });
  await until("B has +100", async () => (await count(B)) >= before + 100, 15000); ok("A adds 100 cards in one write, B has all 100", Date.now() - t0, `${await count(B)} cards on B`);

  // 8. reload: the local database answers before the network does
  const total = await count(B);
  await page.reload();
  const B2 = page.frameLocator("[data-testid=frame-b]");
  t0 = Date.now(); await until("cards from local storage", async () => (await count(B2)) === total, 15000);
  ok("reload device B: all cards present from the local database", Date.now() - t0, `status at that moment: ${await text(B2, "status")}`);

  if (errors.length) throw new Error("page errors: " + errors.join(" | "));
  console.log(`\nPASS ${name}: ${results.length} checks`);
} catch (e) {
  console.log(`\nFAIL ${name}: ${(e as Error).message}`);
  process.exitCode = 1;
} finally { void anchor; await close(); }
