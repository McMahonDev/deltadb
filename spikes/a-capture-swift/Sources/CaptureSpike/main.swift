// Spike A (Swift): runs conformance/capture/vectors.json against the system SQLite.
// Everything the Swift client needs for write capture is in here: execute the shipped trigger SQL, stamp a txn id,
// read the journal, coalesce it into ops. No trigger generator is needed in Swift: capture.sql is generated at build time.
import Foundation
import CSQLite

let SQLITE_TRANSIENT_FN = unsafeBitCast(-1, to: (@convention(c) (UnsafeMutableRawPointer?) -> Void).self)

final class Conn {
    var db: OpaquePointer?
    init() {
        precondition(sqlite3_open_v2(":memory:", &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil) == SQLITE_OK)
    }
    deinit { sqlite3_close(db) }
    struct Err: Error { let msg: String }

    func exec(_ sql: String) throws {
        var e: UnsafeMutablePointer<CChar>?
        if sqlite3_exec(db, sql, nil, nil, &e) != SQLITE_OK {
            throw Err(msg: String(cString: sqlite3_errmsg(db)))
        }
    }

    @discardableResult
    func run(_ sql: String, _ params: [Any?] = []) throws -> [[String: Any?]] {
        var st: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &st, nil) == SQLITE_OK else { throw Err(msg: String(cString: sqlite3_errmsg(db))) }
        defer { sqlite3_finalize(st) }
        for (i, p) in params.enumerated() {
            let idx = Int32(i + 1)
            switch p {
            case nil, is NSNull: sqlite3_bind_null(st, idx)
            case let s as String: sqlite3_bind_text(st, idx, s, -1, SQLITE_TRANSIENT_FN)
            case let b as Bool: sqlite3_bind_int64(st, idx, b ? 1 : 0)
            case let i as Int: sqlite3_bind_int64(st, idx, Int64(i))
            case let d as Double: sqlite3_bind_double(st, idx, d)
            case let n as NSNumber:
                if String(cString: n.objCType) == "d" { sqlite3_bind_double(st, idx, n.doubleValue) } else { sqlite3_bind_int64(st, idx, n.int64Value) }
            default: throw Err(msg: "unsupported param \(String(describing: p))")
            }
        }
        var rows: [[String: Any?]] = []
        while true {
            let rc = sqlite3_step(st)
            if rc == SQLITE_ROW {
                var row: [String: Any?] = [:]
                for c in 0..<sqlite3_column_count(st) {
                    let name = String(cString: sqlite3_column_name(st, c))
                    switch sqlite3_column_type(st, c) {
                    case SQLITE_INTEGER: row[name] = Int(sqlite3_column_int64(st, c))
                    case SQLITE_FLOAT: row[name] = sqlite3_column_double(st, c)
                    case SQLITE_TEXT: row[name] = String(cString: sqlite3_column_text(st, c))
                    default: row[name] = nil
                    }
                }
                rows.append(row)
            } else if rc == SQLITE_DONE { break } else { throw Err(msg: String(cString: sqlite3_errmsg(db))) }
        }
        return rows
    }
}

func split(_ sql: String) -> [String] {
    sql.components(separatedBy: "--> statement-breakpoint").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
}

func parseJSON(_ s: String?) -> [String: Any]? {
    guard let s = s, let d = s.data(using: .utf8) else { return nil }
    return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
}

/// journal rows of one txn -> row-level ops (same algorithm as src/core/capture.ts `coalesce`)
func coalesce(_ rows: [[String: Any?]]) -> [[String: Any]] {
    var order: [String] = []
    var groups: [String: [[String: Any?]]] = [:]
    for r in rows.sorted(by: { ($0["n"] as! Int) < ($1["n"] as! Int) }) {
        let k = "\(r["tbl"] as! String)\u{0}\(r["pk"] as! String)"
        if groups[k] == nil { order.append(k); groups[k] = [] }
        groups[k]!.append(r)
    }
    var ops: [[String: Any]] = []
    for k in order {
        let g = groups[k]!
        let first = g.first!, last = g.last!
        let old = parseJSON(first["old"] as? String)
        let new = parseJSON(last["new"] as? String)
        let tbl = first["tbl"] as! String, pk = first["pk"] as! String
        let base: Any = (first["base"] as? Int).map { $0 as Any } ?? NSNull()
        if old == nil && new == nil { continue }
        if old == nil { ops.append(["t": tbl, "k": pk, "o": "i", "row": new!, "base": NSNull()]) }
        else if new == nil { ops.append(["t": tbl, "k": pk, "o": "d", "base": base]) }
        else {
            var set: [String: Any] = [:]
            for (c, v) in new! where canonical(old![c] ?? NSNull()) != canonical(v) { set[c] = v }
            // a column that became NULL is NSNull in `new` and (non-null) in `old`: handled by isEqual above
            if !set.isEmpty { ops.append(["t": tbl, "k": pk, "o": "u", "set": set, "base": base]) }
        }
    }
    return ops
}

func canonical(_ v: Any) -> String {
    let d = try! JSONSerialization.data(withJSONObject: ["x": v], options: [.sortedKeys, .fragmentsAllowed])
    return String(data: d, encoding: .utf8)!
}

// ---- main ------------------------------------------------------------------------------------------------------
let args = CommandLine.arguments
let dir = args.count > 1 ? args[1] : "../../conformance/capture/"
func read(_ f: String) -> String { try! String(contentsOfFile: dir + f, encoding: .utf8) }
let file = try! JSONSerialization.jsonObject(with: read("vectors.json").data(using: .utf8)!) as! [String: Any]
let system = read(file["system"] as! String), schema = read(file["schema"] as! String), capture = read(file["capture"] as! String)

do {
    let c = Conn()
    let v = try c.run("select sqlite_version() v")[0]["v"] as! String
    let opts = try c.run("select compile_options o from pragma_compile_options").map { $0["o"] as! String }
    let has: (String) -> Bool = { opts.contains($0) }
    print("system SQLite \(v) (libsqlite3.so.0 on this machine)")
    print("compile options: FTS5=\(has("ENABLE_FTS5")) JSON1/builtin=true SESSION=\(has("ENABLE_SESSION")) PREUPDATE_HOOK=\(has("ENABLE_PREUPDATE_HOOK")) THREADSAFE=\(opts.first { $0.hasPrefix("THREADSAFE") } ?? "?")")
}

var failed = 0
let vectors = file["vectors"] as! [[String: Any]]
for vec in vectors {
    let name = vec["name"] as! String
    var detail = ""
    do {
        let c = Conn()
        for s in split(system) { try c.exec(s) }
        for p in (vec["pragma"] as? [String]) ?? [] { try c.exec(p) }
        for s in split(schema) { try c.exec(s) }
        for s in split(capture) { try c.exec(s) }
        try c.run("UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'")
        for st in (vec["setup"] as? [[String: Any]]) ?? [] { try c.run(st["sql"] as! String, (st["params"] as? [Any]) ?? []) }
        for (key, ver) in (vec["versions"] as? [String: Int]) ?? [:] {
            let i = key.firstIndex(of: ":")!
            try c.run("INSERT INTO _dd_row(tbl, pk, v) VALUES (?, ?, ?)", [String(key[..<i]), String(key[key.index(after: i)...]), ver])
        }
        try c.run("UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'")
        let txns = vec["txns"] as! [[String: Any]]
        let expect = vec["expect"] as! [Any]
        for (i, t) in txns.enumerated() {
            try c.run("UPDATE _dd_ctl SET v = ? WHERE k = 'txn'", [i + 1])
            var err: String? = nil
            try c.exec("BEGIN")
            do {
                for st in t["stmts"] as! [[String: Any]] { try c.run(st["sql"] as! String, (st["params"] as? [Any]) ?? []) }
                try c.exec("COMMIT")
            } catch let e as Conn.Err { err = e.msg; try c.exec("ROLLBACK") }
            let rows = try c.run("SELECT * FROM _dd_log WHERE txn = ? ORDER BY n", [i + 1])
            if let want = expect[i] as? [String: Any], let needle = want["error"] as? String {
                if !(err?.contains(needle) ?? false) || !rows.isEmpty { detail += "txn \(i + 1): want error containing '\(needle)' and empty journal, got err=\(err ?? "none") rows=\(rows.count); " }
            } else {
                let got = coalesce(rows)
                if canonical(got) != canonical(expect[i]) { detail += "txn \(i + 1): want \(canonical(expect[i])) got \(canonical(got)); " }
            }
        }
    } catch { detail = "harness error: \(error)" }
    if detail.isEmpty { print("PASS  \(name)") } else { failed += 1; print("FAIL  \(name)  \(detail)") }
}
print("\(vectors.count - failed)/\(vectors.count) capture vectors passed on the system SQLite via Swift")
exit(failed == 0 ? 0 : 1)
