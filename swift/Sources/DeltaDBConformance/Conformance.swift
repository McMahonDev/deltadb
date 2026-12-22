// The conformance runners: the acceptance test of the Swift client. They replay the language-neutral vectors in ../../conformance
// (capture, predicate, frames) against this implementation and compare exactly what PROTOCOL 12 / 12.1 says to compare.
import DeltaDB
import Foundation

public struct VectorResult: Sendable { public var name: String; public var ok: Bool; public var detail: String }
public struct Suite: Sendable { public var title: String; public var results: [VectorResult]
    public var passed: Int { results.filter { $0.ok }.count }
    public var failures: [VectorResult] { results.filter { !$0.ok } }
}

public enum Conformance {
    /// The repository's conformance folder, found relative to this source file (swift/Sources/DeltaDBConformance) unless given.
    public static func defaultDirectory(file: String = #filePath) -> String {
        URL(fileURLWithPath: file).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("conformance").path
    }
    static func read(_ path: String) throws -> String { try String(contentsOfFile: path, encoding: .utf8) }
    static func json(_ path: String) throws -> JSON { try JSON.parse(try read(path)) }
    static func split(_ sql: String) -> [String] { sql.components(separatedBy: "--> statement-breakpoint").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty } }

    // MARK: capture

    public static func runCapture(directory: String? = nil) throws -> Suite {
        let dir = (directory ?? defaultDirectory()) + "/capture/"
        let file = try json(dir + "vectors.json")
        let schema = split(try read(dir + (file["schema"].stringValue ?? "schema.sql")))
        let capture = split(try read(dir + (file["capture"].stringValue ?? "capture.sql")))
        var out: [VectorResult] = []
        for v in file["vectors"].arrayValue ?? [] {
            let name = v["name"].stringValue ?? "?"
            var detail = ""
            do {
                let db = try SQLiteDB()
                try Capture.applySystemDDL(db)
                for p in v["pragma"].arrayValue ?? [] { try db.exec(p.stringValue ?? "") }
                for s in schema { try db.exec(s) }
                for s in capture { try db.exec(s) }
                // setup runs with capture off, then versions are seeded
                try db.run("UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'")
                for st in v["setup"].arrayValue ?? [] { try db.run(st["sql"].stringValue ?? "", st["params"].arrayValue ?? []) }
                for (key, ver) in v["versions"].objectValue ?? [:] {
                    let i = key.firstIndex(of: ":")!
                    try db.run("INSERT INTO _dd_row(tbl, pk, v) VALUES (?, ?, ?)", [.string(String(key[..<i])), .string(String(key[key.index(after: i)...])), ver])
                }
                try db.run("UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'")
                let expect = v["expect"].arrayValue ?? []
                for (i, t) in (v["txns"].arrayValue ?? []).enumerated() {
                    try db.run("UPDATE _dd_ctl SET v = ? WHERE k = 'txn'", [.int(Int64(i + 1))])
                    var err: String?
                    do { try db.tx { for st in t["stmts"].arrayValue ?? [] { try db.run(st["sql"].stringValue ?? "", st["params"].arrayValue ?? []) } } }
                    catch let e as SQLiteError { err = e.message }
                    let rows = try db.all("SELECT * FROM _dd_log WHERE txn = ? ORDER BY n", [.int(Int64(i + 1))])
                    let want = i < expect.count ? expect[i] : .null
                    if let needle = want["error"].stringValue, want.objectValue != nil {
                        if !(err?.contains(needle) ?? false) || !rows.isEmpty { detail += "txn \(i + 1): want error containing '\(needle)' and an empty journal, got err=\(err ?? "none") rows=\(rows.count); " }
                    } else {
                        let got = JSON.array(try Capture.coalesce(rows.map(Capture.LogRow.init)))
                        if got != want { detail += "txn \(i + 1): want \(want.serialized()) got \(got.serialized()); " }
                    }
                }
            } catch { detail = "harness error: \(error)" }
            out.append(VectorResult(name: name, ok: detail.isEmpty, detail: detail))
        }
        return Suite(title: "capture vectors", results: out)
    }

    /// system.sql (the file other runtimes execute) and this library's own system DDL must create the same tables.
    public static func systemDDLMatchesFile(directory: String? = nil) throws -> Bool {
        let dir = (directory ?? defaultDirectory()) + "/capture/"
        func shape(_ useFile: Bool) throws -> [String] {
            let db = try SQLiteDB()
            if useFile { for s in split(try read(dir + "system.sql")) { try db.exec(s) } } else { try Capture.applySystemDDL(db) }
            return try db.all("SELECT type, name, tbl_name FROM sqlite_master ORDER BY type, name").map { "\($0["type"]!.stringValue!) \($0["name"]!.stringValue!) \($0["tbl_name"]!.stringValue!)" }
        }
        return try shape(true) == shape(false)
    }

    // MARK: predicate

    /// Every case twice: `match` on the rows in code, and the SQL form on a real table. Both must give the listed ids.
    public static func runPredicate(directory: String? = nil) throws -> (code: Suite, sql: Suite) {
        let file = try json((directory ?? defaultDirectory()) + "/predicate/vectors.json")
        let db = try SQLiteDB()
        try db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, a, b, c)")
        let rows = (file["rows"].arrayValue ?? []).compactMap { $0.objectValue }
        for r in rows { try db.run("INSERT INTO t(id,a,b,c) VALUES (?,?,?,?)", [r["id"] ?? .null, r["a"] ?? .null, r["b"] ?? .null, r["c"] ?? .null]) }
        var code: [VectorResult] = [], sql: [VectorResult] = []
        for (n, c) in (file["cases"].arrayValue ?? []).enumerated() {
            let name = "case \(n): \(c["expr"].serialized())"
            let want = (c["matches"].arrayValue ?? []).compactMap { $0.intValue }
            do {
                let e = try Expr(json: c["expr"])
                let viaCode = try rows.filter { try e.match($0) }.compactMap { $0["id"]?.intValue }
                code.append(VectorResult(name: name, ok: viaCode == want, detail: viaCode == want ? "" : "want \(want) got \(viaCode)"))
                var params: [JSON] = []
                let w = try e.sql(&params)
                let viaSql = try db.all("SELECT id FROM t WHERE \(w) ORDER BY id", params).compactMap { $0["id"]?.intValue }
                sql.append(VectorResult(name: name, ok: viaSql == want, detail: viaSql == want ? "" : "want \(want) got \(viaSql) (sql \(w))"))
            } catch {
                code.append(VectorResult(name: name, ok: false, detail: "\(error)")); sql.append(VectorResult(name: name, ok: false, detail: "\(error)"))
            }
        }
        return (Suite(title: "predicate vectors (match in code)", results: code), Suite(title: "predicate vectors (SQL form)", results: sql))
    }

    // MARK: frames

    static let tableKeys = ["sent", "rows", "status", "pending", "lastSeq", "rejections", "reconnect", "errors", "windows"]

    /// Everything a step's `expect` checks, read from a replica.
    static func observe(_ r: Replica, tables: [String], emitted: [JSON], reconnect: Bool, seenRejections: Int, seenErrors: Int) throws -> [String: JSON] {
        var rows: [String: JSON] = [:]
        for t in tables { rows[t] = .array(try r.all("SELECT * FROM \"\(t)\" ORDER BY \"id\"").map { .object($0) }) }
        var o: [String: JSON] = [
            "sent": .array(emitted), "rows": .object(rows), "status": .string(r.status.rawValue), "pending": .int(Int64(try r.pendingBatches())),
            "lastSeq": r.lastSeq.map { .int($0) } ?? .null,
            "rejections": .array(r.rejections.dropFirst(seenRejections).map { rej in
                var e: [String: JSON] = ["batchId": .string(rej.batchId), "reason": .string(rej.reason), "detail": .string(rej.detail), "tables": .array(rej.tables.map { .string($0) })]
                if let i = rej.opIndex { e["opIndex"] = .int(Int64(i)) }
                return .object(e)
            }),
            "reconnect": .bool(reconnect),
            "errors": .array(r.errors.dropFirst(seenErrors).map { ["code": .string($0.code)] }),
        ]
        let ws = try r.windows()
        if !ws.isEmpty {
            o["windows"] = .array(ws.map { w in
                var bound: JSON = "unresolved"
                switch w.bound { case .unresolved: break; case .complete: bound = .null; case let .at(b): bound = b.json }
                return ["id": .string(w.id), "held": .int(Int64(w.held)), "target": w.target.isFinite ? .int(Int64(w.target)) : "pinned", "bound": bound,
                        "remaining": .int(Int64(w.remaining)), "complete": .bool(w.complete), "loading": .bool(w.loading)]
            })
        }
        return o
    }

    public static func runClientVector(_ v: JSON, migrations: [Migration]) -> VectorResult {
        let name = v["name"].stringValue ?? "?"
        do {
            var clock = v["now"].int64Value ?? 0
            var uuids = (v["uuids"].arrayValue ?? []).compactMap { $0.stringValue }
            var emitted: [JSON] = [], reconnect = false
            let subs = try (v["subs"].arrayValue ?? []).map(Sub.init(json:))
            let tables = (v["tables"].arrayValue ?? []).compactMap { $0.stringValue }
            var extra = 0
            let replica = try Replica(ReplicaOptions(db: try SQLiteDB(), migrations: migrations, clientId: v["clientId"].stringValue ?? "", subs: subs,
                                                    now: { clock }, uuid: { if uuids.isEmpty { extra += 1; return "extra-\(extra)" }; return uuids.removeFirst() }, onReconnect: { reconnect = true }))
            var seenRej = 0, seenErr = 0
            let send: (String) -> Void = { text in if let j = try? JSON.parse(text) { emitted.append(j) } }
            for (i, s) in (v["steps"].arrayValue ?? []).enumerated() {
                emitted = []; reconnect = false
                if s.has("clock") { clock = s["clock"].int64Value ?? clock; continue }
                if s.has("connect") { try replica.connected(send: send) }
                else if s.has("disconnect") { replica.disconnected() }
                else if s.has("recv") { try replica.receive(frame: s["recv"]) }
                else if s.has("write") { try replica.write { for st in s["write"].arrayValue ?? [] { try replica.db.run(st["sql"].stringValue ?? "", st["params"].arrayValue ?? []) } } }
                else if s.has("addSub") { try replica.addSub(try Sub(json: s["addSub"])) }
                else if s.has("removeSub") { try replica.removeSub(s["removeSub"].stringValue ?? "") }
                else if s.has("extend") { try replica.extend(s["extend"]["id"].stringValue ?? "", more: s["extend"]["more"].intValue) }
                else if s.has("shrink") { try replica.shrink(s["shrink"]["id"].stringValue ?? "", s["shrink"]["n"].intValue ?? 0) }
                else if s.has("pin") { try replica.pin(s["pin"]["id"].stringValue ?? "", s["pin"]["on"].boolValue ?? true) }
                let got = try observe(replica, tables: tables, emitted: emitted, reconnect: reconnect, seenRejections: seenRej, seenErrors: seenErr)
                seenRej = replica.rejections.count; seenErr = replica.errors.count
                for k in got.keys.sorted() where got[k] != s["expect"][k] {
                    let step = s.objectValue?.keys.first { $0 != "expect" } ?? "?"
                    return VectorResult(name: name, ok: false, detail: "step \(i + 1) (\(step)): \(k): want \(s["expect"][k].serialized()) got \(got[k]!.serialized())")
                }
                // a key the vector expects and the client did not produce (the windows block) is a failure too
                for k in s["expect"].objectValue?.keys.sorted() ?? [] where got[k] == nil { return VectorResult(name: name, ok: false, detail: "step \(i + 1): expected \(k) but the client reported none") }
            }
            return VectorResult(name: name, ok: true, detail: "")
        } catch { return VectorResult(name: name, ok: false, detail: "error: \(error)") }
    }

    /// client.json and window-client.json (and any other `*client*.json` transcript in conformance/frames).
    public static func runFrames(directory: String? = nil, mutate: ((inout JSON) -> Void)? = nil) throws -> [Suite] {
        let dir = (directory ?? defaultDirectory()) + "/frames/"
        let files = try FileManager.default.contentsOfDirectory(atPath: dir).filter { $0.hasSuffix("client.json") }.sorted()
        var suites: [Suite] = []
        for f in files {
            var file = try json(dir + f)
            mutate?(&file)
            let migrations = try Migration.list(json: try json(dir + (file["migrations"].stringValue ?? "")))
            suites.append(Suite(title: "frame transcripts: \(f)", results: (file["vectors"].arrayValue ?? []).map { runClientVector($0, migrations: migrations) }))
        }
        return suites
    }
}
