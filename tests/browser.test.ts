/** Real browsers (Playwright): Chromium and WebKit. SQLite WASM on OPFS, many tabs, one database owner, failover. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { after, afterEach, before, describe, test } from "node:test";
import type { BrowserContext, Page } from "playwright";
import { buildApp, launch, serve, slot, type BrowserName } from "./browser/harness.ts";
import { generateLeague } from "../examples/benchwarmer-league/generate.ts";
import { generateSport } from "../examples/benchwarmer-league/sport-generate.ts";
import { rpc, sleep, startWorkerd, type Hub } from "./workerd/harness.ts";
import { mailboxPlan, messageBatches, smallSpec } from "../examples/mail-proving-ground/generate.ts";

const only = process.env.BROWSER as BrowserName | undefined;
const persist = new URL("../.tmp/browser-hub-state" + slot, import.meta.url).pathname;
let hub: Hub, app: { url: string; stop(): void };
const uid = () => Math.random().toString(36).slice(2, 8);

before(async () => {
  rmSync(persist, { recursive: true, force: true }); mkdirSync(persist, { recursive: true });
  await buildApp();
  app = await serve();
  hub = await startWorkerd({ persist });
});
after(async () => { app?.stop(); await hub?.stop(); });

const subs = JSON.stringify([{ id: "lists", table: "list" }, { id: "tasks", table: "task" }]);

for (const name of (only ? [only] : ["chromium", "webkit"]) as BrowserName[]) {
  describe(`${name}: SQLite WASM + OPFS, one owner for many tabs`, () => {
    let ctx: BrowserContext, close: () => Promise<void>, version = "";
    let anchor: Page;
    // WebKit (Playwright's WPE build) closes the whole context when its last page closes: keep one blank page for the whole run
    before(async () => { const l = await launch(name); ctx = l.ctx; close = l.close; version = l.version; anchor = await ctx.newPage(); console.log(`  ${name} ${version}`); });
    after(async () => { await close?.(); });
    // every test starts with no tab open: a leaked tab would keep the origin's OPFS pool locked
    afterEach(async () => { for (const p of ctx.pages()) if (p !== anchor) await p.close().catch(() => {}); await sleep(400); });

    const url = (ns: string, extra: Record<string, string> = {}) => app.url + "?" + new URLSearchParams({ hub: hub.base.replace("http", "ws"), ns, user: "alice", device: "dev-" + ns, ...extra });
    async function tab(ns: string, extra: Record<string, string> = {}, openOpts: object = {}): Promise<Page> {
      const p = await ctx.newPage();
      p.on("pageerror", (e) => console.log("  [pageerror]", e.message));
      if (process.env.DEBUG_BROWSER) p.on("console", (m) => console.log(`  [console ${ns}]`, m.text().slice(0, 300)));
      await p.goto(url(ns, extra));
      await p.waitForFunction("document.title === 'ready'");
      await p.evaluate((o) => (window as any).dd.open(o), openOpts);
      return p;
    }
    const role = (p: Page) => p.evaluate(() => (window as any).delta.role as string);
    const waitRole = async (p: Page, r: string, ms = 20_000) => { const t0 = Date.now(); while ((await role(p)) !== r) { if (Date.now() - t0 > ms) throw new Error(`timeout waiting for role ${r}, is ${await role(p)}`); await sleep(100); } };
    const hubRows = (scope: string, sql = "SELECT id, name FROM list ORDER BY id") => rpc(hub.base, "todo", scope, "query", { sql });
    const waitHub = async (scope: string, n: number, ms = 15_000) => { const t0 = Date.now(); for (;;) { const r = await hubRows(scope); if (r.length === n) return r; if (Date.now() - t0 > ms) throw new Error(`hub has ${r.length} rows, wanted ${n}`); await sleep(150); } };

    test("capabilities: Web Locks, BroadcastChannel, OPFS and a module Worker are all there", async () => {
      const p = await tab("caps" + uid());
      const caps = await p.evaluate(async () => ({ locks: !!navigator.locks, bc: typeof BroadcastChannel, opfs: !!navigator.storage?.getDirectory, secure: isSecureContext, sharedWorker: typeof SharedWorker }));
      assert.deepEqual({ ...caps, sharedWorker: undefined }, { locks: true, bc: "function", opfs: true, secure: true, sharedWorker: undefined });
      await p.close();
    });

    test("storage: OPFS where the browser has synchronous handles, snapshots where it does not", async () => {
      const p = await tab("kind" + uid());
      const kind = await p.evaluate(async () => (await (window as any).delta.stats()).storage);
      const old = !!process.env.NO_OPFS || (name === "chromium" && parseInt(version) < 108);
      assert.equal(kind, old ? "snapshots" : "opfs-sahpool");
    });

    test("crash: a write that was answered is there after the browser process dies, still queued for the hub", { skip: name !== "chromium" && "WebKit does not name its profile on the command line" }, async () => {
      const ns = "crash" + uid(), scope = "S-" + ns, dead = "ws://127.0.0.1:9";
      const go = async (c: BrowserContext, hubUrl: string) => {
        const p = await c.newPage();
        await p.goto(app.url + "?" + new URLSearchParams({ hub: hubUrl, ns, user: "alice", device: "dev-" + ns }));
        await p.waitForFunction("document.title === 'ready'");
        await p.evaluate(() => (window as any).dd.open());
        return p;
      };
      const one = await launch(name);
      const p = await go(one.ctx, dead);
      const n = await p.evaluate(async ([scope, subs]) => { const h = await (window as any).delta.use(scope, JSON.parse(subs)); for (let i = 0; i < 20; i++) await h.execute("INSERT INTO list(id, owner_id, name) VALUES (?, 'alice', 'x')", ["l" + i]); return (await h.query("SELECT count(*) n FROM list"))[0].n; }, [scope, subs]);
      assert.equal(n, 20);
      const gone = new Promise<void>((r) => one.ctx.once("close", () => r()));
      execFileSync("pkill", ["-9", "-f", one.dir]); // the browser and all its processes: only they have this profile's path
      await Promise.race([gone, sleep(5000)]);
      const two = await launch(name, one.dir);
      const q = await go(two.ctx, dead);
      const back = await q.evaluate(async ([scope, subs]) => { const h = await (window as any).delta.use(scope, JSON.parse(subs)); return { n: (await h.query("SELECT count(*) n FROM list"))[0].n, pending: (await h.info()).pending }; }, [scope, subs]);
      assert.equal(back.n, 20);
      assert.ok(back.pending > 0);
      await two.close();
    });

    test("one tab: Drizzle writes go to SQLite WASM on OPFS, show up locally at once and reach the hub", async () => {
      const ns = "one" + uid(), scope = "S-" + ns;
      const p = await tab(ns);
      const res = await p.evaluate(async ([scope, subs]) => {
        const dd = (window as any).dd, delta = (window as any).delta;
        const h = await delta.use(scope, JSON.parse(subs));
        const db = dd.drizzle(h);
        await db.insert(dd.tables.list).values({ id: "l1", ownerId: "alice", name: "Groceries" });
        const rows = await db.select().from(dd.tables.list);
        await h.synced;
        return { rows, role: delta.role, stats: await delta.stats() };
      }, [scope, subs]);
      assert.deepEqual(res.rows, [{ id: "l1", ownerId: "alice", name: "Groceries", archived: 0 }]);
      assert.equal(res.role, "leader");
      assert.ok(res.stats.poolCapacity >= 8 * 2 + 4, `pool pre-sized: ${res.stats.poolCapacity}`);
      assert.deepEqual(res.stats.open, [scope]);
      assert.deepEqual((await waitHub(scope, 1))[0].name, "Groceries");
      await p.close();
    });

    test("data and the offline write queue survive closing and reopening the page (OPFS), then sync when the hub is reachable", async () => {
      const ns = "persist" + uid(), scope = "S-" + ns;
      const dead = "ws://127.0.0.1:9";
      let p = await ctx.newPage();
      await p.goto(app.url + "?" + new URLSearchParams({ hub: dead, ns, user: "alice", device: "dev-" + ns }));
      await p.waitForFunction("document.title === 'ready'");
      await p.evaluate(() => (window as any).dd.open());
      await p.evaluate(async ([scope, subs]) => { const h = await (window as any).delta.use(scope, JSON.parse(subs)); await h.execute("INSERT INTO list(id, owner_id, name) VALUES ('l1','alice','typed offline')"); }, [scope, subs]);
      await p.close();
      await sleep(500);
      // reopen: still offline, the row and the pending batch are there
      p = await ctx.newPage();
      await p.goto(app.url + "?" + new URLSearchParams({ hub: dead, ns, user: "alice", device: "dev-" + ns }));
      await p.waitForFunction("document.title === 'ready'");
      await p.evaluate(() => (window as any).dd.open());
      const offline = await p.evaluate(async ([scope, subs]) => { const h = await (window as any).delta.use(scope, JSON.parse(subs)); return { rows: await h.query("SELECT name FROM list"), info: await h.info() }; }, [scope, subs]);
      assert.deepEqual(offline.rows, [{ name: "typed offline" }]);
      assert.equal(offline.info.pending, 1);
      await p.close();
      // now the hub is reachable: the queued write goes out
      const p2 = await tab(ns);
      await p2.evaluate(async ([scope, subs]) => { const h = await (window as any).delta.use(scope, JSON.parse(subs)); await h.synced; }, [scope, subs]);
      assert.equal((await waitHub(scope, 1))[0].name, "typed offline");
      await p2.close();
    });

    test("two tabs: one leader holds the database and the only socket, the follower reads, writes and observes through it", async () => {
      const ns = "two" + uid(), scope = "S-" + ns;
      const A = await tab(ns);
      await waitRole(A, "leader");
      const B = await tab(ns);
      await waitRole(B, "follower");
      await A.evaluate(async ([scope, subs]) => {
        const h = await (window as any).delta.use(scope, JSON.parse(subs)); (window as any).h = h; (window as any).seen = [];
        h.observe("SELECT count(*) n FROM list", [], (rows: any[]) => (window as any).seen.push(rows[0].n));
        await h.synced;
      }, [scope, subs]);
      // the follower writes through the leader
      await B.evaluate(async ([scope, subs]) => {
        const dd = (window as any).dd, h = await (window as any).delta.use(scope, JSON.parse(subs));
        await dd.drizzle(h).insert(dd.tables.list).values({ id: "fromB", ownerId: "alice", name: "written by the follower tab" });
      }, [scope, subs]);
      await A.waitForFunction(() => (window as any).seen.includes(1), null, { timeout: 10_000 });
      assert.equal((await waitHub(scope, 1))[0].id, "fromB");
      // the leader sees it in its own query; the follower sees the leader's write too
      await A.evaluate(async () => { await (window as any).h.execute("INSERT INTO list(id, owner_id, name) VALUES ('fromA','alice','written by the leader')"); });
      await waitHub(scope, 2);
      const seenByB = await B.evaluate(async ([scope, subs]) => { const h = await (window as any).delta.use(scope, JSON.parse(subs)); return h.query("SELECT id FROM list ORDER BY id"); }, [scope, subs]);
      assert.deepEqual(seenByB, [{ id: "fromA" }, { id: "fromB" }]);
      const info = await rpc(hub.base, "todo", scope, "info");
      assert.equal(info.sockets, 1, "one WebSocket for the whole origin, not one per tab");
      const stats = await B.evaluate(() => (window as any).delta.stats());
      assert.deepEqual(stats.open, [scope]);
      await A.close(); await B.close();
    });

    test("failover: the leader tab closes, a follower takes over the same OPFS files, re-attaches its scope and observer, nothing is lost", async () => {
      const ns = "fail" + uid(), scope = "S-" + ns;
      const A = await tab(ns, {}, { beatMs: 500, staleMs: 3000 });
      await waitRole(A, "leader");
      const B = await tab(ns, {}, { beatMs: 500, staleMs: 3000 });
      await waitRole(B, "follower");
      await B.evaluate(async ([scope, subs]) => {
        const h = await (window as any).delta.use(scope, JSON.parse(subs)); (window as any).h = h; (window as any).seen = [];
        h.observe("SELECT count(*) n FROM list", [], (rows: any[]) => (window as any).seen.push(rows[0].n));
        await h.execute("INSERT INTO list(id, owner_id, name) VALUES ('before','alice','before failover')");
        await h.synced;
      }, [scope, subs]);
      await waitHub(scope, 1);
      await A.close(); // (WebKit: close({runBeforeUnload}) leaves the page alive)
      await waitRole(B, "leader", 30_000);
      assert.equal(await B.evaluate(() => (window as any).delta.leads), 1);
      // the follower's handle keeps working, now served by its own Worker on the files the old leader had
      const after = await B.evaluate(async () => {
        const h = (window as any).h;
        const before = await h.query("SELECT name FROM list");
        await h.execute("INSERT INTO list(id, owner_id, name) VALUES ('after','alice','after failover')");
        return { before, last: (window as any).seen.at(-1) };
      });
      assert.deepEqual(after.before, [{ name: "before failover" }]);
      await waitHub(scope, 2);
      await B.waitForFunction(() => (window as any).seen.at(-1) === 2, null, { timeout: 10_000 });
      const C = await tab(ns);
      await waitRole(C, "follower");
      assert.equal((await C.evaluate(async ([scope, subs]) => (await (window as any).delta.use(scope, JSON.parse(subs))).query("SELECT count(*) n FROM list"), [scope, subs]))[0].n, 2);
      await B.close(); await C.close();
    });

    test("Benchwarmer: a league and a sport scope (two kinds, two schemas) in one owner, shared by two tabs; a plain write is ruled on by the league hub; a failover keeps both", async () => {
      const lg = "bw" + uid(), sp = "nfl" + lg, ns = "bw" + uid();
      const data = generateLeague({ stage: "inseason", teams: 4, rounds: 4, players: 120, leagueId: lg, playedWeeks: 2 });
      for (let i = 0; i < data.rows.length; i += 200) await rpc(hub.base, "league", lg, "ingestRows", { key: `seed:${i}`, rows: data.rows.slice(i, i + 200) });
      const sport = generateSport(data);
      for (let i = 0; i < sport.rows.length; i += 500) await rpc(hub.base, "sport", sp, "ingestRows", { key: `sport:${i}`, rows: sport.rows.slice(i, i + 500) });
      const open = async (beat = {}) => tab(ns, { app: "league", user: "u2" }, beat);
      const slices = (p: Page) => p.evaluate(async ([lg, sp, season]) => {
        const dd = (window as any).dd, delta = (window as any).delta, needs = dd.screens.lineup({ seasonId: season, period: 3 });
        const L = await delta.use("league:" + lg, needs.league), S = await delta.use("sport:" + sp, needs.sport);
        await Promise.all([L.synced, S.synced]);
        const n = async (h: any, t: string) => (await h.query(`SELECT count(*) n FROM ${t}`))[0].n;
        return { roster: await n(L, "roster_entry"), games: await n(S, "game"), stats: await n(S, "player_game_stat"), proj: await n(S, "projection"), open: (await delta.stats()).open.sort() };
      }, [lg, sp, sport.seasonId]);
      const A = await open({ beatMs: 500, staleMs: 3000 });
      await waitRole(A, "leader");
      const B = await open({ beatMs: 500, staleMs: 3000 });
      await waitRole(B, "follower");
      const a = await slices(A);
      assert.deepEqual(a, { roster: 16, games: 16, stats: 0, proj: 120, open: ["league:" + lg, "sport:" + sp] }, "this week's slices of two scopes, each with its own tables");
      assert.deepEqual(await slices(B), a, "the follower reads the same databases through the leader");
      // the follower writes with the typed action: accepted for u2's own team, refused for another team (the hub's policy), both visible on the hub
      const renamed = await B.evaluate(async ([lg]) => {
        const dd = (window as any).dd, L = await (window as any).delta.use("league:" + lg, []);
        const act = dd.leagueActions(L, { userId: "u2", teamId: lg + "-t2", leagueId: lg }).team;
        await act.rename("Renamed by the follower tab");
        await act.rename("Not allowed", lg + "-t3");
        return (await L.query("SELECT name FROM fantasy_team WHERE id = ?", [lg + "-t2"]))[0].name;
      }, [lg]);
      assert.equal(renamed, "Renamed by the follower tab", "applied locally at once");
      let t2 = "", conflicts = 0;
      for (let i = 0; i < 60 && (t2 !== "Renamed by the follower tab" || !conflicts); i++) {
        await sleep(150);
        t2 = (await rpc(hub.base, "league", lg, "query", { sql: "SELECT name FROM fantasy_team WHERE id = ?", params: [lg + "-t2"] }))[0].name;
        conflicts = (await rpc(hub.base, "league", lg, "query", { sql: "SELECT count(*) n FROM dd_conflict" }))[0].n;
      }
      assert.equal(t2, "Renamed by the follower tab"); assert.ok(conflicts >= 1, "the other team's rename was refused and logged");
      assert.equal((await rpc(hub.base, "league", lg, "query", { sql: "SELECT name FROM fantasy_team WHERE id = ?", params: [lg + "-t3"] }))[0].name, data.rows.find((r) => r.t === "fantasy_team" && r.row.id === lg + "-t3")!.row.name);
      assert.equal((await rpc(hub.base, "league", lg, "info")).sockets, 1, "one socket for the league for the whole origin, not one per tab");
      assert.equal((await rpc(hub.base, "sport", sp, "info")).sockets, 1);
      // the leader goes away: B takes over the same OPFS files of BOTH scopes and keeps reading and writing
      await A.close();
      await waitRole(B, "leader", 30_000);
      const b = await slices(B);
      assert.deepEqual(b, a, "both scopes survived the failover");
      await B.evaluate(async ([lg]) => { const dd = (window as any).dd, L = await (window as any).delta.use("league:" + lg, []); await dd.leagueActions(L, { userId: "u2", teamId: lg + "-t2", leagueId: lg }).team.setAutodraft(true); }, [lg]);
      let auto = 0; for (let i = 0; i < 60 && !auto; i++) { await sleep(150); auto = (await rpc(hub.base, "league", lg, "query", { sql: "SELECT autodraft a FROM fantasy_team WHERE id = ?", params: [lg + "-t2"] }))[0].a; }
      assert.equal(auto, 1, "a write after the failover reaches the league hub");
      await B.close();
    });

    test("a hidden leader hands the database to a visible tab (what a suspended iOS tab needs), and takes part again when shown", async () => {
      const ns = "hide" + uid(), scope = "S-" + ns;
      const A = await tab(ns, {}, { handoffMs: 300 });
      await waitRole(A, "leader");
      const B = await tab(ns, {}, { handoffMs: 300 });
      await waitRole(B, "follower");
      await B.evaluate(async ([scope, subs]) => { const h = await (window as any).delta.use(scope, JSON.parse(subs)); await h.execute("INSERT INTO list(id, owner_id, name) VALUES ('x','alice','x')"); (window as any).h = h; }, [scope, subs]);
      await A.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
      await waitRole(B, "leader", 30_000);
      assert.equal((await B.evaluate(() => (window as any).h.query("SELECT id FROM list")))[0].id, "x");
      await waitRole(A, "follower");
      await A.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
      await A.close(); await B.close();
    });

    test("pre-sized pool: more scopes than may be open at once cycle through without SQLITE_CANTOPEN, and evicted scopes come back from OPFS", async () => {
      const ns = "pool" + uid();
      const p = await tab(ns, { max: "3", idle: "200" });
      const out = await p.evaluate(async ([ns, subs]) => {
        const delta = (window as any).delta;
        const errors: string[] = [];
        for (let i = 0; i < 9; i++) {
          try {
            const h = await delta.use(`P-${ns}-${i}`, JSON.parse(subs as string));
            await h.execute("INSERT INTO list(id, owner_id, name) VALUES (?, 'alice', ?)", ["l" + i, "scope " + i]);
            h.release();
          } catch (e) { errors.push(String(e)); }
        }
        await new Promise((r) => setTimeout(r, 600));
        const first = await delta.use(`P-${ns}-0`, JSON.parse(subs as string));
        const back = await first.query("SELECT name FROM list");
        return { errors, back, stats: await delta.stats() };
      }, [ns, subs]);
      assert.deepEqual(out.errors, []);
      assert.deepEqual(out.back, [{ name: "scope 0" }]);
      assert.ok(out.stats.poolCapacity >= 3 * 2 + 4, `capacity ${out.stats.poolCapacity}`);
      assert.ok(out.stats.evicted + out.stats.closed >= 6, `scopes were closed again: ${JSON.stringify(out.stats)}`);
      assert.ok(out.stats.poolFiles <= out.stats.poolCapacity);
      await p.close();
    });

    test("a leader told the page is being frozen gives the database up first; after resume it queues again", async () => {
      const ns = "frz" + uid(), scope = "S-" + ns;
      const A = await tab(ns);
      await waitRole(A, "leader");
      const B = await tab(ns);
      await waitRole(B, "follower");
      await B.evaluate(async ([scope, subs]) => { const h = await (window as any).delta.use(scope, JSON.parse(subs)); await h.execute("INSERT INTO list(id, owner_id, name) VALUES ('z','alice','z')"); (window as any).h = h; }, [scope, subs]);
      // (a synthetic event: CDP's Page.setWebLifecycleState does not fire it in headless shells)
      await A.evaluate(() => document.dispatchEvent(new Event("freeze")));
      await waitRole(B, "leader", 30_000);
      assert.equal((await B.evaluate(() => (window as any).h.query("SELECT id FROM list")))[0].id, "z");
      await A.evaluate(() => document.dispatchEvent(new Event("resume")));
      await sleep(500);
      assert.equal(await role(A), "follower");
    });

    test("a leader whose page is unresponsive (main thread blocked, lock still held) is replaced by stealing the lock, and steps down when it wakes", async () => {
      const ns = "blk" + uid(), scope = "S-" + ns;
      const A = await tab(ns, {}, { beatMs: 500, staleMs: 2500 });
      await waitRole(A, "leader");
      const B = await tab(ns, {}, { beatMs: 500, staleMs: 2500 });
      await waitRole(B, "follower");
      await B.evaluate(async ([scope, subs]) => { const h = await (window as any).delta.use(scope, JSON.parse(subs)); await h.execute("INSERT INTO list(id, owner_id, name) VALUES ('k','alice','before block')"); await h.synced; (window as any).h = h; }, [scope, subs]);
      const blocked = A.evaluate(() => { const t = Date.now(); while (Date.now() - t < 11_000); }).catch(() => {});
      const t0 = Date.now();
      await waitRole(B, "leader", 40_000);
      const tSteal = Date.now() - t0;
      // the old leader's Worker still holds the OPFS files until the page wakes and steps down; the new leader retries until they are free
      const rows = await B.evaluate(async () => { for (let i = 0; i < 100; i++) { try { return await (window as any).h.query("SELECT id FROM list"); } catch { await new Promise((r) => setTimeout(r, 300)); } } });
      assert.deepEqual(rows, [{ id: "k" }]);
      await blocked;
      await waitRole(A, "follower", 20_000);
      await B.evaluate(async () => { await (window as any).h.execute("INSERT INTO list(id, owner_id, name) VALUES ('after','alice','after steal')"); });
      await waitHub(scope, 2);
      console.log(`    (lock stolen ${tSteal} ms after the leader froze)`);
    });
    test("mail: a window of a 1,500-message mailbox in two tabs: scroll back through the follower, a live arrival, local FTS5, the leader fails over and the window survives", async () => {
      const user = "mail" + uid(), key = `mail:${user}`;
      const spec = smallSpec(1500, 5), plan = mailboxPlan(spec);
      await rpc(hub.base, "mail", user, "ingestAccounts", { key: "a", t: "account", rows: plan.accounts });
      await rpc(hub.base, "mail", user, "ingestAccounts", { key: "b", t: "mailbox", rows: plan.mailboxes });
      let i = 0;
      for (const batch of messageBatches(spec, 500)) await rpc(hub.base, "mail", user, "ingestMessages", { key: `m${i++}`, rows: batch });
      const extra = { app: "mail", user };
      const ns = "mail" + uid();
      const A = await tab(ns, extra, { beatMs: 500, staleMs: 3000 });
      await waitRole(A, "leader");
      const B = await tab(ns, extra, { beatMs: 500, staleMs: 3000 });
      await waitRole(B, "follower");
      const open = (p: Page) => p.evaluate(async (key) => {
        const m = (window as any).dd.mail;
        const h = await (window as any).delta.use(key, [m.accounts(), m.mailboxes(), m.folder("work:inbox", 50)]);
        (window as any).h = h; await h.synced;
        for (let k = 0; k < 100 && (await h.windowInfo("folder:work:inbox"))?.bound === undefined; k++) await new Promise((r) => setTimeout(r, 50));
        return h.windowInfo("folder:work:inbox");
      }, key);
      const a0 = await open(A);
      assert.equal(a0.held, 50);
      assert.ok(a0.remaining > 100);
      const b0 = await open(B);
      assert.equal(b0.held, 50, "the follower sees the leader's window");
      await B.evaluate(async () => { await (window as any).h.extend("folder:work:inbox", 30); });
      await A.waitForFunction(async () => (await (window as any).h.windowInfo("folder:work:inbox")).held === 80, null, { timeout: 15_000 });
      assert.equal((await B.evaluate(() => (window as any).h.query("SELECT count(*) n FROM message")))[0].n, 80);
      // a message arrives at the hub: both tabs see it, and both can search for it with FTS5 inside SQLite WASM
      const row = { ...messageBatches(spec, 1).next().value![0], id: "work:inbox:777001", mailbox_id: "work:inbox", role: "inbox", account_id: "work", date: spec.endAt + 9000, subject: "zebracrossing arrives", snippet: "zebracrossing" };
      await rpc(hub.base, "mail", user, "ingestMessages", { key: "live", rows: [row] });
      const fts = (p: Page) => p.waitForFunction(async () => (await (window as any).h.query("SELECT m.id FROM message_fts f JOIN message m ON m.rowid = f.rowid WHERE message_fts MATCH 'zebracrossing'")).length === 1, null, { timeout: 15_000 });
      await fts(A); await fts(B);
      // the follower flags it; the hub has it
      await B.evaluate(async () => { await (window as any).h.execute("UPDATE message SET flagged = 1 WHERE id = 'work:inbox:777001'"); });
      for (let k = 0; ; k++) { const r = await rpc(hub.base, "mail", user, "query", { sql: "SELECT flagged FROM message WHERE id = 'work:inbox:777001'" }); if (r[0]?.flagged === 1) break; if (k > 100) throw new Error("flag never reached the hub"); await sleep(100); }
      // the leader goes away: the follower takes over the same OPFS files and the window (bound, target) comes back from them
      await A.close();
      await waitRole(B, "leader", 30_000);
      const after = await B.evaluate(async () => { const i = await (window as any).h.windowInfo("folder:work:inbox"); return { i, n: (await (window as any).h.query("SELECT count(*) n FROM message"))[0].n }; });
      assert.equal(after.n, 81);
      assert.equal(after.i.held, 81);
      assert.equal(after.i.loading, false);
      await rpc(hub.base, "mail", user, "ingestMessages", { key: "live2", rows: [{ ...row, id: "work:inbox:777002", date: spec.endAt + 9500, subject: "after failover", snippet: "after failover" }] });
      await B.waitForFunction(async () => (await (window as any).h.query("SELECT 1 FROM message WHERE id = 'work:inbox:777002'")).length === 1, null, { timeout: 15_000 });
      // a big trim, then the maintenance call: the FTS5 index is rebuilt and the file gives the space back (through the owner Worker)
      await B.evaluate(async () => { await (window as any).h.shrink("folder:work:inbox", 20); });
      await B.waitForFunction(async () => (await (window as any).h.windowInfo("folder:work:inbox")).held === 20, null, { timeout: 15_000 });
      const vac = await B.evaluate(async () => { const h = (window as any).h; const before = await h.spaceInfo(); const r = await h.vacuum(); return { before, r, after: await h.spaceInfo(), fts: await h.query("SELECT count(*) n FROM message_fts_docsize"), rows: await h.query("SELECT count(*) n FROM message") }; });
      assert.deepEqual(vac.r.rebuilt, ["message_fts"]);
      assert.ok(vac.before.freeBytes > 0 && vac.r.bytesAfter < vac.r.bytesBefore, `vacuum ${vac.r.bytesBefore} -> ${vac.r.bytesAfter}`);
      assert.equal(vac.after.freeBytes, 0);
      assert.equal(vac.fts[0].n, vac.rows[0].n);
      console.log(`    (${name}: ${vac.r.bytesBefore} -> ${vac.r.bytesAfter} bytes after shrinking the window to 20 and vacuum() in ${vac.r.ms} ms)`);
      await B.close();
    });
  });
}
