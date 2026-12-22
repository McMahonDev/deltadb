// What the generated row structs (deltadb-swiftgen) are built on: a protocol, typed accessors for the column values of a `Row`, and
// typed reads and writes on a DeltaScope.
import Foundation

public struct RowDecodingError: Error, CustomStringConvertible {
    public let description: String
}

/// A table of the synced schema as a Swift struct. Generated; one per table.
public protocol DeltaRow: Equatable, Sendable {
    static var table: String { get }
    static var columns: [String] { get }
    static var primaryKey: [String] { get }
    /// `SELECT <columns> FROM <table>` (append WHERE / ORDER BY / LIMIT)
    static var selectSQL: String { get }
    static var insertSQL: String { get }
    /// INSERT ... ON CONFLICT(pk) DO UPDATE SET every other column
    static var upsertSQL: String { get }
    static var deleteSQL: String { get }
    init(row: Row) throws
    /// the column values in `columns` order, for insertSQL and upsertSQL
    var params: [JSON] { get }
    /// the primary key values, for deleteSQL
    var keyParams: [JSON] { get }
}

public extension Dictionary where Key == String, Value == JSON {
    /// the column's value, `.null` when the row has no such column (so `row.j("x").stringValue` reads straight through)
    func j(_ column: String) -> JSON { self[column] ?? .null }
    func text(_ column: String) throws -> String {
        guard case let .string(s)? = self[column] else { throw RowDecodingError(description: "column \(column): expected text, got \(self[column]?.serialized() ?? "nothing")") }
        return s
    }
    func textOrNil(_ column: String) throws -> String? {
        switch self[column] {
        case nil, .null?: return nil
        case let .string(s)?: return s
        default: throw RowDecodingError(description: "column \(column): expected text or null, got \(self[column]!.serialized())")
        }
    }
    func integer(_ column: String) throws -> Int64 {
        switch self[column] {
        case let .int(i)?: return i
        case let .double(d)? where d == d.rounded() && abs(d) < 9.0e15: return Int64(d)
        default: throw RowDecodingError(description: "column \(column): expected an integer, got \(self[column]?.serialized() ?? "nothing")")
        }
    }
    func integerOrNil(_ column: String) throws -> Int64? { if case .null? = self[column] { return nil }; if self[column] == nil { return nil }; return try integer(column) }
    func real(_ column: String) throws -> Double {
        switch self[column] {
        case let .double(d)?: return d
        case let .int(i)?: return Double(i)
        default: throw RowDecodingError(description: "column \(column): expected a number, got \(self[column]?.serialized() ?? "nothing")")
        }
    }
    func realOrNil(_ column: String) throws -> Double? { if case .null? = self[column] { return nil }; if self[column] == nil { return nil }; return try real(column) }
    /// a boolean stored as 0/1
    func flag(_ column: String) throws -> Bool { try integer(column) != 0 }
    func flagOrNil(_ column: String) throws -> Bool? { try integerOrNil(column).map { $0 != 0 } }
}

public extension JSON {
    init(_ s: String?) { self = s.map { .string($0) } ?? .null }
    init(_ i: Int64?) { self = i.map { .int($0) } ?? .null }
    init(_ d: Double?) { self = d.map { .double($0) } ?? .null }
    init(flag b: Bool?) { self = b.map { .int($0 ? 1 : 0) } ?? .null }
}

public extension DeltaScope {
    /// Rows of one table as structs: `fetch(Message.self, "WHERE mailbox_id = ? ORDER BY date DESC LIMIT 50", [...])`.
    func fetch<T: DeltaRow>(_ type: T.Type, _ tail: String = "", _ params: [JSON] = []) async throws -> [T] {
        try await query(T.selectSQL + (tail.isEmpty ? "" : " " + tail), params).map { try T(row: $0) }
    }
    /// The same, kept live: re-delivered when the table changes. `callback` runs on `deliverOn`.
    func observe<T: DeltaRow>(_ type: T.Type, _ tail: String = "", _ params: [JSON] = [], deliverOn: DispatchQueue = .main, _ callback: @escaping ([T]) -> Void) -> Cancellable {
        observe(T.selectSQL + (tail.isEmpty ? "" : " " + tail), params, deliverOn: deliverOn) { rows in callback(rows.compactMap { try? T(row: $0) }) }
    }
    func insert<T: DeltaRow>(_ row: T) async throws { try await execute(T.insertSQL, row.params) }
    func upsert<T: DeltaRow>(_ row: T) async throws { try await execute(T.upsertSQL, row.params) }
    func delete<T: DeltaRow>(_ row: T) async throws { try await execute(T.deleteSQL, row.keyParams) }
}
