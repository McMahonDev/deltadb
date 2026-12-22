# Adoption: Benchwarmer and mail

Success rule from the brief: **both Benchwarmer and mail must work on this**, and Benchwarmer must be fully movable to Cloudflare by data import, with no Postgres and no Zero.

**Updated 2026-12-16 (phase M1):** the mail app resumed on deltadb, web first and Swift later: the headless backend (auth, per-user hub, IMAP ingest, write-back, send, bodies, search) is built in `~/websites/mail/apps/server` against fake servers, local only; what it taught the library is DESIGN 24.

**Updated 2026-12-15 (phase 0, user decisions; DESIGN.md "Decisions recorded"):** Benchwarmer is rewritten around the library, not ported as a drop-in, and the library does not emulate Zero mutators (1, 1.5); no server-function tier in v1 (2); build order is engine core, then Benchwarmer leagues on a TypeScript client, then the Swift client and windows, then mail, which stays paused until then (4, section 3); the schema is ported to sqlite-core with the single-column primary key rule (10, 1.3); mail's `message` and `draft` tables are `lww` (5, section 2).

**Updated 2026-12-15 (phase 1a, built and measured; DESIGN section 21):** the engine core is built in TypeScript (hub, Node/Worker client, browser client with one database owner for many tabs, migrations with a budget, conflict log, ingest/import/export), and a port of Benchwarmer's 36 league tables with synthetic data runs on it: rules, the draft pick `onWrite` hook, the trade state machine, team-private tables, a six-step league night, the same tables as real Durable Objects under `wrangler dev`. The audit in 1.5 is therefore partly done (what the proving ground implemented is listed there). Everything below that says "not built" still is: windows, reactors, the Swift client, reference data delivery (open).

**Updated 2026-12-15 (phase 1b, built and measured; DESIGN section 22):** the audit in 1.5 is done: all 74 mutators are classified (44 plain writes, 22 plain writes plus a hook, 7 timer jobs, 1 Worker lifecycle operation) and 61 are built and tested, including the three hardest (draft clock with autopick, trade accept, waiver claim and processing) on `onWrite` plus the Durable Object alarm. `db.call` is not needed. The league client (typed actions, screens' slices, a read-only per-sport scope next to a slim `player` table) runs through one `ScopeManager`; reference data is a live socket scope (decision 17). Still not built: windows, reactors, the Swift client, 13 classified mutators (1.5).

**Updated 2026-12-15 (windows phase, built and measured; DESIGN section 23):** windows are built in TypeScript (hub, client, browser owner, wire frames, frame vectors) and exercised by a mail proving ground in `examples/mail-proving-ground/` (schema, rules, ingest, synthetic 200,000-message mailbox, scenario, measurements). A window is a shape plus one order column plus a size; the hub resolves it once into a bound and then keeps a stateless range; the client grows, trims and refills it; `pin` keeps everything. Local FTS5 search and "search the server too" work with no library feature beyond skipping FTS tables. The mail mapping in 2.2 and the phase table in 3 are updated; open product questions are DESIGN 23.12. Remaining for mail: the stable-id and importer changes, the IMAP ingest Worker and reactors on the new base, the Swift client, a real iPhone run.

Sources read (read-only): `~/websites/benchwarmer` (CLAUDE.md, `packages/db/src/schema/*`, `packages/zero/src/*`, ingest worker), `~/websites/mail` (ARCHITECTURE.md, `spikes/imap-do/FINDINGS.md`, `db/schema.ts`, hub, model, actions, outbox), `~/websites/livesync` (README, DESIGN, docs, import tool, Benchwarmer example). Counts below come from those files; where I estimate, it says so.

## 1. Benchwarmer (by import)

### 1.1 What it is, measured from the repo

| Fact | Value (source) |
|---|---|
| Tables | 52 `pgTable`s: auth 5, league 36, sports 11 (`packages/db/src/schema/{auth,league,sports}.ts`) |
| Primary keys | All 36 `league.ts` tables have ONE text `id` primary key, with composite identities already encoded in the string (`${draftId}:${overall}`, `${leagueId}:${playerId}`, `${tradeId}:${teamId}`). Six `sports.ts` reference tables have composite keys (`player_external_id`, `player_game_stat`, `team_game_stat`, `unmatched_player`, `projection`, `player_week`); they need a concatenated surrogate `id` column in the port. deltadb v1's single-column-PK rule is therefore a small change for the league scope and a mechanical one for reference data |
| Dialect | Postgres (`pg-core`): enums, `jsonb`, timestamps, arrays. SQLite port required (below) |
| Client data layer | Zero custom mutators (about 75 `defineMutator`s across `mutators.ts` 901 lines, `cards.ts`, `trades.ts` 668, `waivers.ts` 306, `offseason.ts` 343, `rules.ts` 592) and `queries.ts` (374 lines); about 4,000 lines in `packages/zero/src` |
| Auth context | `ZeroContext { userID, leagues: { leagueId: role }, system? }`; helpers `requireCommissioner`, `requireTeam`, `isCommish` |
| Ingest | Worker using Drizzle `onConflictDoUpdate` upserts in 500/1000-row chunks (player sync etc.) |
| Data shape | per-league tables (small); reference data: ~900 active players, ~12k NFL `playerGameStat` rows per season, ~330k hockey plays per season; per-user tables |

### 1.2 Mapping onto scopes

| Scope | Hosting | Content |
|---|---|---|
| `league:<id>` | one Durable Object per league | the per-league tables of `league.ts`: league, teams, members, drafts, picks, roster, lineups, waivers, trades, rules votes, transactions, cards; a slim `player` table (BUILT); server-only `timer`, `outbox`, `league_secret` |
| `user:<id>` | one Durable Object per user | profile, memberships list, notification prefs, per-user read state (the `viewed/read/readAll/clear` mutators are writes to a user's own rows) |
| `sport:<id>` (was `ref:`) | one Durable Object per sport | season, pro teams, rich players, games, per-game stat lines, projections, plays: written only by ingest, read-only to clients; BUILT as `SportHub` (live socket scope, decision 17) |
| global | D1 | invite tokens, scope directory (as decided), auth tables if the auth library keeps its own store |

Resolved in phase 1b: league rules that need player attributes (position needs on a draft pick, roster limits, who can play which slot) read the slim `player` table in the league scope; anything needing the sport scope's rich data (injury, kickoff times) is either shown on the device by joining two scopes in JS, or fed into the league scope as a slim table by the same ingest run (the `lineup_lock` pattern; `cards.play` is the one mutator that needs it).

### 1.3 Schema port (the part the vision glosses over)

"Fully movable by data import" is true of the data. The schema is a rewrite from `pg-core` to `sqlite-core`, then a transform in the importer:

| Postgres | SQLite (Drizzle) | Importer transform |
|---|---|---|
| `pgEnum` | `text` + `CHECK (col IN (...))` | none; value strings are the same |
| `jsonb` | `text` holding JSON | `JSON.stringify` |
| `timestamp` | `integer` ms since epoch | `Date.getTime()` (UTC) |
| `boolean` | `integer` 0/1 | map |
| arrays | `text` JSON | stringify |
| `numeric` / `bigint` | `real` / `integer` | check values stay below 2^53 (a hard v1 rule) |
| FKs, uniques, checks | same (`foreign key`, `unique`, `check`) | none |
| composite PK (6 reference tables) | surrogate `id` = the key parts joined with `:` | compute in the importer and in the ingest Worker |

**Done in phase 1a for the league scope:** `examples/benchwarmer-league/schema.ts` ports all 36 league tables (32 in the league scope plus two added tables, `player` and `league_secret`, and 4 in a user scope) exactly by the table above; every table already had one text `id`, so the single-column rule cost nothing; the Postgres enums are CHECK constraints that now also run on every device, two foreign keys to tables outside the scope (user, season) were dropped, and `league.invite_token` moved to the server-only `league_secret` because rows sync whole. The six `sports.ts` tables with composite keys, the player/stat tables and the auth tables are NOT ported (reference data is decision 15, auth stays where it is).

Generated migrations are SQLite SQL from `drizzle-kit generate` (MEASURED in spike B). The `league.ts` tables use FKs with cascades; those are the reason the migration runner's foreign-key handling matters (SPIKES.md, spike B and G).

### 1.4 Import path (reuse from livesync, adapted)

Livesync already has a Benchwarmer exporter and an import tool: NDJSON, resumable by cursor, verified by count and checksum (`example/benchwarmer` transform/export, `src/import.ts`). deltadb keeps the mechanics and changes the unit from "collection document" to "table row with the SQLite column names":

1. Export per scope from Postgres (read-only, repeatable): a league's rows from all league tables; the user's rows; the reference tables.
2. Transform with the table above, emit NDJSON `{t, row}` per row, and compute the checksum with `src/core/checksum.ts` (same function the hub uses).
3. `importBatch` in 500-row batches with the cursor; `stats` compares count and checksum per table. MEASURED in spike F: crash and resume, replayed batch is a no-op, 12,000 rows verified equal.
4. Dry runs are free (an import into a scratch scope and back out). Cutover: stop writers on Postgres, export the delta (or all), import, verify, switch clients and the ingest Worker. Rollback is "point clients back at Postgres" until the first write lands on the new system.

Built in phase 1a: `importBatch`/`importCursor`/`stats`/`exportRows` and `ingestRows` on the hub (tested in Node and in real workerd, including a crash-and-resume by cursor and a checksum comparison); the synthetic league (1,148 rows) imports in 27 ms locally. The Postgres-side exporter is NOT written (no real data was read in this phase).

Not measured: import speed at Benchwarmer scale (the hockey plays table is the largest at about 330k rows per season: at the measured 8,500 rows/s over local HTTP that is about 40 s per season locally; production unknown), and memory in the hub for a big batch.

### 1.5 The mutators: what they become (phase 1b: audited, built, tested)

**Decisions 1 and 2 stand: no mutator-emulating tier, no `db.call`.** The audit read every Zero mutator (`mutators.ts` 22, `cards.ts` 9, `offseason.ts` 11, `trades.ts` 9, `waivers.ts` 6, `rules.ts` 17; 74 in all, the phase 0 estimate said about 75) and classified each in `examples/benchwarmer-league/mapping.ts`, which a test keeps honest: every row marked `built` must name an action or job that exists.

| Class | Count | Built | Meaning |
|---|---|---|---|
| plain | 44 | 44 | the client writes rows with Drizzle; constraints and the table's `policy` are the whole rule |
| hook | 22 | 14 | a plain write plus an `onWrite` hook on the hub: derived rows, the hub's clock or randomness, rules over several rows, notifications |
| timer | 7 | 3 | the server does it at a time, not on request: a `timer` row run by the Durable Object alarm (`HubConfig.onAlarm`) |
| worker | 1 | 0 | `league.create`: a new scope, made by the Worker in front of the objects |
| all | 74 | 61 | |

The original estimate was about 30 plain, 10 with a hook and 35 needing a different design. The audit moved most of the "different design" group to plain or hook: votes, claims, bids and proposals are plain private rows, and trade, draft and waiver logic is a hook over one or two rosters that already live in the league scope. What stayed server-driven is exactly what depends on time: the draft clock and autopick, the trade review and offer expiry, the daily waiver run, plus the ballot and the card reveal and auction.

**The pattern** (DESIGN 22.2): a plan is a list of statements computed from the current rows; the client write runs it in the hook, the alarm runs it from a `timer` row through `ingest`; cross-scope effects (a manager's notification) go through an `outbox` table the alarm delivers. Draft pick and autopick share one function, so do trade accept and approve.

**Plain writes (44).**

| Mutator | State | Scope | What it becomes |
|---|---|---|---|
| `league.rename` | built | league | UPDATE league; policy: commissioner |
| `league.setDuesPaid` | built | league | UPDATE league_member; policy: commissioner |
| `team.rename` | built | league | UPDATE fantasy_team; policy: own team |
| `team.setAutodraft` | built | league | UPDATE fantasy_team.autodraft; the draft clock reads it |
| `draft.setup` | built | league | UPDATE draft while scheduled (rounds, seconds, order); policy validates the order lists every team once |
| `draft.queueAdd` | built | league | INSERT draft_queue; policy: own team |
| `draft.queueRemove` | built | league | DELETE draft_queue |
| `lineup.move` | built | league | up to three UPDATEs of roster_entry.slot in a legal order; one starter per slot is a partial UNIQUE index, 'can play this slot' is the hook's check |
| `lineup.auto` | built | league | the same pure `autoLineup` the app shows, written as one batch |
| `lineup.set` | built | league | one batch of slot UPDATEs |
| `lineupDay.set` | built | league | upsert one lineup_plan row (daily sports); policy: own team |
| `waivers.claim` | built | league | INSERT waiver_claim; policy checks the player is free, the drop is yours, the bid fits your FAAB |
| `waivers.update` | built | league | UPDATE a pending claim's bid or drop |
| `waivers.cancel` | built | league | UPDATE status = canceled (pending claims only) |
| `waivers.reorder` | built | league | one batch of rank UPDATEs |
| `waivers.setOrder` | built | league | UPDATE fantasy_team.waiver_priority (the commissioner's column) |
| `trades.reject` | built | league | UPDATE status (receiver); the hook clears the timer |
| `trades.cancel` | built | league | UPDATE status (proposer) |
| `trades.veto` | built | league | commissioner UPDATE review -> vetoed |
| `offseason.propose` | built | league | INSERT proposal + the proposer's own yes in one batch (the rule-change validation is a pure function both sides can run) |
| `offseason.vote` | built | league | upsert proposal_vote; id = proposal:team |
| `offseason.withdraw` | built | league | UPDATE status; policy: the proposer, or the commissioner |
| `offseason.decide` | built | league | UPDATE a tied proposal (commissioner); the tie is a policy check on the row |
| `offseason.setNextDues` | built | league | UPDATE league_member.next_dues_paid |
| `offseason.scheduleDraft` | built | league | UPDATE draft.scheduled_at (commissioner, draft not started) |
| `offseason.setOrderMethod` | built | league | UPDATE draft.order_method / order (commissioner, draft not started) |
| `cards.discard` | built | league | UPDATE card.status = discarded; policy: your own card, from your hand |
| `cards.bid` | built | league | upsert card_bid; policy: the card is on the block, the bid fits your FAAB |
| `cards.cancelBid` | built | league | DELETE a pending card_bid |
| `changeRequest.create` | built | league | INSERT change_request; policy: you file as yourself |
| `changeRequest.vote` | built | league | upsert change_request_vote |
| `changeRequest.withdraw` | built | league | UPDATE status; policy: the author |
| `changeRequest.decide` | built | league | UPDATE status; policy: commissioner |
| `profile.update` | built | league | UPDATE fantasy_team name (and logo as a data-URL text): own team |
| `layout.save` | built | user | upsert user_layout in the user's own scope |
| `visit.save` | built | user | upsert user_visit in the user's own scope |
| `visit.viewed` | built | user | UPDATE user_visit |
| `visit.clear` | built | user | UPDATE user_visit.cleared |
| `visit.unclear` | built | user | UPDATE user_visit.cleared |
| `redzone.set` | built | league | upsert redzone_screen (id = league:user); policy: your own |
| `notification.gameAlerts` | built | league | UPDATE league_member.game_alerts (own row) |
| `notification.read` | built | user | UPDATE notification.read_at in the user's scope (only read_at is writable) |
| `notification.readSome` | built | user | one batch of read_at UPDATEs |
| `notification.readAll` | built | user | one batch of read_at UPDATEs |

**Plain write plus `onWrite` hook (22).**

| Mutator | State | Scope | What it becomes |
|---|---|---|---|
| `league.addPlaceholderTeams` | built | league | INSERT fantasy_team (commissioner, before the draft); hook appends the team to the draft order and the waiver priority |
| `team.decideLeft` | mapped | league | commissioner decides keep or release for a team whose manager left; release drops the roster to waivers: a hook on fantasy_team, same code as roster.drop |
| `draft.start` | built | league | UPDATE draft.status = live; hook stamps the deadline with the hub's clock and writes the timer |
| `draft.pause` | built | league | UPDATE draft.status = paused; hook keeps the remaining time, clears the timer |
| `draft.resume` | built | league | UPDATE draft.status = live; hook gives the remaining time back |
| `draft.pick` | built | league | INSERT draft_pick; policy checks turn and role; hook adds the roster entry, moves the clock, completes the draft |
| `draft.undo` | built | league | DELETE draft_pick (commissioner, last pick only); hook gives the player back and winds the clock |
| `roster.add` | built | league | [DELETE roster_entry,] INSERT roster_entry in one batch; hook checks the roster limit and writes the activity feed; policy checks waivers and locks |
| `roster.drop` | built | league | DELETE roster_entry; hook puts the player on waivers (server clock) and writes the feed |
| `trades.propose` | built | league | INSERT trade + items in one batch; policy checks each item is the sender's; hook stamps the expiry and starts its timer |
| `trades.accept` | built | league | UPDATE trade.status = review (the request); hook validates against the rosters now, then opens the review or executes (trade-exec.ts) |
| `trades.vote` | built | league | INSERT trade_vote; hook vetoes the trade when enough teams said so |
| `trades.approve` | built | league | commissioner UPDATE review -> completed; the same execution as accept |
| `trades.reverse` | built | league | commissioner UPDATE completed -> reversed; hook moves players and picks back |
| `offseason.openBallot` | mapped | league | UPDATE league.ballot_closes_at (commissioner); a hook writes the closing timer and notifies; same shape as draft.start |
| `offseason.closeBallot` | mapped | league | UPDATE league.ballot_closes_at = now; the hook resolves the ballot: tally per proposal (logic.ts `tally`), apply passed settings changes |
| `offseason.runLottery` | built | league | UPDATE draft.lottery_at; the hook shuffles the order with the hub's randomness |
| `cards.play` | mapped | league | INSERT/replace card_play + card_signal; needs the week's kickoff times INSIDE the league scope (the lock check): the ingest Worker writes a slim `kickoff` row per pro team and period, the same way it writes lineup_lock |
| `cards.unplay` | mapped | league | DELETE card_play before its lock: the same kickoff data |
| `cards.lateSwap` | mapped | league | UPDATE card_play with a swap: roster arithmetic (pure `canPlay`) plus the kickoff data |
| `cards.deal` | mapped | league | the starting hands are dealt when trickPlays is switched on after the draft: a hook on the league row, or the Worker |
| `settings.update` | mapped | league | UPDATE league.settings (commissioner); a hook runs the shared `settingsProblems` and marks the answered change request applied |

**Timer jobs (alarm) (7).**

| Mutator | State | Scope | What it becomes |
|---|---|---|---|
| `draft.autopick` | built | league | the clock's alarm makes the pick with the same consequences code (draft-clock.ts) |
| `waivers.process` | built | league | the daily run: resolve every ripe claim in one commit (waiver-run.ts), results are rows |
| `trades.process` | built | league | offers that ran out expire; reviews that ended execute or fail |
| `offseason.resolveBallot` | mapped | league | the same resolution, at ballot_closes_at (timer kind `ballot`) |
| `cards.reveal` | mapped | league | at the week's first kickoff: flip the plays; a timer per week, written by the Worker with the kickoff data |
| `cards.auction` | mapped | league | close the lot at its waiver run: the same shape as waivers.process |
| `changeRequest.close` | mapped | league | close votes whose time is up: a timer per open request |

**Worker lifecycle (1).**

| Mutator | State | Scope | What it becomes |
|---|---|---|---|
| `league.create` | mapped | worker | a new scope: the Worker creates the league's Durable Object, seeds it with `ingestRows`, and writes the membership into the user's scope |

**Not built (13), and what each needs.** `league.create` (the Worker creates the object and seeds it with `ingestRows`, and writes the user's membership), `team.decideLeft` and `settings.update` (hooks of the same shape as `roster.drop` and the rule-change vote), `offseason.openBallot/closeBallot/resolveBallot` and `changeRequest.close` (a hook and a timer like the draft start and the trade review), `cards.play/unplay/lateSwap` (a hook that needs the week's kickoff times in the league scope: a slim table fed by the ingest run, as `lineup_lock` is), `cards.reveal/auction` (timers like the waiver run), `cards.deal` (the ingest or a hook dealing hands into per-team private rows).

**Evidence that `db.call` is not needed** (the question decision 2 left open): no mutator needs a result the caller cannot read from rows a moment later (a claim's outcome, a trade's state and a pick's roster entry are rows); no mutator needs a transaction across scopes (cross-scope effects are one-way and may be late, so an outbox fits); randomness and the clock are the hub's inside hooks and jobs (`lottery_at` is a request, the hub shuffles); the three hardest jobs ran on `onWrite` plus `onAlarm` and their tests include the failure cases (stale accept, roster changed during review, full roster, a duplicate alarm, a restart between a pick and its alarm). The price of staying without a function tier is four small library additions (DESIGN 22.6: an after-commit hook, library-owned timers, a trusted write with a callback, batch and client id in `PolicyCtx`). The most important rewrites the old estimate did not predict: a swap of two starters is three ordered writes made legal by a partial unique index on (team, slot) instead of an "after the whole batch" check; "can this player fill that slot" is a hook check per write; anything a manager must not see needs its own table (waiver claims are private until decided, then public).

If a later phase finds a mutator that fits none of these, that list is the input to the question whether to add the function tier (DESIGN 7.5); nothing is built for it.

### 1.6 Pieces specific to Benchwarmer

* **Commissioner overrides** are the same writes under a role that passes the policy (API.md section 2.1). Every override is also a normal row diff; an audit row (`transaction` table) can be written in the same commit by a hook.
* **Draft clock and autopick (BUILT, DESIGN 22.3)**: the clock is a `timer` row; the Durable Object alarm runs the autopick through the same function the manager's pick uses. MEASURED in real workerd: with nobody connected, a 2 second pick clock autopicked from a real alarm and the notification reached the manager's own object. Hibernation (MEASURED: object re-created after idle with sockets intact) means the alarm, not an in-memory timer, owns the clock.
* **Notifications** (BUILT as an outbox, DESIGN 22.2): a row in the league's `outbox` table in the same commit as the cause; the alarm delivers each to the manager's own scope (a Durable Object RPC). Email and push are drained from the user scope by the app (`packages/email` stays).
* **Ref data fan-out (BUILT, decision 17)**: ingest writes the sport scope with `ingestRows`; screens subscribe by narrow predicate (a week of games or stat lines, one game's plays, one player's season), with `season_id`, `period` and a `tail` flag written onto the rows so a single-table predicate can express it. The league hubs get the slim `player` rows from the same ingest run (not built here: no real ingest Worker yet). Plays are subscribed per game, never as a whole table. A device that opened the lineup and matchup screens held 7% of the synthetic season.
* **Zero queries (`queries.ts`) become SQL/Drizzle queries** with `observe`. This is the largest client-side change and is mostly mechanical; it is the bulk of the "client rewrite" effort below.
* **Per-league cost**: one Durable Object per league, hibernating when nobody is connected; rows written per change about 4-6 (DESIGN 4); at the documented prices a league's monthly storage-op cost is negligible compared with the included 50 M rows written. League count is not known to me, so I did not model it.

## 2. Mail

### 2.1 What it is today (read from the repo)

* Per-user Durable Object running livesync's hub; bodies in R2; account, sync state and keys in D1 (`mail_accounts`, `sync_state`, `user_keys`; Drizzle schema is already sqlite-core).
* IMAP poll every 5 minutes via an alarm, plus IDLE only while a client socket is open (a Durable Object cannot hold an IDLE connection alone: sockets drop every 4.5-7.5 minutes and Zoho never pushes; `spikes/imap-do/FINDINGS.md`). This stays exactly as it is.
* Messages: about 25 columns (JSON arrays for labels, to, cc, refs), windows of 60,000 rows (by box, date index), `pend` counter, collections for drafts, snoozes, notices, outbox. Outbox rows drive IMAP write-back with undo on failure. Row ids embed uidvalidity and uid.

### 2.2 Mapping

| Mail concept | deltadb |
|---|---|
| per-user hub | scope `mailbox:<user>`, one Durable Object (unchanged shape) |
| message collection | table `message`, `conflict: "lww"` (the user's `box`/`flags`/`labels` change is orthogonal to IMAP flag and uid updates; under `reject` almost every archive would conflict with ingest) |
| JSON array fields | TEXT JSON columns |
| 60,000-row window | a `message` shape with `.window({ order: "date", dir: "desc", limit })` (BUILT in the windows phase, DESIGN section 23, PROTOCOL 7.2; the default is a few hundred rows per list, "keep everything" is `pin`) |
| drafts, snoozes, notices | tables; drafts `lww`; snoozes with a hub alarm (API.md section 7) |
| outbox | table + server reactor drained after commit (IMAP/SMTP), success/failure written back via ingest, failure restores the server value |
| IMAP poll | alarm to `ingestLocal` (API.md 4.2); network calls outside the transaction |
| bodies | R2 as today; row holds `body_key`, `size`, `sha256` |
| local search | FTS5 over `message` as a LOCAL-ONLY virtual table with triggers on `message` (they fire whether a row came from the user or the hub). MEASURED: FTS5 works in sqlite-wasm and in the DO; the generator must be told which tables are local-only (the `tables` option exists, the declaration does not) |
| `pend` counter | gone: the number of unacknowledged batches (`_dd_out`) and open `outbox` rows is the information |
| row id = uv+uid | **change to a stable id** (content hash of Message-ID, or a UUID) with `(folder, uv, uid)` as ordinary columns: the primary key is immutable on the wire, and a move between folders changes the uid |

### 2.3 What mail needs that Benchwarmer does not

1. **Windows** (the 60k bound, extend, rebound) in the hub: the biggest build item.
2. **Reactors** after commit (IMAP/SMTP write-back) with retry and undo.
3. **Snapshot size**: a first sync of 60,000 rows of 25 columns is tens of MB of JSON. Not measured (spike F measured 9,600 small rows in 790 ms). Needs chunking (done: 500 rows per frame), compression (workerd `permessage-deflate` availability: UNVERIFIED) and progressive "inbox first" ordering.
4. **FTS5 local index** build time for 60,000 rows on iOS: unmeasured.

### 2.4 What mail does NOT need

No cross-row server invariants; no named server functions (send/archive/label are row writes plus reactors); no cross-scope data.

## 3. Phased plan with rough effort

Effort is in **focused person-weeks of competent engineering** with a ±50% band, built on the spikes (which already contain the hard unknowns for capture, migrations, conflicts and fan-out). Livesync's own estimate for replacing Benchwarmer's data layer on an existing engine was 14-20 person-weeks; I used that as a cross-check. How that maps to calendar time under your agent-driven workflow is not something I can estimate.

| Phase | Content | Effort |
|---|---|---|
| 0. Decide and de-risk (DONE for the questions and the production runs, 2026-12-15; Apple-device checks remain) | answer the report's questions; deploy the spike hub to a throwaway Cloudflare Worker and re-run spikes C, D, E against production (done, DESIGN 15, SPIKES.md); run the capture vectors on a real iPhone and Mac (Apple SQLite); test ATTACH in WASM; measure a 60k-row snapshot; write frame-level conformance vectors (hello, delta, snapshot, gap, ack, duplicate, rejection) | 2-3 |
| 1. Core engine (TypeScript) (DONE in phase 1a, 2026-12-15, except: write-wrapper misuse detection and ticket minting, which is the app's; see DESIGN 21) | hub and client hardened: epoch and compaction, `_dd_batch` retention, abuse limits, authenticate hook, reconnect/backoff, `sub`/`unsub`, `deltadb generate` CLI (BLOB/composite refused, FTS skipped), multi-tab web client (Web Locks leader + dedicated Worker + BroadcastChannel, pre-sized sahpool; a SharedWorker cannot hold sync handles), import/export tools, wake migration budget with a chunked path | 8-12 estimated; actual not tracked |
| 2. Swift client | port the engine including rebase, GRDB integration, codegen of row types, conformance runner in Swift, Apple SQLite check (bundle SQLite if needed) | 5-7 |
| 3. Windows (DONE in TypeScript in the windows phase, DESIGN 23: hub, client, browser owner, mail proving ground, measured; Swift remains) | bound/extend/rebound per socket and sub, on the trigger-captured base | 3-5 |
| 4. Server writers and reactors (PARTLY DONE in phase 1b: the plan-statements, timer-row and outbox pattern is built and used by the draft clock, trades and waivers; the library additions in DESIGN 22.6 remain) | alarms, outbox/reactor framework with retry/undo (decision 2: **no `db.call` tier**; it is a design note only) | 2-3 |
| 5. Benchwarmer (rewrite around the library, decisions 1 and 10; the TypeScript league client and 61 of 74 mutators DONE in phase 1b on synthetic data) | sqlite schema port (done), importer transform and verification, policies and hooks (done for 66 mutators, 13 classified), the slim `player` feed and the sport scope's ingest Worker, the UI (queries.ts to the screens' slices is built, the pages are not), ingest rewrite (100-parameter chunking), cutover rehearsal | 10-16 estimated (not re-estimated after 1b) |
| 6. Mail | schema/id changes, importer from the existing hub, IMAP ingest and reactors on the new base, windows integration, FTS, client swap | 5-8 |
| Total | | about 36-55 |

**Order (decision 4, user): engine core (1), then Benchwarmer's league scopes on a TypeScript client (no windows needed), then the Swift client (2) and later windows (3), then mail (6).** Reason: Benchwarmer is the one with a hard exit requirement (leave Postgres and Zero) and its slices are predicate-expressible; mail already works on livesync, so it can wait for windows. The mail app stays paused until then.

## 4. Risks, ranked

| # | Risk | Why | Mitigation |
|---|---|---|---|
| 1 | Volume of server-only logic in Benchwarmer | RETIRED in phase 1b: the audit found 30 mutators (22 hooks, 7 timers, 1 lifecycle) not 35, all fit hooks, timers and an outbox, and the three hardest are built; the 13 not built fit the same shapes (1.5). What remains is the cost of the library additions in DESIGN 22.6 | the 13 are the next Benchwarmer tasks; the function tier stays out (decision 2) |
| 2 | Reference data reachable from league transactions, and global reference scopes with many sockets | league rules need player facts; a single sport Durable Object cannot fan out to every user | DECIDED (decision 17): a slim `player` per league fed by ingest, a live sport scope with narrow shapes (a device held 7% of a synthetic season), under about 1,000 concurrent users per sport; R2/CDN snapshots only if that number is wrong. Not yet measured: a sport Durable Object under 1,000 live sockets |
| 3 | Windows (mail) on a trigger-captured base (DONE in TypeScript, 2026-12-15: DESIGN 23; the Swift client does not implement them yet) | the hardest hub logic in livesync; per-socket state in a hibernating object (16,384-byte attachment: the hub refuses a subscription that would not fit with `too_large`; windows will need their state in SQLite instead) | port livesync's design, keep window state in SQLite not the attachment, vectors first |
| 4 | Swift sync engine | the rebase logic is the subtle code; only capture was run in Swift | frame-level conformance vectors now exist (`conformance/frames`: 12 client and 10 hub transcripts, format in PROTOCOL 12.1) and are the Swift client's acceptance test; the Swift package bundles a known SQLite (decision 7), so the Apple system library is no longer a risk |
| 5 | Production behaviour: mostly verified in phase 0, three findings remain | MEASURED in production: the CPU limit (30 s) kills a wake migration of a very large scope and keeps killing it (about 6 to 7 million rebuilt rows per 30 s for a narrow table; the 100k to 300k rows tested were fine); Chromium opens sockets to one host serially (10 scopes = 1.2 s); billing was not inspected | BUILT in phase 1a: budget check before a wake migration and a chunked path for big scopes (DESIGN 10.2), lazy scope activation (`ScopeManager`, DESIGN 17); not re-run on a deployed Worker; check the first invoice |
| 13 | iOS Safari (new in phase 1a; the user requires it) | tested only in Playwright WebKit on Linux and Chromium: storage eviction and quotas, ITP, real tab suspension, private mode, memory in an iOS content process are open | single owner and hand-over design (DESIGN 17.1); a manual script on a real iPhone before the web client is trusted there; keep the local database a cache plus a visible unsent-write count |
| 6 | The write wrapper (transaction grouping) | any app code that bypasses it merges batches; an app that wraps a whole screen in one transaction makes giant batches | detection, lint rule, docs; Drizzle proxy driver as the only recommended path |
| 7 | Conflict UX | default `reject` discards a batch; users lose a bench move because a commissioner touched the same row | per-table `lww` (mail message and draft), column groups later, `dd.retry` later (never an automatic retry, decision 6); design the UI for rejection from day one |
| 8 | Breaking migrations with offline queues | queued ops carry column names of the old schema | expand/contract discipline; tool refuses renames as non-breaking; possible queue rewrite later |
| 9 | Schema port from Postgres | enums/jsonb/timestamps/arrays all change; precision above 2^53 | importer transform + checksum verification + a dry-run rehearsal; the table in 1.3 |
| 10 | Local partial-replica surprises | aggregates, UNIQUE, FK all see only the slice | documented; app-level read RPC for global numbers |
| 11 | Ingest cost and chunking | 100 bound parameters per statement; ~4-6 rows written per change | chunking helper; measure before the hockey plays import; compare with the 50 M rows written included |
| 12 | Removed-user data on devices (the conflict-log leak is fixed: decision 9, tested) | revoked access cannot recall rows already on a device | BUILT: `disconnectUser` + reset snapshot on the next hello drops rows the user may no longer read (tested); rows already seen cannot be recalled before that; encryption at rest is an app choice |

## 5. What each project needs from the library, side by side

| Need | Benchwarmer | Mail |
|---|---|---|
| Capture, queue, conflicts, conflict log | yes | yes |
| Predicate shapes | yes (league, team, game) | yes (box, flags) |
| Windows (limit/order) | no (sport data uses narrow shapes with denormalized columns, DESIGN 22.6 F7) | yes |
| Per-table policies and read policies | yes (roles per league) | minimal (single owner) |
| `onWrite` hooks | yes (draft, trades, waivers, lineup, roster: built) | yes (outbox row) |
| Named server functions | not in v1 (decision 2); the rewrite uses server writers, claim tables and hooks instead (1.5) | no |
| Reactors, alarms, outbox | yes (notifications, draft clock, trade review, waiver run: built on `onAlarm` and an outbox table) | yes (IMAP write-back, snooze, polling) |
| Import by data | yes (Postgres) | yes (existing livesync hub) |
| Swift client | yes (iOS) | yes (iOS) |
| FTS5 local search | no | yes |
| Several scopes per user | yes (leagues + user + ref) | no |
