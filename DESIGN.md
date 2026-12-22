# deltadb: design

`deltadb` is the working name; it stays (decision 12) and is baked into the `_dd_*` tables and `dd_conflict`. Status: phase 1b (2026-12-15): the Benchwarmer league client and its server-side logic are built on the engine (section 22); phase 1a: the engine core is built to production quality in TypeScript (schema API, hub, client, web multi-tab owner, migrations, conformance vectors) and proven on a port of Benchwarmer's 36 league tables with synthetic data (section 21). Earlier phases were design, spikes and measurements on a deployed throwaway Worker (since deleted). Every claim is tagged where it matters:

* MEASURED: a program or test in this repository ran it, output in SPIKES.md (phase 1a adds `npm test`, `npm run test:workerd`, `npm run test:browser` results). "MEASURED (production)" means it ran against a deployed throwaway Worker on workers.dev and "MEASURED (local)" against local workerd (`wrangler dev`); where both exist both are given.
* DOCS: read from current Cloudflare documentation during this work (URLs in section 15).
* DESIGN: specified here, not run.
* UNVERIFIED: believed, not tested, and where it is from memory it says so.

Companion documents: PROTOCOL.md (wire contract), API.md (what app code looks like), ADOPTION.md (Benchwarmer and mail), SPIKES.md (real output).

## Decisions recorded (1 to 11: the user, relayed 2026-12-15; 12 to 16: the coordinator, phase 1a; 17 to 19: phase 1b; 20 to 23: the windows phase)

| # | Decision | Where it lands |
|---|---|---|
| 1 | **Benchwarmer is not a drop-in replacement.** It may be rewritten around the library; the library is not bent to emulate Zero mutators. | 7.5, 18, ADOPTION.md |
| 2 | **No server-function tier (`db.call`) in v1.** v1 = plain writes + constraints + per-table policies + in-transaction `onWrite` hooks. Whether to add the tier later stays open; the design note in 7.5 stays, nothing is built. | 7.5 |
| 3 | **One local SQLite and one socket per scope** (user, each league, reference data), conditional on staying light and fast. Measured in phase 0: acceptable up to a handful of active scopes, heavier at 10; adopted with lazy activation and the rules in 17. | 17 |
| 4 | **Build order after phase 0:** engine core, then Benchwarmer leagues on a TypeScript client (no windows), then the Swift client and later windows, then mail. The mail app stays paused until then. | 20 |
| 5 | Conflict rule: **`reject` is the default**; mail `message` and `draft` tables use **`lww`**. | 9 |
| 6 | **Never silent auto-retry** of a rejected batch. `dd.retry(conflictId)` (user-initiated re-submit with fresh bases) comes later. | 9 |
| 7 | **Bundle a known SQLite build in the Swift package** (no dependence on the OS library or its version). | 3.2, 18 |
| 8 | **30-day retention for batch outcomes** (`_dd_batch`); a client offline longer resyncs with `reset` and its stale batches are refused `expired` and logged. | 8 |
| 9 | **Conflict log visibility:** each user sees their own rejections, the commissioner (admin role) sees all; **the read policy is applied to `dd_conflict.current`** (leak fixed, with a test). | 9, 16, PROTOCOL 9 |
| 10 | **Benchwarmer's schema is ported to sqlite-core** and the **single-column primary key rule is accepted** (composite keys become a surrogate `id`). | 18, ADOPTION.md |
| 11 | ~~The name `deltadb` is a codename only.~~ Superseded by 12. | header |
| 12 | **The name stays `deltadb`** (coordinator, phase 1a). | header |
| 13 | **Lazy scope activation** (ScopeManager), **wake-migration pre-check with a budget** (refuse with an alert when over budget; chunked admin path), and `limits.cpu_ms` headroom documented. | 10.2, 17 |
| 14 | **Accept the conflict-log side effect**: `dd_conflict.current` is null when the rejected writer cannot read the row (decision 9 as built). | 9 |
| 15 | **Reference data as an R2/CDN snapshot plus an HTTP delta feed is NOT built**; the design stays open and is decided before the Benchwarmer data phase (open question, section 17). | 17 |
| 16 | **Safari matters**: iOS Safari web with several tabs is a requirement. The browser client has one database owner (Web Locks leader + dedicated Worker + BroadcastChannel) and a pre-sized sahpool; verified in Chromium and WebKit on Linux, with the limits stated in 17.1. | 17.1 |
| 17 | **Reference data is a live socket scope** (the user expects under about 1,000 concurrent users per sport): a **slim `player` table in each league scope** plus a **read-only per-sport scope** with narrow per-game shapes. Supersedes decision 15's open question; the R2/CDN snapshot plus HTTP delta feed is not built and not needed at that size. | 17, 22.5 |
| 18 | **Phase 1b defaults adopted (user):** `roster_entry` is `lww`; an INSERT that spells out NULL for a defaulted column is tolerated; server-only tables stay (empty) on clients; packaging deferred; no `dd.retry` yet; the dev-mode write-wrapper warning comes later. | 9, 21 |
| 19 | **Library change made in phase 1b, flagged for the user:** `ScopeManagerOpts.migrations` and `OwnerConfig.migrations` may be a function of the scope key, because one app has scopes of different kinds (league, sport, user) with different client schemas. Additive; the list form is unchanged. | 17, 22.6 |
| 20 | **Windows are bound-based ranges, not sliding top-N.** A window is a shape plus an order column plus a size. The hub resolves the size once into a **bound** (the key of the last row); from then on membership is a per-row predicate (`where` and key within bound), so the hub keeps no per-window row set and a reconnect resumes with the bound the client holds. The client does the sliding: it trims and refills. | 23 |
| 21 | **Rows that leave a window are deleted locally** (except rows with a pending local write, which follow once the hub took the write). There is no "keep stale copies" mode; a thread or a search result is held by its own slice. Open question 1 in 23.10. | 23.5 |
| 22 | **Full-text search is a migration**: an external-content FTS5 table plus triggers, not synced (`_fts` names are skipped by capture, the hub and the client); every database indexes the rows it holds. Classified additive. | 23.7 |
| 23 | **Library additions built (coordinator defaults, with the windows work):** `HubConfig.afterCommit` (F1), library-owned alarm with `core.schedule(at)` (F2), `core.ingest({ key, run(db) })` (F3), `batchId`, `clientId` and `opIndex` in `PolicyCtx` (F4). | 22.6, 23.8 |

## 1. What this is

A library that lets an app talk to a normal SQLite database with normal SQL (or Drizzle), and keeps that database in step with a remote database in Cloudflare, with every device holding only the slice of data it needs and working offline.

* Drizzle owns the schema and the migrations. One set of migration SQL files runs on the remote database, in the browser and in the iOS/macOS app.
* The remote database is SQLite inside a Durable Object, one per scope (a league, a user's mailbox, a reference-data set). D1 is used only for global lookups (invite tokens, the directory of scopes).
* Every client has a local SQLite (SQLite WASM in the browser, native SQLite in Swift). The app reads and writes it with plain SQL. Nothing in the app names a mutation.
* The library notices what changed (triggers journal every row change), turns each local transaction into a **batch of row-level operations**, sends it to the hub, and the hub applies it, decides, commits and fans out **row states** to every other client whose subscriptions cover the row. Servers' own writers (Benchwarmer stats, mail IMAP) write to the same hub through a trusted RPC with plain SQL and their changes fan out the same way.
* Conflicts are decided by arrival order at the hub. The default rule rejects a write if the row changed since the client read it; the client rolls the write back locally and the rejection is recorded in a `dd_conflict` table that is readable like any other table.

What is deliberately not here: server-side joins in subscriptions, CRDT merging, SQL on the wire, named mutators (a possible later server-function tier is only a design note, section 7.5), and any dependence on Postgres or Zero.

## 2. Architecture and data flow

```
 app code                       library (client)                      hub (Durable Object)                 other writers
 --------                       ----------------                      --------------------                 -------------
 db.update(...)  -- plain SQL -> local SQLite
   (Drizzle/GRDB)                 |  AFTER triggers append to
                                  |  _dd_log (before/after JSON)
   UI re-reads  <- invalidation --|  on commit: coalesce -> batch
                                  |  _dd_out queue (durable)
                                  |--- WebSocket "write" --------->  authenticate (Worker, ticket)
                                                                      idempotency check (clientId, batch id)
                                                                      transactionSync {
                                                                        for each op: version check (reject|lww),
                                                                          writable columns, table policy,
                                                                          SQL, onWrite hook
                                                                        triggers journal -> coalesce
                                                                        seq += 1; _dd_row.v = seq per changed row
                                                                        record batch outcome }
                                  <-- change {seq, rows, ack} ----   for each socket: row entered / changed /
   rollback + conflict row <------ ack {ok:false, reason} -------     left its subscriptions? -> state or null
   other clients  <-------------- change {seq, rows} ------------
                                                                  <-- RPC ingest(key, statements) -------- ingest Worker (Drizzle)
                                                                      same commit path, same fan-out         import tool (cursor+checksum)
```

### 2.1 Client write to remote to other clients

1. The app writes through the library's transaction wrapper. SQLite commits locally; the UI sees it immediately because the local database is the source the UI reads.
2. The triggers have appended one journal row per changed row per statement. After commit the library coalesces the journal rows of that transaction into row ops (PROTOCOL 4.2) and inserts a row into `_dd_out` (the durable outbound queue).
3. If connected, the library sends `write`. If not, the queue waits; it is in the same SQLite file, so it survives app restarts.
4. The hub runs the whole batch in one `transactionSync`: for each op it applies the conflict rule, the column allow-list and the table policy, executes the SQL, runs the table's `onWrite` hook. Any failure throws, SQLite rolls back, the hub writes one row to `dd_conflict` in a second commit, and answers `ack ok:false`.
5. On success the same transaction has coalesced the hub's own journal into changes, advanced `seq` once, stamped each changed row's version with it, and recorded the batch outcome. After the transaction the hub sends every ready socket a `change` frame for that seq (possibly empty), each containing only rows that entered, changed in, or left that socket's subscriptions.
6. The originating client's frame carries the `ack`; it makes the batch's result the confirmed state. Other clients just apply the row states.

### 2.2 Ingest write to remote to clients

A trusted Worker (the Benchwarmer stats sync, the mail IMAP poller) calls an RPC method on the hub stub with `{key, statements: [{sql, params}]}`. The hub runs them through the same commit path as a client batch (no conflict check, no policy; it is trusted) and fans out identically. `key` makes retries idempotent (MEASURED: a replayed key is a no-op, spike C). Details in section 11.

### 2.3 Where each piece runs

| Piece | Where | Notes |
|---|---|---|
| App, UI | device | reads and writes local SQLite |
| Sync engine | device (TypeScript: Node, a Worker, the browser owner Worker; Swift later) | TypeScript built (`Replica`); Swift not built |
| Auth, routing | Worker in front | verifies session, mints a ticket, forwards the WebSocket to the right Durable Object |
| Hub | Durable Object, SQLite-backed, one per scope | the only writer of that scope's data |
| Ingest | Worker (cron, queue, alarm) | RPC into the hub |
| Directory, invites | D1 | global, small |
| Files, bodies | R2 | rows hold a reference |

## 3. Write capture

### 3.1 Decision: triggers into a journal table

Every synced table gets four generated triggers (`AFTER INSERT`, `AFTER UPDATE`, `AFTER DELETE`, and a `BEFORE UPDATE OF pk` guard) that append a row to `_dd_log` with `old` and `new` images as JSON (`json_object` over all columns) and the version the client believes the row has (`base`). The same SQL file runs on the client and in the Durable Object.

### 3.2 Why not the SQLite session extension (the real alternative)

| | Triggers + journal | Session extension (changesets) |
|---|---|---|
| Available in sqlite-wasm in Chromium | MEASURED yes | MEASURED yes: the build exposes `sqlite3session_*` (16 functions), `sqlite3changeset_*` (24), preupdate hook, and a session recorded a 43-byte changeset for two changed rows |
| Available in native Swift | MEASURED yes on Linux SQLite 3.46.1 (triggers are core SQL) | MEASURED compiled in on Linux SQLite 3.46.1 (`ENABLE_SESSION`, `ENABLE_PREUPDATE_HOOK`). Apple's iOS/macOS system SQLite: UNVERIFIED (could not test; my search suggested it is not compiled in). Would need a bundled SQLite build |
| Available in the Durable Object | MEASURED yes (triggers create and fire; 22/22 vectors) | NO session API is exposed to a Durable Object, and the DO authorizer refuses some functions (`sqlite_version()` is "not authorized") |
| Output | Rows with JSON before/after images and a base version | Binary changeset: table, primary key, old and new values by column index. No JSON images, no base version |
| Needed for fan-out | Hub needs both old and new image of every changed row to decide enter / stay / leave per subscription: JSON images give that directly | Would have to be decoded and re-materialised on both sides |
| Needed for conflicts | `base` captured per statement | would have to be tracked separately |
| Cost | MEASURED: +46% on a 20,000-row bulk insert (422 ms to 618 ms); journal coalesce 252 ms for those rows | not measured; lower (no extra SQL per row) |
| Server and client share one mechanism | yes | no (the server could not use it) |

**Decision 7 (Swift): the Swift package bundles a known SQLite build** (amalgamation compiled into the package, with the options the library needs: JSON functions, triggers, and nothing that depends on the OS). Consequences: the behaviour of the client's SQLite is pinned and identical on every Apple OS version; the capture conformance vectors run against exactly that build in CI; the Apple-system-SQLite question (not testable here) disappears; cost is a roughly 1 MB larger binary and keeping the amalgamation current. The Linux spike used the system SQLite 3.46.1 only because no Apple toolchain is available; the bundling itself is not yet built (DESIGN).

The decisive points are the hub (no session API in a Durable Object, so the server needs a trigger-style mechanism anyway) and the shape of the output (the hub must evaluate each subscription against the old and the new row, which wants JSON images). The session extension would be a reasonable client-only optimisation later if the trigger overhead hurts; the protocol is the same either way, because the wire carries row ops, not changesets.

### 3.3 What triggers do and do not see

MEASURED (22 vectors, all four runtimes): insert, update (only changed columns), delete, update to same value (nothing), two updates in one transaction (coalesce, base of the first), update then revert (nothing), insert then delete (nothing), delete then insert (an update), multi-table order, wide tables (40 columns, nested `json_set`), NULL transitions and unicode, INTEGER PRIMARY KEY, upsert (`ON CONFLICT DO UPDATE` is an update), `INSERT OR REPLACE` (with `recursive_triggers`), FK cascade deletes (the child delete is journaled before the parent's), capture switched off, primary-key update refused, CHECK failure rolls the whole transaction back.

Known gaps and rules:

* **Transaction grouping needs a wrapper.** A trigger sees statements, not transactions. The library stamps `_dd_ctl.txn` at the start of each write transaction and every journal row carries it. This is the single biggest compromise in "the app just makes plain DB calls": the app must write through the library's wrapper (Drizzle `sqlite-proxy` where `db.batch` and transactions map to one wrapped SQLite transaction, MEASURED in Chromium; `dd.write { db in ... }` in Swift). A write that bypasses the wrapper lands in the previous batch. The library SHOULD detect and refuse (DESIGN; NOT built: known gap, API.md section 5.2 lists the wrapper `Replica.write` / `drizzleFor` as the only supported path).
* Triggers are dropped when a table is dropped or rebuilt. drizzle-kit uses table rebuilds for many changes (spike B), so the capture SQL is regenerated per migration and executed right after the migration, inside the same transaction (MEASURED: 32 triggers present after the rebuild migration).
* Virtual tables (FTS5) and shadow tables are not synced (the hub and the capture generator skip `_dd_*`, `__drizzle*`, `_cf_*` (Cloudflare's own table makes `PRAGMA table_info` throw `SQLITE_AUTH`, MEASURED) and names containing `_fts`).
* Tables with more than one primary-key column are refused (`defineSchema` throws `SchemaError`: use a surrogate id). INTEGER PRIMARY KEY works; rowid-only tables without a declared key are refused.
* BLOB columns are refused by `defineSchema`. Integers beyond 2^53 are not allowed (not checked by the generator: known gap).
* Triggers fire per row (a bulk `DELETE FROM t` journals every row). Local-only bulk loads can switch capture off (`_dd_ctl.capture = 0`) when the data is meant to be local-only; a bulk load that should sync must go through capture, and costs what section 3.2 measured.
* `ATTACH`ed databases are not captured.

## 4. Diff format, row versions, ordering

The wire format is in PROTOCOL.md. The design choices behind it:

* **Client to hub: row operations with only changed columns and a base version.** An update names the columns it changed and the version of the row the client saw. Two clients changing different columns of the same row are therefore still a conflict under the default `reject` rule (row-level versions); a table can opt into `lww` which applies changed columns on top of whatever is there (section 9).
* **Hub to client: complete row states, not patches.** A `change` entry is "this key now has this row" or "drop this key". It is idempotent, it handles a row entering a subscription (the client has no old state to patch), and a resync after a long absence is the same operation applied to many rows. Costs: more bytes for wide rows with a small change (a 25-column mail row for a flag flip). If that hurts, a column-patch form for rows the client is known to hold is possible without changing semantics (DESIGN, not needed yet).
* **Row version = commit seq of the hub transaction that last wrote the row.** Stored in `_dd_row(tbl, pk, v, del)` on the hub (with tombstones, so a delta can say "removed") and on the client (for the rows it holds). One integer, no clocks. Chosen over a hybrid logical clock because the hub is the single arbiter of order: no client clock ever decides anything, device time is only stored as `attempted_at` for humans. An HLC would solve a problem (peer merge) this design does not have.
* **One seq per hub transaction, contiguous.** The client's gap check (`seq == last + 1`) and reconnect-with-delta both depend on it (MEASURED in spikes C and D, including empty frames to sockets whose subscriptions were not touched).
* Cost of versions: every changed row costs an extra `_dd_row` write and the journal rows (written and deleted again in the same transaction). Counted against DO SQLite billing this is roughly 4 to 6 rows written per application row change (row, journal insert, journal delete, `_dd_row` upsert plus its index, `_dd_batch` once per batch) plus the app's own indexes. At the documented price (section 15) that is cents per hundred thousand changes; it matters only for very large ingests. UNVERIFIED: whether index maintenance rows count as separate rows written (D1's metering says they do).

## 5. Subscriptions (shapes) and partial replicas

A subscription is `{id, table, where?}`, `where` being predicate data (PROTOCOL 7). There are no joins: the slice a client needs must be expressible as a filter on one table, so tables carry the keys needed (`league_id`, `team_id`, `user_id`) and denormalisation is the author's job. A client subscribes to as many tables as it needs; the union of the matching rows, intersected with what the principal may read, is its replica.

### 5.1 Correctness of rows entering and leaving (MEASURED, spike D)

For every changed row the hub knows the old image (from its own journal) and the new image. Per socket it evaluates `inOld`, `inNew` over that socket's subscriptions and read policy:

* enters (not `inOld`, `inNew`): the client receives the full row. Spike D: `roster_entry` `QB -> BN` appears on a client subscribed to `slot = 'BN'` with all columns.
* leaves (`inOld`, not `inNew`): the client receives `d: null` and removes the row and its version bookkeeping. Spike D: `BN -> WR` disappears from that client, `_dd_row` entry gone.
* unrelated: nothing in the frame; the frame is still sent (empty) so `seq` stays contiguous. Spike D: an unrelated commit advanced the client's seq by one and changed no rows.
* ingest changes follow the same path (spike D: an ingest upsert setting `active = 0` removed the player from an `active = 1` shape).

The evaluator used for routing (`match`, in code) and the one used to build snapshots (`sql`, in SQL) have to agree exactly; this is checked by a seeded fuzz (spike H: 1,500 random expressions over 40 rows; it found and fixed a real NOT/NULL disagreement).

### 5.2 What a partial replica cannot do

These are consequences of the vision, not bugs:

* **Aggregates over a slice are wrong.** `SELECT count(*) FROM message` counts the held rows. The app must either subscribe to what the question needs or ask the hub (a read RPC returning an answer, DESIGN, not built) for global numbers.
* **Local UNIQUE only sees held rows.** MEASURED: a commissioner holding only `slot = 'BN'` roster rows inserted a duplicate of a player rostered in another slot; local SQLite accepted it (optimistic row shown), the hub rejected it with `unique` and the client rolled it back. The server is authoritative; local constraints are instant feedback for the held data only.
* **Foreign keys cannot be enforced locally** (the parent may not be in the slice). Clients run with `foreign_keys = OFF`; the hub runs with ON. A cascade delete on the hub reaches clients as ordinary row removals. (The first client prototype crashed on this; fixed, and covered by the frame vector `delete-cascades-from-the-hub`.)
* **Writes to rows you do not hold** are allowed locally (nothing local forbids them) and decided by the hub.
* **Windows** ("the newest 100 messages of this folder, kept live") are built: section 23. A window is a slice with an order and a size; counts of the whole table still need a denormalized counter column.

## 6. Reads and reactivity

Reads are plain SQL on the local database; nothing about reading goes through the library. Reactivity is **table-level invalidation**: the library knows which tables changed (from the local journal when the app writes; from the tables named in a `change` frame when the hub writes) and notifies observers, which re-run their query.

* TypeScript: `observe(sql, params, cb)` derives the set of tables a query reads with `EXPLAIN`: the `OpenRead` root pages mapped through `sqlite_master` (MEASURED in Chromium: a join returned `["roster_entry","team"]`, index-only lookups resolve to their table). It re-runs the query when any of those tables is touched, at most once per tick (a batch touching three tables, or a frame carrying many rows, re-runs it once; the first delivery follows promptly). Row-level invalidation can come later by intersecting changed keys with the result. Known: with a pending local write the observer can deliver twice (once for the local write, once after the ack).
* Swift: GRDB's own `ValueObservation` / `DatabaseRegionObservation` tracks database regions natively, and the library applies server rows through the same connection, so observation needs no library code (DESIGN: not run, GRDB is not part of the spikes; I rely on GRDB documenting region tracking and did not re-verify it here).
* The library itself applies server rows with capture switched off, then emits the touched tables.

## 7. Rules: constraints, policies, hooks, and the escape hatch

### 7.1 Schema constraints declared in Drizzle are the main guard

UNIQUE, CHECK, NOT NULL, FOREIGN KEY, and the type system. They run in three places: locally for instant feedback (on held data), in the hub inside the transaction (authoritative), and they are also reported by reason in the conflict log (`unique`, `check`, `fk`, `notnull`). MEASURED: draft pick race (two clients, one slot): the second is rejected, rolled back and logged; picking an already drafted player is refused locally at once by `UNIQUE(draft_id, player_id)` and, for a row outside the held slice, by the hub.

### 7.2 Server policies: small per-table functions

Role and ownership checks are code, not SQL, but kept small and declared next to the table:

```ts
roster_entry: {
  clientWrites: true,
  writable: ["slot", "note"],              // columns a client may set; others -> forbidden_column
  conflict: "reject",                      // default
  policy: ({ principal, op, before, after }) => ... true | "reason string",
  read: (principal) => predicate,          // which rows this principal may receive at all
}
```

Policies see the principal, the operation, the row before and after, and the hub's database (read it; `onWrite` may write). Rows the principal may not read are invisible to its writes (`not_found`, no existence oracle). MEASURED: a manager changing another team's roster is rejected with `policy` and logged; a manager may not edit the conflict log; a manager of t2 cannot insert roster rows; a row-level read policy on `lineup_lock` gives a manager only her team's rows and a commissioner all (spike B).

### 7.3 Row-level security for reads

`read(principal)` returns a predicate. It is intersected with every subscription and applied to every diff. When a user's access changes (a manager removed from a league) the app calls `disconnectUser(userId)` on the hub (IMPLEMENTED, tested in real workerd: the sockets close 4403 and the client, which blocks on 4403, signs in again; it is not automatic because only the app knows when a membership changed); on the next `hello` the hub answers with a snapshot with `reset` (it remembers the head seq of the change per user in `_dd_meta`, key `acl:<user>`; the epoch is unchanged: `reset` is per-socket, and a client past that seq gets an ordinary delta), which removes what they may no longer see even if it never changed; the user's own pending writes are kept (unit tests `tests/hub.test.ts` and `tests/client.test.ts`). Rows the user already holds on a device cannot be recalled by the protocol; local data wipe on removal is an app concern (section 16).

### 7.4 In-transaction hooks (`onWrite`)

A hook runs inside the same hub transaction after the op was applied. It can do derived writes and cross-row validation and can throw `Reject` to refuse. MEASURED: the draft pick. The client does a plain `INSERT INTO draft_pick`; the policy checks the draft is live, it is that team's turn (`order` JSON and `current_pick`), the picker is the manager; the hook advances `draft.current_pick` and inserts the `roster_entry` in the same commit; every client receives the pick, the clock change and the roster entry as ordinary row diffs. No named mutation was needed.

### 7.5 Named server functions: NOT in v1 (design note only)

**Decision 2 (user): v1 has no server-function tier.** v1 is plain writes + schema constraints + per-table policies + in-transaction `onWrite` hooks (7.1 to 7.4). Whether a `db.call` tier is ever added stays open; nothing below is built, and the engine has no `db.call`.

**Decision 1 (user) frames what that means for Benchwarmer:** it is rewritten around the library; the library is not bent to reproduce Zero's mutators. The roughly 75 `defineMutator`s are not ported one by one. Each is re-expressed as (a) plain writes under constraints and policies, (b) a plain write plus an `onWrite` hook (derived writes in the same commit, as the draft pick already does), or (c) server work that the app does as a trusted writer through `ingest` (an alarm, a Worker cron, a reactor), not as a client-invoked function. The ones that do not fit (a) to (c) are exactly the cases the dropped tier would have served; they are listed in ADOPTION.md 1.5 so the user can see what the rewrite has to solve differently (waiver processing across all teams' claims, trade acceptance over two rosters, draft lottery randomness).

Design note, kept for a later decision and not built: `db.call("name", args)` would be server-only code that runs inside one hub transaction with full read access and returns a result; the authoritative effect arrives as ordinary row diffs, the same path as any commit, so adding it later does not change the protocol or the engine. The reason to keep it out of v1 is unchanged: every escape hatch tempts the app back to named mutators.

## 8. Offline queue, rebase, retention

* The queue is `_dd_out` plus `_dd_log` in the client database. It survives restarts (MEASURED in Chromium: journal read back after a page reload with OPFS).
* On reconnect the client sends every pending batch in order; the hub answers duplicates from `_dd_batch` (MEASURED: server dedupes by `(clientId, batchId)`).
* **Chains.** A second pending write to a row the first one also wrote cannot use a server version for its `base` (the first has not been acknowledged). It carries `after: <first batch id>` and the hub compares the row's version with the commit seq of that batch (MEASURED: two queued writes to one row apply in order with no false conflict). If the first is rejected the second fails with `dependency` and is logged.
* **Rebase.** The visible row is always "confirmed image + pending statements replayed" (PROTOCOL 8.2). Spike C: while bob was offline alice's write landed; bob reconnects; his write is rejected `stale_base` (base v2, current v6); bob's local row is rolled back to alice's value (not to bob's old value, which would be a lie), and the conflict row appears in bob's local `dd_conflict` and the commissioner's.
* **Retention (decision 8: 30 days for batch outcomes).** IMPLEMENTED: the hub's alarm deletes `_dd_batch` rows older than 30 days (weekly, `housekeeping()`); a batch whose device timestamp is older than the horizon is refused `expired` and logged, because its idempotency record is gone (tested). `_dd_row` tombstones are kept until `compact()`, which deletes them and bumps the epoch, forcing every client to resync with `reset` (tested). Client journal rows are deleted when their batch is acknowledged or rejected.
* **Pending writes and reset snapshots.** After a snapshot with `reset` the client re-applies its pending writes on top (MEASURED: frame vector `epoch-change-resets-the-replica`: a row written offline survives a restore of the hub and is sent after the snapshot).

## 9. Conflict model and the conflict log

Server **arrival order** decides. The device timestamp is stored (`attempted_at`) and shown to humans; it never decides.

* **Default `reject` (decision 5).** A write carries the version it saw. If the row's current version differs the whole batch is rolled back and logged `stale_base`. MEASURED (spike C), including the user-visible effect: the loser's UI snaps to the winner's value, and a `dd_conflict` row says what the loser tried.
* **Per-table `lww`** (last arrival wins): no version check; the changed columns are applied to the row as it is now. Right for tables where the user's change is orthogonal to ingest or to other users' columns. **Decision 5: the mail `message` and `draft` tables are `lww`; everything else, Benchwarmer's league tables included, is `reject`.** The `message` reason: the user archives (changes `box`) while IMAP ingest updates flags or `uv` on the same row; under `reject` that would be a conflict on nearly every archive.
* **Column groups** (DESIGN, later): a table declares column groups with separate versions so that `slot` and `note` do not conflict. Not needed for either target app; it is the answer if row-level `reject` proves too coarse for Benchwarmer.
* **Granularity is the batch.** Atomic rejection is deliberate: a bench-and-start swap (two rows) must not half-apply. Cost: one stale row discards a batch.
* **The log.** `dd_conflict` is an ordinary synced table (PROTOCOL 9). The hub writes a row for every rejection, including `policy`, `unique` and `check`. It keeps `attempted` (the whole rejected batch as sent) and `current` (the row as the hub had it), so a UI can offer "retry my change on the new value". **Decision 6: the library never retries a rejected batch by itself, whatever the reason (`stale_base`, `unique`, `policy`, ...)**; a retry is always a user action. (Re-sending a batch the hub has not acknowledged after a reconnect is not a retry: the hub deduplicates it by `(clientId, batchId)`, section 8.) `dd.retry(conflictId)` (re-submit the attempted ops with fresh bases as a new batch) is a later addition (DESIGN, not built); until then an app retries by writing again. Status values and resolution are app-defined; only the scope's admin roles may edit `status/resolved_by/resolved_at/note`.
* **Who sees what (decision 9).** Each user sees their own rejections (`user_id` is theirs); the commissioner (the scope's admin role) sees all. This is the read policy of the `dd_conflict` table, applied like any table's. The log row also obeys the read policy of the row it describes: **`current` and `current_v` are filled in only if the rejected writer may read the current row**, otherwise both are null (the writer still learns the reason and sees their own `attempted` ops). The prototype originally copied the raw hub row into `current`, which leaked rows a rejected writer could not read (found while writing phase 1). **Fixed in phase 0 and MEASURED (local and production): a manager who tries to INSERT an existing `lineup_lock` row of another team is refused `forbidden`; her log row has null `current`/`current_v` on the hub and in her replica, the commissioner's log row for the same attempt keeps the other team's row, and she sees no other user's conflicts. Mutation check: with the fix removed the same test fails (40/41) and shows the other team's lineup row copied into her log.** Residual, accepted: the rejection reason itself (`unique` on an id) reveals that a row with that id exists; that is inherent to a UNIQUE constraint and not specific to the log.

## 10. Schema migrations

### 10.1 One SQL source

`drizzle-kit generate` produces `NNNN_name.sql` files (statements separated by `--> statement-breakpoint`) and `meta/_journal.json`. `deltadb generate` (Node, build time; MEASURED) replays them on a scratch SQLite, and for each migration emits `NNNN_capture.sql` (the triggers valid after it), a content hash, and a classification (additive or breaking). These plain SQL files are what the hub, the web client and the Swift client execute: **no Drizzle runtime is needed in Swift**; Swift needs only a loop over files. (MEASURED for the TypeScript runtimes. The Swift spike executed the capture file, not the whole migration loop; the loop is trivial and unverified in Swift.)

### 10.2 On the hub: lazily, per scope, on wake

`HubCore.init()` runs inside the Durable Object constructor's `blockConcurrencyWhile`, so every scope migrates itself the first time it wakes after a deploy; a scope nobody touches never runs it and costs nothing. The library's own tables and `dd_conflict` are re-applied only when `SYS_VERSION` changes, so a warm wake performs ZERO writes (a write would make the later `PRAGMA foreign_keys = ON` of `ensureFk` ineffective for that event: MEASURED, tested in workerd). MEASURED (spike B), over three deploys on persisted state: scope M1 migrated 0 to 1 when first touched after deploy 2 and 1 to 2 after deploy 3; scope M2, untouched during deploy 2, migrated 0 to 2 in one step ("applied": two migrations) when first touched after deploy 3. Each migration runs in `transactionSync` with capture switched off and the triggers reinstalled at the end, then records `schema_idx` and `schema_hash`. Taking 2 to 6 ms in these tests (tiny tables).

**Big scopes (MEASURED in production and local, phase 0).** A scope whose `player` table holds 100,000 or 300,000 rows is migrated by the first request after a deploy: migration 2 rebuilds the parent `fantasy_team` (children with `ON DELETE CASCADE`), migration 3 rebuilds `player` (new CHECK and an index). All rows, the children, the triggers and the index survived on both targets; `foreign_key_check` clean; `foreign_keys` ON again afterwards.

| rows in the rebuilt table | production: first request after deploy | production: warm round trip | production: migration cost | local workerd: migration cost |
|---|---|---|---|---|
| 100,000 | 505 ms | 80 ms | about 425 ms (4.3 us per row) | about 86 ms (0.9 us per row) |
| 300,000 | 1,425 ms | 80 ms | about 1,345 ms (4.5 us per row) | about 232 ms (0.8 us per row) |

Production is about five times slower per row than local workerd. The cost is linear, so the wall-clock risk is small; the limit that matters is **CPU time**: a wake that needs about 50 s of synchronous CPU inside `blockConcurrencyWhile` **fails with "Durable Object exceeded its CPU time limit and was reset." after about 37 s on the default 30 s CPU limit, and fails again on every later wake until the code changes (the scope is unusable, not just slow)**; with `limits.cpu_ms = 120000` the same wake finished (about 55 s). The documented 30 s `blockConcurrencyWhile` timeout never fired for this synchronous work (a timer cannot interrupt synchronous SQL); the CPU limit is the one that bites. The same work as an ordinary RPC dies at the same CPU limit. Local workerd enforces neither limit (40 to 59 s completed), so **local runs cannot reveal this failure**. At 4.4 us per row the cliff for this 6-column table is about 6 to 7 million rows rebuilt in one event; wider tables, several rebuilt tables or many indexes bring it down proportionally.

Rules that follow (decision 13; **IMPLEMENTED in phase 1a**, tested in Node and in real workerd): (1) the runner detects which tables a migration rebuilds (`estimateCost`); (2) before it runs, the hub compares `SUM(rows of rebuilt tables) x rebuildUsPerRow` (default 5 us, measured 4.4 in production) with `migrationBudgetMs` (default 10 s, about 2 million row-rebuilds) and, over budget, does not attempt the migration on wake: the hub is `blocked` (`migration_over_budget`), calls `onAlert`, refuses sockets with `error maintenance` + close 4503 and upgrades with HTTP 503, and `ingest` throws, instead of dying on every wake; (3) over-budget migrations run chunked as an explicit admin step, `migrateStep({ rows })` (copy row slices of a rebuilt table into its new shape with the state in `_dd_meta`, then swap; a restart resumes as `migrating`), or by themselves from alarms with `autoChunk`; workerd test: 400 rows over a 0.5 ms budget refused with 503, then finished by `step` with children intact; (4) expand/contract (10.4) keeps most migrations additive and therefore cheap; (5) set `limits.cpu_ms` in wrangler for headroom (up to 300,000), and keep `migrationBudgetMs` well under it. Benchwarmer league scopes are far below the cliff (tens of thousands of rows); the reference scope with plays is the one to watch. **MEASURED (production, phase 1b step 1, SPIKES.md P2):** a 100,000-row rebuild took 120 ms of CPU (1.2 us per row) and 323 ms of wall time, so the 5 us default is about 4 times conservative on CPU (it is closer to the wall-clock cost including storage); the over-budget path in a deployed Worker refuses with HTTP 503 and `blocked` and finishes by `migrateStep` in 6 calls of 18 to 30 ms CPU each. Also MEASURED: a deploy does not restart a live Durable Object, so after a deploy that carries a migration the old code keeps serving until the object is evicted; the wake-migration only runs on the next wake. NOT re-run on a deployed Worker in phase 1a (no deploy permission): the estimate constants come from the phase 0 production runs. Also MEASURED: `Date.now()` and `performance.now()` do not advance during synchronous code in a Worker, so `migrationLog.ms` reads 0 in production; migration time must be measured from the client side.

**The foreign-key trap (MEASURED, a bug the spikes caught).** drizzle-kit changes constraints by rebuilding the table: `PRAGMA foreign_keys=OFF; CREATE TABLE __new_x; INSERT ... SELECT; DROP TABLE x; RENAME; PRAGMA foreign_keys=ON`. A Durable Object's SQLite starts with `foreign_keys = ON`, and `PRAGMA foreign_keys` is ignored inside a transaction, so in a `transactionSync` the `DROP TABLE` of a parent fires `ON DELETE CASCADE` and deletes the children. In the first prototype all child rows (roster entries) disappeared when the parent `fantasy_team` was rebuilt. Further, in a Durable Object `PRAGMA foreign_keys = OFF` is silently ignored once the current event has written anything (even a no-op `CREATE TABLE IF NOT EXISTS`; spike G). The library therefore: runs `PRAGMA foreign_keys = OFF` as the FIRST statement of the migration, checks it took, skips the PRAGMA statements inside the migration files, runs `PRAGMA foreign_key_check` before committing, and restores `ON` at the start of every later event (`ensureFk()`), because it cannot be restored in the migrating event. Spike B asserts: children survive, `foreign_key_check` is clean, foreign keys are ON afterwards.

### 10.3 Data migrations

A migration that changes data (UPDATE/INSERT/DELETE inside a migration file) runs with capture off, so clients are not told. Such a migration is classified **breaking** (`data: true` in the generated module) and the hub bumps the epoch when it applies one, so every client resyncs with `reset` (IMPLEMENTED, tested).

### 10.4 Clients: versioning, offline clients, mismatch behaviour

* Client schema = last applied migration index, sent in `hello`. MEASURED matrix (spike B):

| Client | Hub | Result |
|---|---|---|
| older, hub change additive | newer | served; its offline write made before the deploy is accepted; a new column simply is not in its rows (it applies the columns it knows, MEASURED) |
| older than the last breaking migration | newer | `error upgrade_required`, close 4401; local data and queue untouched; after the app update the same Drizzle SQL migrates the local database (0 to 2) with the pending queue intact and the queued write (made two deploys earlier) is accepted by the schema-2 hub |
| newer | older hub | `error server_behind`, close 4402; retry with backoff (deploy order: hub first) |

* **Honest limit:** a queued write is stored as JSON images with the column names of the schema it was made under. A breaking migration that renames or drops a column makes those queued ops stale; the hub ignores unknown columns in `set`/`row` (additive tolerance) and rejects with `schema` when a required value is missing. Therefore breaking changes must follow expand/contract: add the new column, dual-write, raise the minimum client version only after every client has the new column, then drop the old one. The tool refuses to classify a column rename as anything but breaking. A library-side rewrite of queued ops through the migration is possible and not designed.
* The first start after an app update runs local migrations before any sync; if a local migration fails the library keeps the database as it was (each migration is one transaction) and refuses to sync.

## 11. Ingest write API (server writers)

Hub RPC (Worker RPC over a service binding, not an HTTP endpoint; the test Worker's HTTP routes are local-only scaffolding with no auth):

```ts
await hub.ingest({ key: "stats-2026-w14-nfl", statements: [ { sql, params }, ... ] })   // -> { seq, duplicate, changes }
await hub.ingestRows({ key: "...", rows: [ { t: "matchup", row: { id, home_points, ... } } ] })   // typed upsert by primary key, same commit path
```

* One call = one transaction = one seq = one fan-out. `key` is the idempotency key (a retry returns `duplicate: true`).
* The ingest Worker keeps using Drizzle: it builds statements with Drizzle (`db.insert(t).values(rows).onConflictDoUpdate(...)`), takes `.toSQL()` (`sql`, `params`) and sends them. MEASURED: an `INSERT ... ON CONFLICT DO UPDATE` through ingest fans out as an update and as a "leave the shape" for a player set inactive (spike D).
* **Bound-parameter limit (DOCS; MEASURED in production and locally: 101 variables refused, 100 accepted):** a multi-row insert must be chunked to `floor(100 / columns)` rows per statement; Benchwarmer's 500/1000-row Postgres chunks must be rewritten. A single call may carry many statements.
* No conflict check and no client policy apply to ingest (it is trusted); the table's constraints still apply, and a failure rolls the whole call back and is thrown to the caller (the ingest Worker retries or alerts).
* Ordering relative to client writes is arrival order at the hub. An ingest update to a row a client edited bumps the row version, so a client write based on the old version will be rejected under `reject`; use `lww` tables for data both sides write.
* Server-side reactors (mail: after an `outbox` row commits, perform IMAP/SMTP, then write the result back through `ingest`): design in ADOPTION.md. The hub needs a post-commit hook (`ctx.waitUntil` or an alarm) that is not built. The hub has one Durable Object alarm; the library uses it weekly for housekeeping and calls `HubConfig.onAlarm(core)` after it, so an app that needs its own timers (the draft clock) must keep its next wake time itself and re-arm with `core.host.setAlarm`.

## 12. Attachments and large blobs

Rows never contain blobs. A synced row holds a reference (`body_key`, `size`, `sha256`); the bytes live in R2. Upload is a separate authenticated request to the Worker (signed, size-limited), done by the client before or after writing the row; download likewise on demand, cached on the device by the app (not in the synced SQLite). The row write and the upload are not one atomic operation: write the reference only after the upload succeeded (the library can queue "upload then write row"; DESIGN). Orphans are collected by a periodic job comparing R2 keys with rows. The DO row/value limit is 8 MB (DOCS: key + value, string, BLOB or row max 8 MB), so large text such as a mail body stays out of the database in any case.

## 13. Import and export

* **Import** (MEASURED, spike F, local workerd): `importBatch({job, cursor, rows})` upserts full rows in one transaction and records the cursor; a replayed batch is a no-op; a crashed importer asks for the stored cursor and resumes; `stats(tables)` returns count and an order-independent checksum computed the same way in the exporter (`src/core/checksum.ts`, from livesync). 12,000 rows verified equal in 1.4 s over local HTTP (about 8,500 rows/s with 500-row batches; real RPC will differ); a new client then synced the 9,600 active rows as one snapshot in 790 ms.
* The import goes through the same commit path, so clients connected during an import receive it as diffs; for a first load, import before any client connects.
* **Export**: a snapshot over the same path (`SELECT *` per table, NDJSON) with the same checksum, for backups and for moving a scope. Cloudflare's point-in-time recovery for Durable Object SQLite (30 days, DOCS) is the operational backup.

## 14. Auth hook

The Worker in front owns authentication (cookies, passkeys, OAuth: whatever the app has). It chooses the scope from the URL, verifies the user may open it, and forwards the upgrade to the Durable Object with the verified user id in a header only it can set. The hub never sees credentials. The base class calls the app's `authenticate(req)` before accepting the socket and returns a `Principal` (`{userId, role, ...claims}`) or null (HTTP 401); roles live in the scope's own tables (a `league_member` table) and are loaded by that hook (`examples/benchwarmer-league/hub.ts` does exactly this, tested in real workerd: a stranger and a missing header both get 401). The browser cannot set headers on a WebSocket, so the app passes a short-lived single-use ticket as `?ticket=` and the Worker redeems it (the ticket scheme is the app's; the client's `url` option is a function so each reconnect gets a fresh one). The principal is attached to the socket (`serializeAttachment`, max 16,384 bytes, DOCS) so it survives hibernation (MEASURED: a socket idle through an object eviction kept its principal and subscriptions). A role change closes the user's sockets through `disconnectUser` (IMPLEMENTED; the app calls it when it changes a membership).

## 15. Limits (current Cloudflare documentation)

Sources fetched during this work: durable-objects/platform/limits, pricing, best-practices/websockets, api/sqlite-storage-api, api/state. (DOCS)

| Limit | Value (DOCS) | Consequence here |
|---|---|---|
| Storage per Durable Object | 10 GB (the page's FAQ contradicts it with "1 GB on the Free plan": the table says 10 GB) | league and mailbox scopes are far smaller; a reference scope with years of hockey plays (about 330,000 plays per season) is the one to watch |
| Storage per account | unlimited on Paid, 5 GB Free | |
| Objects | unlimited | one per league / user |
| SQLite key+value, string, BLOB, row | 8 MB each | bodies in R2. MEASURED (production): a 7.5 MB string was stored, 8.5 MB failed with `SQLITE_TOOBIG` |
| Columns per table | 100 | `message` has about 25; fine |
| SQL statement length | 100 KB | MEASURED (production and local): a statement over 100 KB is refused with `SQLITE_TOOBIG` |
| Bound parameters per statement | 100 | MEASURED (production and local): 100 accepted, 101 refused; chunk ingest inserts |
| Arguments per SQL function | 32 | **NOT enforced in production either** (MEASURED: `json_object` with 34, 40 and 64 arguments worked on a deployed Durable Object); the trigger generator nests `json_set` after 15 columns anyway, because the documented limit may be enforced later |
| Throughput | soft limit about 1,000 requests/s per object | a league hub sees a few writes per second at most; livesync measured 324 mutations/s on one hub locally |
| CPU per request / event | 30 s default, up to 5 min (`limits.cpu_ms`) | MEASURED (production): enforced, also inside `blockConcurrencyWhile`, and a scope whose wake exceeds it is unusable until the code changes (10.2). Not enforced by local workerd |
| Received WebSocket message | 32 MiB | cap batches well below (1 MiB proposed) |
| Simultaneous outgoing connections | 6 | the hub does not make outbound calls in the commit path |
| Hibernation: serialized attachment | 16,384 bytes | principal + subscriptions must fit: windows state per sub must stay small or live in SQLite |
| Hibernation: connections per object | "thousands" (no hard number on the page; an older note said 32,768) | league: tens; a global reference scope with every user connected is a different problem. MEASURED (production): 101 sockets to one object worked |
| `blockConcurrencyWhile` | 30 s timeout resets the object (DOCS) | MEASURED (production): did not fire for synchronous work; the CPU limit fired first. Wake migration cost is about 4.4 us per rebuilt row (10.2) |
| Pricing (Paid): SQLite storage | rows read first 25 B/month then $0.001 per million; rows written first 50 M then $1.00 per million; stored data 5 GB-month then $0.20 per GB-month (billing started January 2026) | see section 4 for rows written per change |
| Pricing: requests | $0.15 per million after 1 M; incoming WebSocket messages count 20:1; outgoing messages and protocol pings are free | a client writing 1 batch per second is 3 requests per minute |
| Pricing: duration | 400,000 GB-s then $12.50 per million GB-s at 128 MB; hibernated or hibernation-eligible idle objects are not billed duration | MEASURED (production and local) that the object is re-created after idle while the sockets stay open; actual billing was not inspected (the invoice is the only real measure) |
| PITR | 30 days | |

**Latency and fan-out, production against local workerd (MEASURED, phase 0; real WebSocket clients on this machine, one writer committing an UPDATE and N listeners holding the row in their own SQLite; 100 sequential writes per size after 10 warm-up writes; one process hosts all N+1 clients, so the tail includes harness effects).** Production p50 / p90 / p99 in ms, local in brackets:

| Listeners | write to ack at the writer | write to applied, median listener | write to applied, slowest listener | connect and initial sync of all sockets |
|---|---|---|---|---|
| 1 | 60 / 65 / 74 (2 / 2 / 5) | 59 / 64 / 72 (1 / 2 / 4) | 59 / 64 / 72 (1 / 2 / 4) | 388 ms (11 ms) |
| 10 | 60 / 65 / 76 (4 / 4 / 8) | 60 / 66 / 76 (3 / 3 / 7) | 63 / 73 / 265 (4 / 4 / 8) | 620 ms (33 ms) |
| 50 | 68 / 81 / 115 (13 / 21 / 25) | 69 / 75 / 85 (8 / 9 / 19) | 75 / 90 / 280 (12 / 22 / 25) | 1,773 ms (155 ms) |
| 100 | 89 / 102 / 116 (23 / 27 / 51) | 78 / 85 / 106 (15 / 17 / 40) | 90 / 132 / 301 (23 / 27 / 50) | 3,400 ms (260 ms) |

The floor in production is the network round trip (an HTTP call to an awake object from this machine took 80 ms median, a WebSocket write and ack 60 ms), not the hub; the hub adds a few milliseconds up to 100 listeners. A second run of the older hibernation bench against production gave the same shape: one commit reaching all of 10, 50, 100 clients took 73, 96, 105 ms (local 11, 21, 35); sequential commit round trips with that many listeners 63, 77, 95 ms (local 10.5, 20.3, 31). No quadratic term in sockets is visible up to 101 sockets on one scope; it is untested at thousands. Connecting 101 sockets and syncing them took 3.4 s from this machine (mostly TLS and object work per socket, a one-time cost).

**Idle sockets and hibernation (MEASURED, production).** Six sockets to one production scope sat idle for 36 minutes (three silent, three sending a 30 s `ping`); at 1, 5, 10, 20, 30 and 36 minutes an ingest change was made and **every one of the six sockets received it each time** (98 to 152 ms after the ingest call returned), **no socket was closed by the platform**, and the object had been evicted and re-created between every pair of checkpoints (its `wokeAt` changed each time) with sockets, subscriptions and principals restored from the attachments. The three pinging clients received 72 pongs each (36 min at 30 s) and a client write after the long idle was acknowledged. Silent sockets survived as well as pinged ones, so keepalive is not needed to keep a socket open; it only lets a client detect a dead connection. The hub registers `setWebSocketAutoResponse("ping", "pong")`; the engine can send `ping` on a timer (`keepaliveMs`), and the auto-response answers without waking the object. 

## 16. Security

* The client never sends SQL. It sends row operations; the hub validates table and column names against its own schema, binds values, and checks the writable-column list per table. There is no injection surface from the wire.
* Authorisation is per op: policy (write) and read predicate (what a socket may receive). Both are enforced on the hub; the client cannot widen its own subscription beyond its read predicate (MEASURED: lineup_lock).
* Trusted RPC (`ingest`, `importBatch`, `stats`) must be reachable only through a service binding from your own Workers, never through a public route. The test Worker (`tests/workerd/worker.ts`) exposes the RPC through unauthenticated local HTTP routes for the workerd tests; a product Worker must not.
* Replica data lives on devices. The library offers wipe-on-sign-out and wipe-scope; encryption at rest (SQLCipher or OS file protection) is an app decision. Removing a user from a scope removes sockets and future rows, not rows already on a device (UNVERIFIED mitigation: remote wipe on next connect via a `reset` snapshot, which MEASURED works for the held-rows part).
* Conflict-log leak: **fixed in phase 0** (decision 9, section 9): `dd_conflict.current` and `current_v` obey the read predicate of the rejected writer; MEASURED with a test and a mutation check. The remaining side channel is the existence of a row id revealed by a `unique` rejection.
* Abuse limits (IMPLEMENTED, tested): max ops per batch (500) and bytes (1 MiB) -> `too_large`; token-bucket rate limit per socket (20 writes/s, burst 2x) -> close 4429; max subscriptions per socket (32); predicate depth and `in` list size; the 16,384-byte attachment budget. Not built: a cap on pending batches per client.
* Rebuild of a client from a malicious server is out of scope; TLS and the Worker are the trust boundary.
* Hub-side DoS by long predicates is bounded by `MAX_DEPTH` 6 and `MAX_IN` 200.

## 17. Hosting, scopes, and users in several leagues

The unit of hosting is the **scope**: one Durable Object, one SQLite database, one WebSocket per client per scope. Data that two scopes need is a design decision, not a library feature. For Benchwarmer the natural scopes are: `league:<id>` (teams, rosters, drafts, lineups, trades, transactions, a copy of the slim player table), `user:<id>` (profile, memberships, notification prefs), and `ref:<sport>` (players, schedules, game stats, plays: read-only to clients, written by ingest).

**A user in several leagues (decision 3: one local SQLite and one socket per scope, conditional on it staying light).** The options were A, one local database and one socket per scope, and B, one local database with a scope column everywhere and one multiplexed connection. A is adopted for v1 (it is what every spike did, it keeps rebase, versions and the whole protocol per file, and it needs no scope column anywhere). Cross-scope screens (a "my leagues" list) read the `user` scope, whose `membership` rows are written by the league hub through a hub-to-hub RPC when a manager joins or leaves. Cross-database SQL is available on native SQLite through `ATTACH`; ATTACH with SQLite WASM on OPFS sahpool is UNVERIFIED, so web screens that combine scopes compose in app code.

**Per-scope overhead, MEASURED (phase 0).** Fake data, about 2,300 rows per scope (2,000 players held through a shape, 300 roster rows, 12 teams), the four-migration Benchwarmer-shaped schema with capture triggers, a real hub (local workerd and the deployed Worker), medians of three fresh browser launches. Web = headless Chromium 156, SQLite WASM 3.55 on OPFS (sahpool); "renderer MB" is the resident memory the page, its worker and SQLite WASM added after a forced garbage collection (the whole browser process tree added 6 to 17 MB more).

| Browser, N scopes | renderer MB | sockets | databases open / pool slots (= open OPFS handles) | open + migrate per scope (first install) | all scopes live, first install: local hub / production | warm start (files exist): open all, then all live: local hub / production |
|---|---|---|---|---|---|---|
| 1 | 43 | 1 | 1 / 6 | 151 to 164 ms | 149 ms / 446 ms | 24 ms, 19 ms / 21 ms, 204 ms |
| 3 | 61 to 63 | 3 | 3 / 6 | 138 to 142 ms | 368 ms / 821 ms | 32 ms, 43 ms / 30 ms, 527 ms |
| 10 | 112 to 125 | 10 | 10 / 14 | 130 to 132 ms | 1,064 ms / 1,510 ms | 54 ms, 128 ms / 52 ms, 1,165 ms |
| one database holding all 10 scopes' rows (23,000), no sockets | 68 to 69 | 0 | 1 / 6 | 145 ms | | |

Native (Swift, system SQLite 3.46.1 on Linux, one fresh process per configuration; Apple platforms and URLSession sockets untested): marginal process memory 1.1 MB per scope at 3 scopes and 0.8 MB per scope at 10 (28 MB total at 10 versus 23.7 MB for one database with 10 times the rows), open + migrate 7 ms per scope, one file descriptor per scope, SQLite page cache about 0.3 MB per scope for this data (the default cache cap is 2 MB per connection, so the worst case is higher; set `cache_size` per scope).

What the numbers say:

* **Native is light.** 7 ms and under 1 MB per scope. There is nothing to worry about in Swift on the database side.
* **Web memory is about 8 to 10 MB per added scope** (43 MB for the first scope, which includes the WASM module and JS runtime of the worker; 61 MB for 3; 112 to 125 MB for 10), and ten scopes cost about 43 to 57 MB more than one database holding the same rows. I did not attribute the 8 to 10 MB between sockets, JSON parsing, per-connection SQLite state and JS heap. For one user in 3 scopes (user, one league, reference data) it is not bloat; at 10 it is noticeable on a phone-class browser.
* **Cold start is dominated by creating and migrating each database in WASM** (about 130 to 160 ms per scope, sequential in the one database worker; 7 ms natively). That happens once per install and once per app update that carries a migration. A warm start opens ten existing databases in 52 to 54 ms.
* **The slowest part at ten scopes is the socket setup, and it is the browser's doing.** Chromium opens WebSockets to one host one at a time (a connection setup of about 110 to 130 ms each over the internet: the tenth socket opened at 1.27 to 1.42 s in three runs; Node opened ten in parallel in 0.5 s; locally it is about 13 ms each). Ten sockets therefore cost about 1.2 s of connection time before the last scope is live (production warm start 1,165 ms, three scopes 527 ms, one 204 ms). Safari and Firefox: UNVERIFIED.
* **OPFS handles.** The sahpool VFS keeps every pooled file open as a synchronous access handle whether or not it holds a database, and the default pool is 6 files. One database needs one slot and every write transaction needs one more for its rollback journal (observed: 11 slots in use during a write with 10 databases). With 6 or more databases the first statement fails with `SQLITE_CANTOPEN` (observed). The library must size the pool as scopes + 3 and grow it before opening a database (10 scopes ended at 14 slots, i.e. 14 open handles).
* **One tab owns the databases.** Two tabs of one origin cannot both use the sahpool: the second tab's attempt failed with "Access Handles cannot be created if there is another open Access Handle" (MEASURED), and in my test it still failed 3 s after the first tab closed (not investigated; probably handles the failed attempt itself had acquired). The web client therefore needs one owner; this applies equally to one database or ten. Built in phase 1a: 17.1.
* **Server side:** one Durable Object per scope, none of them billed while hibernated; per connected socket the cost is incoming messages (20:1) and nothing for pings.

**Verdict on decision 3: not bloated at the realistic case, with the following rules (a, c and d are built: `ScopeManager`, the pre-sized pool in `startOwner`, the Web Locks leader).** (a) *Activate scopes lazily*: only the scopes a visible screen or an active background task needs have an open database and a socket (typically `user`, the current league, `ref`: three); other scopes stay closed with `lastSeq` on disk, and reopening is a 5 ms open plus a delta. (b) Bring the scope on screen live first and the others after it, so the serial socket setup is hidden. (c) Pre-size the sahpool. (d) One owner tab. (e) A `cache_size` per scope. With these, ten scopes in the user's account cost the same as three. If a product really needs ten scopes live at once in a browser, the alternative is not a scope column in one database (it saves 43 to 57 MB and none of the socket time) but one multiplexed socket through a per-user gateway object that talks to the scope objects; I would not build that (an extra hop and an extra billed object per message, and a Durable Object's outgoing connections do not hibernate and are limited to 6 at a time), so it is listed as the fallback, not the plan.

### 17.1 The browser client: one database owner for many tabs (phase 1a, decision 16)

iOS Safari with several tabs open is a requirement, and sahpool OPFS allows exactly one holder of a database's files. The design that was built and verified:

* **One leader per origin and app name**, elected with an exclusive Web Lock (`deltadb:<name>`). The leader tab runs a **dedicated Worker** (the owner) that holds SQLite WASM with the `opfs-sahpool` VFS, the `ScopeManager` and all WebSockets. Every tab, the leader included, talks to the owner through a small RPC (`src/client/web/protocol.ts`): the leader over `postMessage`, followers through a `BroadcastChannel` that the leader bridges to the Worker. Observers are registered by the owner and deliver rows to the tab that asked.
* **Why not a SharedWorker (the obvious design).** `FileSystemFileHandle.createSyncAccessHandle` is not available in a SharedWorker in Chromium (the method is missing there) and fails with `InvalidStateError` in WebKit (MEASURED in both, `spikes/` probes and `tests/browser`). A SharedWorker could only use the asynchronous OPFS API, which SQLite WASM cannot use for a synchronous VFS. So the owner is a dedicated Worker, and "shared" is done by the Web Locks leader plus the channel.
* **Leader change** (the leader tab closes, crashes, is discarded): the lock passes to the next waiting tab, which starts a new owner Worker on the same OPFS files, re-attaches every handle and observer its tabs hold, and the sockets reconnect with their stored cursors. Nothing is lost: pending writes are in the database, not in the tab. In-flight calls fail with `LeaderChangedError`; reads and subscription calls are retried automatically; a write is not (it may have been applied: the caller decides, and the offline queue makes it safe to look).
* **A leader that cannot give up the lock** (main thread blocked, page frozen): followers hear no heartbeat for `staleMs`, ping the leader and, if it does not answer, steal the lock (`navigator.locks.request(..., { steal: true })`). When the old leader wakes it learns it lost the lock and steps down without touching the database. MEASURED in Chromium and WebKit (about 5.5 s with the test's `staleMs: 2500`).
* **Background tabs on iOS** are suspended without an event while still holding the lock and the OPFS handles. Mitigation: a leader that stays hidden for `handoffMs` (2 s) while another tab exists hands the database over; `pagehide` (which also covers entering the back/forward cache) and `freeze` do the same at once, `freeze` without a hand-over target because the page is about to stop. The old leader stays in the lock queue (after a freeze it re-queues on `resume`), so it takes part again when shown. A hidden leader that knows of no other tab keeps the database (nobody is waiting).
* **Pre-sized pool.** The sahpool's capacity is fixed at open and a shortfall fails lazily with `SQLITE_CANTOPEN` (MEASURED). `startOwner` reserves `maxActive * 2 + 4` slots (a database plus one journal per open scope, plus spares) before opening anything; `ScopeManager` never has more than `maxActive` databases open and closes the least-recently-used idle one. Tested by cycling 9 scopes with `maxActive: 3` and reopening evicted scopes from OPFS.
* **Browser tests** (`npm run test:browser`, `npm run test:browser:webkit`; 9 tests each): capabilities; one tab with Drizzle, OPFS and the hub; the offline queue persisting across reload; two tabs with one leader; failover; hidden-leader hand-off; pool cycling; synthetic freeze hand-off; blocked-main-thread lock steal.

**What this cannot prove about real iOS Safari** (Playwright's WebKit on Linux is a WPE build of the engine, not Safari and not iOS): (1) storage quotas and eviction: iOS can evict a site's origin storage under pressure, and ITP's seven-day cap applies to script-writable storage of sites the user has not interacted with (OPFS included, as far as documented, UNVERIFIED); an installed home-screen web app is exempt from the seven-day cap; the library treats the local database as a cache of the hub plus a write queue, so eviction loses unsent writes (design response: ask for `navigator.storage.persist()`, show unsent-write counts, keep the queue small); (2) real background-tab suspension: the WebKit test uses synthetic `freeze` and `pagehide` events, because the DevTools command that freezes a page did not fire `freeze` events in headless Chromium and has no WebKit counterpart, and Playwright's WebKit does not suspend tabs; whether iOS suspends a leader before `handoffMs` elapses with no event at all is exactly the case the steal path covers (followers steal after `staleMs`), at the cost of those seconds; (3) private browsing mode (OPFS availability and quota differ on iOS: UNVERIFIED); (4) bfcache behaviour of a real Safari (the code re-contends on `pageshow`, tested only by synthetic events); (5) memory limits of an iOS content process with ten scopes (8 to 10 MB per scope measured on Chromium); (6) WebSocket behaviour across iOS network changes. Closing these needs a real iPhone and a short manual script; they are listed as questions in the report.

WebKit on Linux itself needed three workarounds that the tests encode: OPFS sync handles need a persistent browser context; the WPE build closes the whole context when its last page closes (the tests keep an anchor page); `page.close({ runBeforeUnload: true })` leaves the page alive in WebKit (a zombie holding the Web Lock), so tests use plain `close()`.

* **Reference data in its own scope** means league rules (draft policy) that need player attributes cannot read `ref:nfl` from inside a league hub transaction. Three ways: copy the few needed columns into a `player_lite` table in each league hub, fed from the ref ingest (a fan-out to N league hubs per ingest run; each wake costs; lazy catch-up from a version number is possible); denormalise the needed fact into the write (`position` on `draft_pick`, checked against the client's own ref copy, untrusted); or have the hub fetch from the ref scope with an RPC inside the policy (async, outside `transactionSync`: not allowed in the commit path). Recommendation: `player_lite` in each league hub, updated by ingest through the same RPC, with a catch-up job. Not built; this is the largest open design item for Benchwarmer.
* A global ref scope subscribed by every user (tens of thousands of sockets) does not fit a single Durable Object's fan-out. For read-only reference data prefer R2/CDN snapshots plus an incremental HTTP feed, delivered through the same row-state format. DESIGN, UNVERIFIED, flagged as a risk in ADOPTION.md. **Decision 15: NOT built in phase 1a; the design stays open and is decided before the Benchwarmer data phase** (it shapes how `ref:<sport>` reaches clients: as a scope with a socket, as a snapshot file plus a feed, or as narrow per-game shapes on a small number of scopes). The row-state format and the epoch/seq cursor were kept so that a snapshot-plus-feed path can reuse them unchanged.

## 18. Where the stated vision does not hold (or is bent)

1. **"Just plain DB calls"** needs a write wrapper to group statements into transactions (section 3.3). Plain Drizzle through `sqlite-proxy` works with `db.batch`/transactions mapped to one SQLite transaction (MEASURED), but a raw `exec("BEGIN; ...")` in the app outside the wrapper is not supported.
2. **Benchwarmer's schema is Postgres dialect** (pg-core: enums, jsonb, timestamp, arrays). Decision 10: it is ported to sqlite-core (enum to text + CHECK, jsonb to text JSON, timestamp to integer ms). "Moved by data import" is true for the data; the schema is a rewrite plus a transform in the importer (ADOPTION.md). Decision 1 goes further: the application code is rewritten around the library, not emulated.
3. **Partial replicas make local SQL partial** (aggregates, UNIQUE, FK): section 5.2.
4. **Row-level conflicts are coarse** and batch-atomic rejection discards a whole batch for one stale row; per-table `lww` and later column groups soften it. Mail's message table cannot use the default rule.
5. **Server-side invariants over data the client does not hold** cannot be policy/constraint only: waivers, trades, lotteries. Decision 2 leaves the named-function tier out of v1, so the Benchwarmer rewrite has to solve these with `onWrite` hooks, trusted server writers (alarms, cron, `ingest`) or a different data design; where none works, that is where the tier would come back (7.5, ADOPTION.md 1.5).
6. **Mail IMAP write-back** (archive must move the message on the IMAP server) needs server reactors and an outbox; the vision's "client write, remote applies" covers the database, not the IMAP side effect (section 11, ADOPTION).
7. **Session extension would have been the elegant capture**; it is not available in Durable Objects and unverified on Apple. Triggers are the pragmatic choice with a measured 46% bulk-write overhead.
8. **Drizzle table rebuilds are dangerous on a live DO** (section 10.2): handled, but it means "Drizzle owns migrations" has a library-owned runner around it, not drizzle-kit's `migrate()` straight.
9. **Composite primary keys and BLOBs are out of v1** (decision 10 accepts the single-column rule); Benchwarmer's league tables already use a single text `id`; six reference tables in `sports.ts` have composite keys and need a surrogate `id` (ADOPTION.md 1.1).
10. **Windows ("newest 60,000 messages") are not in the first implementation**, and mail's whole model depends on them.
11. **Production behaviour: tested in phase 0 on a deployed throwaway Worker (since deleted).** What held: 22/22 capture vectors, the conflict and fan-out spikes (41/41), hibernation, the 100-parameter, 100 KB and 8 MB limits, foreign-key pragma behaviour (identical to local in all five cases), table rebuilds of 100,000 and 300,000 rows with child tables. What differed from local and from the earlier design: the 32-argument function limit is not enforced in production either; the **CPU limit is enforced and a scope whose wake migration exceeds it is unusable until the code changes** (10.2); production is about five times slower than local per rebuilt row; `Date.now()` does not advance during synchronous code; Chromium serialises WebSocket connection setup per host (17). Billing, multi-region behaviour and Apple platforms remain unverified.
12. **Apple system SQLite**: decision 7 bundles a known SQLite build in the Swift package, which removes the question (and leaves the session extension available there, unused).

## 19. Map of the code

| Path | What it is |
|---|---|
| `src/core/protocol.ts` | wire types, close codes, `HubLimits`/`DEFAULT_LIMITS`, `Principal` |
| `src/core/capture.ts` | system tables (`SYSTEM_DDL`, `SYSTEM_DEFAULTS`, `applySystemDdl`), trigger generator, `coalesce`, conflict-log DDL |
| `src/core/predicate.ts` | shape/policy predicates: `match` and `sql` |
| `src/core/window.ts` | window types, the bound and its order (`cmpKey`, `inWindow`), the SQL for the same predicates |
| `src/core/migrate.ts`, `generate.ts` | migration runner with the FK handling, cost estimate, chunked copy; build-time classifier/capture-SQL generator, manifest, Swift types stub |
| `src/core/db.ts`, `node.ts`, `checksum.ts` | the `Db`/`Conn` interfaces, `node:sqlite` adapter, import checksum |
| `src/schema/` | `defineSchema`, `defineRules`, `shape`, predicate builders |
| `src/server/core.ts` | `HubCore`: the hub, independent of Cloudflare (sockets, hello, delta/snapshot, writes, rules, conflict log, ingest, import, housekeeping, migration gate) |
| `src/server/hub.ts` | `DeltaHub`: the Durable Object adapter (hibernation, attachments, auto-response ping, alarm, RPC) |
| `src/server/testing.ts` | `createTestHub`: `HubCore` on `node:sqlite` with fake sockets, clock, alarms |
| `src/client/replica.ts` | `Replica`: the transport-agnostic client engine (capture, queue, rebase, frames) |
| `src/client/client.ts` | `DeltaClient`: WebSocket transport, backoff, keepalive, close-code policy |
| `src/client/api.ts`, `local.ts`, `drizzle.ts`, `scopes.ts`, `loopback.ts` | the `DeltaDb` interface, `LocalScope`, `drizzleFor`, `ScopeManager`, in-process transport for tests |
| `src/client/web/` | browser: `leader.ts` (tab side, Web Locks), `owner.ts` (Worker side), `sqlite.ts` (WASM + sahpool), `protocol.ts` (RPC) |
| `src/cli.ts`, `bin/deltadb.ts` | `deltadb generate` / `check` |
| `conformance/capture`, `conformance/predicate`, `conformance/frames` | vectors: capture SQL, predicate fuzz, client and hub frame transcripts |
| `examples/benchwarmer-league/` | the proving ground: 36 league tables, 4 user tables and 7 sport tables ported to sqlite-core; rules and hooks (`rules.ts`); the server-side logic (`logic.ts` pure rules, `effects.ts` statements and timers, `draft-clock.ts`, `trade-exec.ts`, `waiver-run.ts`, `jobs.ts` alarm); the client (`actions.ts` plain writes, `screens.ts` and `sport-subs.ts` slices, `views.ts`, `app.ts` over `ScopeManager`); `mapping.ts` (all 74 mutators); synthetic generators, worlds, scenario, Cloudflare host |
| `examples/mail-proving-ground/` | the windows proving ground: the mail model as sqlite-core tables (`schema.ts`), rules with write-back queue and counters (`rules.ts`), FTS5 migration (`fts.sql`), synthetic mailbox generator (`generate.ts`), ingest (`ingest.ts`), window shapes (`shapes.ts`), the hub class (`hub.ts`), scenario and measurement scripts |
| `tests/` | unit tests (`npm test`), `workerd.test.ts` (real workerd via wrangler), `browser.test.ts` (Playwright Chromium and WebKit), fixtures |
| `spikes/a-capture-node`, `a-capture-wasm`, `a-capture-swift`, `do-probe` | RUNNABLE: the capture conformance runner (`npm run conformance:capture`), WASM capture in a browser, Swift capture on system SQLite, Durable Object probes |
| `spikes/b-migrations`, `cd-hub`, `hub-worker`, `prod`, `scopes` | HISTORICAL: the phase 0 spikes and production runs, written against the removed prototype hub and engine; kept as the record of how the SPIKES.md numbers were produced, not runnable, excluded from the type check. The Worker used for the production runs was deleted |

## 20. Build order (decision 4)

1. **Engine core: DONE in phase 1a (section 21)**: capture, hub, client engine, migrations, conflict log, predicates; role-change socket close, `reset` handling, abuse limits, over-budget migration refusal, sahpool sizing and single-owner tab.
2. **Benchwarmer leagues on a TypeScript client** (browser, SQLite WASM): the league scopes, rewritten around plain writes, policies and hooks; **no windows** (Benchwarmer league data is small enough to hold whole); data moved by import. **Phase 1b DONE (section 22):** the 74 mutators are classified and 61 built, the three hardest server-side jobs run on `onWrite` plus `onAlarm`, the sport scope and the screens' slices work through `ScopeManager`. What is left of it is listed in 22.8.
3. **Windows (TypeScript): DONE in the windows phase (section 23)**, because mail needs them and the Swift client waits for a Mac. Then the **Swift client** with a bundled SQLite (decision 7), which must implement windows too (PROTOCOL 7.3).
4. **Mail**: paused until then. Its message and draft tables use `lww` (decision 5).

## 21. Phase 1a: what was verified, and what is not

Real runs, 2026-12-15 (commands in README.md). Phase 1a ran on a local machine (Linux under WSL2); nothing was deployed.

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` (unit, `node:sqlite`) | 84 tests: hub 23, client 18, migrations 9, scopes 4, Benchwarmer league 7, frame vectors 23 |
| capture conformance (`conformance:capture`) | 22/22 on node:sqlite; 22/22 in Swift on system SQLite 3.46.1 (`spike:a:swift`); 10/10 checks in SQLite WASM in a browser (`spike:a:wasm`) |
| predicate conformance | 1,500 random expressions, 0 mismatches between the in-memory matcher and the SQL form |
| frame conformance | 12 client + 10 hub transcripts replay; the committed JSON equals a fresh recording; mutated expectations fail the runners |
| real workerd (`npm run test:workerd`, local `wrangler dev`) | hub in a Durable Object: sockets, hibernation, authentication, lazy migration, the over-budget refusal and chunked path, import and export, and the Benchwarmer league as two real Durable Object classes |
| Chromium (`npm run test:browser`) | 9/9 |
| WebKit on Linux (`npm run test:browser:webkit`) | 9/9 |
| Benchwarmer league scenario (`npm run example:league`) | six steps pass; 12 teams x 16 rounds, 400 players, 14 weeks (1,148 rows in 18 tables); import 28 ms; cold sync of the opened league 10 ms and 93 KiB; each other slice 14 to 18 ms and 134 to 180 KiB |

**Known gaps and caveats (the report lists the ones that need a decision):**

1. Web verification is Chromium and Linux WebKit, not iOS Safari (17.1 lists what that leaves open).
2. The Swift client does not exist; Swift types from `deltadb generate` are a stub, never compiled. Capture is the only Swift-verified part.
3. Server-only tables (no `read` rule) still exist, empty, in every client database, because the client runs the same migrations.
4. `observe` can deliver twice for one change when a pending local write is acknowledged.
5. A write in flight across a leader change fails with `LeaderChangedError`; whether it was applied is for the caller to find out.
6. Migration cost is an estimate (5 us per rebuilt row). Phase 1b measured it in production (1.2 us CPU per row, 4 times conservative) and ran the over-budget path on a deployed Worker (10.2, SPIKES.md P2).
7. The write wrapper's misuse detection (3.3) is not built: raw `BEGIN` outside `Replica.write` / `drizzleFor` is unsupported rather than detected.
8. Integers above 2^53 are not rejected by the generator.
9. A local UNIQUE/CHECK/NOT NULL violation throws from the write (with Drizzle the SQLite message is in `error.cause`); only constraints involving rows the device does not hold reach the hub and come back as a rejection.
10. An insert that spells out NULL for a nullable column with no default is not counted as writing that column (ORMs send every column). This is a behaviour decision, recorded here.
11. The packages are not built or published: the `exports` map points at TypeScript sources and Node runs them with `--experimental-transform-types`.
12. Spikes b, cd, hub-worker, prod and scopes are historical (19).
13. Not built: windows, `dd.retry`, reactors, the function tier, reference data as R2/CDN snapshot plus feed (decision 15, answered by decision 17), the Swift client, ticket minting (the app's), `ATTACH` across scopes in a browser.

## 22. Phase 1b: the Benchwarmer league client, the server-side jobs, and what the library should grow

Real runs, 2026-12-15 (README.md has the commands). Synthetic data only; nothing real was read; the one throwaway deploy of step 1 was deleted and verified (SPIKES.md P2).

### 22.1 Verified

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` | 100 tests: hub 23, client 18, migrations 9, scopes 5, Benchwarmer league (phase 1a) 7, league server logic 10, league client 5, frame vectors 23 |
| conformance | capture 22/22, predicate fuzz 0 mismatches in 1,500 expressions, frames 23/23 |
| `npm run test:workerd` | 11/11 (the 9 of phase 1a plus an autopick from a real Durable Object alarm with nobody connected, and a device holding a league, a sport and a user scope over real sockets) |
| `npm run test:browser` (Chromium 156) and `npm run test:browser:webkit` (WebKit 27.2) | 10/10 each (the 9 of phase 1a plus a league scope and a sport scope of different schemas in one owner, two tabs, a typed write ruled on by the league hub, a failover that keeps both scopes) |
| production (step 1, one throwaway Worker, deleted) | the 9 workerd tests pass against a deployed Worker; numbers in 10.2 and SPIKES.md P2 |

### 22.2 The pattern for server-side logic (no function tier, decision 2)

Every Benchwarmer mutator that needs the server (the draft clock, trades, waivers, notifications) became the same four pieces:

1. **A plan is a list of SQL statements computed from a read of the current state** (`effects.ts`: `Stmt`, pure readers such as `afterPickEffects`, `executeEffects`, `waiverRunEffects`). Nothing in a plan writes; it returns what should be written.
2. **A client write runs the plan inside its own commit**: the table's `onWrite` hook reads, builds the plan and runs it with `apply(db, stmts)`. The derived rows are part of the same commit, so every device gets the pick and its roster entry together.
3. **A time is a row, not a handler**: `timer(id, kind, due_at)`. A hook that starts a clock writes the row; the Durable Object alarm (`HubConfig.onAlarm`, `jobs.ts`) runs the plan of every due timer through `core.ingest({ key, statements })` and re-arms the alarm for the earliest remaining row. The key makes a repeated alarm a no-op (an alarm may run twice).
4. **A cross-scope effect is an outbox row**: notifications for a manager's own scope are written to the league's `outbox` table in the same commit as the cause, and the alarm delivers them to each user's Durable Object over RPC (`ingestRows` with a key). Delivery can be retried; a notification is never lost with the commit that caused it, and never sent for a commit that rolled back.

The same plan code runs from both the hook and the alarm, which is what makes the draft pick, the autopick and the undo agree (one `afterPickEffects`).

### 22.3 The three prototypes (all under `examples/benchwarmer-league/`, tests in `tests/league-server.test.ts`)

* **Draft pick with clock and autopick** (`draft-clock.ts`): the pick is a plain INSERT by the manager; `pickHook` adds the roster entry (on the bench), stamps `picked_at` with the hub's clock, moves `current_pick` and the deadline, completes the draft and the league and starts the waiver clock, writes the timer and the notifications. The alarm makes the autopick for a team that is on the clock past its deadline or has autodraft on (queue first, then best ADP, with the K/DEF room rule), through the same code. Start, pause and resume are column writes on `draft.status` whose hook stamps and stores the remaining time; the lottery shuffles on the server (`lottery_at` is the request); the commissioner's undo is a DELETE of the last pick. Tested: pick, autopick, autodraft, queue, pause/resume, undo then autopick again, a hub restart between a pick and its alarm, the alarm firing twice.
* **Trade accept** (`trade-exec.ts`): propose is one batch (trade and items); accept is a request (`status = review`), the hook validates both rosters now and either completes at once (no review period) or sets `review_ends_at` and a timer; the veto votes count in a hook; the alarm ends the review (completes or fails it because a roster changed) and expires old offers; the commissioner approves, vetoes or reverses. Execution moves players and picks, drops go to waivers, overlapping open trades fail, and everything is logged and notified. A stale accept (a roster changed) is refused by the hook with a reason.
* **Waiver claim and processing** (`waiver-run.ts`): a claim is a plain private INSERT (policy checks the player is free, the drop is yours, the FAAB bid fits); the daily timer resolves every ripe claim in one commit with the same pure resolver Benchwarmer uses (`resolveClaims`), writes the outcome on each claim row (`won`, `lost`, `failed` with a reason; decided claims become readable by the whole league), moves FAAB or rolling priority, drops to waivers, and schedules the next day.

### 22.4 `db.call` is not needed (the question decision 2 left open)

Evidence: all 74 Benchwarmer mutators fit four shapes (ADOPTION 1.5): 44 plain writes, 22 plain writes plus a hook, 7 timer jobs and 1 Worker-level lifecycle operation (`league.create`). 61 are built and tested; the 13 that are only classified (listed with their reason in `mapping.ts`) fall in the same shapes, and the hardest of them (card plays and the reveal) need data (kickoff times) in the league scope, not a function. No mutator returned a computed value to the caller that the caller could not read from rows a moment later (the outcome of a claim or a trade is a row). The remaining cost of no function tier is the four library gaps below, each small.

### 22.5 Reference data (decision 17)

League scope: a slim `player` table (id, name, position, pro team, ADP, active) so a hook can check positions and the draft can show a pool. Sport scope (`sport-schema.ts`, `SportHub`): season, pro team, rich player (injury, depth, positions), game, per-player-per-game stat line, projection, game play; read-only to every signed-in user; written by the ingest Worker with `ingestRows`. Screens ask for narrow slices (`sport-subs.ts`): a week of games, a week of stat lines, a week of projections, the newest plays of each game, one player's season. Measured on the synthetic season: the sport scope's games, stat lines, projections and plays are 5,472 rows; a device that opened the lineup and matchup screens holds 368 of them (7%); the draft room adds the active player pool; leaving a screen releases its slices and idle scopes cool and close. A league client reads both scopes through one `ScopeManager`: the lineup view joins league rows to sport rows in JS (`views.ts`).

**One sport object under many sockets, MEASURED in production (phase 2 step 1, SPIKES.md P4).** Up to 500 sockets with narrow matchup-style subscriptions behaved as the model predicts: the CPU of a commit is about 2.6 us per (socket, changed row) pair (a live-scoring commit of 200 changed rows: 12 ms with no sockets, 260 ms at 500; a 900-row slate: 60 ms and 1.2 s), delivery to the last socket is that CPU plus one round trip (419 ms median at 500), and the empty change frame costs about 20 us and 36 bytes per socket. The 1,000-socket stage connected 901 sockets and 99 failed for a reason not captured (undiagnosed; the run stopped by design), so the 1,000 numbers are extrapolated: about 0.5 s CPU for a live-scoring tick, about 2.4 s for a whole-slate commit (split big ingests into commits of a few hundred rows). Under about 1,000 concurrent users per sport (decision 17) one object is enough for the data tables and a live-scoring tick; whether the platform admits all 1,000 sockets from one client address is the open part.

### 22.6 What the library should grow, and what each costs (recommendations, not decisions)

| # | Finding | Recommendation |
|---|---|---|
| F1 | No "after commit" hook: `LeagueHub` overrides `webSocketMessage`, `ingest` and `ingestRows` to re-arm the alarm from the `timer` and `outbox` tables. | **Done in the windows phase** (decision 23): `HubConfig.afterCommit(core, { seq, changes, source })`; the league hub now arms its alarm from it instead of overriding three methods. Was: Add `HubConfig.afterCommit(core, seq)` (runs after every commit that changed data, outside the transaction), or declare timers as a table the library arms itself. |
| F2 | One alarm per object: the library's housekeeping alarm and the app's timers share it (last `setAlarm` wins; `armAlarm` never sets it later than now+7d so housekeeping still runs). | **Done in the windows phase** (decision 23): `core.schedule(at or null)`; the library keeps the app's wake-up next to its weekly housekeeping and arms the one alarm (the league's `armAlarm` calls it). Was: Let the library own the alarm and expose `core.schedule(at)` / `onAlarm` due-times, so apps never call `setAlarm`. |
| F3 | The alarm needs a trusted write; only `ingest({ key, statements })` exists, which forces the plan-as-statements indirection. | **Done in the windows phase** (decision 23): `core.ingest({ key, run(db) })` (in-process: a function cannot cross an RPC); the mail ingest uses it for folder counters. Was: Add `core.ingest({ key, run(db) })` (a callback in the same transaction). The plan indirection would stay useful for hooks, but not be forced. |
| F4 | Per-op hooks lose intent: add+drop is two log rows, and `PolicyCtx` has no batch id or client id. | **Done in the windows phase** (decision 23): `PolicyCtx.batchId`, `clientId`, `opIndex`; the mail rules key the write-back queue on them. Was: Put `batchId`, `clientId` and the op's index in `PolicyCtx`. |
| F5 | Idempotency keys derived from business ids collide on undo/redo (the autopick key now includes the deadline stamp). | Document it with the ingest API (API.md); no code. |
| F6 | A hook that needs kickoff times cannot read the sport scope. | Feed a slim `kickoff`/`lineup_lock` table into the league scope from the same ingest run (already how `lineup_lock` works). Decision for the Benchwarmer ingest design, not a library gap. |
| F7 | Shapes are single-table predicates (no ORDER, LIMIT or joins). | Denormalize `season_id` and `period` onto stat, projection and play rows and a `tail` flag for "newest plays" (done in `sport-schema.ts`). Windows (later) solve the general case. |
| F8 | Cross-scope joins are done in JS across two handles. | Fine at league scale; `ATTACH` on web is unverified (17). |
| F9 | `ScopeManager` and the browser owner took one migration list for every scope. | **Done in phase 1b** (decision 19): `migrations` may be a function of the scope key. Test in `tests/scopes.test.ts`, used by the browser test. |
| F10 | Server-only bookkeeping commits (timer, outbox) bump the commit seq and every connected socket gets an empty change frame. | MEASURED in production (SPIKES.md P4): about 20 us of CPU and 36 bytes per socket per commit (10 ms at 500 sockets, about 20 ms extrapolated at 1,000), and outgoing messages are not billed. **Do not build `quiet`** for scopes of this size. |
| F11 | `db.call` is not needed (22.4). | Keep decision 2. |

### 22.7 The actions and the screens (client side)

`actions.ts` has the plain writes as typed Drizzle calls with the names of the Zero mutators (`draft.pick`, `trades.accept`, `waivers.claim`, `lineup.move`...), validated early with the same pure functions the hub runs (`logic.ts`: `canPlay`, `lineupMove`, `placeFor`...) and ruled on again by the hub. `screens.ts` is the slices per screen: home, lineup, draft room, matchup, trades, waivers and players, standings, votes, cards, the commissioner's conflict review (`dd_conflict`), the player sheet and a game. `app.ts` opens a screen's slices lazily across the league, sport and user scopes of one `ScopeManager`, league first, and returns the typed actions bound to the user's team. `views.ts` has the view models. `network.ts` is an in-memory `WebSocket` so the real client (reconnect, scope manager) runs against test hubs in Node. There is no UI beyond that.

### 22.8 Known gaps (phase 1b)

1. 13 of the 74 mutators are classified but not built: `league.create` (Worker), `team.decideLeft`, `settings.update`, `offseason.openBallot/closeBallot/resolveBallot`, `changeRequest.close`, and the card plays, reveal, deal and auction (`mapping.ts` says what each needs).
2. The notification outbox delivers to the user's scope only; push and email delivery from there is the app's.
3. Simulated time: alarm tests in Node move a fake clock; the workerd test uses a 2 second pick clock and a real alarm, not a multi-hour one.
4. The `team` ID of a commissioner without a team is null; commissioner-only actions work, team actions throw `ActionError`.
5. Cards that hide information (the `card` rule is built; the `deal` that makes hands private per team is not).
6. WebKit coverage is Playwright WebKit on Linux, as in phase 1a (17.1).
7. The Swift client is untouched (decision 16 and the user's note: a Mac comes later).

## 23. Windows: a client holds the first N rows of an order, live

Status: built in TypeScript (hub, client, browser owner), exercised by the mail proving ground (`examples/mail-proving-ground/`, a synthetic mailbox of 200,000 messages). Swift is not started (PROTOCOL 7.3 is its contract). Numbers are in 23.10.

**The need.** A mailbox is hundreds of thousands of rows; a phone should hold the newest hundred or so of each list, keep them live, let the user scroll back for more, and optionally keep everything. Every list of the app is "the first N rows of an index range": one folder (`mailbox_id`), the unified inbox (`role = 'inbox'` across accounts), the unread list, the flagged list. Joins are not synced (decision 1), so the order column and the filter columns are denormalized onto the row (`role` is copied from the folder for the unified inbox).

### 23.1 What a window is (decision 20)

A window is a shape (table plus predicate) plus an **order** (one column, `asc` or `desc`, ties broken by the primary key in the same direction) plus a **size**:

```ts
shape("message").where(eq("mailbox_id", id)).window({ order: "date", dir: "desc", limit: 100 }).named(`folder:${id}`)
```

* The hub resolves the size ONCE, when the window is opened, into a **bound**: the key `{s, i}` (order value, primary key) of the last row of the first `limit` rows the principal may read. From then on the window is a **range**: a row is in it iff it matches `where` and its key is on the inner side of the bound. `inScope` stays a per-row predicate on the before and after images, so a commit costs the same as for any shape: no per-window row set on the hub, nothing to repair after a restart, and the bound lives in the socket attachment (a few dozen bytes per window; the hibernation limit stays far off).
* The window is NOT a sliding top-N. A new message newer than everything enters (the window grows by one); an old one does not slide out. The **client** does the sliding: when it holds more than `target + slack` rows it narrows the window (`rebound`) and deletes the excess; when it holds fewer than `target` (rows left) and more exist, it asks for exactly the missing number (`extend`). Why not let the hub slide: it would have to know which row leaves, per socket, on every commit, i.e. keep the window's row set per socket. Livesync's measured design (stateless range, client-driven size) is adopted; the code is new.
* **Bound null = complete**: the hub reached the end of the data (fewer rows than asked), so every matching row is held, and rows arriving older than the oldest held row are held too.
* The hub refuses a window nothing indexes (`no_index`): an index must start with the equality columns of `where` (in any order) and continue with the order column; adding the primary key as the last column makes the range exact and the order free. The check reads `PRAGMA index_list` once per table. The order column must be NOT NULL and the primary key text.
* A window's identity is `id`, table, predicate, order and direction. The size is where it starts, not what it is: re-declaring the same window with another `limit` changes nothing (it may have been scrolled to 600 rows); `shrink(id, n)` changes it. A different order or predicate is a different window: the stored bound is dropped, the old rows leave, the new range arrives (tested).

### 23.2 Counts and "more available"

* The hub answers every open and every `extend` with `remaining`: the rows the principal may read beyond the new bound (an index count: about 2.5 ms for 100,000 rows, MEASURED local). It is exact when sent and a hint afterwards: live changes beyond the bound are not sent, so it is not kept current. `info.complete` (bound null) is exact.
* The UI's "more" affordance is `remaining > 0` (or not complete); "load more" is `extend(id)`. A spinner is `info.loading`.
* **Totals the device cannot compute** (the folder has 61,203 messages, 412 unread): denormalized counter columns on a small synced table (`mailbox.unread_count`, `total_count`), kept by the server in the same commit as the message change (the ingest's `run` callback, the message `onWrite` hook). A device with a window must never `count(*)` the table and show it as the folder's size.

### 23.3 Growing, shrinking, refilling, keeping everything (client)

| Call | Does |
|---|---|
| `extend(id, more?)` | one request in flight; asks for `more` rows (default `page`, else `limit`), raises the target by that much |
| `shrink(id, n)` | target := n; keeps the n newest held rows, deletes the rest, tells the hub (`rebound`) |
| `pin(id, on)` | keep everything: the window pages outward (`extend` of one page at a time, as fast as the hub allows) until complete; a pinned window is never trimmed. Declaring `whole: true` starts pinned. Give a pinned shape a big `page` (1,000): the page is the rows per request and a request is paid at the extend rate |
| `windowInfo(id)` / `onWindow(cb)` | `{ held, target, bound, remaining, complete, loading, pinned }` |

Automatic: after every change frame or ack that touched the window's table, if it holds fewer than its target and the bound is not null, `extend(missing)` (the user archived five messages: five come in from beyond); if it holds more than `target + slack` (default `max(20, target / 4)`), trim to `target`. Both are one indexed count locally; a pinned window skips the count. A refused request (`rate_limited`) is retried after 400 ms; any other refusal leaves the window as it is.

A window that is released (`removeSub`, or the last user of a ScopeManager slice while others use the scope) deletes its rows like any slice. A scope nobody uses keeps its slices, so its rows are there when it is used again. An app that wants the inbox to survive navigation holds it in the scope's base slices, not per screen.

### 23.4 Live behaviour and what a commit costs

For each changed row and each socket the hub evaluates `inOld` and `inNew` (the same code as every shape, plus one key comparison per window). Enter = the full row; leave = `d: null`; a row whose order value changed across the bound moves in or out like any membership change. Nothing else is sent. Local writes are applied at once; a flag, a move or a draft is an ordinary write with the rejection semantics of section 9 (`lww` on `message` and `draft`).

### 23.5 Rows that leave the window (decision 21)

* A row the DATA moved out (archived on another device, deleted, flagged off a flagged list): `d: null`, deleted here.
* A row the CLIENT narrowed away (shrink, trim, unsubscribe): deleted locally, except rows with a **pending local write**, which stay until the hub took the write and then leave (the acknowledgement path checks window membership). The write itself is never lost. After a local archive the row leaves the inbox window optimistically (it no longer matches `mailbox_id`), and the refill asks for the next one.
* There is no "keep the stale copy" mode. A device that wants a message it opened to stay uses its own slice: `thread(id)` for a conversation, `messagesById(name, ids)` for search results; the slice is released when the screen closes. Whether to add an on-device cache of older rows is open question 1.
* A write to a row that left the window before the write arrived is an ordinary `not_found` / `stale_base` rejection in the conflict log (nothing window-specific).

### 23.6 Reconnect, reset, migration, hibernation

* **Reconnect:** `hello` carries each window with the bound the client holds, so the hub resumes the same range statelessly. A delta is exact (rows entering or leaving by changes since `lastSeq` are `d`/`d: null` as usual); the answer adds `wins` (the bound back and a fresh `remaining`). A window the client has no bound for (new) is resolved after hello like a new subscription.
* **Reset** (epoch change, access-change marker, `compact`): the hub snapshots again and honours the bound up to `maxWindowRows` rows (a window scrolled to 5,000 rows comes back as 2,000 and a pinned or scrolled window pages out again by itself). Nothing is lost that the user cannot scroll back to.
* **Migration:** the stored bound is only valid for the same table, predicate, order and direction. A client that starts with a different declaration for the same id drops the old rows and starts over (tested). A migration that changes the order column's type or recomputes it bumps the epoch (a data migration), which resets everyone.
* **Hibernation / eviction:** the bound is in the attachment; `HubCore.restart` in tests re-attaches sockets from their attachments and a window keeps working (tested).
* **Offline:** the window stays readable and writable; `extend` is refused (false) while offline; `shrink` works offline and the narrower bound goes out in the next hello.

### 23.7 Search, and rows without bodies

* **A row without its body is a complete row.** The mail row is metadata plus a snippet; `body_key` names the R2 object. The engine has nothing to handle: a column the app does not put in the row is not synced. The app fetches the body when a message is opened and caches it (R2 on the server side, the Cache API or OPFS on the device; not the library's business).
* **Local search** over the held rows is FTS5 in the same SQLite file: an external-content table and three triggers in a migration (`examples/mail-proving-ground/fts.sql`). The library skips FTS tables everywhere (capture, hub table discovery, the client's table scan: the shadow tables would otherwise be "synced" and wiped on a reset), classifies the migration additive, and does not treat `INSERT INTO ..._fts` as a data migration. Arrivals are searchable at once, a trim removes the entries with the rows (the triggers fire), a reset rebuilds from the rows that come back. The index lives only where the migration ran: the hub has it too (the same migration), which is what makes "search the server" cheap and costs the hub the index's storage (23.10).
* **"Search the server too":** the honest UI says what was searched: `windowInfo` gives `held`, `complete` and `remaining`, so "searched 612 messages on this device; 41,000 more are on the server". The server search is an app RPC on the hub's own FTS (`core.query` over `message_fts`) that returns ids; the app then holds them with `messagesById` (one `id IN (...)` slice, at most 200 ids per slice) while the result list is open and shows them with the same local queries. Typed text never goes to `MATCH` raw (FTS5 gives `Re:` and `-` a meaning and throws on them): `examples/mail-proving-ground/search.ts` turns it into quoted words with the last as a prefix, for the device's query and the hub's alike. No library feature is needed; the pieces are tested together in the scenario.

### 23.8 Library additions made with this work (decision 23)

* `HubConfig.afterCommit(core, { seq, changes, source })`: after every commit that changed rows (client write, ingest, import), outside the commit; a throw is reported as an alert (`hook_failed`) and cannot undo the write. The league hub's alarm arming now uses it instead of overriding three methods.
* `core.schedule(at | null)`, `core.nextWake()`: the app's wake-up time, last call wins; the library keeps it next to its own weekly housekeeping and arms the single alarm for whichever is first. `onAlarm` runs when either is due; the app asks again for what is left.
* `core.ingest({ key, run(db) })`: trusted code in the commit (the mail ingest keeps the folder counters in step with the rows it upserts). `statements` stays.
* `PolicyCtx.batchId`, `clientId`, `opIndex`: the mail rules queue the write-back to the mail server in `outbox` under `batchId:opIndex:kind`.

### 23.9 Limits and abuse

| Limit | Default | Why |
|---|---|---|
| `maxWindowRows` | 2,000 | rows in one open, one extend, or a window re-resolved after a reset; also the cap of `limit` (over it: `limit_too_large`; on hello it is clamped instead) |
| `extendsPerSecond` | 5 (burst 10) | an `extend` costs an indexed scan and a count: flooding it is refused (`rate_limited`), the client backs off |
| `maxSubs` | 32 | windows count as subs |
| attachment | 14,000 bytes | a window adds about 120 bytes |

A pinned window pages outward one request at a time (the `page` of the shape, at most `maxWindowRows`): a whole 200,000-message mailbox at 1,000 rows a page is 200 requests, which the extend rate (5 a second after a burst of 10) stretches to about 40 s (23.10). A hub that must refuse whole-mailbox sync entirely sets `maxWindowRows` and `extendsPerSecond` low; there is no separate "unbounded" switch (question 6).

### 23.10 Measured

Everything here is LOCAL and synthetic (SPIKES.md "M"): a Durable Object under `wrangler dev` (workerd) holding 200,000 invented messages (3 accounts, 18 folders, 12 years; about 1 KB per message in the table with its indexes), a Node client over a real socket for the wire numbers, and Playwright Chromium 156 and WebKit 27.2 (the WPE build, SQLite WASM on OPFS) for the device numbers. Nothing was deployed. iOS Safari, a real network and a production Durable Object were NOT measured: treat the browser numbers as "same engine, desktop-class Linux", not as phone numbers.

| What | Result |
|---|---|
| Hub load: 200,000 messages through RPC ingest (200 batches of 1,000, counters, capture and FTS5 triggers) | 67 to 69 s in workerd (about 2,900 rows/s); 13 s in-process on node:sqlite |
| **Initial sync** of two windows of 100 (unified inbox, one folder) plus accounts, folders, drafts: 135 rows | 1 frame, 140 KiB; 38 to 40 ms (Node client, hello to live); Chromium 176 ms, WebKit 192 ms from `use()` to both windows held. With no messages at all: 3 KiB |
| **One scroll** (`extend` 100 rows) | 68 KiB (about 690 bytes a row), 11 to 14 ms over the socket; 41 to 49 ms in the browsers (insert, FTS5 triggers, observers); the hub's part is a 0.1 ms indexed query and a 2.5 ms count |
| **One live arrival** | 875 bytes to a client holding the window; 16 to 24 ms from the RPC to the row in the browser's SQLite |
| **Commit fan-out** (300 sockets, one message, node:sqlite) | median 2.38 ms with a window, 2.38 ms with the same shape without one: the window test costs nothing measurable |
| **Window on the device** (135 rows) | database 483 KB (OPFS files 532 KB); local FTS5 query 2 ms |
| **Whole mailbox pinned** (200,000 rows, page of 1,000) | 548 frames, 133.1 MiB on the wire (about 700 bytes a row); 38.5 s for a Node client (the extend rate: 200 pages at 5 a second after a burst of 10), 78 s in Chromium, 64 s in WebKit (SQLite WASM inserts with six indexes and FTS5 triggers); database 206.0 MB (about 1.03 KB a row); local FTS5 query over all of it: 11 to 14 ms for 25,846 hits |
| **Memory** (resident size of the browser's processes, growth since before the page opened) | Chromium: tab and Worker open 135 MB, window 158 MB, whole mailbox 267 MB. WebKit: open 329 MB, window 386 MB, whole 398 MB. SQLite's page cache is bounded, so memory does not follow the database size |
| **Storage** | the OPFS files add up to the database size. `navigator.storage.estimate()` is NOT a measure of it (12.6 MB for the window, 470 MB for the 206 MB database in both browsers, and it rose after a VACUUM that shrank the files): use the file sizes |
| **Whole mailbox back to windows** (`unpin` + `shrink`, about 200,000 rows deleted by one set-based statement per account, triggers included) | 5.0 s Chromium, 3.7 s WebKit. The FILE does not shrink: at 30,000 rows the file stayed 30.1 MB with 23.4 MB free pages |
| **Maintenance after a big trim** | `VACUUM` through `execute` works (34 ms at 30,000 rows: 30.1 MB to 6.5 MB). The FTS5 index kept 5.4 MB of its tombstones until `INSERT INTO message_fts(message_fts) VALUES('rebuild')` (6 ms), after which a second VACUUM gave 1.1 MB for 839 rows |
| Where the bytes are (20,000 messages, hub, node:sqlite) | `message` 41%, six secondary indexes 26% (the primary key's 3% more), FTS5 19%, capture bookkeeping (`_dd_row`, `_dd_row_v`) 7% of 18.4 MB |

The scenario (`npm run example:mail`, in-process) prints the same costs step by step for the story the app tells: first sync 140 KiB, three scrolls of 68 KiB, a live arrival 0.7 KiB, a flag set on a second device 0.7 KiB (and the folder's unread counter follows), an offline flag plus archive replayed in one reconnect of 6 frames and 3.6 KiB down, local FTS5 in 0.2 ms next to the hub's in 12 ms over 200,004 messages, 50 server hits held as a `messagesById` slice (34 KiB), and a 17,808-message folder pinned in 57 frames and 12.0 MiB.

### 23.11 Known gaps

1. `remaining` is not kept current by live changes (a hint).
2. Windows order by ONE column; a composite order (e.g. `date`, then `uid`) is the primary key tie-break only. A `desc` window with a nullable order column is refused.
3. Window `where` supports equality columns for index selection; an `or`/`in` predicate is accepted but needs an index that starts with its equality columns only (an `in` on the first column is served by a scan of that index: not measured).
4. The unread count of a folder is as fresh as its `mailbox` row (a synced row, live); there is no window-level count.
5. A shrink of a window larger than what the device can delete in one transaction is one SQL statement (set-based); a 200,000-row delete was measured (23.10).
6. The Swift client does not implement windows (PROTOCOL 7.3 is the contract).
7. **A trimmed database does not shrink.** Deleting rows frees pages inside the file and leaves the file as large as it was; the FTS5 index also keeps tombstones of deleted rows until it is rebuilt (23.10). The engine does not vacuum. A device that pinned a mailbox and went back to windows calls `vacuum()` (FTS5 `rebuild` plus `VACUUM`, about 40 ms at 30,000 rows; built, 23.12 item 5); it is never automatic.
8. The hub's FTS5 and the client's FTS5 are the same migration, so a client-only index (a migration that runs on devices only) would save the hub's 19% (adopted as is, 23.12 item 4); the library has no such migration kind.
9. FTS5 (external content, triggers) ran in a production Durable Object in phase 0 (SPIKES), but THIS mail schema ran only under local workerd and SQLite WASM.
10. Not measured: iOS Safari (OPFS quota, memory limits, the seven-day eviction of script-written storage), a real network, compression of frames, production Durable Object CPU per window open.

### 23.12 Questions for the user: SETTLED (answers relayed by the coordinator, 2026-12-15)

1. **Rows that leave a window: DELETE (as built). No LRU cache.** A thread or a search result that must stay is held by its own slice.
2. **"Recent" is a MESSAGE COUNT**: about 100 per folder list, 500 for the unified inbox. The app maps days to a count at account setup.
3. **Whole mailbox: opt-in per device and per account or folder; show the size estimate first (`remaining` times about 1 KB); CAP 20,000 messages on iOS until real iPhone numbers exist; the web has no cap.** The cap is app policy, not a library rule: the library has no refusal of `whole`.
4. **A hub FTS index for mail: adopted.** "Search the server too" stays app-level (hub FTS returns ids, the device holds them with `messagesById`). No hub refusal of whole.
5. **Maintenance after a big trim: a small library call, BUILT** (`vacuum()` and `spaceInfo()` on `Replica`, `LocalScope`, `ScopeHandle` and through the browser owner and leader): rebuilds every FTS5 index of the database and VACUUMs the file; app-triggered, never automatic; use it after `unpin`, `shrink` or releasing a big slice, when the user is not waiting. Tested in Node (`tests/windows.test.ts`: file 100% to under a third, free pages 0, the index holds exactly the held rows) and in Chromium and WebKit through the owner Worker (the mail test).
6. The undiagnosed 99-socket failure of the Step 1 run is NOT to be diagnosed.

## 24. The mail app on deltadb (phase M1: headless backend, local only)

Built in `~/websites/mail/apps/server` (README there). Everything runs against fake IMAP and SMTP servers written for it; no real account, credential, deployment or Cloudflare resource was involved. This section records what the library had to give it, what it learned, and the questions it leaves for the user.

### 24.1 What was built

- A Worker (Hono, Better Auth with email/password, passkey and bearer, Drizzle on D1 for sign-in only) and ONE `MailHub` Durable Object per user that holds all of that user's mail data as a deltadb scope. The Worker verifies the session (cookie, or bearer, or a one-minute ticket for the socket) and hands the hub HMAC-signed claims; the hub authenticates only those claims and binds itself to its first owner.
- The schema (starting from `examples/mail-proving-ground`): `account`, `mailbox` (counters), `message` (metadata and snippet, no body), `thread` (counters), `label`, `draft`, `setting`, synced; `account_secret`, `user_key`, `sync_state`, `outbox` server-only. `lww` on `message` and `draft` and on `setting`; the rest reject. Windows exactly as settled (23.12): a count, DELETE on leaving.
- IMAP ingest (UID and UIDVALIDITY, MODSEQ/CHANGEDSINCE where the server has CONDSTORE, newest-N first, chunked commits, flags both ways, deletions, folder rename by UIDVALIDITY, UIDVALIDITY reset, backfill on request, snippets from the first 2 KiB of a text part), write-back (flags, move, delete from the trash, send) with retry and the server winning on a permanent failure, SMTP submit plus IMAP APPEND to Sent (not on Gmail), bodies on demand through a pure-TypeScript HTML sanitiser cached in R2, attachments streamed, hub-side full-text search.
- The alarm (every 5 minutes, or sooner when there is work) runs the write-back queue and then a sync of every account; IDLE on the inbox runs only while a device socket is open.

### 24.2 What the library gave, and what it was asked for

`core.ingest({ run })` was enough for every server job (sync chunks, folder reconciliation, counters, threads); `onWrite` was enough for the write-back queue, the counters and the "move in flight" marker; `core.schedule` and `onAlarm` carried the poll; `afterCommit` wakes the queue within a second of a client write. Library changes made for it: the `./db` export (the `Db` type). Things the app had to work around, as recommendations:

1. **Server-only tables are in the device's migrations.** Both sides run the same migration list, so `account_secret`, `user_key`, `sync_state` and `outbox` exist (empty, never captured) in every device database. No data leaks; the structure does. A table flag that leaves them out of the generated client migrations would remove the question (recommended, small).
2. **The foreign-key pragma rule bites application code.** Any write an RPC makes before the library's first write of the event makes `ingest` fail with "foreign_keys could not be enabled" (10.2); the app calls `core.host.beforeEvent()` first. A protected `DeltaHub.beginEvent()` would make that explicit (recommended, tiny).
3. A Durable Object RPC error carries only its message across the stub, so the app puts its error code at the start of the message.

### 24.3 Measured (local; fakes in process or on 127.0.0.1)

- 700 messages in 7 chunks of 100 (headers, bodystructure, snippets, one commit each): 128 to 146 ms in process.
- A real socket from a Durable Object under workerd: account added, first sync of 12 messages done and visible on a device in about 1 s; a Gmail-like push reached a connected device in 344 ms; a poll (3 s in the test) brought mail without anyone asking; a flag set on a device reached the IMAP server in 1.1 s.
- A 12 MiB attachment streamed through the engine without being cached (685 ms in process); a message over 6 MiB is never fetched whole.
- The HTML sanitiser survived 51 attack strings and 4,000 random splices of them against its own output checker (every tag and attribute on the list, no script, no dangerous URL, no event handler, no dangling bracket).

### 24.4 Known gaps (M1)

1. Labels are app-side only (not read from or written to Gmail labels or IMAP keywords). Gmail's All Mail is a move target but is not read, so mail archived on another client leaves the hub as if deleted from the inbox.
2. Neither Gmail nor Zoho has QRESYNC; both have CONDSTORE (observed live, 24.5), so flags are read with CHANGEDSINCE and a star set elsewhere moves the mod-sequence and is seen on the next ordinary pass. Only a server with no CONDSTORE reads every held message's FLAGS, skipped while STATUS shows nothing happened and run at least hourly or on a push. Gmail's single account-wide mod-sequence makes the skip rarely hold, so a poll visits every enabled folder (STATUS, then EXAMINE and a CHANGEDSINCE fetch for the ones that moved); LIST-STATUS (both servers have it) could replace the per-folder STATUS commands and has not been used.
3. Threads are keyed by the root of References (or Gmail's thread id). The conversation list is now a window over `thread_folder` (24.6); the older `thread` table still syncs whole and is only used for counters.
4. IDLE watches the inbox only, and only while the Durable Object is in memory (it is evicted within minutes of idleness; the alarm poll is the guarantee).
5. The sanitiser drops `<style>` blocks (newsletters that rely on classes lose styling); remote images are blocked with a per-message way for a client to ask for them and a per-sender allowlist (`image_senders`); the web client enforces both and tests them (26.5), the server only stores the settings.
6. No passkey ceremony was run (no virtual authenticator); only that the passkey endpoints answer for a signed-in user. The first live read-only observation of Gmail and Zoho is in 24.5; CHANGEDSINCE was observed to work on Zoho only (Gmail advertises CONDSTORE but its CHANGEDSINCE was not exercised: one probe per account was the agreed limit). Writes (STORE, MOVE, EXPUNGE, APPEND, SMTP) have never been run against a real server.
7. Nothing is deployed; `PLAINTEXT_HOSTS` and `POLL_MS` are test-only variables and must stay unset in any deployment.

### 24.5 Live read-only smoke test (provider behaviour; one run per account, 2026-12-16)

`scripts/smoke-live.ts` (core in `scripts/smoke-core.ts`, covered by a unit test against the fakes) logs in with credentials from the process
environment only and runs the engine's own parsers over a sample, with the IMAP client in read-only mode (CAPABILITY, LOGIN, LIST, STATUS,
EXAMINE, UID FETCH, UID SEARCH, LOGOUT; everything else refused before it is sent; no SMTP code is imported). It prints capabilities, folder
names with special-use attributes and counters, and counts of parse outcomes for the newest 20 messages of the INBOX and of one other folder.
Nothing from a mailbox is printed or stored. What it showed, as provider behaviour:

| | Gmail (`imap.gmail.com:993`) | Zoho Mail Pro (`imappro.zoho.com:993`) |
|---|---|---|
| Greeting | no capability list; ask with CAPABILITY | same |
| Capabilities after login | CONDSTORE, MOVE, UIDPLUS, IDLE, SPECIAL-USE, X-GM-EXT-1, XLIST, LIST-EXTENDED, LIST-STATUS, ESEARCH, UNSELECT, COMPRESS=DEFLATE, QUOTA, UTF8=ACCEPT, LITERAL-, APPENDLIMIT (about 34 MiB); no QRESYNC | CONDSTORE, MOVE, UIDPLUS, IDLE, LIST-EXTENDED, LIST-STATUS, ESEARCH, UNSELECT, WITHIN, XLIST, AUTH=XOAUTH2, SASL-IR; no QRESYNC, no SPECIAL-USE capability |
| HIGHESTMODSEQ | one account-wide value, identical in every folder | one per folder, about 10^18 (beyond 2^53: held as text, never as a number) |
| Special-use attributes | `\All \Drafts \Important \Sent \Junk \Flagged \Trash`; the container `[Gmail]` is `\Nonexistent`; the INBOX has none | sent although SPECIAL-USE is not advertised: `\inbox \drafts \templates \sent \spam \trash` (the spam attribute is `\spam`, not `\junk`); Archive, Snoozed and user folders have none |
| Inbox name | `INBOX` | `Inbox` |
| Folders | user labels appear as ordinary folders (nested with `/`) next to the system ones; `[Gmail]/All Mail`, `Important` and `Starred` are virtual views of the same messages | user folders plus a `Snoozed` folder of its own |
| UIDs | sparse (an inbox of 58 thousand messages had a UIDNEXT near 196 thousand): ranges are by UID, never by count | dense |
| EXAMINE | no PERMANENTFLAGS line | no PERMANENTFLAGS line |
| CHANGEDSINCE | advertised, not exercised | works: nothing at the head, every message with a MODSEQ item in a recent window |
| Sample of 20 + 20 | 40 of 40 parsed clean; all dates had numeric offsets; 12 of 40 had RFC 2047 encoded-word headers; 2 had 8-bit parts; every message had a Message-ID; X-GM-LABELS, X-GM-THRID and X-GM-MSGID on all | 37 of 37 parsed clean; all numeric offsets; every message had a Message-ID |
| Empty snippet | 3 of 40 | 1 of 37 (an HTML part over 2 KiB, quoted-printable) |

Changes the run caused, each with a regression test against the fakes using made-up data: Zoho's `\spam` attribute maps to Spam; the fake Gmail
now advertises CONDSTORE with one account-wide mod-sequence and the fake Zoho reports mod-sequences past 2^53 (and every flag test now covers
CHANGEDSINCE on both, plus a plain server for the FLAGS fallback); an unclosed `<head>` or `<style>` (a 2 KiB fetch cut inside the markup) now
yields an empty result, and an empty snippet is retried once with a 16 KiB fetch. Not changed: Zoho advertises MOVE (the fake Zoho does not,
so the COPY fallback stays covered), and the engine's user-label folders on Gmail are read as real folders, so a message carrying a label is
held twice (X-GM-MSGID would let a later phase merge them).

### 24.6 Two list modes: conversations and messages (answer to user question 1, 2026-12-16)

Each folder list can show conversations (one row per thread, newest activity first, with a message count) or messages (one row each). The choice is the per-folder setting `list_mode:<folder>:<account or all>` (`threads` or `messages`), synced like any setting, so every device agrees. Inbox, Sent, Done, Spam and Trash default to conversations; Drafts, Starred and Snoozed are always message lists (a draft or a star belongs to one message).

- **Data.** A new synced table `thread_folder` holds one row per (conversation, folder): `last_date` (newest message in that folder), `message_count` and `unread_count` (in that folder), `thread_total` (across all folders, for the count chip), `flagged`, `participants`, `subject`, `snippet`, `has_attachments`. `recomputeThreads` keeps it in the same transaction as every message write (ingest and client writes alike), and deletes the row of a folder that no longer holds the conversation. The conversation list is a WINDOW over it (`tf:<mailbox>` of 100 rows, or `tf:role:<role>` of 500 across accounts), ordered by `last_date`; the message list is the window over `message` that existed before. Window rules are unchanged (a count of rows, DELETE on leaving, `extend` to grow, whole-mailbox pin opt-in).
- **One source of truth for unread.** Both lists read `message.unread`; nothing counts twice. A folder's badge is `mailbox.unread_count`, the number of unread MESSAGES, in both modes (a conversation with three unread messages adds three). A conversation row is bold when its `unread_count` is above zero. Marking a conversation read writes `unread = 0` on its messages in that folder; the message list, the badge and the conversation row all follow from the same rows, so there is no mode-specific counter to drift.
- **Acting on a conversation row.** The action applies to the conversation's messages IN THAT FOLDER (archiving a conversation from the inbox moves the inbox copies; a reply already in Sent stays). The client subscribes the whole thread (`thread:<id>`, all its messages, however old) before writing, so the action covers messages that fall outside the message window.
- **Selection.** The selected row is remembered as a row key and as its conversation id. Switching modes keeps the selection on the same conversation (the first message row of it, or its conversation row); if that conversation is not in the other window the selection stays at the same position. After an action that removes the row the selection stays at the same position, which is the next row, and the open reader follows it.
- **Cost.** One more window (and one more table) per list the person has open; a mode switch subscribes the other window and releases the first, so a closed list costs nothing.

## 25. Connection handling: found by the demo (2026-12-16)

A user ran `demo/` on a phone over Tailscale, clicked Go offline, wrote 100 rows, clicked Go online and nothing synced until the page was reloaded. Reproduced (`demo/` with `?net=hang`, which makes the offline stand-in socket hang instead of failing at once): the client stayed `Offline` with the write pending for more than 60 s. Cause, a library gap and not a demo quirk: `DeltaClient` had no timeout on a connection attempt (a socket stuck in `CONNECTING` is never retried; mobile networks, captive portals and blackholed routes do this for minutes) and nothing told it that the network had come back.

Added, with tests (`tests/reconnect.test.ts`, 5):
- `ClientOpts.connectTimeoutMs` (default 10 s): an attempt that has not opened by then is abandoned and retried with the usual backoff. `client.connectTimeouts` counts them.
- `DeltaClient.nudge(pingWaitMs = 3000)`: not connected: reconnect now (skip the backoff); connected: send `ping` and reconnect if no `pong` arrives in time (a socket that died silently after sleep or a network change). `ScopeManager.nudge()` does it for every open scope.
- Browser: the owner has an op `nudge`; every tab's page calls it on `online`, on `visibilitychange` to visible and on `pageshow` (`WebDelta.nudge()`). It is idempotent, so any tab may send it.

Measured in `demo/` (Chromium, one hung attempt): recovery 6.6 s from the connect timeout alone, 0.5 s when the browser's `online` event also fires. Before: no recovery in 60 s.

Not verified: real iOS Safari (WebKit on Linux has no TLS here, so the demo's HTTPS path was only run in Chromium), and a real half-open socket from a real network drop (Playwright's offline switch does not touch an open WebSocket). The app should still show the pending-write count so a stuck queue is visible.

## 26. The mail web client (phase M2)

Built in `~/websites/mail/apps/web` (README there): SvelteKit (Kit 3, `adapter-static`, a single-page app) over `apps/server`. Nothing is deployed; the tests run against the real Worker and Durable Object under `wrangler dev` with fake IMAP and SMTP servers on 127.0.0.1.

### 26.1 Data layer

- `openDeltaWeb` from this library, so the app is one owner tab plus a dedicated Worker holding SQLite in OPFS; further tabs (and popout windows) ask the owner through the leader election (17.1). The page asks the Worker's `POST /api/ticket` for a one-minute ticket for each socket, as 17 describes. The client migrations are the server's `clientMigrations` export (server-only tables are left out, 24.2 item 1).
- Every list is a window (23). The folder list is a window over `message` ordered by date; the conversation list is a window over `thread_folder` (24.6); scrolling back calls `extend`, and once the hub has nothing older the app asks the server to backfill that folder (`POST /api/mailboxes/:id/backfill`) and the window follows as the rows arrive. A list is rendered from a local query on the window's rows, so it is as fast as SQLite and works offline.
- **A conversation row lags a local write offline.** `thread_folder` is maintained by the hub (clients cannot write it, 24.6), so a flag or an archive done offline changes `message` at once and the conversation row only after the hub has answered. The list SQL therefore overlays the counts from `message` whenever the device holds the whole conversation (its local message count equals `thread_total`); otherwise it shows the hub's row. Folder badges (`mailbox.unread_count`) are hub-maintained too and do lag offline: this is the one number the user sees move late.
- Search is local first (FTS5 on the device, the typed text made safe by `ftsQuery`, 23.7) with filters (`from:` `to:` `subject:` `account:` `folder:` `before:` `after:` `has:` `is:`), then the same query goes to the hub after 250 ms ("Searching older mail on the server"), results merged by message id.
- The header shows the number of unsent batches (`pending`, from `ScopeInfo`) and, after 2.5 s without a connection, "offline". The 2.5 s matters: a page load is offline for its first second.
- Message bodies are not in the database: the reader asks `/api/messages/:id/body` (R2-cached, sanitised server side), shows the cached copy when the request fails, and renders it in a sandboxed iframe with a CSP meta tag (`default-src 'none'`, images only after an allow, no script).

### 26.2 The workspace: why the docking is hand-made

The boards ask for VS Code-style groups and splits with drag and drop. The layout is a tree (`Group` holds tabs; `Split` holds groups and splits, `row` or `col`), saved per user in `localStorage` and as named layouts in the synced `layouts` setting (so Triage, Reading, Compose focus, Inbox zero and the user's own follow the user). Dragging a tab shows the five drop zones of the board over the pane under the pointer (middle moves into the group, an edge splits), a dashed slot in a tab bar (reorder or move), and dropping outside the window pops the pane out. The code is about 200 lines of state (`layout.svelte.ts`, with unit tests) and 130 of pointer handling (`dnd.ts`).

A docking library was not used: none has a Svelte binding, and the framework-agnostic ones (Dockview, Golden Layout) create and own the DOM of every panel themselves, which fights Svelte's reactivity and the sandboxed iframe in the reader; none knows our rules either (a group can be empty and still be the home of "reader" or "compose" so a click on a thread has somewhere to go; folders, accounts and lists cannot be popped out). The drag uses pointer events, not HTML5 drag and drop, so the ghost tab, the zones and the dashed slot are drawn by the app (touch has not been tried). (The libraries were judged from their documentation, not tried.) Cost of the choice: no floating windows inside the page, no tab overflow menu yet, no keyboard-only drag (the palette and the tab menu cover the same moves: split right, split down, pop out, close others).

Popout: a pane dragged outside the window, or "Pop out into a window" in the tab menu or palette, opens `/?pane=<kind and props>` as a browser popup. It is a second tab of the same app (the owner election makes it share the database and the connection), shows only that pane with "Dock back", and docking posts the pane back to the window that opened it. ⌘W and ⌘⇧O are often taken by the browser; the palette and the tab menu are the dependable way.

### 26.3 Keyboard

One global `keydown` handler resolves a token (`j`, `mod+shift+o`, `g i`) against a map built from the command list plus the user's overrides (setting `keybindings`); two-key sequences time out after a second. The same command list feeds the palette (`>` commands, `@` accounts, `#` splits, `?` search syntax, plain text searches mail), the keybindings settings (rebinding, with a conflict warning that replaces on a second press) and the tab menu. Triage keys act on the open conversation when focus is inside a reader pane and otherwise on the list's selected row; the selection moves on after the row leaves. `g 1` is the plain inbox and `g 2` and on are the user's splits.

### 26.4 Tests

`npm test` (vitest, 18 tests): the time parser for snooze, the search language and its safe FTS text, the layout tree (defaults, preview replacement, split, move, resize, popouts), the key tokens. `npm run test:e2e` (Playwright, 15 tests, Chromium and WebKit): sign up, sign out and in, add an account (fake Zoho-like IMAP and SMTP per test), inbox, scroll back through 620 messages, live arrival, flag and archive reaching the IMAP server, going offline and reconnecting (a TCP proxy in front of the page's origin is cut, which closes the browser's own sockets as a real drop does), search, compose with undo and the SMTP server's receipt, two tabs, remote images, keyboard and snooze, drag and tab menu, popout and dock back, dark theme, settings, splits, conversation rows.

The stack (`scripts/e2e-stack.ts`) starts `wrangler dev` through the server's own harness, the Vite dev server (HMR off, because Vite's client reloads the page when its socket comes back), the proxy and a control API that creates a fake mail world per test. A warm-up page load before the first test keeps the first test from paying Vite's cold compile (about 70 s).

### 26.5 Remote images

Blocked by default. The reader shows a banner with "Load images" (this message only) and "Always load from <address>" (adds the sender to the synced `image_senders` setting). The sanitiser leaves `src` as `data-blocked-src`; the iframe gets `src` only after an allow. The test counts requests to an image server, which stay at zero until the click, and checks that no script from the message runs.

### 26.6 Findings

- **Headless Chromium on this machine randomly stops producing animation frames**; Playwright's "stable" check for a click then waits 70 to 90 s or forever (a trivial `data:` page did it too). With `--disable-gpu --disable-gpu-compositing --disable-software-rasterizer` it did not happen in 6 of 6 attempts (baseline: 0 to 1 of 6). The flags are in the test fixtures only. WebKit needed a persistent context (OPFS) and `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`; neither affects the app.
- A class name in the board's CSS (`.sp`, the splitter) silently collided with a new pane's own; the pane rendered one pixel wide. The pane styles are scoped now and the collision is covered by the search screenshot in the checks.
- Svelte 5 gives a component's props as read-only proxies: changing a tab's props from inside a pane throws `ownership_invalid_mutation`, so panes ask the layout (`layout.set`); and after a pane closes its own tab, anything it reads from the tab is null, so panes copy what they need first.
- Timings from the test runs (a development machine, fake servers on 127.0.0.1, not a latency budget): sign-up to the account being accepted 0.2 to 0.3 s after the form is submitted; first inbox row on screen 0.8 s after that (30 messages, the account probe, the first sync and the window filling); the scroll-back test (620 messages, sign-in to the oldest row) 3.5 to 4.7 s of test time; the whole Chromium suite of 15 tests 1.4 min and WebKit's 1.6 min.

### 26.7 Known gaps (M2)

1. Not built, because there is no board for it or no backend: sign-up and sign-in screens (a plain one exists), the toggle between conversation and message lists (palette command only), account management beyond sync, remove and password, the whole-mailbox opt-in with size estimate, labels (app-side only and not assignable), attachments beyond download links, Appearance and Notifications settings, empty-state art.
2. On the boards, not built: Rules (no engine), Snippets (no table; the compose `; snippets` and Markdown controls), the split query language beyond the subset the search uses (no `OR`, parentheses, `list:`, `has:invite`, `label:`, `is:person`), "Hide from Inbox", "Count toward inbox zero", "Suggested from your mail", "Only bring back if nobody replies", layouts' "Use on iPad" and "Pane focus follows", keybinding presets and "Open keybindings.json", the tab menu's "Move to group" and "Pin tab" (no board for the pinned look or the group picker), drag-to-reorder of layouts, row label chips, search "Make a rule", the typed filter chips inside the search box, the iOS and iPad boards (native).
3. Real iOS Safari was not run: WebKit on Linux is the stand-in for the two-tab and OPFS behaviour.
4. Folder badges lag local writes while offline (26.1).

