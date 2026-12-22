// Replica: the client sync engine, independent of the network and of the platform. A faithful port of src/client/replica.ts.
//
//   The app writes plain SQL through `write()`. Capture triggers journal every row change; the engine turns each transaction into one
//   wire batch and keeps the local database equal to "server-confirmed state + replay of my pending writes" (rebase). Server frames are
//   applied through `receive()`. A transport (WebSocket, a test loopback) only moves text.
//
// Everything is synchronous, like the SQLite C API. A Replica is NOT thread-safe: it belongs to one serial queue (DeltaClient owns it).
import Foundation

public struct ReplicaOptions {
    public var db: SQLiteDB
    public var migrations: [Migration]
    /// stable per installation and scope; the hub dedupes batches by (clientId, batchId)
    public var clientId: String
    /// the slices to hold; can change later with addSub / removeSub
    public var subs: [Sub]
    /// Slices this database held in an earlier session that are wanted again from the start, before the app has had a chance to ask. A slice
    /// that is not wanted when the connection opens is dropped, so without this a slice the app adds only after the first sync would be
    /// dropped and downloaded again on every launch. Not applied when the cursor is gone (the first sync should then stay small).
    public var restore: ((Sub) -> Bool)?
    /// which schema index to CLAIM in hello (tests impersonate an old client); default: what the database has
    public var claimSchema: Int?
    public var now: () -> Int64
    public var uuid: () -> String
    /// the engine wants the connection dropped and reopened (a gap in the change stream): the transport should reconnect
    public var onReconnect: () -> Void
    /// run a closure later on the engine's queue (the 400 ms retry after a rate-limited extend)
    public var after: (TimeInterval, @escaping () -> Void) -> Void

    public init(db: SQLiteDB, migrations: [Migration], clientId: String, subs: [Sub] = [], claimSchema: Int? = nil,
                now: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }, uuid: @escaping () -> String = { UUID().uuidString.lowercased() },
                onReconnect: @escaping () -> Void = {}, after: @escaping (TimeInterval, @escaping () -> Void) -> Void = { _, _ in }, restore: ((Sub) -> Bool)? = nil) {
        self.db = db; self.migrations = migrations; self.clientId = clientId; self.subs = subs; self.claimSchema = claimSchema
        self.now = now; self.uuid = uuid; self.onReconnect = onReconnect; self.after = after; self.restore = restore
    }
}

private func key(_ t: String, _ k: String) -> String { "\(t)\u{0}\(k)" }
private func splitKey(_ s: String) -> (String, String) { let p = s.split(separator: "\u{0}", maxSplits: 1, omittingEmptySubsequences: false); return (String(p[0]), String(p[1])) }
private typealias Img = Row?

/// The persisted runtime state of one window sub.
final class WinRun {
    var bound: WinBound; var remaining: Int; var target: Double; var pinned: Bool; var sig: String
    var loading = false; var shrinkTo: Int?; var retry = false
    init(bound: WinBound, remaining: Int, target: Double, pinned: Bool, sig: String) { self.bound = bound; self.remaining = remaining; self.target = target; self.pinned = pinned; self.sig = sig }
}

public final class Replica {
    public let db: SQLiteDB
    public private(set) var status: Status = .offline
    public private(set) var lastSeq: Int64?
    public private(set) var rejections: [Rejection] = []
    public private(set) var errors: [ServerError] = []

    private var o: ReplicaOptions
    private var wanted: [Sub]
    /// the slices the local database is complete for (persisted; a delta on hello is only valid for these)
    private var synced: [Sub] = []
    private var wins: [String: WinRun] = [:]
    private var cols: [String: [String]] = [:]
    private var pks: [String: String] = [:]
    private var buf: [JSON] = []
    private var subBuf: [String: [JSON]] = [:]
    private var sentOnConn = Set<String>()
    private var send: ((String) -> Void)?
    private var helloIds = Set<String>()
    private var nextListener = 0
    private var listeners: [Int: (Set<String>) -> Void] = [:]
    private var rejectListeners: [Int: (Rejection) -> Void] = [:]
    private var statusListeners: [Int: (Status) -> Void] = [:]
    private var syncListeners: [Int: () -> Void] = [:]
    private var winListeners: [Int: (String) -> Void] = [:]

    public init(_ options: ReplicaOptions) throws {
        o = options
        db = options.db
        wanted = options.subs
        try Migrator.migrate(db, o.migrations, now: o.now)
        // A partial replica cannot enforce foreign keys: the parent row may simply not be in the slice. UNIQUE/CHECK/NOT NULL still
        // fire locally; FKs (and their cascades) are the server's job, and cascaded deletes reach us as ordinary row diffs.
        try db.run("PRAGMA foreign_keys = OFF")
        for s in Capture.clientDDL { try db.run(s) }
        try db.run(Capture.conflictDDL)
        for s in try Capture.captureTriggers(Capture.conflictTable) { try db.run(s) }
        try db.run("INSERT OR IGNORE INTO _dd_meta(k, v) VALUES ('lastSeq', ''), ('epoch', ''), ('subs', '[]'), ('wins', '{}')")
        let ls = try meta("lastSeq")
        lastSeq = ls.isEmpty ? nil : Int64(ls)
        if let arr = try? JSON.parse(try meta("subs").isEmpty ? "[]" : try meta("subs")).arrayValue { synced = arr.compactMap { try? Sub(json: $0) } }
        if let obj = (try? JSON.parse(try meta("wins").isEmpty ? "{}" : try meta("wins")))?.objectValue {
            for (id, r) in obj {
                let target = r["target"].isNull ? Double.infinity : (r["target"].doubleValue ?? .infinity)
                wins[id] = WinRun(bound: r.has("bound") ? WinBound(wire: r["bound"]) : .unresolved, remaining: r["remaining"].intValue ?? 0, target: target, pinned: r["pinned"].boolValue ?? false, sig: r["sig"].stringValue ?? "")
            }
        }
        try loadTables()
        if let restore = options.restore, lastSeq != nil {
            for s in synced where restore(s) && !wanted.contains(where: { $0.id == s.id }) { wanted.append(s) }
        }
        // a window with no stored state, or whose identity changed since it was stored, starts over: its old bound means nothing
        for w in wanted { freshRun(w) }
    }

    private func freshRun(_ sub: Sub) {
        guard let w = sub.window else { return }
        if let have = wins[sub.id], have.sig == w.sig { return }
        wins[sub.id] = WinRun(bound: .unresolved, remaining: 0, target: w.whole ? .infinity : Double(w.limit), pinned: w.whole, sig: w.sig)
    }

    public var clientId: String { o.clientId }
    public func schemaIdx() throws -> Int { Int(try meta("schema_idx")) ?? -1 }
    public func epoch() throws -> String? { let e = try meta("epoch"); return e.isEmpty ? nil : e }
    public func subs() -> [Sub] { wanted }
    /// is the local database complete for this slice?
    public func isSynced(_ id: String) -> Bool { synced.contains { $0.id == id } }

    // MARK: local database

    private func meta(_ k: String) throws -> String { try db.all("SELECT v FROM _dd_meta WHERE k = ?", [.string(k)]).first?["v"]?.stringValue ?? "" }
    private func setMeta(_ k: String, _ v: String) throws { try db.run("INSERT INTO _dd_meta(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [.string(k), .string(v)]) }
    private func loadTables() throws {
        cols.removeAll(); pks.removeAll()
        let names = try db.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_dd\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_\\_drizzle%' ESCAPE '\\' AND name NOT LIKE '%\\_fts%' ESCAPE '\\'")
        for t in names {
            let name = t["name"]!.stringValue!
            let info = try db.all("PRAGMA table_info(\(try q(name)))")
            guard let pk = info.first(where: { ($0["pk"]?.intValue ?? 0) > 0 }) else { continue }
            cols[name] = info.compactMap { $0["name"]?.stringValue }
            pks[name] = pk["name"]?.stringValue
        }
    }
    /// The tables the replica syncs (every table with a single primary key, minus the library's own).
    public func tableNames() -> [String] { cols.keys.sorted() }

    /// App update: a newer app ships newer migrations. Applied locally with the pending write queue untouched; reconnect afterwards so hello carries the new schema.
    @discardableResult
    public func upgrade(_ migrations: [Migration]) throws -> MigrateResult {
        o.migrations = migrations
        let r = try Migrator.migrate(db, migrations, now: o.now)
        try db.run("PRAGMA foreign_keys = OFF")
        for s in try Capture.captureTriggers(Capture.conflictTable) { try db.run(s) }
        try loadTables()
        o.claimSchema = nil
        return r
    }

    // MARK: app writes

    /// The only way the app writes. `fn` runs plain SQL on `db` in ONE transaction; one call = one atomic batch on the server.
    @discardableResult
    public func write<T>(_ fn: () throws -> T) throws -> T {
        let out = try db.tx {
            try db.run("UPDATE _dd_ctl SET v = v + 1 WHERE k = 'txn'")
            return try fn()
        }
        try enqueue()
        return out
    }
    /// Run statements as one atomic write.
    public func batch(_ stmts: [Stmt]) throws { try write { for s in stmts { try db.run(s.sql, s.params) } } }

    public func all(_ sql: String, _ params: [JSON] = []) throws -> [Row] { try db.all(sql, params) }

    private func add<T>(_ d: inout [Int: T], _ fn: T) -> () -> Void { nextListener += 1; let id = nextListener; d[id] = fn; return { [weak self] in self?.removeListener(id) } }
    private func removeListener(_ id: Int) { listeners[id] = nil; rejectListeners[id] = nil; statusListeners[id] = nil; syncListeners[id] = nil; winListeners[id] = nil }
    /// Table-level invalidation: tell me when any of these tables changes (locally or from the server).
    public func onChange(_ fn: @escaping (Set<String>) -> Void) -> () -> Void { add(&listeners, fn) }
    public func onRejected(_ fn: @escaping (Rejection) -> Void) -> () -> Void { add(&rejectListeners, fn) }
    /// a slice (or the whole hello) finished syncing
    public func onSynced(_ fn: @escaping () -> Void) -> () -> Void { add(&syncListeners, fn) }
    public func onStatus(_ fn: @escaping (Status) -> Void) -> () -> Void { add(&statusListeners, fn) }
    public func onWindow(_ fn: @escaping (String) -> Void) -> () -> Void { add(&winListeners, fn) }
    private func emit(_ tables: some Sequence<String>) { let t = Set(tables); if !t.isEmpty { for l in Array(listeners.values) { l(t) } } }
    private func setStatus(_ s: Status) { if s != status { status = s; for l in Array(statusListeners.values) { l(s) } } }

    /// An observed query: re-runs when a table it READS changes (read set from EXPLAIN, no authorizer needed).
    public func observe(_ sql: String, _ params: [JSON] = [], _ cb: @escaping ([Row]) -> Void) throws -> () -> Void {
        let tables = try readSet(db, sql)
        let run = { [unowned self] in if let rows = try? db.all(sql, params) { cb(rows) } }
        run()
        return onChange { changed in if tables.contains(where: { changed.contains($0) }) { run() } }
    }

    // MARK: the pending queue

    private func enqueue() throws {
        let fresh = try db.all("SELECT DISTINCT txn FROM _dd_log WHERE txn NOT IN (SELECT txn FROM _dd_out) ORDER BY txn")
        var touched = Set<String>()
        for f in fresh {
            let txn = f["txn"]!
            try db.run("INSERT INTO _dd_out(batch_id, txn, at) VALUES (?, ?, ?)", [.string(o.uuid()), txn, .int(o.now())])
            for r in try db.all("SELECT DISTINCT tbl FROM _dd_log WHERE txn = ?", [txn]) { touched.insert(r["tbl"]!.stringValue!) }
        }
        emit(touched)
        try flush()
    }
    public func pendingBatches() throws -> Int { try db.count("SELECT count(*) n FROM _dd_out") }

    /// Send every pending batch (the hub dedupes by (clientId, batchId), so resending after a reconnect is safe).
    public func flush() throws {
        guard status == .live, let send else { return }
        var last: [String: String] = [:]
        for out in try db.all("SELECT * FROM _dd_out ORDER BY txn") {
            let batchId = out["batch_id"]!.stringValue!, txn = out["txn"]!
            var ops = try Capture.coalesce(try db.all("SELECT * FROM _dd_log WHERE txn = ? ORDER BY n", [txn]).map(Capture.LogRow.init))
            if ops.isEmpty {
                try db.run("DELETE FROM _dd_log WHERE txn = ?", [txn]); try db.run("DELETE FROM _dd_out WHERE batch_id = ?", [.string(batchId)]); continue
            }
            for n in ops.indices {
                let k = key(ops[n]["t"].stringValue ?? "", ops[n]["k"].stringValue ?? "")
                if let prev = last[k] { ops[n]["after"] = .string(prev); ops[n]["base"] = .null } // builds on my own earlier, not yet acknowledged write
                last[k] = batchId
            }
            if sentOnConn.contains(batchId) { continue }
            sentOnConn.insert(batchId)
            send(JSON.object(["t": "write", "id": .string(batchId), "at": out["at"]!, "ops": .array(ops)]).serialized())
        }
    }

    // MARK: subscriptions

    /// Hold one more slice. While live this asks the hub for it (a `subsync` snapshot follows); otherwise it is part of the next hello.
    public func addSub(_ sub: Sub) throws {
        let had = wanted.first { $0.id == sub.id }
        if let had, had.same(sub) { return }
        if had != nil { try removeSub(sub.id) }
        wanted.append(sub)
        wins[sub.id] = nil; freshRun(sub)
        if status == .live, let send { send(JSON.object(["t": "sub", "sub": try onWire(sub)]).serialized()) }
    }
    /// Stop holding a slice: its rows (that no other slice covers and that have no pending local write) leave the local database.
    public func removeSub(_ id: String) throws {
        let sub = wanted.first { $0.id == id }
        wanted.removeAll { $0.id == id }
        guard let sub else { return }
        if status == .live, let send { send(JSON.object(["t": "unsub", "id": .string(id)]).serialized()) }
        try db.tx {
            _ = try dropSliceRows(sub); wins[id] = nil; try saveWins()
            synced.removeAll { $0.id == id }
            try setMeta("subs", JSON.array(synced.map { $0.json }).serialized())
        }
    }
    /// The slice as a SQL condition on its table: the shape's predicate, and for a window the range up to its bound (or, with `beyond`, past it).
    private func sliceSql(_ sub: Sub, _ params: inout [JSON], beyond: Bound? = nil) throws -> String {
        var parts = [try (sub.where ?? .all).sql(&params)]
        if let w = sub.window, let pk = pks[sub.table] {
            if let beyond { parts.append(try Win.beyondSql(w, pk, beyond, &params)) }
            else if let r = wins[sub.id], case let .at(b) = r.bound { parts.append(try Win.withinSql(w, pk, b, &params)) }
        }
        return parts.joined(separator: " AND ")
    }
    /// Does this slice hold the row? (the same answer as sliceSql, for a row in hand)
    private func covers(_ s: Sub, _ row: Row) throws -> Bool {
        if !(try (s.where ?? .all).match(row)) { return false }
        guard let w = s.window else { return true }
        return Win.inWindow(row, w, bound: wins[s.id]?.bound ?? .unresolved, pks[s.table]!)
    }
    /// Delete the rows of a slice (or, with `beyond`, the part of a window past a new bound), except rows another slice still covers and rows
    /// with pending local writes. One set-based statement: a window may be thousands of rows.
    @discardableResult
    private func dropSliceRows(_ sub: Sub, beyond: Bound? = nil) throws -> Int {
        guard let pk = pks[sub.table] else { return 0 }
        var params: [JSON] = []
        var parts = [try sliceSql(sub, &params, beyond: beyond), "CAST(\(try q(pk)) AS TEXT) NOT IN (SELECT pk FROM _dd_log WHERE tbl = ?)"]
        params.append(.string(sub.table))
        for other in wanted where other.table == sub.table && other.id != sub.id { parts.append("NOT COALESCE(\(try sliceSql(other, &params)), 0)") }
        let whereSql = parts.joined(separator: " AND ")
        let n = try db.count("SELECT count(*) n FROM \(try q(sub.table)) WHERE \(whereSql)", params)
        if n == 0 { return 0 }
        try captureOff {
            try db.run("DELETE FROM _dd_row WHERE tbl = ? AND pk IN (SELECT CAST(\(try q(pk)) AS TEXT) FROM \(try q(sub.table)) WHERE \(whereSql))", [.string(sub.table)] + params)
            try db.run("DELETE FROM \(try q(sub.table)) WHERE \(whereSql)", params)
        }
        emit([sub.table])
        return n
    }

    // MARK: windows (DESIGN 23)

    private func saveWins() throws {
        var obj: [String: JSON] = [:]
        for (id, r) in wins {
            var e: [String: JSON] = ["remaining": .int(Int64(r.remaining)), "target": r.target.isFinite ? .int(Int64(r.target)) : .null, "pinned": .bool(r.pinned), "sig": .string(r.sig)]
            if let b = r.bound.json { e["bound"] = b }
            obj[id] = .object(e)
        }
        try setMeta("wins", JSON.object(obj).serialized())
    }
    private func winSub(_ id: String) -> Sub? { wanted.first { $0.id == id && $0.window != nil } }
    /// The slice as the hub gets it: a window carries the size it is asked for and the bound as this client holds it.
    private func onWire(_ s: Sub) throws -> JSON {
        guard let w = s.window else { return s.json }
        let run = wins[s.id]
        let limit = run.map { $0.target.isFinite ? Int($0.target) : w.limit } ?? w.limit
        var j = s.json
        j["window"] = Win.wire(w, limit: limit, bound: run != nil && run!.sig == w.sig ? run!.bound : .unresolved)
        return j
    }
    private func heldCount(_ s: Sub) throws -> Int {
        var params: [JSON] = []
        return try db.count("SELECT count(*) n FROM \(try q(s.table)) WHERE \(try sliceSql(s, &params))", params)
    }
    public func windowInfo(_ id: String) throws -> WindowInfo? {
        guard let s = winSub(id), let r = wins[id] else { return nil }
        return WindowInfo(id: id, held: try heldCount(s), target: r.target, bound: r.bound, remaining: r.remaining, complete: r.bound == .complete && isSynced(id), loading: r.loading, pinned: r.pinned)
    }
    public func windows() throws -> [WindowInfo] { try wanted.filter { $0.window != nil }.compactMap { try windowInfo($0.id) } }
    private func winChanged(_ id: String) { for l in Array(winListeners.values) { l(id) } }

    /// Ask the hub for up to `more` rows beyond the window's bound (default: its page, else its size). False when nothing was asked.
    @discardableResult
    public func extend(_ id: String, more: Int? = nil) throws -> Bool {
        guard let s = winSub(id), let r = wins[id], case .at = r.bound, !r.loading, status == .live, let send, isSynced(id) else { return false }
        let n = max(1, more ?? s.window!.page ?? s.window!.limit)
        if more != nil, !r.pinned { r.target = max(r.target, Double(try heldCount(s) + n)) }
        r.loading = true; r.retry = false
        send(JSON.object(["t": "extend", "id": .string(id), "more": .int(Int64(n))]).serialized())
        winChanged(id)
        return true
    }
    /// Make the window n rows again: the rows beyond the n-th leave the local database (rows with pending writes follow once the hub took them).
    public func shrink(_ id: String, _ n: Int) throws {
        guard let s = winSub(id), let r = wins[id] else { return }
        if r.loading || r.bound == .unresolved { r.shrinkTo = n; return }
        r.pinned = false
        r.target = Double(max(1, n))
        try trimTo(s, r)
        try saveWins()
        winChanged(id)
    }
    /// Keep everything (true) or go back to a sized window (false: it stays as large as it is until the next trim).
    public func pin(_ id: String, _ on: Bool = true) throws {
        guard let r = wins[id], let s = winSub(id) else { return }
        r.pinned = on
        r.target = on ? .infinity : Double(max(try heldCount(s), s.window!.limit))
        try db.tx { try saveWins() }
        winChanged(id)
        try maintain(only: id)
    }
    /// The database file's size and how much of it is free pages (what a trim left behind).
    public func spaceInfo() throws -> SpaceInfo { let p = try db.pageInfo(); return SpaceInfo(bytes: p.bytes, freeBytes: p.freeBytes, fts: try ftsTables()) }
    private func ftsTables() throws -> [String] {
        try db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%' AND lower(sql) LIKE '%using fts5%'").compactMap { $0["name"]?.stringValue }
    }
    /// Give back the space a big trim left: rebuild every FTS5 index and VACUUM the file. App-triggered, never automatic.
    public func vacuum() throws -> VacuumResult {
        let t0 = Date(), before = try spaceInfo()
        var rebuilt: [String] = []
        for name in before.fts {
            let n = name.replacingOccurrences(of: "\"", with: "\"\"")
            try db.run("INSERT INTO \"\(n)\"(\"\(n)\") VALUES('rebuild')"); rebuilt.append(name)
        }
        try db.exec("VACUUM")
        let after = try spaceInfo()
        return VacuumResult(bytesBefore: before.bytes, bytesAfter: after.bytes, rebuilt: rebuilt, ms: Int(Date().timeIntervalSince(t0) * 1000))
    }
    /// Narrow the window to its target: the key of the target-th held row becomes the bound; everything past it goes.
    private func trimTo(_ s: Sub, _ r: WinRun) throws {
        guard let w = s.window, let pk = pks[s.table], r.target.isFinite else { return }
        var params: [JSON] = []
        let rows = try db.all("SELECT * FROM \(try q(s.table)) WHERE \(try sliceSql(s, &params)) ORDER BY \(try Win.orderSql(w, pk)) LIMIT 1 OFFSET \(Int(r.target) - 1)", params)
        guard let row = rows.first else { return } // fewer rows than the target are held
        let nb = Win.keyOf(row, w, pk)
        if case let .at(cur) = r.bound, Win.cmpKey(nb, cur) == 0 { return }
        var cp: [JSON] = []
        let beyond = try db.count("SELECT count(*) n FROM \(try q(s.table)) WHERE \(try sliceSql(s, &cp, beyond: nb))", cp)
        if beyond == 0 { return } // the target-th row is the last one held
        try db.tx { _ = try dropSliceRows(s, beyond: nb); r.bound = .at(nb); r.remaining += beyond; try saveWins() }
        if status == .live, let send { send(JSON.object(["t": "rebound", "id": .string(s.id), "bound": nb.json]).serialized()) }
    }
    /// Keep each window the size it should be: refill what left, page a pinned window outward, trim one grown past target + slack.
    private func maintain(only: String? = nil, tables: Set<String>? = nil) throws {
        for s in wanted {
            guard let w = s.window, only == nil || s.id == only, tables == nil || tables!.contains(s.table) else { continue }
            guard let r = wins[s.id], r.bound != .unresolved, !r.loading, isSynced(s.id) else { continue }
            if r.pinned { if r.bound != .complete { try extend(s.id) }; continue }
            let held = try heldCount(s)
            if Double(held) > r.target + Double(w.slack ?? max(20, Int(r.target / 4))) { try trimTo(s, r); winChanged(s.id) }
            else if Double(held) < r.target, r.bound != .complete, !r.retry { try extend(s.id, more: Int(r.target) - held) }
        }
    }
    /// The hub answered for windows: where each one ends now and how many rows lie beyond.
    private func applyWins(_ list: [WinState]) throws {
        for w in list {
            guard let r = wins[w.id] else { continue }
            r.bound = w.bound; r.remaining = w.remaining; r.loading = false
        }
        try saveWins()
    }
    private func settle(_ ids: [String]) throws {
        for id in ids {
            if let r = wins[id], let n = r.shrinkTo { r.shrinkTo = nil; try shrink(id, n) }
            winChanged(id)
        }
        try maintain()
    }
    private func parseWins(_ j: JSON) -> [WinState] {
        (j.arrayValue ?? []).compactMap { e in
            guard let id = e["id"].stringValue else { return nil }
            return WinState(id: id, bound: WinBound(wire: e.has("bound") ? e["bound"] : .null), remaining: e["remaining"].intValue ?? 0)
        }
    }

    // MARK: connection (driven by a transport)

    /// The transport is open: say hello. `send` carries text frames to the hub.
    public func connected(send: @escaping (String) -> Void) throws {
        self.send = send
        setStatus(.syncing)
        sentOnConn.removeAll(); buf = []; subBuf.removeAll()
        // The delta the hub computes covers the slices the local database already holds. Slices added since (or changed) are requested
        // after hello with `sub`; slices dropped since are removed here.
        let keep = synced.filter { s in wanted.contains { $0.same(s) } }
        for s in synced where !keep.contains(where: { $0.id == s.id }) {
            try db.tx { _ = try dropSliceRows(s); if !wanted.contains(where: { $0.id == s.id && $0.same(s) }) { wins[s.id] = nil } }
        }
        synced = keep
        for r in wins.values { r.loading = false; r.retry = false } // an extend in flight died with the connection
        // with no cursor the hub answers with a snapshot of everything in hello, so ask for all wanted slices at once
        let hello = try (lastSeq == nil ? wanted : keep).map { try onWire($0) }
        helloIds = Set(hello.compactMap { $0["id"].stringValue })
        let schema = try o.claimSchema ?? schemaIdx()
        send(JSON.object(["t": "hello", "v": .int(Int64(protocolVersion)), "clientId": .string(o.clientId), "schema": .int(Int64(schema)),
                          "lastSeq": lastSeq.map { .int($0) } ?? .null, "epoch": try epoch().map { .string($0) } ?? .null, "subs": .array(hello)]).serialized())
    }
    /// The transport closed (or the app went offline). Local state is kept.
    public func disconnected() { send = nil; setStatus(.offline) }
    /// Forget the sync cursor: the next hello asks for a full snapshot (after close code 4408).
    public func resetCursor() throws { lastSeq = nil; try setMeta("lastSeq", "") }

    /// A text frame from the hub.
    public func receive(_ text: String) throws { try receive(frame: try JSON.parse(text)) }

    public func receive(frame m: JSON) throws {
        switch m["t"].stringValue ?? "" {
        case "sync":
            buf.append(m)
            if m["done"].boolValue != true { return }
            let frames = buf; buf = []
            try applySync(frames)
        case "subsync":
            let id = m["id"].stringValue ?? ""
            subBuf[id, default: []].append(m)
            if m["done"].boolValue != true { return }
            let list = subBuf.removeValue(forKey: id) ?? []
            try db.tx {
                try applyRows(list.flatMap { ($0["changes"].arrayValue ?? []).compactMap(RowChange.init) }, frame: nil)
                let sub = wanted.first { $0.id == id }
                if let sub, sub.window != nil, m.has("bound") { try applyWins([WinState(id: id, bound: WinBound(wire: m["bound"]), remaining: m["remaining"].intValue ?? 0)]) }
                if let sub { synced = synced.filter { $0.id != id } + [sub]; try setMeta("subs", JSON.array(synced.map { $0.json }).serialized()) }
            }
            for l in Array(syncListeners.values) { l() }
            try settle([id])
        case "change":
            let seq = m["seq"].int64Value ?? 0
            if let last = lastSeq, seq <= last { return }
            if let last = lastSeq, seq != last + 1 { o.onReconnect(); return } // a gap: reconnecting repairs it
            let changes = (m["changes"].arrayValue ?? []).compactMap(RowChange.init)
            try db.tx {
                try applyRows(changes, frame: ChangeCtx(ack: m["ack"]["id"].stringValue, seq: seq))
                lastSeq = seq; try setMeta("lastSeq", String(seq))
            }
            if !wins.isEmpty && !changes.isEmpty { try maintain(tables: Set(changes.map { $0.t })) }
        case "ack":
            if m["ok"].boolValue == true { try db.tx { try finishBatch(m["id"].stringValue ?? "", m["seq"].int64Value ?? 0, [:]) } }
            else { try db.tx { try rejectBatch(m) } }
            if !wins.isEmpty { try maintain() }
        case "error":
            errors.append(ServerError(code: m["code"].stringValue ?? "", message: m["message"].stringValue ?? "", need: m["need"].intValue))
        case "suberr":
            let id = m["id"].stringValue ?? "", code = m["code"].stringValue ?? ""
            errors.append(ServerError(code: code, message: "subscription \(id) refused", need: nil))
            if let r = wins[id], isSynced(id), r.bound != .unresolved {
                // a request for more of a window we hold was refused: the window stays as it is; "too fast" is retried shortly
                r.loading = false
                if code == "rate_limited" {
                    r.retry = true
                    o.after(0.4) { [weak self] in
                        guard let self else { return }
                        r.retry = false
                        if self.status == .live { try? self.maintain(only: id) }
                    }
                }
                winChanged(id)
                return
            }
            wanted.removeAll { $0.id == id }
            wins[id] = nil
        default: break
        }
    }

    private func applySync(_ frames: [JSON]) throws {
        let first = frames[0]
        try db.tx {
            let reset = frames.contains { $0["reset"].boolValue == true }
            let changes = frames.flatMap { ($0["changes"].arrayValue ?? []).compactMap(RowChange.init) }
            if reset { try wipeSynced() }
            try applyRows(changes, frame: nil)
            if reset { for kk in try pendingKeys() { let (t, k) = splitKey(kk); try recompute(t, k) } }
            let seq = first["seq"].int64Value ?? 0
            lastSeq = seq
            try setMeta("lastSeq", String(seq))
            try setMeta("epoch", first["epoch"].stringValue ?? "")
            // everything we put in hello is now complete locally
            synced = wanted.filter { helloIds.contains($0.id) }
            try setMeta("subs", JSON.array(synced.map { $0.json }).serialized())
            try applyWins(parseWins(frames[frames.count - 1]["wins"]))
        }
        setStatus(.live)
        for l in Array(syncListeners.values) { l() }
        // slices added or changed since the last session: ask for them now that we are live
        for s in wanted where !synced.contains(where: { $0.same(s) }) { send?(JSON.object(["t": "sub", "sub": try onWire(s)]).serialized()) }
        try flush() // resend every pending batch: the hub dedupes by (clientId, batchId)
        try settle(wanted.filter { $0.window != nil }.map { $0.id })
    }

    // MARK: applying server state

    private func captureOff<T>(_ fn: () throws -> T) throws -> T {
        try db.run("UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'")
        defer { try? db.run("UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'") }
        return try fn()
    }
    private func wipeSynced() throws {
        try captureOff { for t in cols.keys { try db.run("DELETE FROM \(try q(t))") }; try db.run("DELETE FROM _dd_row") }
    }
    private func pendingKeys() throws -> Set<String> {
        Set(try db.all("SELECT DISTINCT tbl, pk FROM _dd_log").map { key($0["tbl"]!.stringValue!, $0["pk"]!.stringValue!) })
    }
    private func writeImage(_ t: String, _ k: String, _ img: Img) throws {
        guard let pk = pks[t] else { return }
        try captureOff {
            guard let img else { try db.run("DELETE FROM \(try q(t)) WHERE \(try q(pk)) = ?", [.string(k)]); return }
            let cs = cols[t]!.filter { img[$0] != nil }
            let sets = try cs.filter { $0 != pk }.map { "\(try q($0)) = excluded.\(try q($0))" }.joined(separator: ",")
            let upd = sets.isEmpty ? "\(try q(pk)) = excluded.\(try q(pk))" : sets
            try db.run("INSERT INTO \(try q(t)) (\(try cs.map(q).joined(separator: ","))) VALUES (\(cs.map { _ in "?" }.joined(separator: ","))) ON CONFLICT(\(try q(pk))) DO UPDATE SET \(upd)", cs.map { img[$0]! })
        }
    }
    private func setVersion(_ t: String, _ k: String, _ v: Int64?) throws {
        try captureOff {
            if let v { try db.run("INSERT INTO _dd_row(tbl, pk, v) VALUES (?, ?, ?) ON CONFLICT(tbl, pk) DO UPDATE SET v = excluded.v, del = 0", [.string(t), .string(k), .int(v)]) }
            else { try db.run("DELETE FROM _dd_row WHERE tbl = ? AND pk = ?", [.string(t), .string(k)]) }
        }
    }

    struct ChangeCtx { var ack: String?; var seq: Int64 }

    /// Apply changed rows. A row with pending local writes keeps its optimistic value on top of the NEW confirmed image.
    private func applyRows(_ changes: [RowChange], frame: ChangeCtx?) throws {
        var touched = Set<String>()
        let pend = try pendingKeys()
        var byKey: [String: Img] = [:]
        let winTables: Set<String>? = frame != nil && !wins.isEmpty ? Set(wanted.filter { $0.window != nil }.map { $0.table }) : nil
        for var c in changes {
            // a live row beyond the window as I narrowed it (my `rebound` was still on its way to the hub) is not mine: treat it as leaving
            if let winTables, let d = c.d, winTables.contains(c.t), !pend.contains(key(c.t, c.k)) {
                var covered = false
                for s in wanted where s.table == c.t { if try covers(s, d) { covered = true; break } }
                if !covered { c.d = nil }
            }
            touched.insert(c.t)
            byKey[key(c.t, c.k)] = .some(c.d)
            if pks[c.t] == nil { continue }
            if pend.contains(key(c.t, c.k)) {
                // confirmed image changed under a pending write: remember it, replay the pending writes on top
                try setConfirmed(c.t, c.k, c.d)
                try setVersion(c.t, c.k, c.d == nil ? nil : c.v)
                try recompute(c.t, c.k)
            } else {
                do { try writeImage(c.t, c.k, c.d) } catch { try revertApplyReplay(c.t, c.k, c.d) }
                try setVersion(c.t, c.k, c.d == nil ? nil : c.v)
            }
        }
        if let ack = frame?.ack { try finishBatch(ack, frame!.seq, byKey) }
        emit(touched)
    }

    /// A server row collides locally (UNIQUE etc.) with an optimistic pending row: put confirmed state first, replay after.
    private func revertApplyReplay(_ t: String, _ k: String, _ d: Row?) throws {
        let keys = try pendingKeys().map(splitKey)
        for (pt, pk) in keys { try writeImage(pt, pk, try confirmedOf(pt, pk)) }
        try writeImage(t, k, d)
        for (pt, pk) in keys { do { try recompute(pt, pk) } catch { /* cannot be replayed locally: the hub will reject it and log why */ } }
    }

    private func confirmedOf(_ t: String, _ k: String) throws -> Img {
        if let c = try db.all("SELECT img FROM _dd_conf WHERE tbl = ? AND pk = ?", [.string(t), .string(k)]).first {
            guard let s = c["img"]?.stringValue else { return nil }
            return try JSON.parse(s).objectValue
        }
        guard let oldest = try db.all("SELECT old FROM _dd_log WHERE tbl = ? AND pk = ? ORDER BY n LIMIT 1", [.string(t), .string(k)]).first, let s = oldest["old"]?.stringValue else { return nil }
        return try JSON.parse(s).objectValue
    }
    private func setConfirmed(_ t: String, _ k: String, _ img: Img) throws {
        try db.run("INSERT INTO _dd_conf(tbl, pk, img) VALUES (?, ?, ?) ON CONFLICT(tbl, pk) DO UPDATE SET img = excluded.img", [.string(t), .string(k), img.map { .string(JSON.object($0).serialized()) } ?? .null])
    }
    private func clearConfirmed(_ t: String, _ k: String) throws { try db.run("DELETE FROM _dd_conf WHERE tbl = ? AND pk = ?", [.string(t), .string(k)]) }

    /// local row := confirmed image with every pending statement of the key replayed in order (only the columns each statement changed).
    private func recompute(_ t: String, _ k: String) throws {
        let rows = try db.all("SELECT * FROM _dd_log WHERE tbl = ? AND pk = ? ORDER BY n", [.string(t), .string(k)]).map(Capture.LogRow.init)
        if rows.isEmpty { return }
        var img: Img = try confirmedOf(t, k)
        for r in rows {
            if r.new == nil { img = nil }
            else if r.op == "i" { img = try JSON.parse(r.new!).objectValue }
            else if let cur = img {
                let old = try JSON.parse(r.old ?? "{}").objectValue ?? [:], new = try JSON.parse(r.new!).objectValue ?? [:]
                var next = cur
                for (c, v) in new where old[c] != v || old[c] == nil { next[c] = v }
                img = next
            } // an update of a row that no longer exists stays "no row"
        }
        try writeImage(t, k, img)
    }

    /// acknowledged: drop the batch's journal, make its result the confirmed image, replay later pending writes.
    private func finishBatch(_ batchId: String, _ seq: Int64, _ frameRows: [String: Img]) throws {
        guard let out = try db.all("SELECT txn FROM _dd_out WHERE batch_id = ?", [.string(batchId)]).first, let txn = out["txn"] else { return }
        let log = try db.all("SELECT * FROM _dd_log WHERE txn = ? ORDER BY n", [txn]).map(Capture.LogRow.init)
        var order: [String] = []
        var keys: [String: (t: String, k: String, lastNew: Img)] = [:]
        for r in log {
            let kk = key(r.tbl, r.pk)
            if keys[kk] == nil { order.append(kk) }
            keys[kk] = (r.tbl, r.pk, try r.new.flatMap { try JSON.parse($0).objectValue })
        }
        try db.run("DELETE FROM _dd_log WHERE txn = ?", [txn])
        try db.run("DELETE FROM _dd_out WHERE batch_id = ?", [.string(batchId)])
        var touched = Set<String>()
        for kk in order {
            let v = keys[kk]!
            touched.insert(v.t)
            let confirmed: Img = frameRows[kk] ?? v.lastNew
            let hasFrame = frameRows[kk] != nil
            let rest = try db.all("SELECT n FROM _dd_log WHERE tbl = ? AND pk = ? ORDER BY n LIMIT 1", [.string(v.t), .string(v.k)]).first
            if rest != nil { try setConfirmed(v.t, v.k, confirmed); try setVersion(v.t, v.k, confirmed == nil ? nil : seq); try recompute(v.t, v.k); continue }
            try clearConfirmed(v.t, v.k)
            try setVersion(v.t, v.k, confirmed == nil ? nil : seq)
            guard let confirmed else { continue }
            // keep the row only if some slice covers it (the hub's diff did not mention it otherwise)
            var covered = false
            for s in wanted where s.table == v.t { if try covers(s, confirmed) { covered = true; break } }
            if !covered { try writeImage(v.t, v.k, nil); try setVersion(v.t, v.k, nil) }
            else if !hasFrame { try writeImage(v.t, v.k, confirmed) }
        }
        emit(touched)
    }

    /// rejected: the write and everything built on it are rolled back locally; the row shows confirmed state plus later writes.
    private func rejectBatch(_ m: JSON) throws {
        let id = m["id"].stringValue ?? ""
        guard let out = try db.all("SELECT txn FROM _dd_out WHERE batch_id = ?", [.string(id)]).first, let txn = out["txn"] else { return }
        let log = try db.all("SELECT * FROM _dd_log WHERE txn = ? ORDER BY n", [txn]).map(Capture.LogRow.init)
        let attempted = try Capture.coalesce(log)
        var order: [String] = []
        var keys: [String: (t: String, k: String)] = [:]
        for r in log { let kk = key(r.tbl, r.pk); if keys[kk] == nil { order.append(kk) }; keys[kk] = (r.tbl, r.pk) }
        // the confirmed image does not change by rejecting; pin it before the batch's journal rows (maybe its source) go away
        var conf: [String: Img] = [:]
        for kk in order { conf[kk] = try confirmedOf(keys[kk]!.t, keys[kk]!.k) }
        try db.run("DELETE FROM _dd_log WHERE txn = ?", [txn])
        try db.run("DELETE FROM _dd_out WHERE batch_id = ?", [.string(id)])
        var touched: [String] = []
        for kk in order {
            let v = keys[kk]!
            if !touched.contains(v.t) { touched.append(v.t) }
            let next = try db.all("SELECT n FROM _dd_log WHERE tbl = ? AND pk = ? ORDER BY n LIMIT 1", [.string(v.t), .string(v.k)]).first
            if next != nil { try setConfirmed(v.t, v.k, conf[kk]!); try recompute(v.t, v.k) }
            else { try writeImage(v.t, v.k, conf[kk]!); try clearConfirmed(v.t, v.k) }
        }
        let rej = Rejection(batchId: id, reason: m["reason"].stringValue ?? "internal", detail: m["detail"].stringValue ?? "", conflict: m["conflict"].stringValue, opIndex: m["opIndex"].intValue, tables: touched, attempted: attempted)
        rejections.append(rej)
        emit(touched)
        for l in Array(rejectListeners.values) { l(rej) }
    }
}

/// Which tables does a query read? EXPLAIN's OpenRead root pages mapped through sqlite_master.
public func readSet(_ db: SQLiteDB, _ sql: String) throws -> [String] {
    let roots = try db.all("EXPLAIN \(sql)").filter { $0["opcode"]?.stringValue == "OpenRead" }.compactMap { $0["p2"]?.intValue }
    if roots.isEmpty { return [] }
    let names = try db.all("SELECT tbl_name FROM sqlite_master WHERE rootpage IN (\(roots.map(String.init).joined(separator: ",")))").compactMap { $0["tbl_name"]?.stringValue }
    return Array(Set(names)).sorted()
}
