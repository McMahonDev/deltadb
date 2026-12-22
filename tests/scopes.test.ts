import assert from "node:assert/strict";
import { test } from "node:test";
import { ScopeManager } from "../src/client/scopes.ts";
import { openNodeDb } from "../src/core/node.ts";
import { migrations as userMigrations } from "../examples/benchwarmer-league/generated/user.ts";
import { migrations } from "./fixtures/todo/generated.ts";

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
  assert.deepEqual(replica.subs(), []);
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
