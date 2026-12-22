// A small, safe wrapper over the bundled SQLite: prepared statements (cached), JSON values in and out, nestable transactions.
// Synchronous on purpose, like every SQLite binding the TypeScript engine runs on. One connection is used from one queue at a time
// (the engine confines it); SQLite is also compiled thread-safe, so a stray cross-thread use is slow, not corrupting.
import CSQLite
import Foundation

public struct SQLiteError: Error, CustomStringConvertible {
    public let code: Int32
    public let message: String
    public let sql: String
    public var description: String { "SQLite error \(code): \(message)" + (sql.isEmpty ? "" : " [\(sql.prefix(120))]") }
}

private let TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

public final class SQLiteDB {
    private var h: OpaquePointer?
    private var cache: [String: OpaquePointer] = [:]
    private var depth = 0
    private var savepoints = 0
    public let path: String

    /// Open (or create) a database. ":memory:" is a private in-memory database. File databases use WAL.
    public init(path: String = ":memory:") throws {
        self.path = path
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX | SQLITE_OPEN_URI
        guard sqlite3_open_v2(path, &h, flags, nil) == SQLITE_OK else {
            let e = SQLiteError(code: sqlite3_errcode(h), message: h.map { String(cString: sqlite3_errmsg($0)) } ?? "cannot open", sql: "")
            sqlite3_close(h)
            throw e
        }
        sqlite3_busy_timeout(h, 5000)
        if path != ":memory:" && !path.contains("mode=memory") { try exec("PRAGMA journal_mode = WAL"); try exec("PRAGMA synchronous = NORMAL") }
    }

    deinit { close() }

    public func close() {
        for (_, st) in cache { sqlite3_finalize(st) }
        cache.removeAll()
        if let h { sqlite3_close_v2(h) }
        h = nil
    }

    private func err(_ sql: String) -> SQLiteError {
        SQLiteError(code: h.map { sqlite3_extended_errcode($0) } ?? -1, message: h.map { String(cString: sqlite3_errmsg($0)) } ?? "closed", sql: sql)
    }

    /// Run one or more statements, no parameters, no results.
    public func exec(_ sql: String) throws {
        guard let h else { throw SQLiteError(code: -1, message: "database is closed", sql: sql) }
        if sqlite3_exec(h, sql, nil, nil, nil) != SQLITE_OK { throw err(sql) }
    }

    private func statement(_ sql: String) throws -> OpaquePointer {
        if let st = cache[sql] { return st }
        guard let h else { throw SQLiteError(code: -1, message: "database is closed", sql: sql) }
        var st: OpaquePointer?
        guard sqlite3_prepare_v2(h, sql, -1, &st, nil) == SQLITE_OK, let st else { throw err(sql) }
        if cache.count > 300 { for (_, s) in cache { sqlite3_finalize(s) }; cache.removeAll() }
        cache[sql] = st
        return st
    }

    private func bind(_ st: OpaquePointer, _ params: [JSON], _ sql: String) throws {
        sqlite3_reset(st)
        sqlite3_clear_bindings(st)
        for (n, p) in params.enumerated() {
            let i = Int32(n + 1)
            let rc: Int32
            switch p {
            case .null: rc = sqlite3_bind_null(st, i)
            case let .bool(b): rc = sqlite3_bind_int64(st, i, b ? 1 : 0)
            case let .int(v): rc = sqlite3_bind_int64(st, i, v)
            case let .double(d): rc = sqlite3_bind_double(st, i, d)
            case let .string(s): rc = sqlite3_bind_text(st, i, s, -1, TRANSIENT)
            case .array, .object: throw SQLiteError(code: -2, message: "parameter \(n + 1) is not a scalar", sql: sql)
            }
            if rc != SQLITE_OK { throw err(sql) }
        }
    }

    /// Run a statement and return every row as an object.
    @discardableResult
    public func all(_ sql: String, _ params: [JSON] = []) throws -> [Row] {
        let st = try statement(sql)
        defer { sqlite3_reset(st) }
        try bind(st, params, sql)
        let n = sqlite3_column_count(st)
        var names: [String] = []
        names.reserveCapacity(Int(n))
        for c in 0..<n { names.append(String(cString: sqlite3_column_name(st, c))) }
        var rows: [Row] = []
        while true {
            let rc = sqlite3_step(st)
            if rc == SQLITE_ROW {
                var r: Row = [:]
                r.reserveCapacity(Int(n))
                for c in 0..<n { r[names[Int(c)]] = try value(st, c, sql) }
                rows.append(r)
            } else if rc == SQLITE_DONE { break } else { throw err(sql) }
        }
        return rows
    }

    /// Run a statement and return rows as arrays of values in column order.
    public func values(_ sql: String, _ params: [JSON] = []) throws -> [[JSON]] {
        let st = try statement(sql)
        defer { sqlite3_reset(st) }
        try bind(st, params, sql)
        let n = sqlite3_column_count(st)
        var rows: [[JSON]] = []
        while true {
            let rc = sqlite3_step(st)
            if rc == SQLITE_ROW {
                var r: [JSON] = []
                r.reserveCapacity(Int(n))
                for c in 0..<n { r.append(try value(st, c, sql)) }
                rows.append(r)
            } else if rc == SQLITE_DONE { break } else { throw err(sql) }
        }
        return rows
    }

    /// Run a statement for its effect.
    public func run(_ sql: String, _ params: [JSON] = []) throws {
        let st = try statement(sql)
        defer { sqlite3_reset(st) }
        try bind(st, params, sql)
        while true {
            let rc = sqlite3_step(st)
            if rc == SQLITE_ROW { continue }
            if rc == SQLITE_DONE { break }
            throw err(sql)
        }
    }

    /// First column of the first row as an Int (0 when there is no row): counts.
    public func count(_ sql: String, _ params: [JSON] = []) throws -> Int {
        try values(sql, params).first?.first?.intValue ?? 0
    }

    private func value(_ st: OpaquePointer, _ c: Int32, _ sql: String) throws -> JSON {
        switch sqlite3_column_type(st, c) {
        case SQLITE_INTEGER: return .int(sqlite3_column_int64(st, c))
        case SQLITE_FLOAT: return .double(sqlite3_column_double(st, c))
        case SQLITE_TEXT: return .string(String(cString: sqlite3_column_text(st, c)))
        case SQLITE_NULL: return .null
        default: throw SQLiteError(code: -3, message: "BLOB values are not supported in synced tables", sql: sql)
        }
    }

    public var inTransaction: Bool { depth > 0 }

    /// Run fn in one transaction. Nested calls become savepoints and join the outer one; an error rolls the (inner) scope back.
    public func tx<T>(_ fn: () throws -> T) throws -> T {
        if depth > 0 {
            savepoints += 1
            let name = "sp\(savepoints)"
            try exec("SAVEPOINT \(name)")
            depth += 1
            defer { depth -= 1 }
            do { let r = try fn(); try exec("RELEASE \(name)"); return r }
            catch { try? exec("ROLLBACK TO \(name)"); try? exec("RELEASE \(name)"); throw error }
        }
        try exec("BEGIN IMMEDIATE")
        depth += 1
        defer { depth -= 1 }
        do { let r = try fn(); try exec("COMMIT"); return r }
        catch { try? exec("ROLLBACK"); throw error }
    }

    public static var version: String { String(cString: sqlite3_libversion()) }
    public static var sourceId: String { String(cString: sqlite3_sourceid()) }
    public func compileOptions() throws -> [String] { try all("SELECT compile_options AS o FROM pragma_compile_options").compactMap { $0["o"]?.stringValue } }
    /// Size of the database file and its free pages.
    public func pageInfo() throws -> (bytes: Int, freeBytes: Int) {
        let r = try all("SELECT page_count * page_size AS b, freelist_count * page_size AS f FROM pragma_page_count(), pragma_page_size(), pragma_freelist_count()")[0]
        return (r["b"]?.intValue ?? 0, r["f"]?.intValue ?? 0)
    }
}

/// Identifiers that reach SQL text (table and column names) are validated, never quoted blindly.
public func q(_ ident: String) throws -> String {
    var n = 0
    for (i, u) in ident.utf8.enumerated() {
        n += 1
        let alpha = (u >= 0x41 && u <= 0x5A) || (u >= 0x61 && u <= 0x7A) || u == 0x5F
        let digit = u >= 0x30 && u <= 0x39
        if !(alpha || (i > 0 && digit)) { throw SQLiteError(code: -4, message: "bad identifier: \(ident)", sql: "") }
    }
    if n == 0 || n > 64 { throw SQLiteError(code: -4, message: "bad identifier: \(ident)", sql: "") }
    return "\"\(ident)\""
}
