# deltadb API (phase 1a: implemented)

Everything on this page runs. Every code block is lifted from, or one edit away from, code that is exercised by a test: `examples/benchwarmer-league/` (36 Benchwarmer league tables, rules, a scripted league night), `tests/`, `conformance/`. Where something is NOT built it says so, in the last section.

The library is app-agnostic. Benchwarmer is the proving ground (section 10), not a dependency.

Import paths (package `exports`; the package is not published, these are repository paths today):

| Import | File | What |
|---|---|---|
| `deltadb/schema` | `src/schema/index.ts` | `defineSchema`, `defineRules`, `shape`, predicate builders, `Reject` |
| `deltadb/hub` | `src/server/hub.ts` | `DeltaHub` (the Durable Object base class) |
| `deltadb/server` | `src/server/core.ts` | `HubCore` (runtime-agnostic hub), `HubConfig` |
| `deltadb/testing` | `src/server/testing.ts` | `createTestHub` (a hub in plain Node) |
| `deltadb/client` | `src/client/index.ts` | `DeltaClient`, `Replica`, `LocalScope`, `ScopeManager`, `drizzleFor` |
| `deltadb/client/drizzle` | `src/client/drizzle.ts` | `drizzleFor(scope)` |
| `deltadb/client/loopback` | `src/client/loopback.ts` | `Loopback`, `pumpAll`: in-process transport for tests |
| `deltadb/client/web` | `src/client/web/leader.ts` | `openDeltaWeb` (browser: one database owner for many tabs) |
| `deltadb/client/web/owner` | `src/client/web/owner.ts` | `startOwner` (the owner Worker's entry) |
| `deltadb/node` | `src/core/node.ts` | `openNodeDb(path)` over `node:sqlite` |
| `deltadb/migrate` | `src/core/migrate.ts` | the `Migration` type the generated module uses |
| `deltadb` (CLI) | `bin/deltadb.ts` | `deltadb generate`, `deltadb check` |

## 1. Schema: Drizzle sqlite-core is the source of truth

```ts
// schema.ts
import { check, index, integer, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { defineSchema } from "deltadb/schema";
// (league, fantasyTeam: other sqliteTable definitions, omitted)

export const rosterEntry = sqliteTable("roster_entry", {
  id: text("id").primaryKey(),                                   // one primary key column (a surrogate id for composite keys)
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  playerId: text("player_id").notNull(),
  slot: text("slot").notNull(),
  acquiredAt: integer("acquired_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => [unique("roster_entry_league_player").on(t.leagueId, t.playerId),   // one owner per player, on the hub AND on every device
           index("roster_entry_team_idx").on(t.teamId)]);

export const schema = defineSchema({ league, fantasyTeam, rosterEntry, /* ... */ });
```

`defineSchema` validates what v1 supports and throws `SchemaError` otherwise: one primary-key column per table, no BLOB columns, at most 100 columns, no table named `_dd_*` or `dd_conflict` (reserved for the library). Everything else is plain Drizzle: constraints (`unique`, `check`, `references` with cascades), indexes, defaults.

Porting from Postgres (what `examples/benchwarmer-league/schema.ts` did, mechanical): `pgEnum` becomes `text` + `check(... IN (...))`; `jsonb` becomes `text(name, { mode: "json" })`; `timestamp` becomes `integer(name, { mode: "timestamp_ms" })`; `boolean` becomes `integer(name, { mode: "boolean" })`; `real` stays. JSON columns travel on the wire as TEXT. A column you do not want clients to hold (Benchwarmer's `league.invite_token`) moves to its own table that has no read rule: whole rows sync, there are no hidden columns.

Local constraint errors: a UNIQUE/CHECK/NOT NULL violation against data the device holds throws from the write at once and nothing is queued. With Drizzle the SQLite message is in `error.cause.message`.

## 2. Rules: who may read what, who may write what (server only)

```ts
// rules.ts: imported by the hub, never by a client bundle
import { all, defineRules, eq, or, Reject, type PolicyCtx } from "deltadb/schema";

export const rules = defineRules(schema, {
  roster_entry: {
    read: true,                                  // every principal may receive every row (the default for a table with no `read` is: not synced at all)
    clientWrites: true,
    conflict: "lww",                             // default "reject"
    policy: (c) => {                             // true, or the reason the write is refused
      if (c.op === "d") return "...";
      return ownTeam(c.before!.team_id, c.principal) ? true : "not your team";
    },
    onWrite: (c) => { /* derived writes in the SAME commit; throw new Reject("policy", "...") to refuse */ },
  },
  draft_queue: { read: (p) => (p.role === "commissioner" ? all : eq("team_id", p.teamId as string)), clientWrites: true },
  league_secret: {},                             // no read rule: server-only, a subscription is refused (suberr not_synced)
}, { adminRoles: ["commissioner"] });            // who sees all of dd_conflict and may resolve entries (default ["admin"])
```

| `TableRules` field | Meaning |
|---|---|
| `read` | `true`, or `(principal) => Expr`: the predicate of rows this principal may receive. It is intersected with every subscription and applied to every diff. No `read` = server-internal table. |
| `clientWrites` | may clients write the table (default false). Needs `read` (a client must be able to read what it writes). |
| `writable` | columns a client may set (default: all but the primary key). Others are refused `forbidden_column`. An insert that spells out `NULL` for a nullable, default-less column is not counted as setting it (ORMs send every column). |
| `conflict` | `"reject"` (default): a write carries the row version it saw and loses if the row moved (`stale_base`). `"lww"`: changed columns are applied on top of the current row, last arrival wins. |
| `policy(ctx)` | runs for each op before it is applied: `ctx = { principal, table, op: "i"\|"u"\|"d", before, after, db, now }`. `db` is the hub's database (read it for state-machine checks); `after` for an update is the full row as it will be. |
| `onWrite(ctx)` | runs after the op was applied, inside the same transaction. It may write through `ctx.db`; those writes are captured and fanned out like any change (a draft pick advances the clock and adds the roster entry). `ctx.after` is the stored row (defaults applied). |

Rows a principal may not read do not exist as far as that principal can tell: an update of such a row reports `not_found`, not `forbidden`.

`Principal` is `{ userId, role, ...claims }`. Your `authenticate` hook builds it (section 4); put what policies need on it (`teamId`).

Predicate builders (`and or not eq ne lt lte gt gte inList notIn isNull all`) accept Drizzle columns or column names and produce the JSON predicate of PROTOCOL 7.1. `shape(table).where(eq(table.period, 9)).named("matchups:9").toSub()` makes a subscription (a slice of one table; no joins).

## 3. Generated artifacts

```
npx drizzle-kit generate --config drizzle.config.ts     # writes drizzle/NNNN_name.sql + meta/_journal.json (SQLite dialect)
npx deltadb generate [--config deltadb.config.ts] [--kit]   # replays the folder on a scratch SQLite, writes the TS module below (--kit runs drizzle-kit generate first)
npx deltadb check                                       # fails if the schema objects and the migrations disagree (CI)
```

```ts
// deltadb.config.ts
import { defineConfig } from "deltadb/cli";
export default defineConfig({
  drizzleDir: "./drizzle", out: "./generated.ts",        // the TS module: migrations + a manifest
  importFrom: "deltadb/migrate",                         // where the generated file imports the Migration type from
  swiftOut: "./generated/Types.swift",                   // optional: Swift row types (STUB: see section 11)
  schema,                                                // enables `check`
});
```

`generated.ts` exports `migrations: Migration[]` (statements, capture statements, sha256 of each file, `compat: "additive" | "breaking"`, `data: true` when a migration changes rows) and `manifest`. The same module is imported by the hub Worker and by the web/Node client. Hub and clients run the same statements and the same capture triggers, so a row has the same columns everywhere. Swift reads the same data (the SQL files); no Drizzle runtime is needed there.

## 4. The hub (Cloudflare Durable Object)

```ts
import { DeltaHub } from "deltadb/hub";
import { migrations } from "./generated.ts";
import { rules } from "./rules.ts";

export class LeagueHub extends DeltaHub<Env> {
  config() { return { migrations, rules, limits: { writesPerSecond: 20 }, onAlert: (a) => console.error(a) }; }
  authenticate(req: Request) {                            // runs in the object, before the socket is accepted; null = HTTP 401
    const userId = req.headers.get("x-verified-user");    // set by the Worker in front, which verified the session
    return userId ? principalFromMembers(this.core.db, userId) : null;   // e.g. SELECT role, team_id FROM league_member WHERE user_id = ?
  }
}
```

```jsonc
// wrangler.jsonc
{ "durable_objects": { "bindings": [{ "name": "LEAGUE", "class_name": "LeagueHub" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["LeagueHub"] }] }
```

One Durable Object per scope (a league, a user). The Worker in front routes `/league/<id>/ws` to `env.LEAGUE.getByName(id).fetch(req)`; `examples/benchwarmer-league/hub.ts` is a complete example (two hub classes and the Worker).

What the base class does: authenticates the upgrade; keeps sockets, principals and subscriptions across hibernation (`serializeAttachment`); answers the literal text `ping` with `pong` through `setWebSocketAutoResponse` without waking the object; runs migrations lazily, per scope, on wake (section 8); applies client batches in one `transactionSync` with the conflict rule, writable columns, policy and `onWrite`; stamps one commit seq per changing transaction; fans out row states per socket; logs every refusal to `dd_conflict`; deduplicates batches by `(clientId, batchId)`; enforces limits; runs housekeeping from an alarm. `HubConfig` also takes `autoChunk` (finish an over-budget migration from alarms by itself), `chunkRows`, and `onAlarm(core)` for the app's own scheduled work. `onAlarm` runs after the library's housekeeping, which first sets the next alarm to a week ahead: **there is one alarm per object, the last `setAlarm` wins**, so an app arms its own earliest time with `core.host.setAlarm(at)` after the housekeeping and never later than the week. The alarm's trusted writes go through `core.ingest({ key, statements })`; a repeated alarm must use a key that cannot repeat for different work (derive it from the timer id and its due time, not from a business id alone: an undo then redo of the same pick would collide). The app has no "after a commit" callback yet (DESIGN 22.6, F1), so `examples/benchwarmer-league/hub.ts` re-arms after every socket message and ingest.

`HubLimits` (all optional, defaults in `src/core/protocol.ts`): `maxOpsPerBatch` 500, `maxBatchBytes` 1 MiB, `maxSubs` 32, `writesPerSecond` 20 (token bucket, burst 2x; over it the socket is closed 4429), `batchRetentionMs` 30 days, `migrationBudgetMs` 10,000, `rebuildUsPerRow` 5, `snapshotChunk` 500, `deltaChunk` 2000, `frameBytes` 1 MiB (a snapshot or delta frame is also closed at about this size).

`HubConfig.lateTables`: tables with wide rows that nothing on screen waits for (mail bodies). A reconnecting client gets the other tables first and these in a second sync.

`restore` (client option: `ReplicaOpts.restore`, `ScopeManagerOpts.client.restore`, Swift `ReplicaOptions` / `ClientOptions` / `ScopeManagerOptions.restore`): a predicate over the slices the database held last session; the ones it accepts are wanted again from the first hello. Without it a slice the app subscribes only after the first sync is dropped at the next connect and downloaded again. Not applied when the cursor was reset.

`HubLimits` for windows: `maxWindowRows` 2,000 (one open, one extend, and the cap of a window's size), `extendsPerSecond` 5 (burst 10).

**After a commit, and timers.** `config()` may return `afterCommit(core, { seq, changes, source })` (`source`: `write`, `ingest`, `import`): called after every commit that changed rows, outside it; a throw becomes an alert (`hook_failed`) and cannot undo the write. `core.schedule(at | null)` sets the time the app wants `onAlarm` to run (last call wins); the library keeps the weekly housekeeping next to it and arms the one Durable Object alarm for whichever is first, so an app never calls `setAlarm` itself. Typical use: `afterCommit: (core) => core.schedule(nextDue(core.db))`. `PolicyCtx` carries `clientId`, `batchId` and `opIndex` (`${batchId}:${opIndex}` is a natural idempotency key for a queued write-back).

### Trusted server writers (RPC on the stub: a service binding or the DO namespace, never a public route)

```ts
const hub = env.LEAGUE.getByName(leagueId);
await hub.ingestRows({ key: `scores-${week}`, rows: [{ t: "matchup", row: { id, home_points: 101.5, /* ... */ } }] });   // typed upsert, no parameter-count worries
await hub.ingest({ key: "x", statements: [{ sql: "UPDATE league SET status = ? WHERE id = ?", params: ["inseason", id] }] });  // plain SQL
```

One call is one transaction, one seq, one fan-out; `run: (db) => ...` (instead of or after `statements`) is code in that transaction that may read and write, for work that depends on what is there (the mail ingest keeps the folder counters in step with the rows it upserts, `examples/mail-proving-ground/ingest.ts`); `key` makes a retry a no-op (`duplicate: true`). No conflict rule and no policy apply (trusted); constraints still do. A commit that changes no row consumes no seq. `ingest` statements are limited to 100 bound parameters each (the platform's limit).

| RPC | Purpose |
|---|---|
| `ingest({ key?, statements?, run? })`, `ingestRows({ key?, rows })` | trusted writes (above); `run(db)` is trusted code in the same commit (in-process only: a function cannot cross an RPC, so the object's own method builds it) |
| `importBatch({ job, cursor, rows })`, `importCursor(job)`, `stats(tables)`, `exportRows({ table, after?, limit? })` | resumable import by cursor, verified by count and an order-independent checksum; keyset-paged NDJSON export |
| `disconnectUser(userId, code = 4403)` | close that user's sockets after a role or membership change (call it right after committing the change). The default 4403 stops the client (`onForbidden`); once the app has signed in again and called `client.start()`, the `hello` is re-authorised by `authenticate` and answered with a snapshot with `reset`, so rows the user may no longer read are dropped even if they never changed (their own pending writes are kept and re-sent). Another `code` makes it a plain reconnect with the same reset. |
| `info()`, `query(sql, params)` | head seq, epoch, socket count, migration log; read-only SQL for admin tools |
| `compact()` | forget row tombstones and bump the epoch (every client resyncs). Housekeeping (batch outcomes older than 30 days) runs from the alarm. |
| `migrateStep({ rows })`, `pendingMigrationCost()` | the chunked migration path (section 8) |

### Testing a hub without Cloudflare

```ts
import { createTestHub } from "deltadb/testing";
const hub = createTestHub(() => ({ migrations, rules }), { deterministic: true });   // HubCore on node:sqlite, fake sockets, fake clock and alarms
const ws = hub.connect({ userId: "u1", role: "manager" });  hub.send(ws, { t: "hello", ... });  ws.take();   // frames the hub sent
hub.restart();                                                                                              // simulate eviction and wake
```

For a client against it without a network, `Loopback` (`deltadb/client/loopback`) joins a `Replica` to a test hub with explicit delivery: frames queue until `net.pump()` (or `pumpAll(a, b)`), `net.disconnect()` / `net.connect()` go offline and back, and `net.log` records every frame. This is what the unit tests, the frame vectors and the league scenario use.

## 5. Clients

### 5.1 Node, a Worker, tests: `DeltaClient` and `LocalScope`

```ts
import { DeltaClient, LocalScope, drizzleFor } from "deltadb/client";
import { openNodeDb } from "deltadb/node";
import { shape } from "deltadb/schema";

const client = new DeltaClient({
  db: openNodeDb("league.sqlite"), migrations, clientId: "device-1:lg1",       // clientId: stable per installation and scope
  url: () => `wss://hub.example/league/lg1/ws?ticket=${ticket()}`,              // a function: fresh URL (token) per attempt
  subs: [shape(rosterEntry).named("rosters").toSub(), { id: "conflicts", table: "dd_conflict" }],
  onForbidden: () => signIn(), onUpgradeRequired: () => askForUpdate(),
});
client.start();                                         // reconnects with backoff + jitter, keepalive ping, close-code policy
const scope = new LocalScope(client);
const db = drizzleFor(scope, { schema });               // Drizzle over the local database
```

`DeltaClient` is the WebSocket transport around `Replica` (the transport-agnostic engine: capture, queue, rebase, frames in and out; `src/client/replica.ts`). Policy on close codes: 4401/4403/4400 block (the app must act: `onUpgradeRequired`, `onForbidden`), 4408 resets the cursor and resyncs, 4503 and 4429 back off for longer, anything else reconnects. `client.status` is `offline | syncing | live`.

### 5.2 Reading and writing: `DeltaDb`

Every scope handle (Node `LocalScope`, browser `RemoteScope`, a `ScopeManager` handle) implements:

```ts
interface DeltaDb {
  execute(sql, params?): Promise<any[][]>;       // a write (INSERT/UPDATE/DELETE) is applied locally at once and queued for the hub
  batch(stmts: Array<{ sql, params? }>): Promise<any[][][]>;   // ONE atomic write = one batch on the hub, all or nothing
  query<T>(sql, params?): Promise<T[]>;
  observe<T>(sql, params, cb): () => void;       // re-delivers rows when a table the query reads changes (local write OR hub change); coalesced per tick
  subscribe(sub): Promise<void>;                 // hold one more slice; resolves when its rows are local (lazy loading)
  unsubscribe(id): Promise<void>;                // its rows leave the device (unless another slice or a pending write holds them)
  windowInfo(id): Promise<WindowInfo | null>;    // a window held by this scope: { held, target, bound, remaining, complete, loading, pinned }
  extend(id, more?): Promise<boolean>;           // scroll back: ask for more rows beyond the window's end (false: offline, complete or a request already in flight)
  shrink(id, n): Promise<void>;                  // make the window n rows; the rest leave the device
  pin(id, on?): Promise<void>;                   // keep everything: pages outward until complete
  onWindow(cb): () => void;                      // a window's state changed (rows arrived, it grew or shrank, a request started or ended)
  spaceInfo(): Promise<{ bytes, freeBytes, fts }>; // the local database file and its free pages (what a big trim leaves); fts: its FTS5 tables
  vacuum(): Promise<{ bytesBefore, bytesAfter, rebuilt, ms }>; // rebuild every FTS5 index and VACUUM: after unpin/shrink/releasing a big slice, when nobody waits
  info(): Promise<{ status, lastSeq, pending, schema, online }>;
  onRejected(cb): () => void;                    // a batch was refused: { batchId, reason, detail, conflict?, opIndex?, tables, attempted }
  onStatus(cb): () => void;
}
```

Writes through Drizzle (`drizzleFor`): `await db.update(rosterEntry).set({ slot: "FLEX" }).where(eq(rosterEntry.id, id))`; `await db.batch([db.update(...), db.update(...)])` is one atomic batch (a bench-and-start swap must not half-apply). The promise resolves when the LOCAL transaction commits: the UI is already updated. It does not wait for the hub. Raw SQL works the same through `scope.execute`.

Reads are plain SQL on the local database (also Drizzle selects). Observation derives the tables a query reads with `EXPLAIN` and re-runs the query on a change to any of them.

### 5.2.1 Windows: the first N rows of an order, live (mail)

```ts
import { eq, shape } from "deltadb/schema";
// one folder, newest first: the newest 100, kept live; the hub needs an index on (mailbox_id, date, id)
const inbox = shape(message).where(eq(message.mailboxId, id)).window({ order: message.date, dir: "desc", limit: 100 }).named(`folder:${id}`);
const scope = await scopes.use(`mail:${user}`, [accountsSub, mailboxesSub, inbox.toSub()]);
scope.onWindow((w) => render(w));                         // { id, held, target, bound, remaining, complete, loading, pinned }
await scope.extend(inbox.id);                             // the user scrolled to the end: 100 more (page = limit unless `page` is set)
await scope.pin(inbox.id);                                // "keep everything on this device": pages outward until complete
await scope.shrink(inbox.id, 100);                        // back to the default (a screen closing, a low-storage warning)
const rows = await scope.query(`SELECT * FROM message WHERE mailbox_id = ? ORDER BY date DESC, id DESC LIMIT 50`, [id]);   // the list reads the local database
```

* A window is a slice plus an order plus a size. The engine keeps it live (rows enter and leave as ordinary changes), refills it when rows leave (an archive), trims it back when it has grown past `limit` plus a slack, and remembers where it ends across restarts. Reads are plain SQL; the order is `ORDER BY` on the same column and the primary key.
* **The list renders from the local database, not from the window.** The window decides what is on the device; a query decides what the screen shows (`LIMIT`/offset or keyset over the held rows; scrolling past what is held calls `extend`).
* `remaining` is "how many more exist beyond the end, when the hub last said"; `complete` means everything matching is held. For a count the UI must show as a fact (a folder's size, unread), keep a denormalized counter column and sync it: a device with a window cannot count the table (`mailbox.unread_count` in the mail example).
* **Rows without bodies.** Keep the body out of the row (a `body_key` into R2 and a `snippet`); the row is complete to the engine, and the app fetches and caches the body on open.
* **Search.** Local full-text search is an FTS5 table plus triggers in a migration (`examples/mail-proving-ground/fts.sql`; the library ignores `*_fts*` tables). `SELECT m.* FROM message_fts f JOIN message m ON m.rowid = f.rowid WHERE message_fts MATCH ?` searches the held rows only; say so in the UI (`windowInfo`: held, remaining, complete). "Search the server too": an app RPC on the hub's own FTS returns ids; `shape(message).where({ f: "id", op: "in", v: ids })` holds them while the result list is open.
* A window that is released (its last user calls `release`/`unsubscribe`) deletes its rows, unless that was the last user of the whole scope (5.3). Hold the lists the user expects to find on return in the scope's base slices, not per screen; hold a conversation with `shape(message).where(eq(message.threadId, id))` while it is open.
* Hub: an index that starts with the equality columns of the shape and continues with the order column (add the primary key last), a NOT NULL order column and a text primary key, or the hub refuses the window (`no_index`, `bad_window`).

### 5.3 Many scopes: `ScopeManager` (lazy activation)

```ts
import { ScopeManager } from "deltadb/client";
const scopes = new ScopeManager({ migrations, openDb: (key) => openNodeDb(path(key)), url: (key) => urlFor(key), clientId: (key) => `${device}:${key}`,
                                 idleMs: 30_000, maxActive: 8, maxConnecting: 2 });
const league = await scopes.use("league:lg1", coreSubs());   // opens the database and the socket on first use; a handle is refcounted
await league.synced;                                          // first sync done (may never resolve offline: local data is readable regardless)
league.release();                                             // closes after idleMs unless used again; deferred while writes are pending
```

`migrations` is a list, or a function of the scope key when one app has scopes of different kinds with different client schemas (`(key) => key.startsWith("sport:") ? sportMigrations : leagueMigrations`; `startOwner` takes the same). Nothing opens until used. Two users of a scope share one database. Scopes beyond `maxActive` are evicted, oldest idle first, never one in use. Connections are queued by priority, `maxConnecting` at a time (browsers set sockets up serially per host). Slices (`subs`) are refcounted per scope. A released slice leaves the device while others still use the scope and it is connected (offline, once it is connected again). When the last user releases the scope it keeps its slices and their rows, so the next `use` shows them at once, also offline and after the scope was closed; slices that `use` does not ask for then leave.

### 5.4 The browser: one database owner for many tabs

OPFS sync access handles cannot be shared: a second tab cannot open the database another tab holds (MEASURED, SPIKES.md section W). So the browser client elects ONE owner among the tabs; the others talk to it.

```ts
// owner.worker.ts: what your app ships as a module Worker
import { startOwner } from "deltadb/client/web/owner";
import { migrations } from "./generated.ts";
void startOwner({ migrations, url: (scope) => `wss://hub.example/${scope}/ws?ticket=${ticket()}`, clientId: (scope) => `${deviceId}:${scope}`,
                  maxActive: 8, idleMs: 30_000, wasmUrl: new URL("sqlite3.wasm", location.href).href });

// page code, in every tab
import { openDeltaWeb } from "deltadb/client/web";
const dd = await openDeltaWeb({ name: "myapp", createWorker: () => new Worker(new URL("./owner.worker.ts", import.meta.url), { type: "module" }),
                                 /* optional: beatMs 2000, staleMs 7000, callTimeoutMs 20000, handoffMs 2000 */ });
const league = await dd.use("league/lg1", coreSubs());       // the same handle API as section 5.2, from any tab
const db = drizzleFor(league, { schema });
```

How it works: the tab that holds the exclusive Web Lock `deltadb:<name>` is the leader. It runs the owner Worker (a dedicated Worker: SQLite WASM with the `opfs-sahpool` VFS, pre-sized to `maxActive * 2 + 4` slots because pool capacity never shrinks and running out fails lazily with `SQLITE_CANTOPEN`; the `ScopeManager`; the WebSockets). Followers send calls over a `BroadcastChannel` and receive results and observer events the same way. If the leader tab closes the lock passes to a follower, which re-attaches every handle and observer; a leader whose page stops responding but still holds the lock is replaced by stealing the lock once followers have heard no heartbeat for `staleMs` (default 7 s) and the leader fails a ping (the browser tests set `beatMs: 500, staleMs: 2500` and measured the lock stolen about 5.5 s after the freeze, in Chromium and WebKit). A leader tab that stays hidden for `handoffMs` (2 s) while other tabs exist hands the database over, and so does a leader that receives `pagehide` or `freeze`: iOS Safari suspends background tabs without a signal, and a suspended page would otherwise keep its OPFS handles and the lock and lock every other tab out. In-flight calls on a leader change fail with `LeaderChangedError`; idempotent ones (reads, use, subscribe, observe) are retried automatically, a write is not (the caller decides).

**Browsers without synchronous OPFS handles** (Chromium before 108; Android before 109, which has no OPFS) get another storage by themselves: SQLite in memory, with whole-database snapshots in IndexedDB (`src/client/web/snapshots.ts`). `execute` and `batch` resolve once the write is saved; changes from the hub are saved within 2 s. A save rewrites the whole database, so keep such scopes to a few MB. If a save fails (quota), the write stands and the save is tried again. `stats().storage` says which one is in use: `opfs-sahpool` or `snapshots`. A browser later upgraded past those versions starts a new OPFS database: writes still queued in a snapshot are not carried over.

Why not a SharedWorker: `createSyncAccessHandle` is not exposed in a SharedWorker in Chromium, and fails with `InvalidStateError` in WebKit. Dedicated workers are the only place that works.

## 6. Conflicts and rejections

```ts
league.onRejected(({ reason, detail, conflict, tables }) => {
  if (reason === "stale_base") toast("Someone changed this first. Your change was not applied.", { action: ["Review", () => nav(`/conflicts/${conflict}`)] });
  else toast(detail);                    // unique / check / policy ...: the message the constraint or the policy gave
});
await league.observe(`SELECT * FROM dd_conflict WHERE status = 'open' ORDER BY arrived_seq DESC`, [], render);   // the log is a table
await league.execute(`UPDATE dd_conflict SET status = 'resolved', resolved_by = ?, resolved_at = ?, note = ? WHERE id = ?`, [me, Date.now(), "kept alice's", id]);   // admin roles only
```

A rejected batch is rolled back locally to the hub's state (not to the old local state), and its content is kept in `dd_conflict.attempted`. Reasons (PROTOCOL 5.2): `stale_base not_found dependency unique check fk notnull sql policy forbidden forbidden_column unknown_table bad_value too_large expired internal`. A user sees their own log entries, a principal with an admin role sees all, and `current` is null when the rejected writer could not read the current row. The library never retries by itself (decision 6). `dd.retry` is not built.

## 7. A league night (examples/benchwarmer-league)

```
npm run example:league          # prints a six-step story, asserting each step (the same code is a test)
```

The proving ground: Benchwarmer's league tables ported to sqlite-core (`schema.ts`, 36 tables including `player`, `league_secret` and the server-only `timer` and `outbox`; `user-schema.ts`, 4; `sport-schema.ts`, 7 read-only reference tables). Phase 1b added the server-side jobs (`draft-clock.ts`, `trade-exec.ts`, `waiver-run.ts`, `jobs.ts`), the typed client actions (`actions.ts`), the screens' slices (`screens.ts`, `sport-subs.ts`), view models (`views.ts`), the app over `ScopeManager` (`app.ts`) and the mutator mapping (`mapping.ts`); Phase 1a had: rules (`rules.ts`: commissioner-only actions, own-team policies, the draft pick policy and its `onWrite` hook, private tables), shapes (`subs.ts`), a synthetic data generator (`generate.ts`, deterministic, no real data), an in-process world (`world.ts`: a hub and any number of devices with Drizzle and an explicit network), a Cloudflare host (`hub.ts`), and the scenario (`scenario.ts`). SPIKES.md sections P1 and P2 have the results; DESIGN section 22 and ADOPTION 1.5 describe phase 1b.

## 8. Migrations

```
# 1. change schema.ts, then
npx drizzle-kit generate && npx deltadb generate
# 2. deploy the Worker (hub first). Each scope migrates itself the first time it wakes after the deploy.
# 3. ship the app; on launch the same SQL migrates the local database; the offline queue is kept.
```

On wake the hub applies pending migrations inside `blockConcurrencyWhile`: foreign keys off first (a Durable Object ignores the pragma once the event has written anything), each migration in its own transaction with capture off, the triggers re-installed, `foreign_key_check` before commit, recorded in `_dd_migrations` with the file hash (a changed hash of an applied migration refuses to start: `MigrationHistoryError`). A migration that changes rows is classified breaking and bumps the epoch. Before running, the hub estimates its cost (rebuilt rows x `rebuildUsPerRow` against `migrationBudgetMs`); over budget it does NOT attempt it on wake: it refuses sockets (close 4503, HTTP 503 on upgrade), makes ingest throw, calls `onAlert`, and waits for an operator who runs `migrateStep({ rows })` repeatedly (or sets `autoChunk` to let alarms do it), copying row slices with state in `_dd_meta` so a restart resumes. Raise `limits.cpu_ms` (wrangler) for headroom; DESIGN 10.2 has the measured CPU cliff.

Client versioning: `hello.schema` is the last applied migration index. Older than the last breaking migration: close 4401 (the app must update; local data and queue stay). Newer than the hub: 4402 (retry; deploy hub first).

## 9. Ingest from other writers, import, export

See section 4 (RPC). Import example (`tests/workerd.test.ts`, `tests/benchwarmer.test.ts`): `ingestRows` in chunks of 500 rows with keys `seed:<offset>`; `importBatch` with a cursor and `stats` to verify.

## 10. Status of the surface

| Concern | Call | Status |
|---|---|---|
| schema | Drizzle sqlite-core + `defineSchema` | built, tested |
| rules | `defineRules`: read, clientWrites, writable, conflict, policy, onWrite | built, tested |
| shapes | `shape(table).where(...)` (predicate JSON; no joins) | built, tested |
| windows | `shape(...).window({ order, dir, limit })`, `extend`, `shrink`, `pin`, `windowInfo`, `onWindow` | built, tested (Node, real workerd, Chromium, WebKit); the proving ground is `examples/mail-proving-ground`; Swift not built |
| generate | `deltadb generate`, `check` | built, tested (Swift types are a STUB: a struct per table, not compiled or tested) |
| hub | `DeltaHub`, `HubCore`, `createTestHub` | built, tested (Node, real workerd) |
| ingest, import, export | RPC methods | built, tested (Node, real workerd) |
| client (Node, Worker) | `DeltaClient`, `Replica`, `LocalScope`, `drizzleFor` | built, tested |
| client (browser) | `openDeltaWeb` + `startOwner` | built, tested in Chromium and WebKit on Linux; NOT run on real iOS Safari |
| client (old browsers) | snapshot storage | built, tested in Chromium 106 on macOS; NOT run on a real Android device; power loss during a save not tested |
| many scopes | `ScopeManager` | built, tested |
| migrations | lazy, budgeted, chunked path | built, tested (Node, real workerd); the CPU cliff itself was measured in phase 0 on a deployed Worker, the budget refusal was not re-run in production |
| retry of a rejected batch | `dd.retry` | NOT built (decision 6: always the user's action) |
| named server functions | `db.call` | NOT in v1 (decision 2) |
| after a commit, timers | `HubConfig.afterCommit`, `core.schedule(at)`, `ingest({ run })`, `PolicyCtx.batchId` | built, tested (the write-back queue itself is the app's: a table the hub writes in `onWrite` and a worker drains) |
| Swift sync client | | NOT built (capture runs in Swift: 22/22 vectors; the frame vectors in `conformance/frames` are what a Swift client must reproduce) |
| reference data as R2/CDN snapshot + HTTP delta feed | | NOT built, design open (ADOPTION 1.2) |
