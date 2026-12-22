# Notes from the Swift port

Findings in the TypeScript engine, the protocol docs and the vectors, and decisions in the Swift side. Nothing in `../src`, `../tests`, `../conformance`
or the docs was edited. Evidence is command output from this machine (Linux, Swift 6.4.3, SQLite 3.55.0).

## Findings in the TypeScript side

1. **`src/core/generate.ts` `swiftTypes` is a stub and wrong for the app that needs it.** Every integer column becomes `Int64` (the mail schema's `unread`, `flagged`, `answered`, `draft`, `has_attachments` are booleans), nothing is emitted for the migrations or the SQL, and the output was never compiled. Suggested fix: delete `swiftOut`/`swiftTypes` and point to `swift/tools/swiftgen` (or call it from `deltadb generate --swift`).
2. **The manifest cannot say "boolean".** Drizzle `integer({ mode: "boolean" })` shows up as `type: "integer"`; only a `default` of `"true"`/`"false"` (a string) betrays it, and a boolean with no default is indistinguishable from a counter. The Swift generator guesses from the default and takes `--bool table.column` for the rest. Suggested fix: add `mode` (and `json` for `mode: "json"`) to each manifest column.
3. **The manifest lists hub-only tables** (the mail example's `outbox`, the todo fixture's `audit`) while `clientMigrations` leaves them out when `serverTables` is set. A generator has to cross-read the two. Suggested fix: `serverOnly: true` per table in the manifest.
4. **PROTOCOL 12.1 does not define the vector encodings the runners rely on**: `target: "pinned"` for an infinite window target, `bound: "unresolved"` / `null` / `{s,i}`, the step kinds (`connect`, `disconnect`, `recv`, `write`, `addSub`, `removeSub`, `extend`, `shrink`, `pin`, `clock`) and the `expect` keys exist only in `conformance/frames/runner.ts`. A second implementation has to read the runner to know them. Suggested fix: a short "vector file format" section.
5. **`hub.json` and `window-hub.json` (15 transcripts) cannot be run by a client implementation.** Only the 20 client transcripts in `client.json` and `window-client.json` are acceptance for Swift; the hub side is only exercised by the live tests (local `wrangler dev`). Worth stating in PROTOCOL 12.1.
6. **HTTP 401/403 on the upgrade.** API.md says `onForbidden` covers "the hub refused this user". In a browser the status of a failed upgrade is invisible (it is just a close 1006), so the TS client cannot tell. `URLSession` can (`task.response`), and the Swift client reports 401/403 as `4403`. This is a deliberate improvement; the TS client could not do it.
7. **The hub never sends 4408** (`resyncRequired`): no site in `src/server/core.ts` uses it, but both clients handle it. Fine, noted so nobody looks for it.
8. **Double-quoted string literals stay enabled** (SQLite's default, same as `node:sqlite`). A misspelled identifier inside `"..."` silently becomes a string. Not changed in the Swift build (it must behave like the engine the vectors came from); `SQLITE_DQS=0` on both sides would be stricter.
9. Nothing wrong found in the replica itself: 22/22, 200/200 and 20/20 pass, and the same vectors with deliberately corrupted expectations fail (the test suite keeps one such check).

## Findings in the platform

- **swift-corelibs-foundation `URLSessionWebSocketTask` (Linux, 6.4.3):** (a) one text message arrives as several `receive` results of at most 4096 bytes (first 4092) with no indication that more follows; (b) a snapshot of ~30 KB of multi-byte text aborts the process: `FoundationNetworking/MultiHandle.swift:286: Fatal error: 'try!' expression unexpectedly raised an error: Error Domain=libcurl.multi Code=8`; (c) a 4xxx close code from the server arrives as 1003 (the reason string still arrives). The package therefore ships `RawWebSocket.swift` for Linux and uses `URLSessionWebSocketTask` only on Apple, where none of this was observed or tested (no Apple machine here).
- **Close codes on Apple are unverified.** If `URLSessionWebSocketTask` reports a hub 4xxx code as something else, `CloseCode.resolve` recovers it from the reason string the hub always sends (`"reauthorize"`, `"upgrade_required"`, `"unsupported_version"`, `"server_behind"`, `"rate_limited"`, `"maintenance"`).

## Decisions on the Swift side

- **Language mode 5** (`swiftLanguageModes: [.v5]`, tools-version 6.0), as the podcast app does. Swift 6 mode flags the engine's queue-confined mutable state; the code is correct by construction (one serial queue per scope) but not expressed in actors. The build prints four Sendable warnings that would be errors in Swift 6 mode.
- **Synchronous engine on one serial queue per scope**, not an actor: SQLite calls are synchronous and the Replica is a state machine fed by socket frames; an actor would add a hop per statement. `DeltaScope` is the async surface.
- **Own JSON enum** that keeps INTEGER and REAL apart, compares like JavaScript (`2 == 2.0`, strings by UTF-8 bytes, key order irrelevant) and serialises with sorted keys; the vectors depend on all three. Text ordering is by UTF-8 bytes (`cmpText`), never Swift `<`/`==` (canonical equivalence would call `"e\u{301}"` and `"\u{e9}"` equal; SQLite and the hub do not).
- **One SQLite connection per scope.** A UI that must not wait behind a sync batch can read through a second read-only WAL connection; `observe` as built re-runs the query on the scope's queue. Reasonable until a list of 500 rows measurably stutters; then add the second connection.
- **`CloseCode` policy values** (`4503` waits at least 5 s, `4429` 10 s) are `ClientOptions.longBackoff` so tests can shorten them; defaults are the protocol's.
- **Apple `NetworkNudger`** (NWPathMonitor + didBecomeActive) is written but not compiled here.

## Added while building the iOS mail app (apps/ios in the mail repo)

- `Row.j(_ column)` (TypedRows.swift) returns `.null` for a missing column, so `row.j("x").stringValue` reads straight through; `row["x"]` stays optional.
- `xtool dev build` of the mail app compiled the whole package for iOS (arm64): CSQLite, DeltaDB including `URLSessionWebSocketFactory` and `NetworkNudger`
  (`#if canImport(Network)`), MailCore and the app. The Apple paths compile; they have not run on a device.
- A client that keeps cookies is signed in by an earlier sign-in's cookie even without a bearer token (Better Auth accepts both). `MailAPI` uses an
  ephemeral session with cookies off, so the bearer token is the only credential.
- The server's `POST /api/accounts` verifies the IMAP login only; the iOS board for adding an account shows three checks (IMAP login, IDLE supported, SMTP login).
