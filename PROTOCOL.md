# deltadb wire protocol, version 1 (draft)

Status: DRAFT 2 (phase 1a, 2026-12-15). Everything marked IMPLEMENTED runs in the engine (`src/server/core.ts` is the hub, `src/client/replica.ts` the client; tests in `tests/`, real-workerd and real-browser runs in SPIKES.md). Everything marked DESIGN is specified here but not built (windows, tickets). A Swift implementation of the capture format exists and passes the capture vectors; a Swift implementation of the sync frames does not exist yet, and `conformance/frames/` (section 12) is the transcript set it must reproduce.

The protocol is the contract. TypeScript and Swift are two implementations of it, and the conformance vectors in `conformance/` are what keeps them equal. This document is written so that a Swift author does not need to read the TypeScript.

Words MUST, SHOULD, MAY are used in their RFC 2119 sense.

## 1. Overview

A **scope** is the unit of hosting: one Durable Object, one SQLite database (a league, a user's mailbox, a reference-data set). A **client** holds a partial replica of one scope in its own SQLite database. The hub (the Durable Object) and the clients run the SAME schema (Drizzle migrations), so a row has the same columns everywhere.

Two kinds of information move:

* Client to hub: **write batches**. A batch is the row-level result of one local SQLite transaction. The hub applies it atomically or rejects it entirely.
* Hub to client: **row states**. For each row that changed, the hub sends the whole new row (or a removal) to every client whose subscriptions cover the row (or covered its previous state). Row states are idempotent: applying one twice, or out of the usual order after a resync, converges.

There are no pokes: the hub never sends "something changed, ask me". There are no named mutations on the wire.

## 2. Transport and connection

* WebSocket, text frames, one JSON object per frame (UTF-8). Binary frames MUST be refused (`close 1003`). (IMPLEMENTED)
* Endpoint: `wss://<host>/ws/<scope-id>`. The Worker in front of the Durable Object authenticates and chooses the scope; the Durable Object trusts the principal the Worker hands it (see DESIGN section 14).
* Browsers cannot set headers on a WebSocket. v1 passes a short-lived, single-use **ticket** as a query parameter (`?ticket=...`) minted by an authenticated HTTP call. The hub does not define the ticket: the Worker in front verifies whatever the app uses and forwards the upgrade with a verified identity (the `authenticate(req)` hook of `DeltaHub`, DESIGN 14). The client takes a URL string or a function returning a fresh URL per connection attempt. (IMPLEMENTED: the hook and the URL function; ticket minting is the app's)
* Keepalive (IMPLEMENTED, MEASURED against a deployed Worker): the client MAY send the literal text `ping` on a timer (the engine's `keepaliveMs`; 30 s is the proposal); the hub registers `setWebSocketAutoResponse("ping", "pong")`, so the platform answers `pong` without waking a hibernated object. A client ignores `pong` frames. Keepalive is optional: idle sockets with no pings also survived hibernation in the production test (DESIGN section 15), but a ping lets a client notice a dead connection.
* A client with several scopes holds one socket per scope. Browsers set sockets up one at a time per host (about 110 to 130 ms each over the internet in Chromium, MEASURED): connect the scope that is on screen first and the others after it (DESIGN 17).
* Reconnect: exponential backoff with jitter (default 0.5 s to 30 s; configurable). A reconnect always starts with `hello`. (IMPLEMENTED in `DeltaClient`; a client that sends `ping` and hears no `pong` within 2.5 intervals treats the connection as half-open and reconnects.)
* A hub MAY close at any time (deploy, eviction). Clients MUST treat close as "reconnect and resume from `lastSeq`".

### Close codes

| Code | Name | Meaning | Client action |
|---|---|---|---|
| 1000 | normal | | reconnect |
| 1003 | unsupported data | binary frame or invalid JSON | fix the bug |
| 4400 | `unsupported_version` | `hello.v` not supported | upgrade the app |
| 4401 | `upgrade_required` | client schema is older than the last breaking migration | upgrade the app (local data and queue are kept) |
| 4402 | `server_behind` | client schema is newer than this scope's schema | retry with backoff; the scope has not been deployed to yet |
| 4403 | `forbidden` | the hub closed this user's sockets because their access changed (`disconnectUser`); an upgrade the hook refuses is HTTP 401 | stop and let the app sign in again; the next `hello` is re-authorised and answered with a snapshot with `reset` (section 4.1 step 5) |
| 4408 | `resync_required` | reserved for a hub that can no longer serve a delta; the TypeScript hub does not send it today (it answers a stale cursor with a snapshot instead), the client handles it | reconnect with `lastSeq: null` |
| 4429 | `rate_limited` | more write frames than the per-socket token bucket allows (`writesPerSecond`, burst 2x) | reconnect after a longer backoff |
| 4503 | `maintenance` | the scope refuses clients: an over-budget migration waits for an operator, or a chunked one is running (an HTTP upgrade gets 503 with `retry-after`) | reconnect after a longer backoff |

An `error` frame with the same `code` is sent before the close for 4400, 4401, 4402, 4429 and 4503. (IMPLEMENTED)

## 3. Values, keys, versions

* **Row** = JSON object, column name to value. Column names are the SQLite column names exactly (case preserved).
* Values: JSON `null` (SQL NULL), JSON number (INTEGER or REAL), JSON string (TEXT). **BLOB columns are not allowed in synced tables** (use an R2 reference, DESIGN section 12). Booleans are INTEGER 0/1 (SQLite has no boolean; a Drizzle `mode: 'boolean'` column is an INTEGER). JSON columns are TEXT holding JSON: they appear on the wire as a STRING, not as a nested object.
* INTEGER values MUST be within +/- 2^53 (`Number.MAX_SAFE_INTEGER`) because JSON numbers and the Durable Object runtime are IEEE doubles. (Not checked by the generator yet: known gap.) A value in a write that is not a JSON scalar (an object or array where a column value belongs) is refused `bad_value`.
* **Primary key**: exactly one column in v1 (`defineSchema` refuses other tables). On the wire the key is `k`, a string: `CAST(pk AS TEXT)`, so integer keys appear as decimal strings. The primary key is immutable: an UPDATE that changes it is refused by a trigger (`primary key of <t> is immutable`). To "rename" a row, delete and insert (the delete+insert pair in one transaction is coalesced into an update only when the key is the same).
* **Version** `v`: a non-negative integer. For a row held by a client it is the **commit seq** of the hub transaction that last wrote the row. Version 0 or absent means "never confirmed" (a client-only pending row). Versions are per scope and strictly increase; they are not timestamps.
* **Commit seq** (`seq`): one per hub transaction that changed at least one row, starting at 1, contiguous. A transaction that changes nothing does not consume a seq.
* **Epoch**: an opaque string (UUID) created with the scope. If the hub ever has to renumber (restore from backup, compaction that drops tombstones) it creates a new epoch; clients holding an old epoch resync.

## 4. Client to hub frames

### 4.1 `hello` (IMPLEMENTED)

```json
{ "t": "hello", "v": 1, "clientId": "alice-phone", "schema": 2,
  "lastSeq": 41, "epoch": "7140977c-...", "subs": [ { "id": "bench", "table": "roster_entry", "where": { "f": "slot", "op": "=", "v": "BN" } } ] }
```

* `v`: protocol version. Hub supports 1 only.
* `clientId`: stable per installation (a UUID generated on first launch and kept in the local database). Idempotency keys (`id` of a write) are scoped to it.
* `schema`: the highest Drizzle migration index applied to the client database.
* `lastSeq`, `epoch`: what the client last applied, or `null`/`null` on first connect.
* `subs`: the client's subscriptions (section 7). The hub replaces its stored subscriptions with this list.

Hub behaviour:

1. `v != 1`: `error unsupported_version`, close 4400.
2. `schema < minClientSchema` (the highest index of any BREAKING migration): `error upgrade_required` (with `need`), close 4401.
3. `schema > hubSchema`: `error server_behind`, close 4402.
4. A sub the hub refuses: `suberr {id, code}` and the other subs proceed. Codes: `unknown_table`, `not_synced` (the table has no read rule: server-only), `bad_predicate` (unknown column, depth over 6, `in` list over 200, not valid), `too_many_subs` (over `maxSubs`, 32), `too_large` (the socket's state would not fit the 16,384-byte hibernation attachment), and for windows (7.2) `bad_window`, `no_index`, `limit_too_large` (in a `hello` the size is clamped to `maxWindowRows` instead of refused).
5. If `lastSeq` is `null`, or `epoch` differs, or `lastSeq > head`, or the user's access changed at or after `lastSeq` (the app called `disconnectUser`, which stores the head seq of that moment for the user): send a **snapshot with `reset: true`** (section 6.1). The last case exists because a delta cannot tell a client to drop a row it may no longer read but that did not change.
6. Otherwise send a **delta** from `lastSeq` (section 6.2).

The hub marks the socket ready; before that, every frame except `hello` is answered `error not_ready`. A frame that is not valid JSON, or a binary frame, closes the socket with 1003. While the scope is in maintenance every frame is answered `error maintenance` and the socket is closed 4503.

The hub replaces its stored subscriptions with `hello.subs`. Which slices the client lists is the client's business: a client with a cursor lists only the slices its local database is complete for (so the delta is valid for them) and requests the others afterwards with `sub`; a client with no cursor lists everything it wants (the snapshot covers them all).

### 4.2 `write` (IMPLEMENTED)

```json
{ "t": "write", "id": "b3f1...", "at": 1797368593322, "ops": [
    { "t": "roster_entry", "k": "r1", "o": "u", "set": { "slot": "BN" }, "base": 12 } ] }
```

* `id`: batch id, a UUID chosen by the client when the local transaction commits. Retries MUST reuse it.
* `at`: the device clock in ms when the local transaction committed. Informational: it is stored as `attempted_at` in the conflict log and never decides anything.
* `ops`: the row-level result of the local transaction, in a fixed order (statement order of first touch). Fields of an op:

| Field | Meaning |
|---|---|
| `t` | table |
| `k` | primary key as string |
| `o` | `i` insert, `u` update, `d` delete |
| `row` | insert only: the complete row |
| `set` | update only: ONLY the columns whose value changed, with their new values |
| `base` | the version of the row this client last confirmed, or `null` for an insert (and for rows whose earlier pending write is referenced by `after`) |
| `after` | optional: batch id of an earlier, not yet acknowledged batch from this same client that wrote this row; the hub then checks the row against THAT batch's result instead of `base` |

The client MUST send pending batches in the order they were committed locally. Within one WebSocket the hub processes messages in order. Resending a batch after reconnect is normal and safe (section 5.3).

Coalescing (normative, because the Swift client must produce the same ops as the TypeScript one): for each (table, key) touched by the transaction, take the journal rows in order; `old` = the first row's old image, `new` = the last row's new image, `base` = the first row's base.

* `old` null and `new` null: no op (inserted then deleted).
* `old` null: `i` with `row = new`.
* `new` null: `d` with `base`.
* otherwise `u` with `set` = the columns where `old` differs from `new`; if that is empty, no op (updated then reverted).
* Delete then insert of the same key is therefore an update.

Vectors: `conformance/capture/vectors.json` (22 cases, passing in Node, headless Chromium with SQLite WASM, Swift on Linux and inside a Durable Object).

### 4.3 `sub`, `unsub`, `extend`, `rebound` (IMPLEMENTED on the hub and in the client: `addSub`/`removeSub`, `ScopeManager` slices, windows)

`{ "t": "sub", "sub": { "id": "...", "table": "...", "where": ... } }` adds a subscription (a sub with an existing id replaces it) and is answered by a `subsync` frame carrying the matching rows, or by `suberr`. `{ "t": "unsub", "id": "..." }` removes it (no answer); the client removes the rows it holds only because of that subscription (it knows because it applies the same predicates; see section 7.3, and it never drops a row that has a pending local write). (IMPLEMENTED on hub and client; vector `lazy-slice-add-and-drop`.)

Two more client frames belong to windows (7.2): `{ "t": "extend", "id": "...", "more": 100 }` asks for up to `more` rows beyond the bound of the window `id` (answered by a `subsync` with the new bound, or `suberr`); `{ "t": "rebound", "id": "...", "bound": { "s": 1700000000000, "i": "m41" } }` tells the hub the client dropped every row of the window beyond `bound` (no answer). The hub stores the new bound in the socket's state; it only narrows (a bound beyond the current one is `suberr bad_window`).

## 5. Hub to client: write results

### 5.1 `ack` (IMPLEMENTED)

Success with changes: the originating socket receives a normal `change` frame (section 6.3) that carries `"ack": {"id": "<batch id>", "ok": true}`. The frame's `seq` is the commit seq of the batch; every row in the batch has `v = seq`.

Success without changes (the batch changed nothing, e.g. every op was a no-op): `{"t":"ack","id":"..","ok":true,"seq":N}` where `N` is the current head.

Duplicate (the hub has already decided this `(clientId, id)`): `{"t":"ack","id":"..","ok":true|false,"seq":N,"duplicate":true, ... same reason fields as the original}`.

Rejection: `{"t":"ack","id":"..","ok":false,"seq":N,"reason":"stale_base","detail":"...","opIndex":0,"conflict":"<conflict row id>"}`.

On a rejection the whole batch has been rolled back on the hub (atomic). The hub then wrote one row to `dd_conflict` in its own commit, which fans out like any row (section 9), so the rejected client, a commissioner and any other subscriber of that table receive it as an ordinary row diff. `seq` in the rejection is the seq of THAT commit.

### 5.2 Reasons

| `reason` | Raised when | Source |
|---|---|---|
| `stale_base` | `reject` table: the row's current version differs from `base` (or from the `after` batch's seq) | version check |
| `not_found` | update or delete of a row that no longer exists (`reject` tables) | version check |
| `dependency` | `after` references a batch that was rejected or never arrived | version check |
| `unique` | UNIQUE or PRIMARY KEY violation (an insert for an existing key reports `unique`); a device can hit this against rows it does not hold | SQLite constraint |
| `check` | CHECK constraint | SQLite constraint |
| `fk` | FOREIGN KEY constraint (the hub runs with `foreign_keys=ON`) | SQLite constraint |
| `notnull` | NOT NULL constraint | SQLite constraint |
| `policy` | the table's server policy refused (text in `detail`) | app policy |
| `forbidden` | the table is not client-writable | app policy |
| `forbidden_column` | a column outside the table's writable list was set | app policy |
| `expired` | the batch is older than the 30-day idempotency horizon (judged by the `at` the device stamped), so the hub can no longer tell whether it was applied | retention |
| `too_large` | more than `maxOpsPerBatch` (500) ops or more than `maxBatchBytes` (1 MiB). Not logged to `dd_conflict` (nothing was parsed): answered with a bare `ack ok:false` | limits |
| `bad_value` | a value that is not a JSON scalar, a missing `row`/`set`, a key that does not match the row's primary key, a primary-key change | validation |
| `sql` | a SQLite error that is none of the constraint kinds above (`detail` has the message) | SQLite |
| `unknown_table` | table not in the hub's schema | |
| `internal` | anything else; `detail` has the message | |

Columns in `set`/`row` that the hub's schema does not have are **ignored**, not rejected (additive compatibility, section 10).

### 5.3 Idempotency

The hub stores the outcome of every batch in `_dd_batch(client_id, batch_id, ok, seq, conflict, at)`. A write whose `(clientId, id)` is already there is answered with the stored outcome and `duplicate: true` and applies nothing. This makes "send everything pending after every reconnect" correct. (IMPLEMENTED, vector `duplicate-batch-is-acknowledged-again`.) Retention of `_dd_batch` rows: **30 days** (decision 8; IMPLEMENTED: the alarm deletes older rows). After that the idempotency record is gone, so a batch whose `at` is older than the retention horizon is refused with reason `expired` and logged, and a client that was offline longer than the horizon reconnects with a cursor the hub cannot honour (its epoch or cursor no longer matches after `compact`) and gets a snapshot with `reset`.

### 5.4 The conflict rule (normative)

For each op of a batch, in order, the hub reads the row's current state and current version `cv` (from `_dd_row`):

* Table policy `conflict: "reject"` (the default) and `o` is `u` or `d`:
  * if `after` is set: the referenced batch MUST be in `_dd_batch` with `ok = 1`, else `dependency`; `expected = that batch's seq`;
  * else `expected = base`;
  * row missing: `not_found`; `cv != expected`: `stale_base`.
* Table policy `conflict: "lww"` and `o` is `u`: no version check; the changed columns are applied to whatever the row is now; a missing row is `not_found`. `d` of a missing row is a no-op.
* `o` is `i` and the key exists: `unique`.
* Then writable-column check, then policy callback, then the SQL statement, then the table's `onWrite` hook (server-derived writes in the same transaction). Any failure rolls back the whole batch.

A batch that passes is committed as ONE hub transaction with ONE new seq. The device `at` never participates in the decision: server arrival order does.

## 6. Hub to client: state

### 6.1 `sync` snapshot (IMPLEMENTED)

```json
{ "t": "sync", "mode": "snapshot", "epoch": "...", "seq": 41, "schema": 2, "reset": true,
  "changes": [ { "t": "roster_entry", "k": "r1", "v": 12, "d": { "id": "r1", ... } } ], "done": false }
```

One or more `sync` frames (`snapshotChunk` changes per frame, default 500, and a frame is also closed once its rows reach about `frameBytes` characters, default 1 MiB; the first carries `reset` when it applies) ending with `"done": true`. `subsync` frames are split the same way. `seq`/`epoch`/`schema` are the hub's at snapshot time and are repeated on each frame. The client MUST buffer all frames until `done` and apply them in ONE local transaction (it must not expose a half-synced database).

`reset: true` (first frame only): the client discards every synced row it holds (and its `_dd_row` entries) before applying, then re-applies its pending local writes on top (section 8.2). Without `reset` a snapshot only upserts.

A snapshot or delta that serves windows carries `wins` on its LAST frame: `[{ "id": "inbox", "bound": {"s": 1700000000000, "i": "m41"} | null, "remaining": 3120 }]`, one entry per window sub in the hello (7.2).

Each `changes` entry is a **row state**: `d` is the complete row (matching one of the client's subscriptions and the principal's read policy), or `null` meaning "drop this key from the held set".

### 6.2 `sync` delta (IMPLEMENTED)

Same frame with `mode: "delta"`, in frames of `deltaChunk` changes (default 2000), `done` on the last. Contents: for every row whose version is greater than `lastSeq` (from the hub's `_dd_row`, including tombstones), `d` = the row's current state if it matches one of the client's subscriptions and read policy, else `null`. The `null` entries are not filtered: a row may have left the client's slice while the client was away, so the hub tells the client to drop it. Cost grows with changes since `lastSeq`, not with the table. When the delta would be larger than a snapshot, the hub MAY send a snapshot without `reset` instead (DESIGN; the hub always sends deltas). The client buffers delta frames exactly like snapshot frames; delta frames are also split at `frameBytes`. A hub configured with `lateTables` sends a delta that touches them as TWO syncs, each ending with its own `"done": true`: first every other table's changes with `seq` equal to the client's `lastSeq`, then the late tables' changes with `seq` equal to the head. A client needs no special handling: it applies the first without moving its cursor, so a connection lost between the two asks for both again.

### 6.3 `change` (IMPLEMENTED)

```json
{ "t": "change", "seq": 42, "changes": [ { "t": "roster_entry", "k": "r1", "v": 42, "d": { ... } } ], "ack": { "id": "...", "ok": true } }
```

Sent to **every ready socket for every seq**, including an empty `changes` array, so that the gap rule is checkable. `ack` appears only for the socket that sent the batch.

For each changed row the hub computes `inOld` (the row's previous state matched one of the socket's subscriptions and read policy) and `inNew` (the new state does). Then:

| inOld | inNew | frame entry |
|---|---|---|
| any | yes | `{t,k,v:seq,d:newRow}` (enters, or stays and changes) |
| yes | no | `{t,k,v:seq,d:null}` (leaves the slice, or deleted) |
| no | no | nothing |

**Gap rule**: the client keeps `lastSeq`. A `change` with `seq <= lastSeq` is ignored (duplicate). `seq == lastSeq + 1` is applied and sets `lastSeq`. Anything else (a gap) means the client missed a commit: close the socket and reconnect (the next `hello` repairs it with a delta). The client persists `lastSeq` in the same local transaction that applies the frame.

### 6.4 `subsync` (IMPLEMENTED)

Answer to `sub` (and, for a window, to `extend`): `{t:"subsync", id, mode:"snapshot", epoch, seq, schema, changes, done}`, plus `bound` and `remaining` on the last frame of a window (7.2); rows matching the new subscription only (for an `extend`: only the rows beyond the old bound), chunked like a snapshot. Applied like a snapshot without `reset` when `done`; `seq` is informational (the client does NOT change `lastSeq`: a commit that happens between the subscription and the next `change` frame is delivered by `change`, with the new subscription already in force on the hub).

### 6.5 `error`, `suberr` (IMPLEMENTED)

`{"t":"error","code":"...","message":"...", ...}`. Codes: `unsupported_version`, `upgrade_required` (+`need`), `server_behind`, `not_ready`, `bad_message`, `rate_limited`, `maintenance`, `internal`. `{"t":"suberr","id":"...","code":"..."}`, codes in 4.1, plus for `extend` and `rebound`: `unknown_sub` (no such window on this socket, or not resolved yet), `bad_window` (`more` not a positive number, a bound that widens), `rate_limited` (more than `extendsPerSecond` extends: back off and retry).

## 7. Subscriptions (shapes) and predicates

A **sub** is `{ id, table, where? }`. The set of rows the client holds from a table is the union over its subs on that table of `{rows matching where}` intersected with `{rows the principal may read}` (the table's read policy, itself a predicate chosen by the hub from the principal). A sub is DATA (JSON), never code, so TypeScript and Swift evaluate it identically.

No joins, no subqueries, no aggregates: the language compares columns of one row. Cross-table slices are done by denormalising the key you need into the row (e.g. `league_id` on every league table; `team_id` on roster rows).

### 7.1 Predicate language (IMPLEMENTED, vectors in `conformance/predicate/vectors.json`)

```
Expr  := Leaf | { "and": [Expr] } | { "or": [Expr] } | { "not": Expr } | { "all": true }
Leaf  := { "f": <column>, "op": Op, "v": Scalar | null | [Scalar] }
Op    := "=" "!=" "<" "<=" ">" ">=" "in" "nin"
Scalar:= string | number | boolean (boolean is 0/1)
```

Limits: depth at most 6, `in`/`nin` lists at most 200 values. `{"and": []}` is true, `{"or": []}` is false.

Semantics are SQLite's, with these exact rules (the hub evaluates a predicate two ways, in code with `match(row, expr)` to route diffs and in SQL with `sql(expr)` to build snapshots, and they MUST agree):

* NULL is smaller than numbers, numbers are smaller than text (SQLite ordering without affinity); text compares bytewise (BINARY collation).
* `= null` is "is null"; `!= null` is "is not null"; `!= v` is true for a NULL column (`IS NOT`).
* `<`, `<=`, `>`, `>=` against a NULL column are false.
* `in` is false for a NULL column; `nin` is true for a NULL column.
* `not` is two-valued: an unknown inner result counts as false, so `not` of it is true. (The SQL form is `NOT COALESCE(x, 0)`; the first version of this protocol had the three-valued SQL `NOT`, which disagreed with the code evaluator on NULL rows. The fuzz in `conformance/predicate/fuzz.ts` found it: 75 mismatches in 1500 cases.)
* Values are compared as the column stores them. A predicate value MUST have the same type as the column (an INTEGER column compared with the string `"1"` would be converted by SQLite column affinity in SQL, and not in code). The generator SHOULD type-check shapes against the schema (DESIGN).

### 7.2 Windows (IMPLEMENTED, vectors `window-*` in `conformance/frames`; rationale DESIGN 23)

A sub MAY carry a **window**: `{ id, table, where?, window: { order, dir?, limit, page?, bound? } }`.

* `order`: a column of the table (NOT NULL), `dir`: `"asc"` (default) or `"desc"`, `limit`: the size to open with (a positive integer), `page`: rows per request when growing (default `limit`), `bound`: where the window ends as the client holds it. Absent = not resolved yet; `null` = unbounded (every matching row is held); `{ "s": <order value>, "i": "<primary key>" }` otherwise. Client-only fields (`whole`, `slack`) are never sent.
* **Order of keys.** A row's key is `(row[order], row[pk])`, compared as SQLite does with a text primary key: numbers before text, text bytewise (code points), the order value first, then the primary key, both in the direction `dir`. The hub compares in SQL with a row-value comparison and in code with the same order; the two MUST agree (tests compare them over a mailbox).
* **Membership.** A row is in the window iff it matches `where` (and is readable by the principal) AND its key is on the inner side of the bound (`<=` for `asc`, `>=` for `desc`; bound `null` = every row). It is a per-row predicate: the hub evaluates it on the old and new image of a changed row exactly like a shape (6.3), so a row moving across the bound by a change of its order value enters or leaves with `d` or `d: null`.
* **Open.** For a window without a bound the hub reads the first `limit` rows of the order (capped at `maxWindowRows`), takes the key of the last as the new **bound**, and answers with the rows and `bound`; if fewer rows exist than asked the bound is `null` (complete). `remaining` is the count of readable rows beyond the bound at that moment (0 when the bound is `null`). A window WITH a bound (a reconnect, a reset) is served as the range up to that bound: in a delta only the changes; in a snapshot every row of the range up to `maxWindowRows` rows, the bound clamped to the last of them when the range is larger.
* **`extend`.** The hub reads the next `more` rows (at least 1, at most `maxWindowRows`) beyond the stored bound, moves the bound to the last of them (or to `null` when it reached the end), and answers with a `subsync` carrying them, `bound` and `remaining`. At most `extendsPerSecond` per socket (token bucket, burst twice that).
* **`rebound`.** The client has deleted every row beyond the new bound and says so; the hub stores it. Until it arrives the hub may still send a row beyond the new bound: the client MUST ignore such a row (apply it as a removal).
* **Index.** The hub MUST refuse a window it cannot serve in O(window): an index whose first columns are the equality columns of `where` (`=` leaves joined by `and`) and whose next column is `order` (`no_index`). Order column NOT NULL, primary key text: else `bad_window`. `limit` over `maxWindowRows`: `limit_too_large` (clamped on `hello`).
* **Identity.** A window is identified by `id`, table, `where`, `order`, `dir`. A client that starts with the same `id` but another table, predicate, order or direction than the one it stored MUST discard the stored bound and the rows of the old window and open the new one. The size and `page` are not part of the identity.
* **Hello.** The client lists each window with the bound it holds. A client with a cursor lists only windows its database is complete for. A window listed without a bound (a new one, or the first hello of an installation) is resolved by the hub: in a snapshot together with everything else; in a delta right after it, as a `subsync`.

### 7.2.1 What the client does (normative for a second client)

* **Held** = local rows matching `where` and within the bound. **Target** = the size the window tries to keep: `limit` at first; raised by every explicit `extend(n)` to `held + n`; set by `shrink(n)`; infinite when pinned.
* **Refill**: after a `change` or an `ack` that touched the window's table, if `held < target`, the bound is not `null`, the window is not loading and not waiting out a `rate_limited`: send `extend` with `more = target - held`.
* **Trim**: if `held > target + slack` (default `max(20, target / 4)`) and the window is not pinned: the bound becomes the key of the `target`-th held row, rows beyond it are deleted (set-based, except rows with a pending local write and rows another sub covers), and `rebound` is sent. When offline the narrower bound goes out in the next `hello`.
* **Pinned**: while the bound is not `null`, send `extend` with `more = page` (or `limit`); never trim.
* **Rows outside the window** that arrive in a `change` frame (a trim the hub did not know yet) are ignored as removals. A row with a pending local write that lies beyond the bound is kept until its batch is acknowledged and then removed like any uncovered row (7.3).
* **State kept across restarts** (in `_dd_meta`, key `wins`): per window id the bound, `remaining`, target, pinned flag and the identity.

### 7.3 What a client holds

The client MUST be able to tell, locally, whether a row it holds is covered by a sub (it evaluates the same predicates with the same `match`). It uses this (a) to garbage-collect an optimistic row after its batch is acknowledged when the acknowledged row is not covered by any sub (the hub does not mention such a row in the ack frame; see 6.3: not `inNew` and not `inOld`), and (b) to drop rows when a sub is removed or a window narrows. A window sub covers a row iff the row matches its `where` and lies within its bound (7.2). (IMPLEMENTED for (a) and (b).)

## 8. Client-side semantics the protocol depends on

These are not frames but they are normative because two implementations must behave the same.

### 8.1 Local tables (identical on client and hub)

| Table | Purpose |
|---|---|
| `_dd_ctl(k,v)` | `capture` (1 = triggers write the journal), `txn` (counter stamped into each journal row) |
| `_dd_meta(k,v)` | `schema_idx`, `schema_hash`, `epoch`, `lastSeq` (client), `seq` (hub) |
| `_dd_log(n,txn,tbl,pk,op,old,new,base)` | the journal: one row per changed row per statement, full before and after images as JSON |
| `_dd_row(tbl,pk,v,del)` | version of every row held (client) or ever written (hub, with tombstones) |
| `_dd_batch(client_id,batch_id,ok,seq,conflict,at)` | hub: batch outcomes (idempotency, `after`); `at` is the hub clock when decided (retention) |
| `_dd_migrations(idx,tag,hash,compat,at)` | hub and client: which migrations were applied, with the file hash (a changed hash refuses to start) |
| `_dd_out(batch_id,txn,at)` | client: the outbound queue (one row per local transaction) |
| `_dd_conf(tbl,pk,img)` | client: the server-confirmed image of a row that has pending local writes |
| `dd_conflict` | the conflict log (section 9): a synced application-visible table |

### 8.2 The replica is "confirmed state + pending writes replayed"

For a row with pending local writes the client keeps the confirmed image (the hub's last known state of the row, which is `old` of its oldest pending journal row until a server diff or ack changes it, then `_dd_conf`) and recomputes the visible row as the confirmed image with every pending statement replayed in order (each replays only the columns it changed). Consequences, all exercised by spikes C and D:

* A server diff for a row that has pending writes updates the confirmed image and re-derives the visible row; it never overwrites the user's optimistic change.
* An acknowledged batch makes its result the confirmed image (version = the frame's `seq`) and replays later pending batches.
* A rejected batch is removed from the journal and the row is recomputed from the confirmed image and the remaining batches. The user's data does not vanish silently: it is in `dd_conflict.attempted`.
* A server row that cannot be written locally because of a UNIQUE constraint against an optimistic pending row: put confirmed images back for all pending keys, write the server row, replay the pending keys (a replay that fails is left for the hub to reject and log).

### 8.3 Capture rules

* Triggers (`AFTER INSERT/UPDATE/DELETE` per synced table) append to `_dd_log` only while `_dd_ctl.capture = 1`. The client sets capture to 0 around its own application of server rows and sets it back in the same transaction.
* The update trigger fires only when some non-key column actually changes (`OLD.c IS NOT NEW.c`).
* The images are `json_object(...)` of all columns. A table with more than 15 columns uses nested `json_set` in groups of 15 (stays under the documented 32-argument SQL-function limit; see DESIGN section 15).
* `base` in a journal row is the value of `_dd_row.v` for the key at the moment of the statement (null if the client holds no version for it).
* Every application write goes through the library's transaction wrapper, which increments `_dd_ctl.txn` first; the journal rows of one `txn` value are one batch. A write that bypasses the wrapper has `txn` = the previous value and lands in the previous batch (DESIGN section 3 explains why this is the main API risk).

## 9. The conflict log

`dd_conflict` is a table in every database (hub and clients), created by the library, with a fixed shape:

```sql
CREATE TABLE dd_conflict (
  id TEXT PRIMARY KEY NOT NULL, batch_id TEXT NOT NULL, client_id TEXT NOT NULL, user_id TEXT,
  tbl TEXT, pk TEXT, op TEXT,                 -- the first op that failed
  reason TEXT NOT NULL, detail TEXT,          -- section 5.2
  base_v INTEGER, current_v INTEGER,          -- the version the client had vs the row's version on the hub
  attempted TEXT NOT NULL,                    -- the whole rejected batch, JSON (the ops as sent)
  "current" TEXT,                             -- the row as it was on the hub, JSON (null if missing)
  attempted_at INTEGER NOT NULL,              -- device clock, ms
  arrived_at INTEGER NOT NULL,                -- hub clock, ms
  arrived_seq INTEGER NOT NULL,               -- hub head when it arrived
  status TEXT NOT NULL DEFAULT 'open',        -- open | resolved | dismissed (app-defined values are allowed)
  resolved_by TEXT, resolved_at INTEGER, note TEXT);
```

It is read like any table (subscribe to it). **Read policy (normative, decision 9):** a user receives the rows where `user_id` is their own; the scope's commissioner (admin role) receives all; no other row is delivered. The hub writes rows into it; clients may only change `status, resolved_by, resolved_at, note`, subject to the table policy (the library's default policy: the scope's admin roles only).

**The log obeys the read policy of the row it describes (normative; IMPLEMENTED and tested in the hub).** When the hub writes a rejection, `current` and `current_v` are filled in only if the principal whose batch was rejected may read the current row under the table's read policy (`read(principal)` of DESIGN 7.3) at that moment; otherwise both are `null`, exactly as if the row did not exist. `attempted` is the writer's own batch and is always kept. Everything else in the row (reason, base version, timestamps) carries no data of other users. There is one log row per rejection, stored once: the commissioner, who receives every log row, therefore sees `current` as `null` in rows whose writer could not read it, and reads the row itself from its own table where the commissioner's read policy allows it. (The hub test inserts a duplicate id of another team's `lineup_lock` row as a manager: refused `forbidden`, her log row has `current = null` and `current_v = null`; with the check removed the test fails and shows the other team's row in her log.)

## 10. Schema versioning on the wire

* The schema version is the index of the last Drizzle migration (`meta/_journal.json` `idx`), recorded with the file hash in `_dd_migrations`.
* Each migration is classified at build time as **additive** (only `CREATE TABLE`, `CREATE INDEX`, `ALTER TABLE ... ADD COLUMN` that is nullable or has a default) or **breaking** (anything else, including every table rebuild).
* `minClientSchema` = the index of the last breaking migration. A client below it is refused (4401). A client at or above it is served, even if older than the hub, with these rules: columns the client does not have are not in its local rows (it ignores unknown columns in frames); columns the hub does not have are ignored in its writes; a table the client does not have is never subscribed (a sub on a table the hub does not know is a `suberr`).
* A client newer than the hub (4402) waits: the hub scope migrates lazily when it next wakes after a deploy, and the Worker bundle that contains the new migrations has to be deployed before the app ships. In practice a deploy is hub first, app second; 4402 covers the window.
* A migration that changes ROWS (an UPDATE/INSERT/DELETE inside the migration file) runs with capture off, so clients are not told; it is classified breaking and the hub bumps the epoch when it applies one, so every client resyncs with `reset`.
* A wake-time migration whose estimated cost exceeds the budget is not attempted: the scope answers 503 on upgrade and `error maintenance` + close 4503 on sockets until an operator finishes it (chunked path). Clients treat 4503 like a long backoff.

## 11. Import verification (IMPLEMENTED, local)

Not part of the client protocol; hub RPC used by tools: `importBatch({job, cursor, rows:[{t,row}]})` upserts full rows in one commit and stores `cursor` under `import:<job>`; a call with `cursor <= stored` is a no-op (`stale: true`), so a crashed importer resumes by asking for the stored cursor. `stats(tables)` returns `{count, checksum}` per table: the checksum is the sum (mod 2^32, two independent FNV-1a 32-bit hashes) over rows of `hash(pk + "\0" + canonicalJson(row))`, order independent. Canonical JSON = keys sorted, no whitespace. The same function runs in the exporter to prove equality (`src/core/checksum.ts`; spike F).

## 12. Conformance vectors

| Vectors | Status |
|---|---|
| `conformance/capture/vectors.json` + `schema.sql` + `capture.sql` + `system.sql`: SQL statements in, expected wire ops out | 22 cases, run in Node, Chromium WASM, Swift (Linux system SQLite), Durable Object SQLite |
| `conformance/predicate/vectors.json`: 200 (expression, matching ids) cases over 40 fixed rows | generated by the fuzz; Swift runner NOT written |
| `conformance/frames/client.json` + `todo.migrations.json`: 12 client transcripts | WRITTEN, run by `tests/frames.test.ts` against the TypeScript client; Swift runner NOT written (section 12.1) |
| `conformance/frames/hub.json`: 10 hub transcripts | WRITTEN, run against the TypeScript hub (for a second hub implementation) |
| `conformance/frames/window-client.json` + `mail.migrations.json`: window transcripts over the mail schema | WRITTEN, run by `tests/frames.test.ts`; Swift runner NOT written |
| `conformance/frames/window-hub.json`: window transcripts for a hub over the mail schema | WRITTEN, run against the TypeScript hub |

### 12.1 Frame vectors (what a Swift client must reproduce)

`client.json` is a list of vectors. Each is a story told from ONE client's point of view, with the hub's frames recorded from the real hub (the vector does not need a hub to run). A runner creates a database with the migrations from `todo.migrations.json` (each migration: its `statements`, then its `capture` statements, in one transaction, foreign keys off), starts a client with the vector's `clientId` and `subs`, with the clock fixed at `now` and batch ids handed out from `uuids` in order, then executes `steps` in order:

| Step | The runner does |
|---|---|
| `{connect: true}` | the transport opened: the client sends `hello` |
| `{disconnect: true}` | the transport closed (local state is kept) |
| `{recv: <frame>}` | deliver this hub frame |
| `{write: [{sql, params}]}` | execute these statements as ONE local write transaction (capture on, `txn` bumped, batch queued) |
| `{addSub: <sub>}`, `{removeSub: "<id>"}` | the app starts or stops holding a slice |
| `{extend: {id, more?}}`, `{shrink: {id, n}}`, `{pin: {id, on}}` | the app scrolls a window back, makes it n rows, keeps everything (7.2.1) |
| `{clock: <ms>}` | set the clock (becomes the `at` of later batches) |

After every step except `clock` the runner compares everything in `expect`: `sent` (the frames the client sent during this step, as parsed JSON, in order), `rows` (for each listed table, `SELECT *` ordered by primary key; values compared as JSON), `status` (`offline | syncing | live`), `pending` (unacknowledged batches), `lastSeq`, `rejections` (batches refused during this step: `batchId`, `reason`, `detail`, `opIndex`, `tables`), `reconnect` (the client asked its transport to reconnect: a gap), and `errors` (codes of `error`/`suberr` frames received). Object key order is irrelevant.

`hub.json` is the same idea for a hub: `steps` are `connect` (a named socket with a principal), `send` (a client frame), `sendRaw`, `close`, `ingest`, `restart` (evict and wake; `tamperEpoch` simulates a restore), `clock`; `expect` maps socket names to the frames and close code they saw during the step. The hub runs with deterministic ids (epoch `id-0001`, conflict ids `id-NNNN`) so frames compare exactly. `limits` in a hub vector sets `HubLimits` overrides.

The files are generated: `npm run conformance:frames:build` records them from the implementation; `tests/frames.test.ts` fails when the committed JSON differs from what the implementation records, so a protocol change is a reviewed diff.

## 13. Implementer notes for Swift

* Use the same SQL files: `NNNN_<name>.sql` (Drizzle migrations, split on `--> statement-breakpoint`) then `NNNN_capture.sql`, in order, each migration in one transaction, then record `schema_idx` and `schema_hash`. Run `PRAGMA foreign_keys = OFF` before and keep it off on the client (partial replica).
* All timestamps you store are INTEGER milliseconds; the library never interprets app columns.
* A write wrapper must increment `_dd_ctl.txn` inside the same transaction as the app's statements (`UPDATE _dd_ctl SET v = v + 1 WHERE k = 'txn'`). With GRDB: `dbQueue.write { db in try db.execute(sql: txnBump); ... }` wrapped by the library's `dd.write`.
* JSON: `JSONSerialization` yields `NSNumber` for numbers; distinguish integer from real by the SQLite value you read, not from the JSON, and compare ops by canonical JSON, as the Swift capture spike does.
* Decision 7: the Swift package bundles a known SQLite build, so the behaviour does not depend on the Apple system library (not tested here: this machine has no Apple toolchain; the Linux spike used system SQLite 3.46.1). Triggers and the JSON functions are required; the conformance vectors run against the bundled build.
