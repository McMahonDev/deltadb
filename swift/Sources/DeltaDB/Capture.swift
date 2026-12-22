// Write capture, ported from src/core/capture.ts. The trigger SQL of the app's tables ships pre-generated inside the migrations; this
// file only generates the triggers of the library's own dd_conflict table (the TypeScript client does the same at every start) and
// turns journal rows into wire ops (`coalesce`), which is what the 22 capture vectors check.
import Foundation

public enum Capture {
    /// System tables, created on every database before the app's tables.
    public static let systemDDL: [String] = [
        "CREATE TABLE IF NOT EXISTS _dd_ctl (k TEXT PRIMARY KEY, v INTEGER NOT NULL) WITHOUT ROWID",
        "CREATE TABLE IF NOT EXISTS _dd_meta (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID",
        """
        CREATE TABLE IF NOT EXISTS _dd_log (
             n INTEGER PRIMARY KEY AUTOINCREMENT,
             txn INTEGER NOT NULL,
             tbl TEXT NOT NULL,
             pk TEXT NOT NULL,
             op TEXT NOT NULL,
             old TEXT,
             new TEXT,
             base INTEGER
           )
        """,
        "CREATE TABLE IF NOT EXISTS _dd_row (tbl TEXT NOT NULL, pk TEXT NOT NULL, v INTEGER NOT NULL, del INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tbl, pk)) WITHOUT ROWID",
        "CREATE INDEX IF NOT EXISTS _dd_row_v ON _dd_row(v)",
        "CREATE TABLE IF NOT EXISTS _dd_batch (client_id TEXT NOT NULL, batch_id TEXT NOT NULL, ok INTEGER NOT NULL, seq INTEGER NOT NULL, conflict TEXT, at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (client_id, batch_id)) WITHOUT ROWID",
        "CREATE INDEX IF NOT EXISTS _dd_batch_at ON _dd_batch(at)",
        "CREATE TABLE IF NOT EXISTS _dd_migrations (idx INTEGER PRIMARY KEY, tag TEXT NOT NULL, hash TEXT NOT NULL, compat TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID",
    ]

    /// The tables the replica itself adds on a client.
    public static let clientDDL: [String] = [
        "CREATE TABLE IF NOT EXISTS _dd_out (batch_id TEXT PRIMARY KEY, txn INTEGER NOT NULL UNIQUE, at INTEGER NOT NULL) WITHOUT ROWID",
        "CREATE TABLE IF NOT EXISTS _dd_conf (tbl TEXT NOT NULL, pk TEXT NOT NULL, img TEXT, PRIMARY KEY (tbl, pk)) WITHOUT ROWID",
    ]

    public static func applySystemDDL(_ db: SQLiteDB) throws {
        for s in systemDDL { try db.run(s) }
        if try db.all("SELECT 1 FROM _dd_ctl WHERE k = 'capture'").isEmpty {
            try db.run("INSERT INTO _dd_ctl(k, v) VALUES ('capture', 1), ('txn', 0)")
        }
    }

    public static let conflictDDL = """
    CREATE TABLE IF NOT EXISTS dd_conflict (
      id TEXT PRIMARY KEY NOT NULL,
      batch_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      user_id TEXT,
      tbl TEXT,
      pk TEXT,
      op TEXT,
      reason TEXT NOT NULL,
      detail TEXT,
      base_v INTEGER,
      current_v INTEGER,
      attempted TEXT NOT NULL,
      "current" TEXT,
      attempted_at INTEGER NOT NULL,
      arrived_at INTEGER NOT NULL,
      arrived_seq INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      resolved_by TEXT,
      resolved_at INTEGER,
      note TEXT
    )
    """
    public static let conflictTable = TableSpec(name: "dd_conflict", pk: "id", columns: ["id", "batch_id", "client_id", "user_id", "tbl", "pk", "op", "reason", "detail", "base_v", "current_v", "attempted", "current", "attempted_at", "arrived_at", "arrived_seq", "status", "resolved_by", "resolved_at", "note"])

    public struct TableSpec { public let name: String; public let pk: String; public let columns: [String] }

    /// SQL expression building a JSON object of all columns of NEW or OLD (json_object for the first 15, nested json_set for 15 more at a time).
    static func imageSql(_ which: String, _ cols: [String]) throws -> String {
        func pair(_ c: String) throws -> [String] { ["'\(c)'", "\(which).\(try q(c))"] }
        var expr = "json_object(\(try cols.prefix(15).flatMap(pair).joined(separator: ", ")))"
        var i = 15
        while i < cols.count {
            let chunk = try cols[i..<min(i + 15, cols.count)].flatMap { c in ["'$.\(c)'", "\(which).\(try q(c))"] }
            expr = "json_set(\(expr), \(chunk.joined(separator: ", ")))"
            i += 15
        }
        return expr
    }

    public static func captureTriggers(_ t: TableSpec) throws -> [String] {
        let on = "(SELECT v FROM _dd_ctl WHERE k = 'capture') = 1"
        let txn = "(SELECT v FROM _dd_ctl WHERE k = 'txn')"
        let n = try q(t.name)
        func pkOf(_ w: String) throws -> String { "CAST(\(w).\(try q(t.pk)) AS TEXT)" }
        func base(_ w: String) throws -> String { "(SELECT v FROM _dd_row WHERE tbl = '\(t.name)' AND pk = \(try pkOf(w)))" }
        let others = t.columns.filter { $0 != t.pk }
        let changed = others.isEmpty ? "0" : try others.map { "OLD.\(try q($0)) IS NOT NEW.\(try q($0))" }.joined(separator: " OR ")
        return [
            "DROP TRIGGER IF EXISTS \(try q("_dd_\(t.name)_i"))",
            "DROP TRIGGER IF EXISTS \(try q("_dd_\(t.name)_u"))",
            "DROP TRIGGER IF EXISTS \(try q("_dd_\(t.name)_d"))",
            "DROP TRIGGER IF EXISTS \(try q("_dd_\(t.name)_k"))",
            """
            CREATE TRIGGER \(try q("_dd_\(t.name)_i")) AFTER INSERT ON \(n) WHEN \(on)
            BEGIN
              INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
              VALUES (\(txn), '\(t.name)', \(try pkOf("NEW")), 'i', NULL, \(try imageSql("NEW", t.columns)), \(try base("NEW")));
            END
            """,
            """
            CREATE TRIGGER \(try q("_dd_\(t.name)_u")) AFTER UPDATE ON \(n) WHEN \(on) AND (\(changed))
            BEGIN
              INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
              VALUES (\(txn), '\(t.name)', \(try pkOf("NEW")), 'u', \(try imageSql("OLD", t.columns)), \(try imageSql("NEW", t.columns)), \(try base("NEW")));
            END
            """,
            """
            CREATE TRIGGER \(try q("_dd_\(t.name)_d")) AFTER DELETE ON \(n) WHEN \(on)
            BEGIN
              INSERT INTO _dd_log(txn, tbl, pk, op, old, new, base)
              VALUES (\(txn), '\(t.name)', \(try pkOf("OLD")), 'd', \(try imageSql("OLD", t.columns)), NULL, \(try base("OLD")));
            END
            """,
            """
            CREATE TRIGGER \(try q("_dd_\(t.name)_k")) BEFORE UPDATE OF \(try q(t.pk)) ON \(n) WHEN OLD.\(try q(t.pk)) IS NOT NEW.\(try q(t.pk))
            BEGIN
              SELECT RAISE(ABORT, 'deltadb: primary key of \(t.name) is immutable (delete and insert instead)');
            END
            """,
        ]
    }

    // MARK: journal -> ops

    public struct LogRow {
        public var n: Int64, txn: Int64, tbl: String, pk: String, op: String, old: String?, new: String?, base: Int64?
        public init(_ r: Row) {
            n = r["n"]?.int64Value ?? 0; txn = r["txn"]?.int64Value ?? 0
            tbl = r["tbl"]?.stringValue ?? ""; pk = r["pk"]?.stringValue ?? ""; op = r["op"]?.stringValue ?? ""
            old = r["old"]?.stringValue; new = r["new"]?.stringValue; base = r["base"]?.int64Value
        }
    }

    /// Coalesce the journal rows of ONE transaction into row-level ops: first old image, last new image, base of the first.
    /// insert+delete cancels, delete+insert becomes an update, an update that changes nothing disappears.
    public static func coalesce(_ rows: [LogRow]) throws -> [JSON] {
        var order: [String] = []
        var groups: [String: [LogRow]] = [:]
        for r in rows.sorted(by: { $0.n < $1.n }) {
            let k = "\(r.tbl)\u{0}\(r.pk)"
            if groups[k] == nil { order.append(k); groups[k] = [] }
            groups[k]!.append(r)
        }
        var ops: [JSON] = []
        for k in order {
            let g = groups[k]!
            let first = g[0], last = g[g.count - 1]
            let old = try first.old.map { try JSON.parse($0) }
            let new = try last.new.map { try JSON.parse($0) }
            let base: JSON = first.base.map { .int($0) } ?? .null
            switch (old, new) {
            case (nil, nil): continue
            case let (nil, nw?): ops.append(["t": .string(first.tbl), "k": .string(first.pk), "o": "i", "row": nw, "base": .null])
            case (_?, nil): ops.append(["t": .string(first.tbl), "k": .string(first.pk), "o": "d", "base": base])
            case let (o?, nw?):
                var set: [String: JSON] = [:]
                for (c, v) in nw.objectValue ?? [:] where o[c] != v { set[c] = v }
                // a column missing from `old` counts as different from NULL (undefined !== null)
                for (c, v) in nw.objectValue ?? [:] where !o.has(c) { set[c] = v }
                if !set.isEmpty { ops.append(["t": .string(first.tbl), "k": .string(first.pk), "o": "u", "set": .object(set), "base": base]) }
            }
        }
        return ops
    }
}
