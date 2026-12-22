/**
 * Measurements of the windows work in real browsers (Chromium and WebKit via Playwright) against a local workerd Durable Object that holds
 * a synthetic mailbox of 200,000 messages. LOCAL ONLY: nothing is deployed, no real mail.
 *   node --experimental-transform-types --no-warnings examples/mail-proving-ground/measure.ts [messages] [chromium|webkit]
 * Prints a JSON document and a table: initial window sync, per-scroll refill, live-update cost, database size and process memory for a
 * window versus the whole mailbox ("keep everything"), plus the wire bytes of each (measured with a Node client over the same sockets).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Page } from "playwright";
import { buildApp, launch, serve, type BrowserName } from "../../tests/browser/harness.ts";
import { rpc, startWorkerd, connect, sleep } from "../../tests/workerd/harness.ts";
import { migrations } from "./generated/mail.ts";
import { DEFAULT_SPEC, mailboxPlan, messageBatches, smallSpec } from "./generate.ts";
import { accountAll, baseSubs, folder, unifiedInbox } from "./shapes.ts";

const total = Number(process.argv[2] ?? 200_000);
const only = process.argv[3] as BrowserName | undefined;
const spec = total === 200_000 ? DEFAULT_SPEC : smallSpec(total);
const persist = new URL("../../.tmp/mail-measure-state", import.meta.url).pathname;
const out: Record<string, any> = { messages: total, at: new Date().toISOString().slice(0, 10) };
const user = "measure";
const kb = (n: number) => `${(n / 1024).toFixed(0)} KiB`, mb = (n: number) => `${(n / 1048576).toFixed(1)} MiB`;

/** pids that existed under this process before any browser started (the local hub): not counted as browser memory */
let hubPids = new Set<number>();
/** RSS (bytes) of every process that descends from this one except the hub's: the browser's processes, summed */
function rssOfDescendants(): number {
  const rows = execFileSync("ps", ["-eo", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map<number, number[]>(); const rss = new Map<number, number>();
  for (const [pid, ppid, r] of rows) { (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)!).push(pid); rss.set(pid, r); }
  let sum = 0; const stack = [process.pid];
  while (stack.length) { const p = stack.pop()!; for (const k of kids.get(p) ?? []) { if (!hubPids.has(k)) sum += rss.get(k) ?? 0; stack.push(k); } }
  return sum * 1024;
}

// ---- the hub ----------------------------------------------------------------------------------------------------------------------
rmSync(persist, { recursive: true, force: true }); mkdirSync(persist, { recursive: true });
const hub = await startWorkerd({ persist });
try {
  const plan = mailboxPlan(spec);
  let t0 = performance.now();
  await rpc(hub.base, "mail", user, "ingestAccounts", { key: "a", t: "account", rows: plan.accounts });
  await rpc(hub.base, "mail", user, "ingestAccounts", { key: "b", t: "mailbox", rows: plan.mailboxes });
  let i = 0;
  for (const batch of messageBatches(spec, 1000)) { await rpc(hub.base, "mail", user, "ingestMessages", { key: `m${i++}`, rows: batch }); if (i % 40 === 0) process.stdout.write(`  ingested ${i * 1000}\n`); }
  out.hubIngestSeconds = Math.round((performance.now() - t0) / 1000);
  const stat = await rpc(hub.base, "mail", user, "query", { sql: "SELECT (SELECT count(*) FROM message) n, (SELECT count(*) FROM message_fts_docsize) fts" });
  out.hubMessages = stat[0].n;
  console.log(`hub: ${stat[0].n} messages ingested in ${out.hubIngestSeconds} s through RPC (local workerd)`);

  // ---- wire bytes with a Node client (the frames are the same for every client) --------------------------------------------------------
  async function wire(label: string, subs: any[], until: (c: ReturnType<typeof connect>) => boolean, ms = 600_000) {
    const c = connect(hub.base, "mail", user, user, migrations, subs, "wire-" + label);
    let bytes = 0, frames = 0;
    const recv = c.replica.receive.bind(c.replica);
    c.replica.receive = (m: any) => { bytes += typeof m === "string" ? m.length : JSON.stringify(m).length; frames++; return recv(m); };
    const t = performance.now();
    c.start();
    await c.waitFor(() => until(c), ms);
    const r = { bytes, frames, ms: Math.round(performance.now() - t), rows: c.replica.all<any>("SELECT count(*) n FROM message")[0].n, db: c.replica.all<any>("SELECT page_count * page_size b FROM pragma_page_count(), pragma_page_size()")[0].b };
    return { c, r };
  }
  const base = await wire("base", [...baseSubs()], (c) => c.status === "live" && c.replica.isSynced("accounts"));
  out.wireBase = base.r; base.c.stop();
  console.log(`wire: no messages (accounts, folders, drafts only): ${base.r.frames} frames, ${kb(base.r.bytes)}, ${base.r.ms} ms, database ${kb(base.r.db)}`);
  const win = await wire("window", [...baseSubs(), unifiedInbox(100), folder("work:inbox", 100)], (c) => c.status === "live" && ["inbox:all", "folder:work:inbox"].every((id) => c.replica.windowInfo(id)?.bound !== undefined && !c.replica.windowInfo(id)!.loading));
  out.wireWindow = win.r;
  console.log(`wire: two windows of 100: ${win.r.frames} frames, ${kb(win.r.bytes)}, ${win.r.ms} ms, ${win.r.rows} rows, database ${kb(win.r.db)}`);
  // scroll back: 100 more, five times
  const scroll: any[] = [];
  for (let k = 0; k < 5; k++) {
    let bytes = 0;
    const recv = win.c.replica.receive.bind(win.c.replica); win.c.replica.receive = (m: any) => { bytes += typeof m === "string" ? m.length : JSON.stringify(m).length; return recv(m); };
    const t = performance.now(); win.c.replica.extend("inbox:all", 100);
    await win.c.waitFor(() => { const w = win.c.replica.windowInfo("inbox:all")!; return !w.loading && (w.held >= 100 * (k + 2) || w.complete); }, 30_000);
    scroll.push({ bytes, ms: Math.round(performance.now() - t) }); win.c.replica.receive = recv;
  }
  out.wireScroll = scroll;
  console.log(`wire: scroll back 100 rows: ${scroll.map((s) => `${kb(s.bytes)} ${s.ms} ms`).join(", ")}`);
  // live update: one message through the ingest RPC
  const sample = (await rpc(hub.base, "mail", user, "query", { sql: "SELECT * FROM message WHERE mailbox_id = 'work:inbox' ORDER BY date DESC LIMIT 1" }))[0];
  { let bytes = 0; const recv = win.c.replica.receive.bind(win.c.replica); win.c.replica.receive = (m: any) => { bytes += typeof m === "string" ? m.length : JSON.stringify(m).length; return recv(m); };
    const t = performance.now(); await rpc(hub.base, "mail", user, "ingestMessages", { key: "live-a", rows: [{ ...sample, id: "work:inbox:live-a", uid: 7_000_001, date: spec.endAt + 10_000 }] });
    await win.c.waitFor(() => win.c.replica.all<any>("SELECT 1 FROM message WHERE id = 'work:inbox:live-a'").length === 1, 10_000);
    out.wireLive = { bytes, ms: Math.round(performance.now() - t) }; win.c.replica.receive = recv; }
  console.log(`wire: one new message: ${out.wireLive.bytes} bytes in the frames this client got (insert + empty frames of other commits), ${out.wireLive.ms} ms including the RPC`);
  win.c.stop();
  // the whole mailbox: every account pinned
  const whole = await wire("whole", [...baseSubs(), ...DEFAULT_SPEC.accounts.map((a) => accountAll(a.id, 500, true, 1000))], (c) => c.status === "live" && DEFAULT_SPEC.accounts.every((a) => c.replica.windowInfo(`account:${a.id}`)?.complete), 1_800_000);
  out.wireWhole = whole.r;
  console.log(`wire: whole mailbox pinned: ${whole.r.frames} frames, ${mb(whole.r.bytes)}, ${(whole.r.ms / 1000).toFixed(1)} s, ${whole.r.rows} rows, database ${mb(whole.r.db)}`);
  whole.c.stop();

  // ---- browsers -------------------------------------------------------------------------------------------------------------------------
  { const rows = execFileSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number)); const kids = new Map<number, number[]>(); for (const [pid, ppid] of rows) (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)!).push(pid); const st = [process.pid]; while (st.length) { const p = st.pop()!; for (const k of kids.get(p) ?? []) { hubPids.add(k); st.push(k); } } }
  await buildApp();
  const app = await serve();
  for (const name of (only ? [only] : ["chromium", "webkit"]) as BrowserName[]) {
    const l = await launch(name);
    const anchor = await l.ctx.newPage();
    const res: Record<string, any> = { version: l.version };
    try {
      const rss0 = rssOfDescendants();
      const page = await l.ctx.newPage();
      page.on("pageerror", (e) => console.log("  [pageerror]", e.message));
      const ns = "m" + Math.random().toString(36).slice(2, 7);
      await page.goto(app.url + "?" + new URLSearchParams({ hub: hub.base.replace("http", "ws"), ns, user, device: "dev-" + ns, app: "mail", max: "4" }));
      await page.waitForFunction("document.title === 'ready'");
      await page.evaluate(() => (window as any).dd.open({}));
      await sleep(1500);
      res.rssOpen = rssOfDescendants() - rss0;
      /** what the origin stores: storage.estimate() and the sum of the files under OPFS (null where a locked file cannot be read) */
      const storage = (p: Page) => p.evaluate(async () => {
        const est = await navigator.storage.estimate();
        let sum = 0, files = 0, ok = true; const sizes: number[] = [];
        const walk = async (d: any): Promise<void> => { for await (const [, h] of d.entries()) { if (h.kind === "directory") await walk(h); else { try { const n = (await h.getFile()).size; sum += n; sizes.push(n); files++; } catch { ok = false; } } } };
        try { await walk(await navigator.storage.getDirectory()); } catch { ok = false; }
        return { usage: est.usage ?? null, opfsBytes: ok ? sum : null, files, sizes: sizes.filter((n) => n > 8192) };
      });
      const info = (id: string) => page.evaluate((id) => (window as any).h.windowInfo(id), id);
      const waitFor = async (f: () => Promise<boolean>, ms: number, what: string) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(20); } };

      // 1. a window
      let t = performance.now();
      await page.evaluate(async () => { const m = (window as any).dd.mail; (window as any).h = await (window as any).delta.use("mail:measure", [...m.baseSubs(), m.unifiedInbox(100), m.folder("work:inbox", 100)]); });
      await waitFor(async () => { const a = await info("inbox:all"), b = await info("folder:work:inbox"); return !!a && !!b && a.bound !== undefined && b.bound !== undefined && !a.loading && !b.loading && a.held > 0 && b.held > 0; }, 120_000, "window sync");
      res.windowSyncMs = Math.round(performance.now() - t);
      res.opfsWindow = await storage(page);
      res.windowRows = (await page.evaluate(() => (window as any).h.query("SELECT count(*) n FROM message")))[0].n;
      res.windowDbBytes = (await page.evaluate(() => (window as any).h.query("SELECT page_count * page_size b FROM pragma_page_count(), pragma_page_size()")))[0].b;
      await sleep(1500);
      res.rssWindow = rssOfDescendants() - rss0;
      // 2. scroll back
      const scrolls: number[] = [];
      for (let k = 0; k < 5; k++) {
        t = performance.now();
        await page.evaluate(() => (window as any).h.extend("inbox:all", 100));
        await waitFor(async () => { const a = await info("inbox:all"); return !a.loading && (a.held >= 100 * (k + 2) || a.complete); }, 60_000, "scroll");
        scrolls.push(Math.round(performance.now() - t));
      }
      res.scrollMs = scrolls;
      // 3. a live arrival
      t = performance.now();
      await rpc(hub.base, "mail", user, "ingestMessages", { key: "live-" + name, rows: [{ ...sample, id: `work:inbox:live-${name}`, uid: 7_100_000 + (name === "webkit" ? 1 : 0), date: spec.endAt + 20_000 + (name === "webkit" ? 1 : 0) }] });
      await waitFor(async () => (await page.evaluate((id) => (window as any).h.query("SELECT 1 FROM message WHERE id = ?", [id]), `work:inbox:live-${name}`)).length === 1, 15_000, "live");
      res.liveMs = Math.round(performance.now() - t);
      // 4. local FTS over the window
      t = performance.now();
      const hits = await page.evaluate(() => (window as any).h.query("SELECT count(*) n FROM message_fts WHERE message_fts MATCH 'invoice'"));
      res.ftsMs = Math.round(performance.now() - t); res.ftsHits = hits[0].n;
      // 5. keep everything for the three accounts
      await page.evaluate(async () => { const m = (window as any).dd.mail; for (const a of ["work", "home", "old"]) await (window as any).h.subscribe(m.accountAll(a, 500, true, 1000)); });
      t = performance.now();
      const tick = setInterval(async () => { /* progress */ const n = (await page.evaluate(() => (window as any).h.query("SELECT count(*) n FROM message")))[0].n; process.stdout.write(`  ${name}: ${n} rows\n`); }, 30_000);
      try { await waitFor(async () => (await Promise.all(["work", "home", "old"].map((a) => info("account:" + a)))).every((w) => w?.complete), 3_600_000, "whole mailbox"); } finally { clearInterval(tick); }
      res.wholeSyncSeconds = Math.round((performance.now() - t) / 1000);
      res.wholeRows = (await page.evaluate(() => (window as any).h.query("SELECT count(*) n FROM message")))[0].n;
      res.wholeDbBytes = (await page.evaluate(() => (window as any).h.query("SELECT page_count * page_size b FROM pragma_page_count(), pragma_page_size()")))[0].b;
      await sleep(2000);
      res.rssWhole = rssOfDescendants() - rss0;
      t = performance.now();
      res.opfsWhole = await storage(page);
      res.wholeFtsHits = (await page.evaluate(() => (window as any).h.query("SELECT count(*) n FROM message_fts WHERE message_fts MATCH 'invoice'")))[0].n;
      res.wholeFtsMs = Math.round(performance.now() - t);
      // 6. back to windows: unpin and shrink (what "stop keeping everything" costs)
      t = performance.now();
      await page.evaluate(async () => { for (const a of ["work", "home", "old"]) { await (window as any).h.pin("account:" + a, false); await (window as any).h.shrink("account:" + a, 100); } });
      await waitFor(async () => (await page.evaluate(() => (window as any).h.query("SELECT count(*) n FROM message")))[0].n < 2000, 120_000, "shrink");
      res.shrinkMs = Math.round(performance.now() - t);
      const sizeNow = async () => (await page.evaluate(() => (window as any).h.query("SELECT page_count * page_size b, freelist_count * page_size f FROM pragma_page_count(), pragma_page_size(), pragma_freelist_count()")))[0];
      res.afterShrink = await sizeNow();
      res.rowsAfterShrink = (await page.evaluate(() => (window as any).h.query("SELECT (SELECT count(*) FROM message) m, (SELECT count(*) FROM message_fts_docsize) f, (SELECT sum(pgsz) FROM (SELECT 4096 pgsz FROM sqlite_master WHERE 0)) z")))[0];
      try { t = performance.now(); await page.evaluate(() => (window as any).h.execute("VACUUM")); res.vacuumMs = Math.round(performance.now() - t); res.afterVacuum = await sizeNow(); res.opfsAfterVacuum = await storage(page);
        t = performance.now(); await page.evaluate(() => (window as any).h.execute("INSERT INTO message_fts(message_fts) VALUES('rebuild')")); res.ftsRebuildMs = Math.round(performance.now() - t);
        await page.evaluate(() => (window as any).h.execute("VACUUM")); res.afterRebuildVacuum = await sizeNow(); } catch (e) { res.vacuumError = String(e).slice(0, 200); }
      await page.close();
    } catch (e) { res.error = String(e); }
    finally { await anchor.close().catch(() => {}); await l.close(); }
    out[name] = res;
    console.log(name, JSON.stringify(res));
  }
  app.stop();
} finally { await hub.stop(); }
writeFileSync(new URL("../../.tmp/mail-measure.json", import.meta.url).pathname, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
