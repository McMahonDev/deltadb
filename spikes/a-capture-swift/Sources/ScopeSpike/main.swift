// Scope overhead, native: what does it cost a process to hold N SQLite databases (one per scope) versus ONE database with the same rows?
// Same schema as everywhere (system tables + Drizzle migrations + capture triggers), same row counts as the web spike.
import Foundation
import CSQLite

let TRANSIENT = unsafeBitCast(-1, to: (@convention(c) (UnsafeMutableRawPointer?) -> Void).self)
func rssKB() -> Int {
    guard let s = try? String(contentsOfFile: "/proc/self/status", encoding: .utf8) else { return 0 }
    for line in s.split(separator: "\n") where line.hasPrefix("VmRSS:") { return Int(line.split(separator: " ").dropFirst().first ?? "0") ?? 0 }
    return 0
}
func fdCount() -> Int { (try? FileManager.default.contentsOfDirectory(atPath: "/proc/self/fd").count) ?? 0 }
func ms(_ f: () -> Void) -> Double { let t = DispatchTime.now(); f(); return Double(DispatchTime.now().uptimeNanoseconds - t.uptimeNanoseconds) / 1e6 }

final class Db {
    var h: OpaquePointer?
    init(_ path: String) { precondition(sqlite3_open_v2(path, &h, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil) == SQLITE_OK) }
    deinit { sqlite3_close(h) }
    func exec(_ sql: String) { var e: UnsafeMutablePointer<CChar>?; if sqlite3_exec(h, sql, nil, nil, &e) != SQLITE_OK { fatalError("sql: \(String(cString: sqlite3_errmsg(h))) in \(sql.prefix(80))") } }
    func prepare(_ sql: String) -> OpaquePointer? { var st: OpaquePointer?; precondition(sqlite3_prepare_v2(h, sql, -1, &st, nil) == SQLITE_OK, String(cString: sqlite3_errmsg(h))); return st }
    func cacheKB() -> Int { var cur: Int32 = 0, hi: Int32 = 0; sqlite3_db_status(h, SQLITE_DBSTATUS_CACHE_USED, &cur, &hi, 0); return Int(cur) / 1024 }
}

let which = CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : "all"
let base = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "../../"   // repo root
let drizzle = base + "spikes/b-migrations/drizzle/"
func statements(_ file: String) -> [String] {
    ((try? String(contentsOfFile: file, encoding: .utf8)) ?? "").components(separatedBy: "--> statement-breakpoint")
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty && !$0.uppercased().hasPrefix("PRAGMA FOREIGN_KEYS") }
}
let system = statements(base + "conformance/capture/system.sql")
var migrationFiles: [String] = []
for n in 0...3 { let tag = (try! FileManager.default.contentsOfDirectory(atPath: drizzle)).first { $0.hasPrefix(String(format: "%04d_", n)) && !$0.contains("capture") && $0.hasSuffix(".sql") }!; migrationFiles.append(drizzle + tag) }
let captureFinal = statements(drizzle + "0003_capture.sql")

func openScope(_ path: String) -> Db {
    let d = Db(path)
    d.exec("PRAGMA foreign_keys = OFF")
    for s in system { d.exec(s) }
    for f in migrationFiles { d.exec("BEGIN"); for s in statements(f) { d.exec(s) }; d.exec("COMMIT") }
    for s in captureFinal { d.exec(s) }
    return d
}
func load(_ d: Db, players: Int, prefix: String) {
    d.exec("BEGIN"); d.exec("UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'")
    let p = d.prepare("INSERT INTO player(id,name,positions,pro_team_id,active,adp) VALUES (?,?,?,?,?,?)")
    for i in 0..<players {
        sqlite3_bind_text(p, 1, "\(prefix)p\(i)", -1, TRANSIENT); sqlite3_bind_text(p, 2, "Player \(i)", -1, TRANSIENT); sqlite3_bind_text(p, 3, "[\"QB\"]", -1, TRANSIENT)
        sqlite3_bind_text(p, 4, "T\(i % 32)", -1, TRANSIENT); sqlite3_bind_int64(p, 5, i % 5 == 0 ? 0 : 1); sqlite3_bind_int64(p, 6, Int64(i))
        sqlite3_step(p); sqlite3_reset(p)
    }
    sqlite3_finalize(p)
    d.exec("UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'"); d.exec("COMMIT")
}
func warm(_ d: Db) {
    for q in ["select count(*) from player where active = 1", "select id, name from player order by adp limit 50"] {
        let st = d.prepare(q); while sqlite3_step(st) == SQLITE_ROW {}; sqlite3_finalize(st)
    }
}

let dir = NSTemporaryDirectory() + "deltadb-scopes-\(getpid())/"
try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(atPath: dir) }
print("system SQLite \(String(cString: sqlite3_libversion())); rows per scope: 2,000 players held (as in the web spike, 2,000 + 300 roster + 12 teams)")
if true { print("config".padding(toLength: 22, withPad: " ", startingAt: 0) + "open+migrate ms (each)  load ms (each)  RSS after (MB)  RSS delta (MB)  per scope (MB)  open fds  sqlite cache (KB, all conns)") }
let rss0 = rssKB(), fd0 = fdCount()
for n in [1, 3, 10] where which == "all" || which == String(n) {
    var dbs: [Db] = []
    let baseRSS = rssKB(), baseFD = fdCount()
    var openMs = 0.0, loadMs = 0.0
    for i in 0..<n {
        var d: Db!
        openMs += ms { d = openScope(dir + "n\(n)-s\(i).db") }
        loadMs += ms { load(d, players: 2000, prefix: "s\(i)") }
        warm(d); dbs.append(d)
    }
    let r = rssKB(), cache = dbs.reduce(0) { $0 + $1.cacheKB() }
    print(("\(n) scope file(s)").padding(toLength: 22, withPad: " ", startingAt: 0) + String(format: "%-24.1f%-16.1f%-16.1f%-16.1f%-16.2f%-10d%d", openMs / Double(n), loadMs / Double(n), Double(r) / 1024, Double(r - baseRSS) / 1024, Double(r - baseRSS) / 1024 / Double(n), fdCount() - baseFD, cache))
    dbs.removeAll()
    _ = fd0
}
if which == "all" || which == "single" {
    let baseRSS = rssKB(), baseFD = fdCount()
    var d: Db!
    let o = ms { d = openScope(dir + "single.db") }
    let l = ms { load(d, players: 20000, prefix: "x") }
    warm(d)
    let r = rssKB()
    print("ONE db, 10x the rows".padding(toLength: 22, withPad: " ", startingAt: 0) + String(format: "%-24.1f%-16.1f%-16.1f%-16.1f%-16.2f%-10d%d", o, l, Double(r) / 1024, Double(r - baseRSS) / 1024, Double(r - baseRSS) / 1024, fdCount() - baseFD, d.cacheKB()))
}
print("process RSS at start: \(String(format: "%.1f", Double(rss0) / 1024)) MB")
