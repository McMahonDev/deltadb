# deltadb for Swift

The Swift client of deltadb: a local SQLite database that syncs with a deltadb hub. It is a port of the TypeScript client (`src/client`) and is
accepted by the same language-neutral vectors (`../conformance`). One SwiftPM package, no dependencies; builds on Linux and Apple platforms
(Apple-only code sits behind `#if canImport(Network)` / `#if os(Linux)`).

```
swift build
swift test                          # 43 tests; starts its own local `wrangler dev` hub for the live tests (needs ../node_modules)
swift run deltadb-conformance       # capture 22/22, predicate 200/200 (code and SQL), frame transcripts 20/20
swift run deltadb-swiftgen ../tests/fixtures/todo/generated.ts -o Sources/DeltaDBFixtures/TodoSchema.swift --namespace TodoSchema --skip audit
```

Toolchain: Swift 6 (tested with 6.4.3 on Linux), `swiftLanguageModes: [.v5]`. Platforms: iOS 17, macOS 14.

## Layout

| Path | What |
| --- | --- |
| `Sources/CSQLite` | SQLite 3.55.0 amalgamation, vendored unmodified. FTS5 on, extension loading off, JSON built in. `tools/fetch-sqlite.sh` re-downloads it and verifies the SHA3-256 published on sqlite.org. |
| `Sources/DeltaDB` | the library: `SQLiteDB`, `JSON`, capture/predicate/window/migrate ports, `Replica`, `DeltaClient`, `DeltaScope`, `ScopeManager`, `NetworkNudger` (Apple), typed rows |
| `Sources/DeltaDBConformance`, `Sources/deltadb-conformance` | the capture, predicate and frame-transcript runners |
| `tools/DeltaDBGen`, `tools/swiftgen` | the row-type generator (library and CLI) |
| `Sources/DeltaDBFixtures` | generated code for the todo fixture, the mail schema and the league schema (compiled and tested) |
| `Tests/DeltaDBTests` | unit, conformance, policy (scripted socket) and live (local hub) tests |

## Why a bundled SQLite

The engine needs JSON functions (capture triggers build JSON), FTS5 (mail search) and the same behaviour on every device. Apple's system SQLite
varies by OS version and its build options are not ours to choose; Linux has whatever the distribution ships. The amalgamation is pinned,
checksum-verified and builds offline in about seven seconds (debug). The cost is app size (the amalgamation with FTS5 is on the order of a megabyte or two of machine code; not measured on iOS) and that security fixes arrive with
our releases, not with the OS.

## Using it

```swift
import DeltaDB

// one scope = one SQLite file + one hub
var options = ScopeManagerOptions(
    migrations: MailSchema.migrations,                       // generated
    openDB: ScopeManagerOptions.files(in: appSupportDirectory),
    url: { key in { try await fetchTicketURL(for: key) } },  // a fresh ws(s) URL per attempt (tickets expire)
    clientId: { key in installationId + ":" + key })
let scopes = ScopeManager(options)
let handle = try await scopes.use("mail:me", subs: [accounts, mailboxes, inboxWindow])
let scope = handle.scope

try await scope.execute("UPDATE message SET flagged = 1 WHERE id = ?", ["m1"])       // local at once, synced in the background
let rows = try await scope.fetch(Message.self, "WHERE mailbox_id = ? ORDER BY date DESC LIMIT 50", ["a1:inbox"])
let stop = scope.observe(Message.self, "WHERE flagged = 1") { messages in /* main queue */ }
try await scope.extend("inbox")          // scroll to the end: more rows
_ = scope.onRejected { rejection in /* the hub refused a write; it was rolled back */ }
handle.release()
```

Network changes: `NetworkNudger { scopes.nudge() }` (Apple) calls `nudge()` when the path becomes satisfied and when the app becomes active.

## Threading

A `DeltaClient` owns one serial `DispatchQueue`; the Replica, its SQLite connection, the socket callbacks and every timer run there.
`DeltaScope` hops onto it for every call, so callers may be on any thread or actor. `observe`, `onWindow`, `onRejected`, `onStatus` deliver on a queue
you pass (default main). One SQLite connection per scope: a UI that must never wait behind a sync batch would open a second read-only connection
in WAL mode (not done here; see NOTES.md).

## Platform notes

- Apple: WebSocket through `URLSessionWebSocketTask`. NOT compiled or run on this machine (no Apple toolchain): the first `xtool dev build` of an app is the first compile of that path.
- Linux: `URLSessionWebSocketTask` (swift-corelibs-foundation) splits messages at 4096 bytes and can abort the process; the package uses a small raw-socket RFC 6455 client instead (`RawWebSocket.swift`, `ws://` only, no TLS). See NOTES.md. Linux is a test and tooling platform here, not a deployment target.
- Close codes: the library resolves 4xxx hub codes from the close *reason* too, because some WebSocket stacks do not pass custom codes through (`CloseCode.resolve`).
