import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ScopeManager } from "../src/client/scopes.ts";
import { openNodeDb } from "../src/core/node.ts";
import { migrations as userMigrations } from "../examples/benchwarmer-league/generated/user.ts";
import { HubNetwork } from "../examples/benchwarmer-league/network.ts";
import { migrations } from "./fixtures/todo/generated.ts";
import { alice, todoHub } from "./helpers.ts";

const mk = (over: Record<string, unknown> = {}) => {
  const opened: string[] = [], closed: string[] = [];
  const m = new ScopeManager({
    migrations, connect: false, idleMs: 20, maxActive: 3,
    openDb: (k) => { opened.push(k); return openNodeDb(); },
    closeDb: (k, c) => { closed.push(k); c.close!(); },
    url: (k) => `ws://hub/${k}`, clientId: (k) => `dev-${k}`,
    ...over,
  });
  return { m, opened, closed };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("lazy: nothing opens until used; two users of one scope share one database", async () => {
  const { m, opened } = mk();
  assert.deepEqual(m.open(), []);
  const [a, b] = await Promise.all([m.use("L1", [{ id: "lists", table: "list" }]), m.use("L1", [{ id: "tasks", table: "task" }])]);
  assert.deepEqual(opened, ["L1"], "opened once");
  assert.equal(m.refs("L1"), 2);
  await a.execute(`INSERT INTO list(id, owner_id, name) VALUES ('l1','u','x')`);
  assert.deepEqual((await b.query<any>(`SELECT name FROM list`)).map((r) => r.name), ["x"], "same replica");
  a.release(); a.release(); // releasing twice counts once
  assert.equal(m.refs("L1"), 1);
  b.release();
  await m.closeAll();
});

test("a scope with no users cools down and closes after the idle time; using it again reopens it with its data", async () => {
  const dbs = new Map<string, ReturnType<typeof openNodeDb>>();
  const { m, closed } = mk({ openDb: (k: string) => { if (!dbs.has(k)) dbs.set(k, openNodeDb()); return dbs.get(k)!; }, closeDb: (k: string) => { closed.push(k); } });
  const h = await m.use("L1", []);
  await h.execute(`INSERT INTO list(id, owner_id, name) VALUES ('l1','u','kept')`);
  h.release();
  assert.deepEqual(m.open(), ["L1"], "still warm right after release");
  await sleep(60);
  assert.deepEqual(m.open(), []);
  assert.deepEqual(closed, ["L1"]);
  const h2 = await m.use("L1", []);
  assert.deepEqual((await h2.query<any>(`SELECT name FROM list`)).map((r) => r.name), ["kept"]);
  h2.release();
  await m.closeAll();
});

test("more scopes than maxActive: idle ones are evicted oldest first, scopes in use never are", async () => {
  const { m, closed } = mk({ idleMs: 10_000, maxActive: 2 });
  const a = await m.use("A", []);
  const b = await m.use("B", []);
  b.release();
  const c = await m.use("C", []);          // must evict B (idle), keep A (in use)
  assert.deepEqual(closed, ["B"]);
  assert.deepEqual(m.open().sort(), ["A", "C"]);
  const d = await m.use("D", []);          // nothing idle: goes over the limit instead of breaking a screen
  assert.deepEqual(m.open().sort(), ["A", "C", "D"]);
  for (const h of [a, c, d]) h.release();
  await m.closeAll();
});

test("slices are reference counted per scope: a slice stays while any user of the scope still needs it", async () => {
  const { m } = mk({ idleMs: 10_000 });
  const a = await m.use("L1", [{ id: "lists", table: "list" }]);
  const b = await m.use("L1", [{ id: "lists", table: "list" }, { id: "tasks", table: "task" }]);
  const replica = (a as any).replica;
  assert.deepEqual(replica.subs().map((s: any) => s.id).sort(), ["lists", "tasks"]);
  a.release();
  assert.deepEqual(replica.subs().map((s: any) => s.id).sort(), ["lists", "tasks"], "b still needs lists");
  b.release();
  assert.deepEqual(replica.subs().map((s: any) => s.id).sort(), ["lists", "tasks"], "nobody uses the scope: it keeps what it holds for the next user");
  await m.closeAll();
});

test("one manager hosts scopes of different kinds: `migrations` may be a function of the scope key", async () => {
  const { m } = mk({ idleMs: 10_000, migrations: (k: string) => (k.startsWith("user:") ? userMigrations : migrations) });
  const a = await m.use("list:1", []), b = await m.use("user:u1", []);
  const has = async (h: typeof a, table: string) => (await h.query<any>(`SELECT COUNT(*) n FROM sqlite_master WHERE name = ?`, [table]))[0].n;
  assert.equal(await has(a, "list"), 1); assert.equal(await has(a, "notification"), 0, "the todo scope has no notification table");
  assert.equal(await has(b, "notification"), 1); assert.equal(await has(b, "list"), 0, "the user scope has no list table");
  a.release(); b.release();
  await m.closeAll();
});

// ---- slices of a scope nobody uses, against a real hub ----------------------------------------------------------------------------

const LISTS = { id: "lists", table: "list" }, TASKS = { id: "tasks", table: "task" };
/** one device with one scope "L1" on a hub that holds one list and one task; its local database outlives the scope, like a file */
const online = (t: TestContext, over: Record<string, unknown> = {}) => {
  const hub = todoHub(), net = new HubNetwork(), db = openNodeDb();
  net.routes.set("todo/L1", { hub, principal: () => alice });
  hub.core.ingestRows({ key: "seed", rows: [
    { t: "list", row: { id: "l1", owner_id: "alice", name: "from the hub" } },
    { t: "task", row: { id: "t1", list_id: "l1", owner_id: "alice", title: "a task" } },
  ] });
  const { m } = mk({ connect: true, openDb: () => db, closeDb: () => {}, url: (k: string) => `ws://hub/todo/${k}/ws?user=alice`, client: { WebSocket: net.WebSocket, keepaliveMs: 0, backoff: { minMs: 5, maxMs: 10 } }, ...over });
  t.after(() => m.closeAll()); // also when the test fails: an open client keeps reconnecting and the process alive
  const names = async (h: { query<T>(sql: string): Promise<T[]> }) => (await h.query<{ name: string }>(`SELECT name FROM list ORDER BY id`)).map((r) => r.name);
  const tasks = async (h: { query<T>(sql: string): Promise<T[]> }) => (await h.query<{ n: number }>(`SELECT count(*) n FROM task`))[0].n;
  return { m, net, db, hub, names, tasks };
};

test("a synced scope that was released and closed shows its rows at once when it is used again, also offline", async (t) => {
  const { m, net, names } = online(t);
  const h = await m.use("L1", [LISTS]);
  await h.synced;
  assert.deepEqual(await names(h), ["from the hub"]);
  h.release();
  await sleep(60);
  assert.deepEqual(m.open(), [], "closed");
  net.up = false;
  const again = await m.use("L1", [LISTS]);
  assert.deepEqual(await names(again), ["from the hub"], "from the local database, before any sync");
  again.release();
});

test("a write made just before the release keeps its row on the device after the hub took it", async (t) => {
  const { m, net, hub, names } = online(t);
  const h = await m.use("L1", [LISTS]);
  await h.execute(`INSERT INTO list(id, owner_id, name) VALUES ('l2','alice','written')`);
  h.release();                                        // before the first sync: the write is acknowledged while nobody uses the scope
  await sleep(100);
  assert.deepEqual(m.open(), [], "closed");
  assert.equal(hub.db.all<{ n: number }>(`SELECT count(*) n FROM list WHERE id = 'l2'`)[0].n, 1, "the hub has the write");
  net.up = false;
  const again = await m.use("L1", [LISTS]);
  assert.deepEqual(await names(again), ["from the hub", "written"]);
  again.release();
});

test("a warm scope used again keeps the slices asked for without a new download, and drops the others", async (t) => {
  const { m, net, names, tasks } = online(t, { idleMs: 10_000 });
  const h = await m.use("L1", [LISTS, TASKS]);
  await h.synced;
  h.release();
  await net.settle();
  const again = await m.use("L1", [LISTS]);
  assert.deepEqual(await names(again), ["from the hub"], "still there");
  await net.settle();
  assert.deepEqual(await names(again), ["from the hub"]);
  assert.equal(await tasks(again), 0, "nobody asked for the tasks again");
  assert.deepEqual((again as any).replica.subs().map((s: any) => s.id), ["lists"]);
  again.release();
});

test("offline, a released slice stays until the scope is connected again; subscribing to it keeps it", async (t) => {
  const { m, net, names, tasks } = online(t, { idleMs: 10_000 });
  const h = await m.use("L1", [LISTS, TASKS]);
  await h.synced;
  net.up = false;
  (h as any).client.reconnectNow();
  await net.settle();
  assert.equal((await h.info()).online, false);
  h.release();
  const again = await m.use("L1", []);
  await net.settle();
  assert.deepEqual([await names(again), await tasks(again)], [["from the hub"], 1], "nothing was deleted that could not be fetched again");
  await again.subscribe(LISTS);
  net.up = true;
  m.nudge();
  await sleep(50); await net.settle();
  assert.equal((await again.info()).status, "live");
  assert.deepEqual([await names(again), await tasks(again)], [["from the hub"], 0], "the slice subscribed to stayed, the other one left");
  again.release();
});

test("two users releasing together leave the slices of both on the device, whichever goes first", async (t) => {
  const { m, net, names, tasks } = online(t);
  const a = await m.use("L1", [LISTS]), b = await m.use("L1", [TASKS]);
  await a.synced; await net.settle();
  a.release(); b.release();
  await sleep(60);
  assert.deepEqual(m.open(), [], "closed");
  net.up = false;
  const again = await m.use("L1", [LISTS, TASKS]);
  assert.deepEqual([await names(again), await tasks(again)], [["from the hub"], 1]);
  again.release();
});
