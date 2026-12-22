# deltadb

SQL-first local-first sync. You write a Drizzle (SQLite) schema once. Every device keeps a real SQLite database with the slice of rows it is allowed to see, writes go to it at once (and work offline), and one Cloudflare Durable Object per scope (a league, a user, a mailbox) is the authority: it checks the write against constraints and your rules, commits it, and fans the change out to the other devices. A rejected write is rolled back on the device and recorded in a table you can show.

Status: windows phase. The engine core is built in TypeScript (hub, Node/Worker client, browser client with one database owner for many tabs), and the Benchwarmer league client runs on it with synthetic data: typed actions for the plain mutators, `onWrite` hooks and alarm-driven jobs for the draft clock, trades and waivers, a read-only per-sport scope next to the league scope, the screens' slices through one `ScopeManager`. **Windows** are built too: a client holds the newest N rows of a big table (one folder of a 200,000-message mailbox), live, grows by scrolling, shrinks, refills, or keeps everything on request (`shape(...).window({ order, dir, limit })`, `extend`, `shrink`, `pin`; API.md 5.2.1, DESIGN 23). The mail backend (headless, local only, fake servers) runs on it in `~/websites/mail/apps/server` (DESIGN 24). Not published; there is no Swift client yet. Read `DESIGN.md` sections 21, 22, 23 and 24 for what was verified and what was not.

## Five minutes

### 1. Schema (Drizzle, sqlite-core)

```ts
// schema.ts
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { defineSchema } from "deltadb/schema";

export const list = sqliteTable("list", { id: text("id").primaryKey(), ownerId: text("owner_id").notNull(), name: text("name").notNull() });
export const task = sqliteTable("task", {
  id: text("id").primaryKey(),                                   // exactly one primary key column per table
  listId: text("list_id").notNull().references(() => list.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull(),
  title: text("title").notNull(),
  done: integer("done").notNull().default(0),
});
export const schema = defineSchema({ list, task });
```

### 2. Migrations, then deltadb's generated module

```ts
// drizzle.config.ts      (dialect "sqlite", schema "./schema.ts", out "./drizzle")
// deltadb.config.ts
import { defineConfig } from "deltadb/cli";
import { schema } from "./schema.ts";
export default defineConfig({ drizzleDir: "./drizzle", out: "./generated.ts", schema });
```

```
npx drizzle-kit generate        # SQL migrations from the schema
npx deltadb generate            # generated.ts: the migrations plus the capture triggers, for the hub and every client
npx deltadb check               # CI: fails when the schema and the migrations disagree
```

### 3. Rules: who may read and write what (server only)

```ts
// rules.ts   (imported by the hub, never by a client bundle)
import { defineRules, eq } from "deltadb/schema";
import { schema } from "./schema.ts";

export const rules = defineRules(schema, {
  list: { read: (p) => eq("owner_id", p.userId), clientWrites: true, policy: (c) => ((c.before ?? c.after)!.owner_id === c.principal.userId ? true : "not yours") },
  task: { read: (p) => eq("owner_id", p.userId), clientWrites: true },
});
```

A table with no `read` rule is server-only. Rows a user may not read do not exist for that user.

### 4. The hub: one Durable Object per scope

```ts
// worker.ts
import { DeltaHub } from "deltadb/hub";
import { migrations } from "./generated.ts";
import { rules } from "./rules.ts";

export class ListHub extends DeltaHub<Env> {
  config() { return { migrations, rules }; }
  authenticate(req: Request) {                       // the Worker in front verified the session and set this header
    const userId = req.headers.get("x-verified-user");
    return userId ? { userId, role: "member" } : null;
  }
}
export default {                                       // routes /list/<id>/ws to that list's object
  async fetch(req: Request, env: Env) {
    const userId = await verifyTicket(req);            // your auth: a session cookie, or a single-use ?ticket= for browsers
    if (!userId) return new Response("unauthorized", { status: 401 });
    const forward = new Request(req); forward.headers.set("x-verified-user", userId);
    return env.LISTS.getByName(new URL(req.url).pathname.split("/")[2]).fetch(forward);
  },
} satisfies ExportedHandler<Env>;
```

`wrangler.jsonc`: a Durable Object binding `LISTS` for class `ListHub` and a migration with `new_sqlite_classes: ["ListHub"]`. `examples/benchwarmer-league/hub.ts` is a complete one (two classes, a Worker, a user check from the member table).

### 5. A client

```ts
// Node, a Worker, tests: a local SQLite file that syncs
import { DeltaClient, LocalScope, drizzleFor } from "deltadb/client";
import { openNodeDb } from "deltadb/node";
import { shape } from "deltadb/schema";

const client = new DeltaClient({
  db: openNodeDb("lists.sqlite"), migrations, clientId: "alice-laptop",     // clientId: stable per installation and scope
  url: () => `wss://example.com/list/l1/ws?ticket=${mintTicket()}`,
  subs: [shape(list).named("lists").toSub(), shape(task).named("tasks").toSub(), { id: "conflicts", table: "dd_conflict" }],
});
client.start();
const db = drizzleFor(new LocalScope(client));
await db.insert(task).values({ id: crypto.randomUUID(), listId: "l1", ownerId: "alice", title: "milk" });   // local at once, synced when online
```

In a browser use `openDeltaWeb` (all tabs share one database owner; see `API.md` section 5.4). Reads are plain SQL on the local database; `observe(sql, params, cb)` re-delivers rows when a table the query reads changes, locally or from the hub.

### 6. Try it without Cloudflare

The hub core also runs in plain Node, with in-process "sockets":

```ts
import { createTestHub } from "deltadb/testing";
import { Loopback, pumpAll } from "deltadb/client/loopback";
import { LocalScope, Replica, drizzleFor } from "deltadb/client";
import { openNodeDb } from "deltadb/node";

const hub = createTestHub(() => ({ migrations, rules }));
const subs = [{ id: "lists", table: "list" }, { id: "tasks", table: "task" }];
function device(userId: string, clientId: string) {
  const replica = new Replica({ db: openNodeDb(), migrations, clientId, subs });
  const net = new Loopback(hub, replica, { userId, role: "member" });
  net.connect();
  return { net, db: drizzleFor(new LocalScope(null, replica)) };
}
const phone = device("alice", "alice-phone"), laptop = device("alice", "alice-laptop");
await phone.db.insert(list).values({ id: "l1", ownerId: "alice", name: "Groceries" });
await phone.db.insert(task).values({ id: "t1", listId: "l1", ownerId: "alice", title: "milk" });
pumpAll(phone.net, laptop.net);                     // frames move only when you pump: tests control the order and the failures
console.log(await laptop.db.select().from(task));   // the laptop has the task
```

This is how `tests/` and the example scenario run a whole league without a network. `net.disconnect()` and `net.connect()` take a device offline and back; the snippet above was run (against the repository's todo fixture) to check this README.

## Run the real thing

```
npm install
npm run typecheck                 # tsc
npm test                          # 139 unit tests, node:sqlite, no network (engine, league rules, league server jobs, league client, windows over a mailbox)
npm run conformance               # capture (22), predicate fuzz (1,500), frame transcripts (20 client + 15 hub, windows included)
npm run test:workerd              # 12 tests: the hub in real Durable Objects under wrangler dev (needs no account), incl. a real alarm, league+sport scopes and a mailbox window
npm run test:browser              # Chromium, 13 tests: SQLite WASM + OPFS, two tabs, failover, league+sport scopes, a mailbox window in two tabs (npx playwright install chromium first; CHROMIUM_EXE=<path> runs another build, such as an old one)
npm run test:browser:snapshots    # the same without OPFS: the storage for Chromium before 108 and Android before 109
npm run test:browser:webkit       # the same in Playwright WebKit (see DESIGN 17.1 for the Linux setup note)
npm run example:league            # Benchwarmer's league tables, a synthetic league, a six-step league night
npm run example:mail              # a synthetic 200,000-message mailbox: windows, scroll back, live arrival, offline flag and archive, local and server search, keep-everything, with the cost of every step
npm run test:all                  # everything above
```

The same workerd tests can run against a deployed Worker (`DELTADB_PROD_URL`, `DELTADB_PROD_KEY`, `DELTADB_PROD_RUN`, see `tests/workerd/harness.ts`). `tests/prod/` is the THROWAWAY Worker that does it: it exists to measure production once (SPIKES.md P2), is not a deployment of anything, and must be deleted after a run (it was, and verified). Deploying it needs the owner's approval each time.

## Where things are

| | |
|---|---|
| `API.md` | the API as implemented: schema, rules, hub, clients, browser, migrations, ingest |
| `PROTOCOL.md` | the wire contract and the conformance vector format (for the Swift client) |
| `DESIGN.md` | decisions, how it works, measured numbers, sections 21 and 22: verified and not verified |
| `ADOPTION.md` | Benchwarmer and mail on this, effort, risks |
| `SPIKES.md` | the real runs behind the numbers (phase 0 production measurements; phase 1a web and league results; windows over a mailbox) |
| `src/` | `core` (capture, migrations, predicates), `schema`, `server` (hub), `client` (+ `web`) |
| `examples/benchwarmer-league/` | the proving ground: 36 league tables, 4 user tables, 7 sport tables; rules and hooks; alarm-driven jobs (draft clock, trades, waivers); typed actions, screens, views, the in-memory app world; the mutator mapping (`mapping.ts`); generator, scenario, Cloudflare host |
| `examples/mail-proving-ground/` | the windows proving ground: a mail schema with FTS5, rules, ingest, a seeded synthetic mailbox, shapes, a scenario, `measure.ts` (workerd hub and a real browser) |
| `conformance/`, `tests/` | vectors and tests |
