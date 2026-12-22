# SPIKES: real runs

**Status of the code behind this file (phase 1a, 2026-12-15).** Sections A to H and P were produced in phases 1 and 0 by spike programs written against the first prototype hub and client engine. Phase 1a replaced that prototype with the production engine in `src/`. The spikes that still run are `spikes/a-capture-node` (the capture conformance runner, `npm run conformance:capture`), `spikes/a-capture-wasm` (`npm run spike:a:wasm`), `spikes/a-capture-swift` (`npm run spike:a:swift`) and `spikes/do-probe` (`npm run spike:do`, `npm run spike:fk`). **`spikes/b-migrations`, `cd-hub`, `hub-worker`, `prod` and `scopes` are historical**: they import the removed prototype, are excluded from the type check and have no npm script; they are kept as the record of how the numbers in this file were produced. What they covered is now covered by tests against the real engine: migrations (`tests/migrate.test.ts`, `tests/workerd.test.ts`), conflicts, rollback, the conflict log and fan-out (`tests/hub.test.ts`, `tests/client.test.ts`, `conformance/frames`), hibernation and RPC (`tests/workerd.test.ts`), import (`tests/hub.test.ts`, workerd). Phase 1a results are in sections W (the browser) and L (the Benchwarmer league) at the end of this file; they are copied from `npm run` commands (the scenario's output is condensed where marked).

Everything in this file was produced by running the code in this repository on the development machine (WSL2 Linux, Node 24, Swift 6.4.3, Chromium 156 via Playwright, wrangler 4.173.1 / local workerd). In phase 1 nothing was deployed: the Durable Object spikes ran under `wrangler dev` (local workerd). **In phase 0 (2026-12-15) a throwaway Worker `deltadb-spike-tmp` was deployed to workers.dev, used for section P below, and deleted again (confirmed through the API; see section P.9).** Sections A to H are the local runs; section P is the production runs next to the matching local runs. The outputs are the unedited program output (wrangler's banner lines removed; the worker's own address replaced by `<worker>`).

What "local workerd" does and does not prove: it runs the same SQLite-in-Durable-Object code path, the same transaction and hibernation APIs and the same Worker runtime as production, so API shape, SQL behaviour and logic bugs are real findings. It does NOT prove production latency, production limits enforcement, billing, or multi-region behaviour. Phase 0 measured the first three (section P) and found that local workerd enforces neither the CPU limit nor the 32-argument limit, and is about five times faster per rebuilt row. Billing and multi-region behaviour are still unmeasured.

| Spike | Command | Result |
|---|---|---|
| A1 capture, node:sqlite 3.53 | `npm run conformance:capture` | 22/22 vectors |
| A2 capture, SQLite WASM 3.55 in headless Chromium 156 (OPFS) with plain Drizzle | `npm run spike:a:wasm` | 10/10 checks (incl. the 22 vectors) |
| A3 capture, Swift 6.4.3 on Linux, system libsqlite3 3.46.1 | `npm run spike:a:swift` | 22/22 vectors |
| A4 capture inside Durable Object SQLite (local workerd) + SQLite feature probe | `npm run spike:do` | 22/22 vectors |
| B Drizzle migrations, lazy per-DO migration across 3 deploys, version gate | historical (`spikes/b-migrations`); now `tests/migrate.test.ts`, `tests/workerd.test.ts` | 21/21 checks then |
| C+D conflicts, rollback, conflict log (now incl. the read-policy leak fix), shape-filtered fan-out with rows entering and leaving | historical (`spikes/cd-hub`); now `tests/hub.test.ts`, `tests/client.test.ts`, `conformance/frames` | 41/41 checks local, 41/41 production then |
| E hibernation and fan-out cost | historical; now `tests/workerd.test.ts` (hibernation) | 3/3 checks plus timings then |
| F import with cursor + checksum | historical; now `tests/hub.test.ts` and `tests/workerd.test.ts` | 6/6 checks then |
| G `PRAGMA foreign_keys` inside a Durable Object | `npm run spike:fk` | measured table |
| H predicate `match()` == SQL, fuzzed | `npm run conformance:predicate` | 0 mismatches in 1500 cases (it found and fixed one bug) |
| P production (phase 0): probe, vectors, big-scope wake migration, CPU limit, FK pragma, latency, hibernation, idle sockets, scope overhead | historical (`spikes/prod/*`, `spikes/scopes/*`; the Worker is deleted), `spikes/a-capture-swift/scopes.sh` still runs | section P |
| W web client, one owner for many tabs, in Chromium and WebKit | `npm run test:browser`, `npm run test:browser:webkit` | section W: 9/9 and 9/9 |
| L Benchwarmer league tables, rules, generator, scenario; hub in real workerd | `npm run example:league`, `npm test`, `npm run test:workerd` | section L |
| M windows over a mail proving ground (200,000 synthetic messages), hub in real workerd, Chromium and WebKit | `npm run example:mail`, `node --experimental-transform-types --no-warnings examples/mail-proving-ground/measure.ts [messages] [chromium or webkit]`, `tests/windows.test.ts` | section M |

Not run and therefore not claimed: Apple-platform SQLite behaviour (iOS/macOS), a real iPhone/Safari (WebKit on Linux is not Safari; section W lists what that leaves open), billing, a Swift sync client (Swift runs only the capture vectors; the sync engine exists in TypeScript only), windows/limit shapes, sustained load, the over-budget migration path on a deployed Worker (run in local workerd only).

## Bugs the spikes found in my own design (all fixed, kept here because they are the value of running it)

1. NOT with NULLs: the predicate evaluator used by the hub for routing (`match`, two-valued) and the SQL used for snapshots (three-valued) disagreed for `not`. The fuzz in spike H found 75 mismatches in 1500 cases. Fix: `NOT COALESCE(x, 0)`. Without the fuzz, a manager would have received rows in a snapshot that the live diff stream would later drop (or the reverse).
2. `PRAGMA foreign_keys = OFF` is silently ignored in a Durable Object once the event has written anything (spike G). The first version of the migration code lost every child row of a rebuilt parent table (`ON DELETE CASCADE` fired during Drizzle's `DROP TABLE`), and after fixing that, the pragma stayed OFF for the life of the object because switching it back ON is ignored after the migration's own writes. Both are fixed (OFF first, `ensureFk()` at the start of every later event); spike B now asserts that the children survive and that foreign keys are ON again afterwards.
3. A partial replica cannot enforce foreign keys (the parent may not be in the slice): the first client engine crashed applying a snapshot on the first run. Clients now run with `foreign_keys=OFF`; the server enforces.
4. The rebase logic (server-confirmed image + replay of pending writes) lost the confirmed image when a server diff arrived for a row with a pending write. Added `_dd_conf` (confirmed image per pending row).
5. Wrong test actor (a manager editing another team's row) was caught as a `policy` rejection by the server, which is the product working; noted because it also demonstrates that the conflict log records policy rejections.

## A1. Capture in node:sqlite

```
node:sqlite 3.53.4
PASS  insert-emits-full-row
PASS  update-emits-only-changed-columns-and-base
PASS  update-to-same-value-emits-nothing
PASS  two-updates-one-txn-coalesce-keep-first-base
PASS  update-then-revert-in-one-txn-emits-nothing
PASS  insert-then-update-one-txn-is-one-insert
PASS  insert-then-delete-one-txn-emits-nothing
PASS  delete-emits-op-with-base
PASS  delete-then-insert-same-key-is-an-update
PASS  multi-table-txn-keeps-statement-order
PASS  bench-a-player-is-one-update
PASS  two-txns-are-two-batches
PASS  wide-table-40-columns-update-one
PASS  wide-table-40-columns-insert-full-image
PASS  null-transitions-and-unicode-and-quotes
PASS  integer-primary-key-and-real-and-json-text
PASS  upsert-on-conflict-do-update-is-an-update
PASS  insert-or-replace-with-recursive-triggers
PASS  fk-cascade-delete-is-captured
PASS  capture-off-writes-nothing-to-the-journal
PASS  primary-key-update-is-refused
PASS  check-constraint-rolls-the-whole-txn-back
22/22 capture vectors passed on node:sqlite
```

## A2. Capture in real headless Chromium (SQLite WASM + OPFS, plain Drizzle)

The app code is plain Drizzle (`sqlite-proxy` driver, `db.batch([...])` mapped to one SQLite transaction). The journal is read back from the database. This also measures what capture costs.

```
Chromium 156.0.8078.4
probe: version 3.55.0 session fns exposed: 16 changeset fns: 24
PASS  sqlite-wasm: triggers + json_object + FTS5 available  SQLite 3.55.0
PASS  sqlite-wasm: session extension is compiled in AND exposed to JS (sqlite3session_*, sqlite3changeset_*, preupdate hook)
session probe: {"rc":0,"emptyBefore":1,"emptyAfter":0,"changesetBytes":43}
PASS  sqlite-wasm: a session really records writes from JS (changeset is a binary blob, no base versions, no JSON images)  43 bytes for 2 changed rows
PASS  capture vectors in Chromium (SQLite WASM): 22/22
PASS  OPFS (opfs-sahpool) database opened, fresh  {"existed":false,"logRows":0}
journal after bench swap: [{"txn":4,"ops":[{"t":"roster_entry","k":"r1","o":"u","set":{"slot":"BN"},"base":12},{"t":"roster_entry","k":"r2","o":"u","set":{"slot":"QB"},"base":13}]}]
PASS  plain Drizzle db.batch() -> ONE batch of 2 row ops with only changed columns and server bases
PASS  UNIQUE(player_id) violated locally -> error to the app, journal unchanged (instant local feedback)  SQLITE_CONSTRAINT_UNIQUE: sqlite3 result code 2067: UNIQUE constraint failed: roster_entry
PASS  read set of a query via EXPLAIN OpenRead -> tables (join, and index-only lookups)  ["roster_entry","team"] ["roster_entry"]
PASS  OPFS journal survives a page reload (offline queue is durable)  journal rows 2, reopened existing=true
bench (OPFS, 20000 rows): {"insertNoCapture":422.4,"insertWithCapture":617.6,"updateWithCapture":456.3,"coalesceAll":251.6}
PASS  capture overhead measured  insert 20000 rows: 422.4 ms without triggers, 617.6 ms with; update 20000 rows with capture 456.3 ms

10/10 browser checks passed
```

Reading the numbers: inserting 20,000 rows took 422 ms without capture triggers and 618 ms with them (+46%); the journal for those rows is then coalesced in 252 ms. The cost is per written row, not per read, and is paid only by writes that sync. Bulk local-only loads (an IMAP initial download) can switch capture off for the load (`_dd_ctl.capture = 0`), as the client engine does when applying server rows.

## A3. Capture in Swift (system SQLite, Linux)

```
Building for production...
Build complete! (0.31 secs)
Building for production...
Build complete! (0.30 secs)
warning: safeExec: signal(32, SIG_DFL) failed: Invalid argument
warning: safeExec: signal(33, SIG_DFL) failed: Invalid argument
system SQLite 3.46.1 (libsqlite3.so.0 on this machine)
compile options: FTS5=true JSON1/builtin=true SESSION=true PREUPDATE_HOOK=true THREADSAFE=THREADSAFE=1
PASS  insert-emits-full-row
PASS  update-emits-only-changed-columns-and-base
PASS  update-to-same-value-emits-nothing
PASS  two-updates-one-txn-coalesce-keep-first-base
PASS  update-then-revert-in-one-txn-emits-nothing
PASS  insert-then-update-one-txn-is-one-insert
PASS  insert-then-delete-one-txn-emits-nothing
PASS  delete-emits-op-with-base
PASS  delete-then-insert-same-key-is-an-update
PASS  multi-table-txn-keeps-statement-order
PASS  bench-a-player-is-one-update
PASS  two-txns-are-two-batches
PASS  wide-table-40-columns-update-one
PASS  wide-table-40-columns-insert-full-image
PASS  null-transitions-and-unicode-and-quotes
PASS  integer-primary-key-and-real-and-json-text
PASS  upsert-on-conflict-do-update-is-an-update
PASS  insert-or-replace-with-recursive-triggers
PASS  fk-cascade-delete-is-captured
PASS  capture-off-writes-nothing-to-the-journal
PASS  primary-key-update-is-refused
PASS  check-constraint-rolls-the-whole-txn-back
22/22 capture vectors passed on the system SQLite via Swift
```

The Swift runner executes the same `capture.sql` files and compares the produced wire ops with the same `vectors.json`. Linux system SQLite 3.46.1 here reports FTS5, SESSION and PREUPDATE_HOOK compiled in. Apple's SQLite was not tested (no Mac here); triggers and JSON1 are in every Apple SQLite since iOS 11 / macOS 10.13 as far as I know, but that is from memory and is UNVERIFIED, so the Swift package should bundle SQLite (GRDB's `SQLiteCustom`/SQLCipher-style build or the SQLite amalgamation) if the OS build proves too old, which also settles the session-extension question.

## A4. Capture inside a Durable Object, and what the DO's SQLite lets you do

```
== DO SQLite probe (workerd local) ==
sqlite_version                                       "ERROR: not authorized to use function: sqlite_version at offset 7: SQLITE_ERROR"
pragma_foreign_keys_get                              [{"foreign_keys":1}]
pragma_foreign_keys_set_on                           [{"foreign_keys":1}]
pragma_foreign_keys_set_off                          [{"foreign_keys":0}]
pragma_recursive_triggers_set                        [{"recursive_triggers":1}]
pragma_defer_foreign_keys                            "ok"
pragma_table_info                                    2
compile_options                                      "ERROR: not authorized: SQLITE_AUTH"
json_object_40_args_(20_pairs)                       "{\"k0\":0,\"k1\":1,\"k2\":2,\"k3\":3,\"k4\":4,\"k5\":5,\"k6\":6,\"k7\":7,\"k8\":8,\"k9\":9,\"k10\":10,\"k11\":11,\"k12\":12,\"k13\":13,\"k14\":14,\"k15\":15,\"k16\":16,\"k17\":17,\"k18\":18,\"k19\":19}"
json_object_32_args_(16_pairs)                       125
json_object_34_args_(17_pairs)                       134
json_set_nested_30_cols                              122
fts5                                                 1
trigger_create_and_fire                              1
sql_exec_BEGIN_refused                               "refused: To execute a transaction, please use the state.storage.transaction() or state.storage.transactionSync() APIs instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements. The JavaScript API is safer because it will automatically roll back on exceptions, and because it interacts correctly with Durable Objects' automatic atomic write coalescing."
sql_exec_SAVEPOINT_refused                           "refused: To execute a transaction, please use the state.storage.transaction() or state.storage.transactionSync() APIs instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements. The JavaScript API is safer because it will automatically roll back on exceptions, and because it interacts correctly with Durable Objects' automatic atomic write coalescing."
transactionSync_rolls_back_on_throw                  0
nested_transactionSync_inner_rollback_keeps_outer    ["a","outer"]
drop_table_drops_its_triggers                        0
bound_params_100_ok_101                              {"100":"ok","101":"refused: too many SQL variables at offset 423: SQLITE_ERROR"}
statement_over_100KB                                 "refused: statement too long at offset 423: SQLITE_TOOBIG"
databaseSize                                         45056
rowsWritten_reported                                 {"rowsRead":0,"rowsWritten":4}

== capture vectors inside Durable Objects (one fresh DO per vector) ==
PASS  insert-emits-full-row
PASS  update-emits-only-changed-columns-and-base
PASS  update-to-same-value-emits-nothing
PASS  two-updates-one-txn-coalesce-keep-first-base
PASS  update-then-revert-in-one-txn-emits-nothing
PASS  insert-then-update-one-txn-is-one-insert
PASS  insert-then-delete-one-txn-emits-nothing
PASS  delete-emits-op-with-base
PASS  delete-then-insert-same-key-is-an-update
PASS  multi-table-txn-keeps-statement-order
PASS  bench-a-player-is-one-update
PASS  two-txns-are-two-batches
PASS  wide-table-40-columns-update-one
PASS  wide-table-40-columns-insert-full-image
PASS  null-transitions-and-unicode-and-quotes
PASS  integer-primary-key-and-real-and-json-text
PASS  upsert-on-conflict-do-update-is-an-update
PASS  insert-or-replace-with-recursive-triggers
PASS  fk-cascade-delete-is-captured
PASS  capture-off-writes-nothing-to-the-journal
PASS  primary-key-update-is-refused
PASS  check-constraint-rolls-the-whole-txn-back
22/22 capture vectors passed in Durable Object SQLite
```

Notes: the documented limits of 100 bound parameters per statement and 100 KB per statement ARE enforced by local workerd (`bound_params_100_ok_101`, `statement_over_100KB`); the Drizzle ingest path must chunk multi-row inserts to floor(100 / columns) rows. `sqlite_version()` and `pragma_compile_options` are refused by the DO authorizer; triggers, FTS5, JSON, recursive triggers, `defer_foreign_keys` all work; `BEGIN`/`SAVEPOINT` through `sql.exec` are refused (use `transactionSync`). The documented 32-argument limit for SQL functions was NOT enforced locally (`json_object` with 40 arguments worked); the capture generator nests `json_set` after 15 pairs anyway, so it does not depend on the local leniency. The `fk_*` lines that used to be in this probe were order-contaminated and were replaced by spike G.

## B. Drizzle migrations: client DB, lazy per-DO migration across three deploys, version gate

Drizzle-kit generated three migrations from `spikes/b-migrations/schema/step{0,1,2}.ts` (new tables; additive `ADD COLUMN` + new table; and a CHECK constraint, which drizzle-kit implements as a full table rebuild with `PRAGMA foreign_keys=OFF`). `deltadb generate` classified them and generated capture SQL per migration. The runner then plays deploys on persisted workerd state (`--persist-to`, `--var MAX_MIGRATION:N` selects which migrations the "deployed code" knows).

```
== Drizzle output classified by `deltadb generate` ==
   0000_step0: 12 statements, compat=additive
   0001_step1: 2 statements, compat=additive
   0002_step2: 7 statements, compat=breaking (contains Drizzle's table-rebuild PRAGMA foreign_keys dance)
PASS  0001 (new table + ADD COLUMN) is classified additive, 0002 (table rebuild) breaking

== client database (node:sqlite) ==
PASS  applying the generated migrations from scratch == applying them one deploy at a time (same tables and indexes)
PASS  capture triggers exist for every synced table after the table-rebuild migration (a rebuild drops them; the capture SQL re-creates them)  32 triggers
PASS  a write after the rebuild is captured

== DEPLOY 1: server code knows migration 0 only ==
PASS  scope M1 woke and migrated 'from nothing' to 0 on first touch  {"wokeAt":1797369073153,"from":-1,"to":0,"applied":["0000_step0"],"ms":2}
PASS  old client (schema 0) syncs M1

== DEPLOY 2 (additive: new table + ADD COLUMN): old clients keep working, scope M1 migrates when touched, M2 not touched ==
PASS  M1 migrated lazily on the first connection after the deploy: 0 -> 1  {"wokeAt":1797369075227,"from":0,"to":1,"applied":["0001_step1"],"ms":2}
PASS  old client (schema 0) was ACCEPTED by the newer server and its OFFLINE write (made before the deploy) was applied
PASS  row with a column the old client does not have syncs to it: old client applies the columns it knows and ignores 'note'
PASS  row-level READ policy on the new table: commissioner holds 2 lineup_lock rows, manager of t1 only her own

== DEPLOY 3 (breaking: Drizzle rebuilds the PARENT table fantasy_team; foreign_keys=ON in Durable Objects) ==
PASS  M1 migrated 1 -> 2 on first touch (table rebuild with PRAGMA foreign_keys handled outside the transaction)  {"wokeAt":1797369077297,"from":1,"to":2,"applied":["0002_step2"],"ms":3}
PASS  child rows (roster_entry, ON DELETE CASCADE to fantasy_team) SURVIVED the parent rebuild  3 rows
PASS  PRAGMA foreign_key_check is clean after the rebuild
PASS  the new CHECK (faab_remaining >= 0) is in the rebuilt table
PASS  M2, untouched during deploy 2, migrates 0 -> 2 in one step when first touched after deploy 3 (lazy, per scope)  {"wokeAt":1797369077358,"from":0,"to":2,"applied":["0001_step1","0002_step2"],"ms":5}
PASS  server capture triggers were re-created by the migration: an ingest write after the rebuild still fans out
PASS  old client (schema 0, behind a BREAKING migration) is refused: error upgrade_required + close 4401, local data untouched  [{"code":"upgrade_required","message":"client schema 0 < required 2"}]
PASS  a client claiming a schema NEWER than the server is told 'server_behind' (retry later: the scope has not been deployed to yet)
PASS  app update: the SAME Drizzle SQL migrates the old client's local database (0 -> 2) with its pending write queue intact  {"from":0,"to":2,"applied":["0001_step1","0002_step2"],"ms":6}
PASS  after the update the queued offline write (made 2 deploys ago, under schema 0) is accepted by the schema-2 server  rejections=0
PASS  local triggers were re-created by the local migration: a write after the rebuild is captured and synced

21/21 spike B checks passed
```

## C + D. Conflicts, rollback, conflict log, shape-filtered fan-out (two to five clients against one hub DO)

Clients are the real prototype engine on node:sqlite connections, speaking the real WebSocket protocol to a Durable Object in local workerd. Principals: alice and bob (managers of team t1), carol (commissioner), dave (manager of t2, shape-filtered).

```
PASS  ingest is idempotent by key (a retried batch is not applied twice)

== initial sync ==
PASS  full-shape client holds the whole league  r1,r2,r3,r5
PASS  shape-filtered client holds only slot = 'BN' rows (r1, r3)  r1,r3
PASS  shape-filtered client holds the active-player shape (6 players)

== D: fan-out with enter / leave ==
PASS  row LEAVING the shape: r1 BN -> WR is removed from the shape-filtered client's local table  dave holds r3
PASS  the leave also removed r1's version bookkeeping (_dd_row) on that client
PASS  the same change reached the full-shape client as an update
PASS  row ENTERING the shape: r2 QB -> BN appears on the shape-filtered client with its full row
PASS  observed query (table-level invalidation) re-ran for both remote changes  2 re-runs
PASS  a commit outside the shape sends an EMPTY change frame: seq advances, no rows touched  seq 3 -> 4
PASS  ingest upsert (plain SQL, ON CONFLICT DO UPDATE) sets active=0: p3 leaves dave's active-player shape

== C: the conflict rule (default: reject if the row moved since the client read it) ==
PASS  both offline clients show their OWN optimistic value
PASS  alice's write arrived first: accepted, now the server value
PASS  bob's write arrived second: REJECTED with reason stale_base  stale_base: roster_entry/r1 changed (now v6) since you read it (v2)
PASS  bob's local row was ROLLED BACK to the confirmed server value (alice's), not to his own old value  local slot=RB
PASS  server row unchanged by the rejected write
   conflict log row as bob reads it with plain SQL: {"reason":"stale_base","user":"bob","tbl":"roster_entry","pk":"r1","base_v":2,"current_v":6,"attempted_at":1797372969945,"arrived_at":1797372969992,"arrived_seq":6,"status":"open"}
PASS  conflict log: queryable on the client like any table, with attempted_at (device) AND arrived_at/arrived_seq (server)  base v2 vs current v6
PASS  the attempted write is kept verbatim in the log
PASS  the commissioner (another client) sees the same conflict in HER local conflict table
PASS  alice (not involved) does NOT see bob's conflict row (read policy: own conflicts or commissioner)
PASS  commissioner resolves it with a plain UPDATE; bob sees status=resolved
PASS  a manager cannot edit the conflict log (policy), and that rejection is itself logged

== C: the conflict log must not leak rows the rejected writer may not read ==
PASS  rejected write on a row the writer may NOT read: the log keeps no copy of that row and no version (hub and the writer's replica)  {"current_v":null,"cur":null}
PASS  the rejection itself is still logged for her (reason + her own attempted write)
PASS  the same rejection by a principal who MAY read the row (commissioner) keeps the current row, so the log stays useful  {"id":"l2","league_id":"L1-mxp9gjas","team_id":"t2","player_id":"p3","period":1,
PASS  a writer sees only her own conflicts: bob's earlier conflicts are not in alice's replica, hers is

== C: UNIQUE constraints (declared in Drizzle): local = instant feedback, server = authority ==
PASS  UNIQUE(league, player) violated against HELD data: the local write throws at once, nothing queued  UNIQUE constraint failed: roster_entry.league_id, roster_entry.player_id
PASS  outside the held slice the local check passes: optimistic row appears
PASS  (dave, a manager, may not insert roster rows at all: policy rejection, rolled back)
PASS  commissioner with a BENCH-only slice: local UNIQUE(league, player) cannot see r5 (QB/IR elsewhere): optimistic insert shown
PASS  server repeats the constraint and is authoritative: rejected with reason 'unique', optimistic row rolled back  roster_entry.league_id, roster_entry.player_id: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)

== C: draft pick race (UNIQUE + server policy + derived writes in the same commit) ==
PASS  both optimistic: each client shows its own pick 1 locally
PASS  second pick for the same slot is rejected (UNIQUE / pick already exists)  draft_pick/L1-mxp9gjas:1 already exists
PASS  bob's local table now shows ALICE's pick (rolled back to confirmed, then the diff), not his  [{"id":"L1-mxp9gjas:1","draft_id":"L1-mxp9gjas","league_id":"L1-mxp9gjas","overall":1,"round":1,"team_id":"t1","player_id":"p4","picked_by":"alice","picked_at":1797372970237}]
PASS  the accepted pick produced server-DERIVED rows in the same commit (roster entry + clock advance), fanned out as plain diffs  [{"team_id":"t1","slot":"BN"}]
PASS  drafting an already drafted player (held locally): local UNIQUE(draft, player) refuses instantly  UNIQUE constraint failed: draft_pick.draft_id, draft_pick.player_id

== offline queue with chained writes (after: references) and idempotent resend ==
PASS  two queued batches on the same row while offline
PASS  both applied in order; the second built on the first (after:), no false conflict

== final consistency ==
PASS  every full-shape client equals the server (alice, bob, carol)  ["L1-mxp9gjas:p4:BN","r1:RB","r2:BN","r3:TE","r5:IR"]
PASS  the shape-filtered client equals the server filtered by its shape  ["L1-mxp9gjas:p4","r2"]
PASS  no client has queued writes left

41/41 spike C/D checks passed
```

The printed conflict row is what a client reads with a plain `SELECT` from `dd_conflict`: `base_v` 2 vs `current_v` 6 (the row moved from commit 2 to commit 6 while bob was offline), `attempted_at` is the device clock and `arrived_at` / `arrived_seq` are the server's.

## E. Hibernation and fan-out cost (local)

```
== 1. hibernation ==
   idle for 20 s with the socket open (workerd hibernates a DO with only hibernatable sockets after about 10 s) ...
PASS  a diff reaches a client whose socket sat through an idle period
PASS  the object was re-created in between (wokeAt changed): sockets, subscriptions and the version gate came back from the socket attachment  wokeAt 1797368993152 -> 1797369013222
PASS  client write after the wake is accepted

== 2. fan-out ==
    10 clients: write -> every client holds the diff in 11 ms (one commit, 10 socket sends)
        20 sequential round-trip commits (write, ack) with 10 listeners: 11.9 ms each
    50 clients: write -> every client holds the diff in 23 ms (one commit, 50 socket sends)
        20 sequential round-trip commits (write, ack) with 50 listeners: 22.7 ms each
   100 clients: write -> every client holds the diff in 33 ms (one commit, 100 socket sends)
        20 sequential round-trip commits (write, ack) with 100 listeners: 35.6 ms each

3/3 hibernation checks passed
```

The hub frames are plain JSON; cost per commit is a membership check per socket per changed row plus one `send`. 100 sockets: 33 ms from the write to every client having applied the diff, in one process on one machine including the client-side SQLite work for 100 clients, so most of that is the test harness. It says the design has no hidden quadratic. It is not a production number.

## F. Import with cursor and checksum

```
imported 6000 rows, then the importer "crashes" and a new run starts from the stored cursor
PASS  a replayed (already applied) batch is a no-op
PASS  the server's stored cursor tells the importer where to resume  cursor=6000
PASS  count matches the source  12000 of 12000
PASS  checksum (order independent, over every column) matches the source  e303c087ef08cf2b vs e303c087ef08cf2b
   12000 rows in 1.4 s = 8662 rows/s over local HTTP in batches of 500
PASS  a new client receives the imported rows it subscribes to as a snapshot (shape: active = 1)  9600 rows in 790 ms
PASS  sample row equal to source row  {"id":"p00006","name":"Player 6 é中 \"q\"","positions":"[\"WR\"]","pro_team_id":"T6","active":1,"adp":null}

6/6 import checks passed
```

## G. `PRAGMA foreign_keys` in a Durable Object

Each row wakes the object from persisted storage in a fresh wrangler process (as after a deploy), runs one statement, then `PRAGMA foreign_keys = OFF`:

```
statement run earlier in the same event -> value of foreign_keys after PRAGMA foreign_keys = OFF (it started at 1)
  none                   OFF took effect
  select                 OFF took effect
  create_if_not_exists   IGNORED (still ON)
  insert_or_ignore       IGNORED (still ON)
  update                 IGNORED (still ON)
```

## H. Predicate parity

```
PASS  predicate match() == SQL on 1500 random expressions x 40 rows (0 mismatches); wrote vectors.json (200 cases)
```

## P. Phase 0: the same spikes against a deployed Worker, and what only production can show

Setup: one Worker `deltadb-spike-tmp` on workers.dev only (no routes, no custom domains, no D1/R2/KV), the same hub class plus a probe Durable Object, every endpoint behind a random test key, fake generated data only. The local counterpart is the same combined Worker under `wrangler dev` with `--persist-to` (so a "deploy" is a restart with a higher `MAX_MIGRATION`). Commands: `HUB_URL=<worker> HUB_KEY=<key> node ... spikes/prod/phase-a.ts` (and `phase-b.ts`, `idle.ts`, `latency.ts`, `spikes/cd-hub/run.ts`, `spikes/cd-hub/hibernate-bench.ts`, `spikes/scopes/run.ts`). The plan was inferred to be Workers Paid (a deploy with `limits.cpu_ms = 120000` was accepted; the API token could not read the subscription).

### P.1 SQLite inside a production Durable Object (probe)

```
sqlite_version                                       "ERROR: not authorized to use function: sqlite_version at offset 7: SQLITE_ERROR"
pragma_foreign_keys_get                              [{"foreign_keys":1}]
pragma_foreign_keys_set_on                           [{"foreign_keys":1}]
pragma_foreign_keys_set_off                          [{"foreign_keys":0}]
pragma_recursive_triggers_set                        [{"recursive_triggers":1}]
pragma_defer_foreign_keys                            "ok"
pragma_table_info                                    2
compile_options                                      "ERROR: not authorized: SQLITE_AUTH"
json_object_40_args_(20_pairs)                       "{\"k0\":0,\"k1\":1,\"k2\":2,\"k3\":3,\"k4\":4,\"k5\":5,\"k6\":6,\"k7\":7,\"k8\":8,\"k9\":9,\"k10 ...
json_object_32_args_(16_pairs)                       125
json_object_34_args_(17_pairs)                       134
json_set_nested_30_cols                              122
fts5                                                 1
trigger_create_and_fire                              1
sql_exec_BEGIN_refused                               "refused: To execute a transaction, please use the state.storage.transaction() or state.storage.t ...
sql_exec_SAVEPOINT_refused                           "refused: To execute a transaction, please use the state.storage.transaction() or state.storage.t ...
transactionSync_rolls_back_on_throw                  0
nested_transactionSync_inner_rollback_keeps_outer    ["a","outer"]
drop_table_drops_its_triggers                        0
bound_params_100_ok_101                              {"100":"ok","101":"refused: too many SQL variables at offset 423: SQLITE_ERROR"}
row_and_string_sizes                                 {"2 MB":"ok","7.5 MB":"ok","8.5 MB":"refused: string or blob too big: SQLITE_TOOBIG"}
sql_function_args_32_vs_40                           {"32 args":"ok","34 args":"ok","40 args":"ok","64 args":"ok"}
statement_over_100KB                                 "refused: statement too long: SQLITE_TOOBIG"
databaseSize                                         9568256
rowsWritten_reported                                 {"rowsRead":0,"rowsWritten":4}
```

Differences from local workerd: none for these probes except the 32-argument function limit, which is not enforced in either (a 64-argument `json_object` worked), and `sqlite_version()` and `pragma_compile_options` are not authorized in production (as locally).

### P.2 Conformance vectors in production Durable Objects

```
PASS  insert-emits-full-row
PASS  update-emits-only-changed-columns-and-base
PASS  update-to-same-value-emits-nothing
PASS  two-updates-one-txn-coalesce-keep-first-base
PASS  update-then-revert-in-one-txn-emits-nothing
PASS  insert-then-update-one-txn-is-one-insert
PASS  insert-then-delete-one-txn-emits-nothing
PASS  delete-emits-op-with-base
PASS  delete-then-insert-same-key-is-an-update
PASS  multi-table-txn-keeps-statement-order
PASS  bench-a-player-is-one-update
PASS  two-txns-are-two-batches
PASS  wide-table-40-columns-update-one
PASS  wide-table-40-columns-insert-full-image
PASS  null-transitions-and-unicode-and-quotes
PASS  integer-primary-key-and-real-and-json-text
PASS  upsert-on-conflict-do-update-is-an-update
PASS  insert-or-replace-with-recursive-triggers
PASS  fk-cascade-delete-is-captured
PASS  capture-off-writes-nothing-to-the-journal
PASS  primary-key-update-is-refused
PASS  check-constraint-rolls-the-whole-txn-back
22/22 capture vectors passed in production Durable Object SQLite
```

### P.3 Big-scope migration on wake (production, then local), and the foreign-key pragma after a deploy

Production (`MAX_MIGRATION` raised 1 to 3 by a deploy, then the first request to each scope):

```
== warm round-trip baseline to a scope that is already awake (HTTP info call from this machine) ==
   median 80 ms (min 49, max 309); the wake below is measured as cold request time minus this

== the first request after the deploy wakes each scope and runs its lazy migration inside blockConcurrencyWhile ==
   PM2-mxp8dvh6                 0 player rows: first request    119 ms  (migrations applied: 0002_step2, 0003_step3; the scope's own clock reads 0 ms because Date.now() does not advance during synchronous code in a Worker)
   BIG100k-mxp8dvh6        100000 player rows: first request    505 ms  (migrations applied: 0002_step2, 0003_step3; the scope's own clock reads 0 ms because Date.now() does not advance during synchronous code in a Worker)
   BIG300k-mxp8dvh6        300000 player rows: first request   1425 ms  (migrations applied: 0002_step2, 0003_step3; the scope's own clock reads 0 ms because Date.now() does not advance during synchronous code in a Worker)
   => 100000 rows: migration cost about 425 ms over a warm round trip
   => 300000 rows: migration cost about 1345 ms over a warm round trip
PASS  100k-row table rebuilt on wake inside blockConcurrencyWhile (well under the 30 s limit)  505 ms
PASS  every row survived the rebuild  100000
PASS  the rebuilt table has the new CHECK and the index was recreated
PASS  foreign_keys is ON again after the migration (ensureFk at the start of the next event)
PASS  capture triggers for the rebuilt table exist again  4 triggers

== FK ON DELETE CASCADE children across the parent-table rebuild (migration 2 rebuilds fantasy_team) ==
PASS  PM1 (touched only after the deploy): migrated 1 -> 3; the 3 roster_entry children survived; foreign_key_check clean  3 children
PASS  PM2: migrated 1 -> 3; the 3 roster_entry children survived; foreign_key_check clean  3 children

== FK pragma on objects that woke from storage after the deploy (fresh instance: boot id changed) ==
   none                   start=1  after PRAGMA foreign_keys = OFF: OFF took effect   new instance: true
   select                 start=1  after PRAGMA foreign_keys = OFF: OFF took effect   new instance: true
   create_if_not_exists   start=1  after PRAGMA foreign_keys = OFF: IGNORED (still ON)   new instance: true
   insert_or_ignore       start=1  after PRAGMA foreign_keys = OFF: IGNORED (still ON)   new instance: true
   update                 start=1  after PRAGMA foreign_keys = OFF: IGNORED (still ON)   new instance: true
PASS  FK pragma behaviour in production equals local workerd for all five cases

8/8 production phase B checks passed
```

Local workerd, same script, same data, a restart standing in for the deploy:

```
== warm round-trip baseline to a scope that is already awake (HTTP info call from this machine) ==
   median 5 ms (min 4, max 53); the wake below is measured as cold request time minus this

== the first request after the deploy wakes each scope and runs its lazy migration inside blockConcurrencyWhile ==
   PM2-mxp9b30e                 0 player rows: first request     19 ms  (migrations applied: 0002_step2, 0003_step3; the scope's own clock reads 7 ms because Date.now() does not advance during synchronous code in a Worker)
   BIG100k-mxp9b30e        100000 player rows: first request     91 ms  (migrations applied: 0002_step2, 0003_step3; the scope's own clock reads 69 ms because Date.now() does not advance during synchronous code in a Worker)
   BIG300k-mxp9b30e        300000 player rows: first request    237 ms  (migrations applied: 0002_step2, 0003_step3; the scope's own clock reads 197 ms because Date.now() does not advance during synchronous code in a Worker)
   => 100000 rows: migration cost about 86 ms over a warm round trip
   => 300000 rows: migration cost about 232 ms over a warm round trip
PASS  100k-row table rebuilt on wake inside blockConcurrencyWhile (well under the 30 s limit)  91 ms
PASS  every row survived the rebuild  100000
PASS  the rebuilt table has the new CHECK and the index was recreated
PASS  foreign_keys is ON again after the migration (ensureFk at the start of the next event)
PASS  capture triggers for the rebuilt table exist again  4 triggers

== FK ON DELETE CASCADE children across the parent-table rebuild (migration 2 rebuilds fantasy_team) ==
PASS  PM1 (touched only after the deploy): migrated 1 -> 3; the 3 roster_entry children survived; foreign_key_check clean  3 children
PASS  PM2: migrated 1 -> 3; the 3 roster_entry children survived; foreign_key_check clean  3 children

== FK pragma on objects that woke from storage after the deploy (fresh instance: boot id changed) ==
   none                   start=1  after PRAGMA foreign_keys = OFF: OFF took effect   new instance: true
   select                 start=1  after PRAGMA foreign_keys = OFF: OFF took effect   new instance: true
   create_if_not_exists   start=1  after PRAGMA foreign_keys = OFF: IGNORED (still ON)   new instance: true
   insert_or_ignore       start=1  after PRAGMA foreign_keys = OFF: IGNORED (still ON)   new instance: true
   update                 start=1  after PRAGMA foreign_keys = OFF: IGNORED (still ON)   new instance: true
PASS  FK pragma behaviour in production equals local workerd for all five cases

8/8 production phase B checks passed
```

Seeding (10,000 rows per `ingest` call, capture triggers on): production 100,000 rows in 2.9 s (34,152 rows/s) and 300,000 in 9.1 s (32,973 rows/s); local 100,000 in 1.9 s (51,927 rows/s) and 300,000 in 5.5 s (54,968 rows/s).

### P.4 The CPU limit and `blockConcurrencyWhile`

```
production, default CPU limit (30 s), Probe object whose constructor (blockConcurrencyWhile) burns ~300M recursive-CTE iterations (about 50 s of CPU)
curl: set burn, reset the object (ctx.abort), then the next request wakes it:
attempt 1: {"ok":false,"error":"Durable Object exceeded its CPU time limit and was reset.","workerMs":37034}  37.30 s wall
attempt 2: {"ok":false,"error":"Durable Object exceeded its CPU time limit and was reset.","workerMs":36530}  36.74 s wall
control, same 300M iterations as a plain RPC call on another object:
{"ok":false,"error":"Durable Object exceeded its CPU time limit and was reset.","workerMs":34457}

production with limits.cpu_ms = 120000 (earlier deploy): the same wake completed after 54.9 s and 55.3 s with no reset: blockConcurrencyWhile's documented 30 s timeout did not fire for synchronous work.
local workerd (wrangler dev): the same wake completed after 40 s and 59 s: neither limit is enforced locally.
```

### P.5 Conflicts, rollback, conflict log, fan-out with entering and leaving rows, and the leak test (spike C + D against production)

41/41 (output identical to the local run in section C + D apart from generated ids); the production output is `41/41 spike C/D checks passed`. The leak test (C: the conflict log must not leak rows the rejected writer may not read) passed on both. **Mutation check:** with the fix temporarily removed (`readable = rawCur !== null`) the same test failed and printed the other team's lineup row inside the writer's log (40/41); the fix was restored.

### P.6 Write latency, real WebSocket clients, production against local

Command: `LAT_SIZES=1,10,50,100 node ... spikes/prod/latency.ts` (one writer, N listeners, all clients in one Node process on this machine, 100 timed sequential writes per size).

Production:

```
target: https://<worker>.workers.dev; 100 sequential writes per size

  1 listeners (connect + initial sync of all 2 sockets: 388 ms)
   write -> ack at writer              p50   60  p90   65  p99   74  max   74 ms
   write -> applied, median listener   p50   59  p90   64  p99   72  max   72 ms
   write -> applied, slowest listener  p50   59  p90   64  p99   72  max   72 ms

 10 listeners (connect + initial sync of all 11 sockets: 620 ms)
   write -> ack at writer              p50   60  p90   65  p99   76  max   76 ms
   write -> applied, median listener   p50   60  p90   66  p99   76  max   76 ms
   write -> applied, slowest listener  p50   63  p90   73  p99  265  max  265 ms

 50 listeners (connect + initial sync of all 51 sockets: 1773 ms)
   write -> ack at writer              p50   68  p90   81  p99  115  max  115 ms
   write -> applied, median listener   p50   69  p90   75  p99   85  max   85 ms
   write -> applied, slowest listener  p50   75  p90   90  p99  280  max  280 ms

100 listeners (connect + initial sync of all 101 sockets: 3400 ms)
   write -> ack at writer              p50   89  p90  102  p99  116  max  116 ms
   write -> applied, median listener   p50   78  p90   85  p99  106  max  106 ms
   write -> applied, slowest listener  p50   90  p90  132  p99  301  max  301 ms
```

Local workerd (combined worker, same script):

```
target: http://127.0.0.1:8820; 100 sequential writes per size

  1 listeners (connect + initial sync of all 2 sockets: 11 ms)
   write -> ack at writer              p50    2  p90    2  p99    5  max    5 ms
   write -> applied, median listener   p50    1  p90    2  p99    4  max    4 ms
   write -> applied, slowest listener  p50    1  p90    2  p99    4  max    4 ms

 10 listeners (connect + initial sync of all 11 sockets: 33 ms)
   write -> ack at writer              p50    4  p90    4  p99    8  max    8 ms
   write -> applied, median listener   p50    3  p90    3  p99    7  max    7 ms
   write -> applied, slowest listener  p50    4  p90    4  p99    8  max    8 ms

 50 listeners (connect + initial sync of all 51 sockets: 155 ms)
   write -> ack at writer              p50   13  p90   21  p99   25  max   25 ms
   write -> applied, median listener   p50    8  p90    9  p99   19  max   19 ms
   write -> applied, slowest listener  p50   12  p90   22  p99   25  max   25 ms

100 listeners (connect + initial sync of all 101 sockets: 260 ms)
   write -> ack at writer              p50   23  p90   27  p99   51  max   51 ms
   write -> applied, median listener   p50   15  p90   17  p99   40  max   40 ms
   write -> applied, slowest listener  p50   23  p90   27  p99   50  max   50 ms
```

### P.7 Hibernation and fan-out (spike E), production then local

Production:

```
== 1. hibernation ==
   idle for 20 s with the socket open (workerd hibernates a DO with only hibernatable sockets after about 10 s) ...
PASS  a diff reaches a client whose socket sat through an idle period
PASS  the object was re-created in between (wokeAt changed): sockets, subscriptions and the version gate came back from the socket attachment  wokeAt 1797372563909 -> 1797372584541
PASS  client write after the wake is accepted

== 2. fan-out ==
    10 clients: write -> every client holds the diff in 73 ms (one commit, 10 socket sends)
        20 sequential round-trip commits (write, ack) with 10 listeners: 63.0 ms each
    50 clients: write -> every client holds the diff in 96 ms (one commit, 50 socket sends)
        20 sequential round-trip commits (write, ack) with 50 listeners: 76.8 ms each
   100 clients: write -> every client holds the diff in 105 ms (one commit, 100 socket sends)
        20 sequential round-trip commits (write, ack) with 100 listeners: 95.2 ms each

3/3 hibernation checks passed
```

Local:

```
== 1. hibernation ==
   idle for 20 s with the socket open (workerd hibernates a DO with only hibernatable sockets after about 10 s) ...
PASS  a diff reaches a client whose socket sat through an idle period
PASS  the object was re-created in between (wokeAt changed): sockets, subscriptions and the version gate came back from the socket attachment  wokeAt 1797372598042 -> 1797372618096
PASS  client write after the wake is accepted

== 2. fan-out ==
    10 clients: write -> every client holds the diff in 11 ms (one commit, 10 socket sends)
        20 sequential round-trip commits (write, ack) with 10 listeners: 10.5 ms each
    50 clients: write -> every client holds the diff in 21 ms (one commit, 50 socket sends)
        20 sequential round-trip commits (write, ack) with 50 listeners: 20.3 ms each
   100 clients: write -> every client holds the diff in 35 ms (one commit, 100 socket sends)
        20 sequential round-trip commits (write, ack) with 100 listeners: 31.0 ms each

3/3 hibernation checks passed
```

Idle socket survival over 36 minutes (`spikes/prod/idle.ts`: six sockets to one scope, three silent and three sending a 30 s `ping`; at 1, 5, 10, 20, 30 and 36 minutes an `ingest` change is made and every socket must receive it; the hub's `wokeAt` shows whether the object was evicted in between; at the end a client write must be acknowledged):

```
2026-12-15T21:54:39.505Z  connected 6 sockets (3 silent, 3 with a 30 s ping); hub reports sockets=6, wokeAt=1797371678671
2026-12-15T21:55:40.245Z  t=1 min: diff delivered to 6/6 sockets (ms after ingest: 117,117,117,117,117,117); hub sockets=6; object re-created (hibernated and woken) since the previous checkpoint: true; wokeAt=1797371739805
PASS  t=1 min: every socket still receives diffs
2026-12-15T21:59:40.343Z  t=5 min: diff delivered to 6/6 sockets (ms after ingest: 108,108,108,108,108,108); hub sockets=6; object re-created (hibernated and woken) since the previous checkpoint: true; wokeAt=1797371979832
PASS  t=5 min: every socket still receives diffs
2026-12-15T22:04:40.336Z  t=10 min: diff delivered to 6/6 sockets (ms after ingest: 152,152,152,152,152,152); hub sockets=6; object re-created (hibernated and woken) since the previous checkpoint: true; wokeAt=1797372279858
PASS  t=10 min: every socket still receives diffs
2026-12-15T22:14:40.127Z  t=20 min: diff delivered to 6/6 sockets (ms after ingest: 144,144,144,144,144,144); hub sockets=6; object re-created (hibernated and woken) since the previous checkpoint: true; wokeAt=1797372879722
PASS  t=20 min: every socket still receives diffs
2026-12-15T22:24:40.156Z  t=30 min: diff delivered to 6/6 sockets (ms after ingest: 110,110,110,110,110,110); hub sockets=6; object re-created (hibernated and woken) since the previous checkpoint: true; wokeAt=1797373479778
PASS  t=30 min: every socket still receives diffs
2026-12-15T22:30:40.126Z  t=36 min: diff delivered to 6/6 sockets (ms after ingest: 109,109,98,109,109,98); hub sockets=6; object re-created (hibernated and woken) since the previous checkpoint: true; wokeAt=1797373839840
PASS  t=36 min: every socket still receives diffs
PASS  no socket was closed by the platform during the whole run (silent or pinged)
2026-12-15T22:30:40.126Z  pongs received: 72,72,72 (expected about 72 each)
PASS  a client write after the long idle is acknowledged  0 ms

8/8 idle survival checks passed
```

### P.8 Per-scope overhead

Web (headless Chromium 156, SQLite WASM 3.55, OPFS sahpool; fake scopes of about 2,300 rows; medians of three fresh browsers; `renderer MB` is the page + worker + WASM resident memory after a forced garbage collection):

Local hub:

```
hub: local workerd; per scope about 2,300 rows (2,000 players held by a shape + 300 roster rows + 12 teams); medians of 3 fresh browsers; MB are deltas of the browser we started (renderer = page + worker + SQLite WASM)
{"config":"1 scope(s)","openMsEach":155,"coldLiveMs":152,"rows":2312,"kb":327,"rendererMBBeforeGc":48,"rendererMB":43,"allMB":49,"sockets":1,"files":21,"wasmHeapMB":8,"poolCapacity":6,"poolFiles":1,"filesDuringWrite":2,"warmOpenMs":24,"warmLiveMs":19,"warmMode":"delta","warmDeltaRows":0,"warmExisted":true}
{"config":"3 scope(s)","openMsEach":138,"coldLiveMs":368,"rows":2312,"kb":327,"rendererMBBeforeGc":82,"rendererMB":63,"allMB":70,"sockets":3,"files":29,"wasmHeapMB":8,"poolCapacity":6,"poolFiles":3,"filesDuringWrite":4,"warmOpenMs":32,"warmLiveMs":43,"warmMode":"delta","warmDeltaRows":0,"warmExisted":true}
{"config":"10 scope(s)","openMsEach":132,"coldLiveMs":1064,"rows":2312,"kb":327,"rendererMBBeforeGc":158,"rendererMB":125,"allMB":136,"sockets":10,"files":65,"wasmHeapMB":9.6,"poolCapacity":14,"poolFiles":10,"filesDuringWrite":11,"warmOpenMs":55,"warmLiveMs":128,"warmMode":"delta","warmDeltaRows":0,"warmExisted":true}
{"config":"ONE db, 10x rows","openMs":147,"rendererMB":68,"allMB":71,"sockets":0,"files":17,"wasmHeapMB":8,"poolCapacity":6}
```

Deployed Worker as the hub:

```
hub: deployed throwaway Worker (workers.dev); per scope about 2,300 rows (2,000 players held by a shape + 300 roster rows + 12 teams); medians of 3 fresh browsers; MB are deltas of the browser we started (renderer = page + worker + SQLite WASM)
{"config":"1 scope(s)","openMsEach":164,"coldLiveMs":446,"rows":2312,"kb":327,"rendererMBBeforeGc":47,"rendererMB":43,"allMB":55,"sockets":1,"files":23,"wasmHeapMB":8,"poolCapacity":6,"poolFiles":1,"filesDuringWrite":2,"warmOpenMs":21,"warmLiveMs":204,"warmMode":"delta","warmDeltaRows":0,"warmExisted":true}
{"config":"3 scope(s)","openMsEach":142,"coldLiveMs":821,"rows":2312,"kb":327,"rendererMBBeforeGc":81,"rendererMB":61,"allMB":74,"sockets":3,"files":31,"wasmHeapMB":8,"poolCapacity":6,"poolFiles":3,"filesDuringWrite":4,"warmOpenMs":30,"warmLiveMs":527,"warmMode":"delta","warmDeltaRows":0,"warmExisted":true}
{"config":"10 scope(s)","openMsEach":130,"coldLiveMs":1510,"rows":2312,"kb":327,"rendererMBBeforeGc":145,"rendererMB":112,"allMB":129,"sockets":10,"files":67,"wasmHeapMB":9.6,"poolCapacity":14,"poolFiles":10,"filesDuringWrite":11,"warmOpenMs":52,"warmLiveMs":1165,"warmMode":"delta","warmDeltaRows":0,"warmExisted":true}
{"config":"ONE db, 10x rows","openMs":146,"rendererMB":69,"allMB":72,"sockets":0,"files":17,"wasmHeapMB":8,"poolCapacity":6}
```

Browsers open WebSockets to one host one at a time (time in ms until each of 10 sockets fired `open`, three runs each):

```
Chromium, 10 sockets, ms until each open event: [239,556,572,779,855,965,1057,1154,1398,1422]
Chromium, 10 sockets, ms until each open event: [481,519,637,774,876,1025,1030,1217,1227,1420]
Chromium, 10 sockets, ms until each open event: [129,330,423,622,638,863,884,1128,1139,1268]
Node (undici), 10 sockets, ms until each open event: [277,278,291,408,410,427,536,552,556,570]
Node (undici), 10 sockets, ms until each open event: [244,270,327,328,340,391,415,440,496,505]
Node (undici), 10 sockets, ms until each open event: [187,263,311,324,400,433,448,462,509,510]
```

Two tabs on one origin and one sahpool:

```
tab A init: {"ok":true,"capacity":6}
tab B init while A holds the pool: {"ok":false,"error":"Failed to execute 'createSyncAccessHandle' on 'FileSystemFileHandle': Access Handles cannot be created if there is another open Access Handl"}
tab B init 3 s after A closed: {"ok":false,"error":"Failed to execute 'createSyncAccessHandle' on 'FileSystemFileHandle': Access Handles cannot be created if there is another open Access Handl"}
```

Native (Swift 6.4.3, system SQLite 3.46.1, Linux; one fresh process per configuration; memory is process RSS):

```
system SQLite 3.46.1; rows per scope: 2,000 players held (as in the web spike, 2,000 + 300 roster + 12 teams)
config                open+migrate ms (each)  load ms (each)  RSS after (MB)  RSS delta (MB)  per scope (MB)  open fds  sqlite cache (KB, all conns)
1 scope file(s)       6.6                     4.6             22.4            2.0             1.98            1         307
3 scope file(s)       8.0                     6.2             23.7            3.3             1.09            3         921
10 scope file(s)      7.3                     5.5             28.0            7.6             0.76            10        3070
ONE db, 10x the rows  6.7                     50.1            23.8            3.4             3.36            1         1611
```

### P.9 Cleanup and confirmation

Before the first deploy the account held 13 Workers of other projects and two Durable Object namespaces of other projects. Nothing else was touched.

1. Last deploy: a stub Worker with a `deleted_classes: ["LeagueHub", "Probe"]` migration (tag v2), which drops both Durable Object classes and their data. API afterwards: the Durable Object namespace list was exactly the two of the other projects (both of the spike's namespaces gone).
2. `wrangler delete --name deltadb-spike-tmp --force`: "Successfully deleted deltadb-spike-tmp".
3. API check afterwards (`GET /workers/scripts`, `GET /workers/durable_objects/namespaces`): 13 Workers, the same names as before, no `deltadb-spike-tmp`; the two namespaces unchanged; `GET /workers/scripts/deltadb-spike-tmp` answers HTTP 404; the workers.dev address answers 404.
4. The random test key was deleted from disk; the local `wrangler dev` processes (ports 8820 and 8821) were stopped; no browser or workerd process of this project is left running.

## W. Phase 1a: the browser client, Chromium and WebKit

Machine: WSL2 Linux, Node 24, Playwright 1.66: Chromium 156.0.8078.4 and WebKit 27.2 (the WPE build Playwright ships for Linux; not Safari, not iOS). Each test starts a real hub (the engine's `DeltaHub` as a Durable Object under `wrangler dev`, local workerd) and loads a page, served from a small local HTTP server, that runs `openDeltaWeb` with an owner Worker that holds SQLite WASM 3.55 on OPFS (`opfs-sahpool`). Output of the two commands on 2026-12-15 (test names and times copied, the progress lines left out):

```
$ npm run test:browser
  chromium 156.0.8078.4
  ✔ capabilities: Web Locks, BroadcastChannel, OPFS and a module Worker are all there (467 ms)
  ✔ one tab: Drizzle writes go to SQLite WASM on OPFS, show up locally at once and reach the hub (634 ms)
  ✔ data and the offline write queue survive closing and reopening the page (OPFS), then sync when the hub is reachable (1380 ms)
  ✔ two tabs: one leader holds the database and the only socket, the follower reads, writes and observes through it (643 ms)
  ✔ failover: the leader tab closes, a follower takes over the same OPFS files, re-attaches its scope and observer, nothing is lost (760 ms)
  ✔ a hidden leader hands the database to a visible tab (what a suspended iOS tab needs), and takes part again when shown (943 ms)
  ✔ pre-sized pool: more scopes than may be open at once cycle through without SQLITE_CANTOPEN, and evicted scopes come back from OPFS (1253 ms)
  ✔ a leader told the page is being frozen gives the database up first; after resume it queues again (1137 ms)
    (lock stolen 5375 ms after the leader froze)
  ✔ a leader whose page is unresponsive (main thread blocked, lock still held) is replaced by stealing the lock, and steps down when it wakes (12907 ms)
ℹ tests 9  pass 9  fail 0

$ npm run test:browser:webkit
  webkit 27.2
  (the same nine tests: 9 pass, 0 fail; lock stolen 5481 ms after the leader froze; total 23.5 s)
```

Findings that shaped the design (all MEASURED in these runs or in the probes that preceded them):

1. **SharedWorker cannot be the database owner.** `createSyncAccessHandle` is not exposed in a SharedWorker in Chromium, and fails with `InvalidStateError` in WebKit. A dedicated Worker is the only place SQLite WASM's synchronous OPFS VFS works. Hence: Web Locks leader, one dedicated Worker, other tabs through a `BroadcastChannel` (DESIGN 17.1).
2. **WebKit needs a persistent browser context for OPFS sync handles** (sync access handles were not usable without it). The tests use `launchPersistentContext` with a temporary user-data directory (a non-persistent context is not used).
3. **WebKit on Linux closes the whole context when its last page closes.** Tests keep an anchor page open and close every other page between tests.
4. **`page.close({ runBeforeUnload: true })` leaves a WebKit page alive**: a zombie that still holds the Web Lock and the OPFS handles, so the failover test hung for 30 s until it used plain `page.close()`.
5. **The DevTools command that freezes a page (`Emulation.setWebLifecycleState`) does not fire `freeze` events in Chromium headless**, and WebKit has nothing like it. The freeze and resume tests dispatch synthetic `freeze` and `resume` events, which proves the code path, not that iOS sends them.
6. **Lock steal works in both engines**: a leader whose main thread is blocked (the lock stays held) is replaced after about 5.4 to 5.5 s with the test's `staleMs: 2500` (heartbeat lost, then a ping not answered for 2.5 s, then `steal: true`), and the old leader, when it wakes, learns it lost the lock and stops using the database.
7. **Pool sizing**: capacity `maxActive * 2 + 4` slots reserved at open; 9 scopes cycled through `maxActive: 3` with no `SQLITE_CANTOPEN`, evicted scopes reopened from OPFS with their rows and cursors.
8. **Offline writes survive a reload** (OPFS) and sync afterwards; two tabs show one leader and one socket; the follower's reads, writes and observers go through the leader and survive a leader change.

What this does NOT show about real iOS Safari (also DESIGN 17.1): storage quotas and eviction under pressure, ITP's seven-day cap on script-writable storage for a site the user has not used, private-browsing OPFS behaviour, real background-tab suspension (whether iOS delivers any `freeze` or `pagehide` event before it suspends a tab is UNVERIFIED; the design covers the case with no event by hand-over after 2 s hidden and by stealing after `staleMs`), bfcache restore in real Safari, memory limits of an iOS content process, WebSocket behaviour across network changes. A short manual script on a real iPhone closes them.

Environment note for repeating the WebKit run on this machine: Playwright's WebKit needs system libraries that `playwright install webkit --with-deps` normally installs (needs sudo). Here the missing libraries were extracted from Ubuntu .deb files into a scratch directory and linked into Playwright's WebKit folder, and `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1` is set by the npm script. On a normal CI image use `npx playwright install webkit --with-deps`.

## L. Phase 1a: the Benchwarmer league as the proving ground

All data is synthetic (`examples/benchwarmer-league/generate.ts`, seeded); no real Benchwarmer data was read or exported and no database was contacted; only the Postgres schema source was read, to port it.

```
$ npm test
ℹ tests 84  pass 84  fail 0     (hub 23, client 18, migrations 9, scopes 4, Benchwarmer league 7, frame vectors 23)

$ node --test tests/benchwarmer.test.ts          (the scale test prints)
  league: 1148 rows in 18 tables (12 teams x 16 rounds, 400 players, 14 weeks, 8 of them played)
  import 27 ms; cold sync of the opened league (192 roster rows, 1 week): 10 ms, 93 KiB; every slice: 18 ms, 180 KiB

$ npm run example:league                          (a four-team league night; each step asserts; CONDENSED here, the program prints one line per assertion)
  1. Opening the league: 4 devices synced; league_secret and league_invite are server-only (subscription refused: not_synced)
  2. The draft: out-of-turn, not-your-team, not-live, not-commissioner picks are refused and rolled back; a duplicate pick is refused by the device's own UNIQUE constraint;
     the hub's onWrite hook adds the roster entry, moves the clock and completes the draft (league to inseason, draft_complete logged)
  3. Bench and start: lineup moves, a same-player offline edit from two devices (roster_entry is last-write-wins: both apply, no conflict), non-owner and column-limited edits refused,
     commissioner override leaves a lineup_commish row, a move after kickoff is refused
  4. Two managers, one free agent: first to arrive owns the player, the other is refused (unique) and rolled back;
     a trade accepted while withdrawn offline: the withdrawal is refused (stale_base)
  5. Offline on a plane: 3 changes shown at once, 3 batches queued; on landing two applied, the third (player locked meanwhile) refused and rolled back
  6. The commissioner reviews the conflict log: 10 entries (u2:5 u3:2 u4:3); the trade conflict: base v29, current v30; a manager cannot resolve their own entry
6 steps, all assertions held
```

In real Durable Objects (`tests/workerd.test.ts`, `wrangler dev`): the same league tables as `LeagueHub` and `UserHub` classes: members only (a stranger and a missing header get HTTP 401), the draft pick hook runs on the hub, managers see each other's picks. All 9 workerd tests passed (26 s):

```
$ npm run test:workerd
  ✔ two clients sync over real WebSockets: write, fan-out, offline queue, conflict log (116 ms)
  ✔ hibernation: sockets idle long enough for the object to be evicted still receive changes, with and without pings (14122 ms)
  ✔ RPC for trusted Workers: ingest is idempotent by key, import resumes by cursor and verifies by checksum, export pages (143 ms)
  ✔ foreign keys are enforced in every event, and a rejected FK violation is classified (52 ms)
  ✔ disconnectUser closes that user's sockets; the client reconnects on its own (43 ms)
  ✔ unauthorised upgrade is refused with 401 (37 ms)
  ✔ the Benchwarmer league as real Durable Objects: members only, the draft pick hook runs on the hub, managers see each other's picks (154 ms)
  ✔ a redeploy with a table-rebuild migration migrates the sleeping object on its next wake without losing child rows (4363 ms)
  ✔ a migration over the budget is refused (503 for sockets, RPC writes throw) and finished by the chunked path (4431 ms)
ℹ tests 9  pass 9  fail 0
```

Conformance, same session (`npm run conformance`): capture 22/22 on node:sqlite 3.53.4 (22/22 in Swift on system SQLite 3.46.1 and 10/10 browser checks of the WASM spike were run earlier in the phase), predicate fuzz 1,500 random expressions x 40 rows with 0 mismatches (200 vectors written), frame transcripts 23/23 (12 client, 10 hub, 1 freshness check). Mutating an expectation in a vector makes the runner fail, which was checked by hand for client and hub vectors.

What the league port found: all 36 league tables port to sqlite-core with one text primary key each (the composite identities were already encoded as `parent:child` strings); the Postgres enums become CHECK constraints that run on every device; two tables were added (`player`, a slim reference copy the draft policy reads, and `league_secret`, because `league.invite_token` cannot live in a table clients may read: there are no hidden columns); two rules needed new library behaviour (an insert that spells out NULL for a nullable column is not a write of that column; `roster_entry` needs `conflict: "lww"` because two devices of one manager legitimately edit the same row). The hockey plays and the other reference data are not in this proving ground (decision 15).

## P2. Phase 1b, step 1: the real engine against a second throwaway Worker (production)

Approved for ONE run (coordinator, relaying the user): Worker `deltadb-spike-tmp2` on workers.dev only, Durable Objects only (no D1, R2, KV, Queues, routes or secrets), fake data only, every request behind a random key passed with `--var` at deploy time, `limits.cpu_ms: 120000` (confirmed through the API: `settings.limits = {cpu_ms: 120000}`; four new Durable Object namespaces appeared: TodoHub, EvolveHub, LeagueHub, UserHub). The code is `tests/prod/` (a key-gated wrapper around `tests/workerd/worker.ts`) and `tests/workerd/harness.ts` (remote mode: `DELTADB_PROD_URL`, `DELTADB_PROD_KEY`, `DELTADB_PROD_RUN`; a "redeploy" in the migration tests is a real `wrangler deploy --var MAX_MIGRATION:...`). Baseline before: 13 Workers and 2 Durable Object namespaces of other projects; nothing of them was touched.

**The nine workerd tests, in production:** 9/9 pass on the second run (3 min 28 s; the hibernation test 15.5 s, the two migration tests 75 s each because each includes two deploys). The first run passed 7/9, and the two failures were a real finding about production, not about the engine: **a deploy does not restart a live Durable Object.** Both migration tests redeployed one second after seeding and still saw the old schema (`1 !== 2`, `blocked` null), because the object that had just served the seeding was still alive and kept running the old code. Objects pick up new code only after they have been evicted. The harness now waits 30 s after each deploy (objects idle out, the next request wakes them on the new code), after which both tests passed. Consequence for DESIGN 10.2: "a scope migrates on its first wake after a deploy" means after its first wake from eviction, which for a scope with a busy socket can be much later; a migration therefore cannot be assumed to have run just because the deploy finished.

```
  ✔ two clients sync over real WebSockets: write, fan-out, offline queue, conflict log (1595 ms)
  ✔ hibernation: sockets idle long enough for the object to be evicted still receive changes, with and without pings (15543 ms)
  ✔ RPC for trusted Workers: ingest is idempotent by key, import resumes by cursor and verifies by checksum, export pages (1388 ms)
  ✔ foreign keys are enforced in every event, and a rejected FK violation is classified (633 ms)
  ✔ disconnectUser closes that user's sockets with 4403 and the client stops until the app signs in again (531 ms)
  ✔ unauthorised upgrade is refused with 401 (600 ms)
  ✔ the Benchwarmer league as real Durable Objects: members only, the draft pick hook runs on the hub, managers see each other's picks (1492 ms)
  ✔ a redeploy with a table-rebuild migration migrates the sleeping object on its next wake without losing child rows (75554 ms)
  ✔ a migration over the budget is refused (503 for sockets, RPC writes throw) and finished by the chunked path (74354 ms)
ℹ tests 9  pass 9  fail 0
```

**Measurements** (`tests/prod/measure.ts`, run twice, the second run under `wrangler tail --format json` for per-invocation CPU time; numbers below are the second run, the first agrees within the spread). The client was this development machine over the internet; warm round trip to an awake object: median 77 ms (min 55, max 316).

| What | Result |
|---|---|
| Seeding, one `ingest` call = 10,000 rows by a recursive CTE, capture triggers on | 100,000 team + 20,000 member rows in 4.6 s and 3.6 s (26,000 and 33,000 rows/s); per call 140 to 300 ms of CPU (14 to 30 us per row) |
| Seeding the synthetic league (1,148 rows) by `ingestRows`, 200 rows per call | 1.14 s for 6 calls (about 1,000 rows/s: latency-bound, not CPU-bound) |
| Cold wake of an evicted league scope (1,148 rows, no migration) | first request 256 ms against 77 ms warm; the object's own invocation: CPU 2 ms, wall 14 ms |
| Wake migration of a 100,000-row table rebuild (`team`, FK children present), default budget | first request 401 ms (324 ms over a warm round trip); the invocation: **CPU 120 ms, wall 323 ms**; rows and checksums equal before and after; `foreign_keys` is 1 again afterwards. First run: 350 ms, 272 ms over warm |
| The budget estimate for that migration | 500 ms (5 us x 100,000): 4 times the measured CPU (1.2 us per rebuilt row). The estimate is conservative on CPU; phase 0's 4.4 us was wall-clock including storage |
| Over budget (100 ms budget against the 500 ms estimate) | the first request answers `blocked: migration_over_budget` with the estimate in 254 ms; `pendingMigrationCost` returns the per-table breakdown; a WebSocket upgrade gets HTTP 503; `ingest` is refused ("hub is not serving writes"); schema stays 1 |
| Chunked path, `migrateStep({rows: 20000})` | 6 calls (315, 269, 173, 151, 145, 276 ms wall; **18 to 30 ms CPU each, 144 ms in total**), then `blocked: null`, schema 2, rows and checksums equal to a never-blocked scope, upgrade HTTP 101; about 115,000 rows/s after subtracting a round trip per call (first run: 76,000) |
| `stats` (count + checksum) over 120,000 rows | CPU 542 ms, wall 585 ms |

Reading: a 100,000-row rebuild is nowhere near the 30 s CPU limit (0.12 s), and the chunked path is a correct fallback, not a necessity, until tables are in the tens of millions of rows. `limits.cpu_ms` headroom was verified in phase 0 (a 55 s CPU wake completed with 120000 and was killed at about 37 s without it) and was not re-run.

Not obtainable: the GraphQL analytics (`durableObjectsInvocationsAdaptiveGroups`, `durableObjectsPeriodicGroups`) still returned nothing for this Worker about 35 minutes after the runs (they showed another account Worker's data), so CPU time comes from `wrangler tail` events (`cpuTime` and `wallTime` in milliseconds per invocation), which are whole milliseconds. Billing was not inspected.

**Deleted and verified.** A stub deploy with a `deleted_classes` migration (tag v2) removed the four classes and their data; `wrangler delete --name deltadb-spike-tmp2 --force` answered "Successfully deleted"; then through the API: `GET /workers/scripts` lists exactly the 13 baseline Workers, `GET /workers/durable_objects/namespaces` lists exactly the 2 baseline namespaces, `GET /workers/scripts/deltadb-spike-tmp2` is an error (not found), `wrangler deployments list --name deltadb-spike-tmp2` fails (no such Worker), and the workers.dev address answers HTTP 404 with and without the key. The random key was deleted from disk; the `wrangler tail` processes I started were stopped by pid. Nothing is deployed.


## P3. Phase 1b, step 2: the Benchwarmer league client (local runs, synthetic data)

Run 2026-12-15 on Linux under WSL2, Node 24.21, wrangler dev (local workerd), Chromium 156.0.8078.4 and Playwright WebKit 27.2. Nothing deployed. All data is generated (`examples/benchwarmer-league/generate.ts`, `sport-generate.ts`).

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` | 100 tests, 100 pass (tests/league-server.test.ts 10 and tests/league-client.test.ts 5 are new in 1b; tests/scopes.test.ts gained one) |
| `npm run conformance` | capture 22/22, predicate fuzz 0 mismatches in 1,500 expressions, frames 23/23 |
| `npm run test:workerd` | 11/11, 31.8 s: the 9 of 1a plus (a) the draft pick clock set to 2 seconds, the draft started over a socket, the device disconnected, and the Durable Object's own alarm made the autopick and moved the clock on, then delivered the outbox to the manager's user Durable Object (2.5 s end to end, local); (b) one `createApp` device with a league, a sport and a user scope over real sockets: lineup screen slices arrive (16 roster rows, 16 games, 0 stat lines), the user scope stays closed, a typed write reaches the league hub |
| `npm run test:browser` (Chromium) | 10/10, 24.9 s (new: league scope + sport scope with different schemas in one owner and two tabs, a typed write accepted for the manager's own team and refused with a conflict-log entry for another team, one socket per scope for the whole origin, leader closed, the follower takes both scopes over and writes again) |
| `npm run test:browser:webkit` | 10/10, 26.0 s (the same test) |

**What the league client tests measured (in process, `tests/league-client.test.ts`):**

| What | Result |
|---|---|
| The synthetic sport scope (4-team league, 120 players, 18 weeks of which 6 are played) | 5,472 rows in the four tables a week-slice applies to: 288 games, 720 stat lines (6 weeks of 120), 2,160 projections (18 weeks of 120), 2,304 plays; plus 120 players, 32 pro teams and 1 season |
| What a device holds after the lineup (week 3) and matchup (week 2) screens | 368 of those 5,472 rows (7%): 32 games (two weeks), 120 projections (week 3), 120 stat lines (week 2), 96 plays (the newest 6 of each of week 2's 16 games); the players, pro teams and season are held in addition |
| Which scopes the home screen opens | league and user only; the sport scope is not connected until a screen needs it |
| Cooling | three scopes released: after the idle time all three closed (`stats.closed = 3`), a screen opened again reopens the sport scope from its local database (16 games present before any frame) |
| The slice names | every screen's slices (12: home, lineup, draft room, matchup, trades, waivers, standings, votes, cards, conflict review, player sheet, game) were accepted by the hubs and fill their views; no subscription errors were recorded where the test checked (lineup, votes, cards, conflict review) |
| Typed actions through the real client against test hubs | lineup swap in one batch, roster drop (the hub puts the player on waivers with its clock), waiver claim (private to its team and the commissioner, public once decided), the daily run, trade propose, accept, review, completion by the alarm, a refused reverse by a non-commissioner in the conflict review, draft queue and autodraft, commissioner start, pause, undo, notifications into the user scope, `readAll` in one batch |

**What the three server prototypes measured** (`tests/league-server.test.ts`): a draft pick's consequences (roster entry, `picked_at`, clock, timer, outbox rows) land in the same commit as the pick; the autopick for the team on the clock, an alarm that fires twice, a hub that restarts between the pick and the alarm, the commissioner's undo then autopick again (the idempotency key includes the deadline stamp), the trade review ending on the alarm with an overlapping open trade failed and a reversal, a stale accept refused, a roster change during the review failing the trade, an offer expiring, and the waiver run (FAAB, rolling priority, a claim on a player still on waivers waiting, a full roster failing the claim) all behave as specified. Timing was not measured: these run on a fake clock.

Not measured: a sport Durable Object under many sockets (the user expects under about 1,000 concurrent users per sport; decision 17); the cost of the empty change frame each server-only commit (timer, outbox) sends to every connected socket (DESIGN 22.6 F10); multi-hour real alarms.

## P4. Phase 2, step 1: one sport object under many sockets (production, one throwaway Worker)

Approved for ONE run (coordinator, relaying the user): Worker `deltadb-spike-tmp3` on workers.dev only, one Durable Object class (`SportHub`), no D1, R2, KV, Queues, routes or secrets, fake data only, every request behind a random key passed with `--var`, `limits.cpu_ms: 120000`. Code: `tests/prod/wrangler.sport.jsonc`, `tests/prod/sport-worker.ts` (key-gated, sport hub only), `tests/prod/sport-load.ts` (the load generator; THROWAWAY like everything in `tests/prod`). The clients were this development machine (WSL2, Node 24 global `WebSocket`) over the internet: warm round trip to the object median 88 ms (p95 114). The object held 25,125 fake rows (900 players, 288 games, 5,400 stat lines of six played weeks, 16,200 projections, 2,304 plays), seeded by `ingestRows` in 500-row calls (10.2 s for 51 calls, 15 to 100 ms CPU per call, sampled).

**Load shape.** Each socket is a raw protocol client (hello, no local database) with four narrow subscriptions like the matchup screen's: season, pro teams, the week's games, and the week's stat lines of 40 players of its own (`player_id IN (...)`). Snapshot per socket: 17 to 18 KiB, 89 rows. Bursts per stage: (A) live scoring, one commit of 200 stat-line upserts, five times; (B) a whole slate, 900 upserts, twice; (C) the empty change frame: a commit of 5 projection rows of a week nobody subscribes to, five times. Latency is measured from just before the trusted RPC is sent to the moment every socket has received that commit's change frame (one machine, one clock). Server CPU is from `wrangler tail` (`cpuTime`, whole milliseconds per invocation); the tail sampled under load (863 events for about 1,100 connections and 100 RPC calls), so per-burst CPU below is from the sampled invocations matched by time, and the missing ones are not guessed.

**Result: sockets.** 1, 100, 500 sockets: every socket connected (0 failed), and the three burst kinds ran at each. The 1,000-socket stage connected 401 of its 500 sockets and 99 failed (about 901 connected in all), and the script stopped by design (more than 5% failed; no retry). The cause of the 99 failures is NOT known: the script did not record close codes, the tail was sampled (no exception was recorded in it), and the client file-descriptor limit is 1,048,576, so it is not that. Candidates: a per-client-IP or per-connection-rate limit on the platform's side, or the client's own handshake concurrency. Nothing was re-run. **The 1,000-socket numbers below are extrapolated from the 500-socket stage and marked as such.**

| Sockets | Connect (hello + snapshot, 50 in flight) | A: 200 changed rows, CPU / delivery to every socket | B: 900 changed rows, CPU / delivery | C: empty frame, CPU / delivery |
|---|---|---|---|---|
| 0 | n/a | 9 to 20 ms / n/a (RPC round trip median 166 ms) | 51 to 68 ms / n/a (353 ms) | 0 ms / n/a (107 ms) |
| 1 | median 142 ms | 11 to 17 ms / median 170 ms | 48 ms / 283 ms | 0 ms / median 66 ms |
| 100 | median 973 ms, p95 1.6 s, 99 sockets in 3.5 s | 58 to 99 ms / median 201 ms, p95 364 ms | 266 and 501 ms / median 696 ms | 2 to 15 ms / median 81 ms, p95 90 ms |
| 500 | median 1.0 s, p95 1.7 s, 400 sockets in 19.4 s (about 21 per second with 50 in flight) | 249 to 277 ms / median 419 ms, p95 587 ms | 1,210 and 1,216 ms / median 1,504 ms | 9 to 11 ms / median 113 ms, p95 135 ms |
| 1,000 (EXTRAPOLATED, linear) | about 1 s each if the platform admits them | about 0.5 s / about 0.6 to 0.8 s | about 2.4 s / about 2.7 s | about 20 ms / about 130 ms |

What the numbers say:

* **The cost of a commit is linear in sockets times changed rows.** About 2.6 us of CPU per (socket, changed row) pair: A at 500 sockets = 100,000 pairs = about 260 ms, B = 450,000 pairs = about 1.2 s, the same constant both times. Delivery to the last socket is the CPU time plus one network round trip (the frames leave when the commit's invocation ends: delivery median 419 ms against an RPC round trip of 415 ms). A 900-row whole-slate commit at 1,000 sockets would hold the object's single thread for about 2.4 s, inside the platform's CPU limit but long enough to delay a pick, a claim or a ping behind it; split a big ingest into commits of a few hundred rows (a live-scoring tick is 50 to 200 rows).
* **Frame sizes.** A: 1.8 KB per socket (9 matching rows of 200), B: 8 KB per socket (40 rows), C: 36 bytes. At 500 sockets that is 0.9 MB, 4 MB and 18 KB of egress per commit.
* **The empty change frame is cheap.** About 20 us of CPU and 36 bytes per socket per commit: 10 ms for 500 sockets, about 20 ms for 1,000. A busy game with one commit per second costs about 2% of one thread and 36 KB/s of egress at 1,000 sockets; only incoming WebSocket messages are billed (DESIGN 15), so empty frames cost nothing on the bill. **This answers the `quiet` question: not worth building for the sport scope at this size.** It would matter only for a scope with many sockets and many server-only commits per second.
* **A reconnect storm is cheap on the server:** the hello invocation is 1 ms median, 4 ms max CPU (sampled); 1,000 sockets reconnecting at once is about 1 s of CPU. The limit in this run was getting sockets admitted, not serving them.
* **Memory** is not visible from outside (no `process.memoryUsage` in the platform's API and the analytics returned nothing in phase 1b either). 1,000 sockets means 1,000 hibernation attachments of subscriptions (about 1 KB each); the object's heap was not measured.

**Deleted and verified.** A stub deploy with a `deleted_classes` migration (tag v2) removed the class and its data; `wrangler delete --name deltadb-spike-tmp3 --force` answered "Successfully deleted"; `wrangler deployments list --name deltadb-spike-tmp3` answers "This Worker does not exist on your account. [code: 10007]"; through the API `GET /workers/scripts` lists exactly the 13 baseline Workers, `GET /workers/durable_objects/namespaces` lists exactly the 2 baseline namespaces, and `GET /workers/scripts/deltadb-spike-tmp3` is HTTP 404; the workers.dev address answers 404 with and without the key. The key, the address and the tail output were deleted from disk; the `wrangler tail` processes I started were stopped by pid. Nothing is deployed.

## M. Phase 2, step 2: windows over a synthetic mailbox (local runs)

All local, all synthetic: no deploy, no network, no real mail. The hub is `examples/mail-proving-ground/hub.ts` (`MailHub`, one Durable Object per user) under `wrangler dev`; the invented mailbox has 200,000 messages (3 accounts, 18 folders, 12 years; `generate.ts`, seeded). Reproduce: `npm run example:mail` (in-process story with costs per step) and `measure.ts` (workerd hub, a Node client, then one browser; the WebKit run needs `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`). The design is DESIGN section 23, the numbers below are copied into 23.10.

**Machine and engines:** WSL2 Linux, Node 24.21, wrangler 4.173 / workerd (local), Playwright Chromium 156.0.8078.4 and WebKit 27.2 (WPE; not Safari, not iOS), SQLite WASM 3.55 on OPFS (SAH pool), node:sqlite 3.53.

| Measure | Result |
|---|---|
| Hub load, 200,000 messages through RPC in 200 batches (counters, capture and FTS5 triggers) | 67 to 69 s in workerd; 13.3 s in-process |
| Initial sync, two windows of 100 plus accounts/folders/drafts (135 rows) | 1 frame, 140 KiB, 38 to 40 ms (Node client); Chromium 176 ms, WebKit 192 ms |
| Same with no messages | 1 frame, 3 KiB, 11 ms; database 188 KiB |
| Scroll back, 100 rows five times | 68 KiB and 11 to 14 ms each over the socket; 41 to 49 ms in the browser |
| One live arrival | 875 bytes; 36 ms including the RPC (Node client), 16 to 24 ms in the browsers |
| Whole mailbox pinned (page 1,000) | 548 frames, 133.1 MiB, 38.5 s (Node client; bounded by the extend rate), Chromium 78 s, WebKit 64 s; database 206.0 MB, OPFS files 206.1 MB |
| Window on the device | database 483 KB, OPFS files 532 KB |
| Resident size of the browser's processes, growth since before the page opened | Chromium: open 135 MB, window 158 MB, whole 267 MB. WebKit: open 329 MB, window 386 MB, whole 398 MB |
| Local FTS5, window / whole mailbox | 2 ms for 83 hits / 11 to 14 ms for 25,846 hits |
| Hub FTS5 over 200,004 messages, first 50 of "invoice" | 12 ms (node:sqlite) |
| Whole back to windows (200,000 rows deleted) | 5.0 s Chromium, 3.7 s WebKit |
| Per-commit fan-out, 300 sockets, one message, node:sqlite | median 2.38 ms with a window, 2.38 ms with the same shape and no window |
| Window query on the hub, 200,000 rows | 0.08 to 0.10 ms; count beyond the bound 2.5 ms at 100,000 rows beyond |
| Storage by part, 20,000 messages | `message` 7.6 MiB (41%), six indexes 4.7 MiB (26%), primary key 0.5 MiB (3%), FTS5 3.4 MiB (19%), capture rows 1.3 MiB (7%), of 18.4 MiB |

**Surprises worth keeping.**

* `navigator.storage.estimate()` is useless for OPFS here: Chromium and WebKit both said about 470 MB for the 206 MB database and Chromium said 96 MB after a VACUUM that left 6.6 MB of files. The script sums file sizes through `getDirectory()` instead.
* After trimming 30,000 rows to 839 the file stayed 30.1 MB (23.4 MB free pages). `VACUUM` (34 ms) gave 6.5 MB, and only an FTS5 `rebuild` (6 ms) plus a second `VACUUM` gave 1.1 MB: an external-content FTS5 index keeps the tombstones of deleted rows. Neither is automatic; `vacuum()` now does both (DESIGN 23.12 item 5).
* A pinned window with `page` 200 hit the extend rate limit after 11 requests and waited on the client's 400 ms retry timer: the scenario first looked stuck because its loop never let real time pass. A pinned window wants a big page (1,000).
* Typed search text must not reach FTS5 raw: "Re:" is a column filter and threw `no such column: Re` inside the Durable Object. `examples/mail-proving-ground/search.ts` quotes the words (a unit test covers punctuation, `AND`, a lone quote).
* The first workerd test of windows archived the very message it then searched for (the newest one): a test bug, not an engine one.

**Not run:** iOS Safari or a phone, a deployed Durable Object (production CPU per window open), a real network or compression, 1,000 clients holding windows.
