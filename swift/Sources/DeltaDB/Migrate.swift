// Applying the migrations `deltadb generate` produced (PROTOCOL 13): the same SQL as the hub and the TypeScript clients, in order,
// each migration in one transaction with capture off, then its capture triggers, then the history row. Ported from src/core/migrate.ts
// (the client path: no cost budget, no epoch bump).
import Foundation

public struct Migration: Sendable, Equatable {
    public var idx: Int
    public var tag: String
    /// content hash of the SQL file: the identity of the migration (a changed history is detected, never silently skipped)
    public var hash: String
    public var statements: [String]
    /// DROP/CREATE TRIGGER statements for every synced table, as the schema is after this migration
    public var capture: [String]
    public var compat: String
    public var data: Bool

    public init(idx: Int, tag: String, hash: String, statements: [String], capture: [String], compat: String = "additive", data: Bool = false) {
        self.idx = idx; self.tag = tag; self.hash = hash; self.statements = statements; self.capture = capture; self.compat = compat; self.data = data
    }
    public init(json: JSON) throws {
        guard let idx = json["idx"].intValue, let tag = json["tag"].stringValue, let hash = json["hash"].stringValue else { throw JSONError(description: "bad migration") }
        self.init(idx: idx, tag: tag, hash: hash,
                  statements: (json["statements"].arrayValue ?? []).compactMap { $0.stringValue },
                  capture: (json["capture"].arrayValue ?? []).compactMap { $0.stringValue },
                  compat: json["compat"].stringValue ?? "additive", data: json["data"].boolValue ?? false)
    }
    /// Read the `{ "migrations": [...] }` file the conformance suite ships, or a bare array.
    public static func list(json: JSON) throws -> [Migration] {
        let a = json["migrations"].arrayValue ?? json.arrayValue ?? []
        return try a.map(Migration.init(json:))
    }
}

public struct MigrationHistoryError: Error, CustomStringConvertible { public let description: String }

public struct MigrateResult { public var from: Int; public var to: Int; public var applied: [String] }

public enum Migrator {
    static func currentIdx(_ db: SQLiteDB) throws -> Int {
        try db.all("SELECT v FROM _dd_meta WHERE k = 'schema_idx'").first?["v"]?.stringValue.flatMap { Int($0) } ?? -1
    }

    /// Throws when the database's recorded history is not a prefix of `migrations` (a hash differs, or the database is ahead).
    static func checkHistory(_ db: SQLiteDB, _ migrations: [Migration]) throws {
        for h in try db.all("SELECT idx, hash, tag FROM _dd_migrations ORDER BY idx") {
            let idx = h["idx"]?.intValue ?? -1, hash = h["hash"]?.stringValue ?? "", tag = h["tag"]?.stringValue ?? ""
            guard let m = migrations.first(where: { $0.idx == idx }) else {
                throw MigrationHistoryError(description: "database has migration \(idx) (\(tag)) that this code does not know: refusing to run older code on a newer database")
            }
            if m.hash != hash {
                throw MigrationHistoryError(description: "migration \(idx) (\(tag)) changed after it was applied (hash \(hash.prefix(8)) -> \(m.hash.prefix(8))): never edit an applied migration, add a new one")
            }
        }
    }

    static func finish(_ db: SQLiteDB, _ m: Migration, now: Int64) throws {
        for s in m.capture { try db.run(s) }
        try db.run("INSERT OR REPLACE INTO _dd_migrations(idx, tag, hash, compat, at) VALUES (?, ?, ?, ?, ?)", [.int(Int64(m.idx)), .string(m.tag), .string(m.hash), .string(m.compat), .int(now)])
        try db.run("INSERT INTO _dd_meta(k, v) VALUES ('schema_idx', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [.string(String(m.idx))])
        try db.run("INSERT INTO _dd_meta(k, v) VALUES ('schema_hash', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [.string(m.hash)])
    }

    private static func isForeignKeysPragma(_ s: String) -> Bool {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.hasSuffix(";") { t.removeLast() }
        return t.uppercased().hasPrefix("PRAGMA") && t.uppercased().contains("FOREIGN_KEYS")
    }

    @discardableResult
    public static func migrate(_ db: SQLiteDB, _ migrations: [Migration], now: () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }) throws -> MigrateResult {
        // A partial replica cannot enforce foreign keys (the parent row may simply not be in the slice), and drizzle's table-rebuild
        // migrations carry PRAGMA foreign_keys statements that SQLite ignores inside a transaction: switch it off here, outside, and skip those.
        try db.run("PRAGMA foreign_keys = OFF")
        try Capture.applySystemDDL(db)
        try checkHistory(db, migrations)
        let from = try currentIdx(db)
        let pending = migrations.filter { $0.idx > from }.sorted { $0.idx < $1.idx }
        var applied: [String] = []
        if pending.isEmpty { return MigrateResult(from: from, to: from, applied: applied) }
        for m in pending {
            try db.tx {
                try db.run("UPDATE _dd_ctl SET v = 0 WHERE k = 'capture'")
                for s in m.statements where !isForeignKeysPragma(s) { try db.run(s) }
                if try !db.all("PRAGMA foreign_key_check").isEmpty { throw MigrationHistoryError(description: "migration \(m.tag): foreign_key_check found violations") }
                try finish(db, m, now: now())
                try db.run("UPDATE _dd_ctl SET v = 1 WHERE k = 'capture'")
            }
            applied.append(m.tag)
        }
        return MigrateResult(from: from, to: try currentIdx(db), applied: applied)
    }
}
