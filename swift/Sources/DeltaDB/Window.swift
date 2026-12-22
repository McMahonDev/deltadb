// Windows (DESIGN 23, PROTOCOL 7.2), ported from src/core/window.ts: a slice that is "the first N rows of an order", kept live.
import Foundation

public enum Dir: String, Sendable { case asc, desc }

/// The key of one row in a window's order: the order column's value, then the primary key.
public struct Bound: Equatable, Sendable {
    public var s: JSON       // number or string
    public var i: String
    public init(s: JSON, i: String) { self.s = s; self.i = i }
    public init?(json: JSON) {
        guard json.objectValue != nil, let i = json["i"].stringValue else { return nil }
        s = json["s"]; self.i = i
    }
    public var json: JSON { ["s": s, "i": .string(i)] }
}

/// Where a window ends as this client holds it. `unresolved` = absent on the wire (the hub resolves it); `complete` = null (every matching row is held).
public enum WinBound: Equatable, Sendable {
    case unresolved
    case complete
    case at(Bound)
    var json: JSON? { switch self { case .unresolved: return nil; case .complete: return .null; case let .at(b): return b.json } }
    init(wire j: JSON?) { if let j { self = j.isNull ? .complete : (Bound(json: j).map { .at($0) } ?? .unresolved) } else { self = .unresolved } }
}

/// What the app declares, plus the bound for what travels.
public struct WireWindow: Equatable, Sendable {
    public var order: String
    public var dir: Dir
    public var limit: Int
    public var page: Int?
    /// CLIENT ONLY: keep growing until every matching row is held.
    public var whole: Bool
    /// CLIENT ONLY: how far past the target the window may grow before it is trimmed back.
    public var slack: Int?
    public var bound: WinBound

    public init(order: String, dir: Dir = .asc, limit: Int, page: Int? = nil, whole: Bool = false, slack: Int? = nil, bound: WinBound = .unresolved) {
        self.order = order; self.dir = dir; self.limit = limit; self.page = page; self.whole = whole; self.slack = slack; self.bound = bound
    }
    public init(json: JSON) throws {
        guard let order = json["order"].stringValue, let limit = json["limit"].intValue else { throw JSONError(description: "bad window: \(json.serialized())") }
        self.order = order; self.limit = limit
        dir = json["dir"].stringValue.flatMap(Dir.init(rawValue:)) ?? .asc
        page = json["page"].intValue
        whole = json["whole"].boolValue ?? false
        slack = json["slack"].intValue
        bound = json.has("bound") ? WinBound(wire: json["bound"]) : .unresolved
    }
    /// The declaration as JSON including client-only fields (for storing and comparing app declarations).
    public var json: JSON {
        var o: [String: JSON] = ["order": .string(order), "dir": .string(dir.rawValue), "limit": .int(Int64(limit))]
        if let page { o["page"] = .int(Int64(page)) }
        if whole { o["whole"] = true }
        if let slack { o["slack"] = .int(Int64(slack)) }
        if let b = bound.json { o["bound"] = b }
        return .object(o)
    }
    /// The declaration without its runtime state: what identifies a window across sessions.
    var sig: String { "[\(JSON.string(order).serialized()),\(JSON.string(dir.rawValue).serialized())]" }
}

/// The hub's answer for one window (`sync.wins`, `subsync.bound` / `remaining`).
public struct WinState: Sendable { public var id: String; public var bound: WinBound; public var remaining: Int }

enum Win {
    static func cmpVal(_ a: JSON, _ b: JSON) -> Int {
        let ta = a.stringValue != nil, tb = b.stringValue != nil
        if ta != tb { return ta ? 1 : -1 } // numbers before text, as SQLite orders them
        if ta { return cmpText(a.stringValue!, b.stringValue!) }
        if case let .int(x) = a, case let .int(y) = b { return x < y ? -1 : x > y ? 1 : 0 }
        let x = a.doubleValue ?? 0, y = b.doubleValue ?? 0
        return x < y ? -1 : x > y ? 1 : 0
    }
    static func cmpKey(_ a: Bound, _ b: Bound) -> Int { let c = cmpVal(a.s, b.s); return c != 0 ? c : cmpText(a.i, b.i) }
    /// A primary key as the wire writes it: CAST(pk AS TEXT).
    static func text(_ v: JSON?) -> String {
        switch v ?? .null {
        case let .string(s): return s
        case let .int(i): return String(i)
        case let .double(d): return d == d.rounded() && abs(d) < 1e15 ? String(Int64(d)) : "\(d)"
        case let .bool(b): return b ? "1" : "0"
        default: return "null"
        }
    }
    static func keyOf(_ row: Row, _ w: WireWindow, _ pk: String) -> Bound {
        var s = row[w.order] ?? .null
        if case let .bool(b) = s { s = .int(b ? 1 : 0) }
        return Bound(s: s, i: text(row[pk]))
    }
    /// Is the row inside the window's range? (the shape's `where` is checked separately). An unresolved or unbounded window contains every row.
    static func inWindow(_ row: Row, _ w: WireWindow?, bound: WinBound, _ pk: String) -> Bool {
        guard let w, case let .at(b) = bound else { return true }
        let c = cmpKey(keyOf(row, w, pk), b)
        return w.dir == .desc ? c >= 0 : c <= 0
    }
    static func withinSql(_ w: WireWindow, _ pk: String, _ b: Bound, _ params: inout [JSON]) throws -> String {
        params.append(b.s); params.append(.string(b.i))
        return "(\(try q(w.order)), \(try q(pk))) \(w.dir == .desc ? ">=" : "<=") (?, ?)"
    }
    static func beyondSql(_ w: WireWindow, _ pk: String, _ b: Bound, _ params: inout [JSON]) throws -> String {
        params.append(b.s); params.append(.string(b.i))
        return "(\(try q(w.order)), \(try q(pk))) \(w.dir == .desc ? "<" : ">") (?, ?)"
    }
    static func orderSql(_ w: WireWindow, _ pk: String) throws -> String {
        let d = w.dir == .desc ? "DESC" : "ASC"
        return "\(try q(w.order)) \(d), \(try q(pk)) \(d)"
    }
    /// What goes on the wire: no client-only fields; the bound as this client holds it.
    static func wire(_ w: WireWindow, limit: Int, bound: WinBound) -> JSON {
        var o: [String: JSON] = ["order": .string(w.order), "dir": .string(w.dir.rawValue), "limit": .int(Int64(limit))]
        if let p = w.page, p != 0 { o["page"] = .int(Int64(p)) }
        if let b = bound.json { o["bound"] = b }
        return .object(o)
    }
}
