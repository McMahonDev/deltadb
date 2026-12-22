// Shape and policy predicates (PROTOCOL 7.1), ported from src/core/predicate.ts. A predicate is data (JSON). `match` evaluates it in
// code on a row in hand, `sql` renders it for SQLite; the two MUST agree, and conformance/predicate/vectors.json checks both.
import Foundation

public indirect enum Expr: Equatable, Sendable {
    case all
    case and([Expr])
    case or([Expr])
    case not(Expr)
    case leaf(f: String, op: Op, v: JSON)

    public enum Op: String, Sendable { case eq = "=", ne = "!=", lt = "<", le = "<=", gt = ">", ge = ">=", `in` = "in", nin = "nin" }

    public static let maxIn = 200
    public static let maxDepth = 6

    public init(json: JSON) throws {
        if json.has("all") { self = .all }
        else if let a = json["and"].arrayValue { self = .and(try a.map(Expr.init(json:))) }
        else if let a = json["or"].arrayValue { self = .or(try a.map(Expr.init(json:))) }
        else if json.has("not") { self = .not(try Expr(json: json["not"])) }
        else if let f = json["f"].stringValue, let o = json["op"].stringValue, let op = Op(rawValue: o) { self = .leaf(f: f, op: op, v: json["v"]) }
        else { throw JSONError(description: "not a predicate: \(json.serialized())") }
    }

    public var json: JSON {
        switch self {
        case .all: return ["all": true]
        case let .and(a): return ["and": .array(a.map { $0.json })]
        case let .or(a): return ["or": .array(a.map { $0.json })]
        case let .not(e): return ["not": e.json]
        case let .leaf(f, op, v): return ["f": .string(f), "op": .string(op.rawValue), "v": v]
        }
    }

    // SQLite ordering without affinity: NULL < numbers < text; text bytewise.
    private static func rank(_ a: JSON) -> Int { switch a { case .null: return 0; case .string: return 2; default: return 1 } }
    private static func norm(_ v: JSON) -> JSON { if case let .bool(b) = v { return .int(b ? 1 : 0) }; switch v { case .string, .int, .double: return v; default: return .null } }
    static func cmpScalar(_ a: JSON, _ b: JSON) -> Int {
        let ra = rank(a), rb = rank(b)
        if ra != rb { return ra < rb ? -1 : 1 }
        if ra == 0 { return 0 }
        if case let .string(x) = a, case let .string(y) = b { return cmpText(x, y) }
        let x = a.doubleValue ?? 0, y = b.doubleValue ?? 0
        // exact for two integers (a Double would lose the low bits beyond 2^53)
        if case let .int(i) = a, case let .int(j) = b { return i < j ? -1 : i > j ? 1 : 0 }
        return x < y ? -1 : x > y ? 1 : 0
    }

    /// Does the row satisfy the expression? Mirrors `sql(_:)` (SQLite semantics).
    public func match(_ row: Row, depth: Int = 0) throws -> Bool {
        if depth > Expr.maxDepth { throw JSONError(description: "predicate too deep") }
        switch self {
        case .all: return true
        case let .and(a): for x in a where !(try x.match(row, depth: depth + 1)) { return false }; return true
        case let .or(a): for x in a where try x.match(row, depth: depth + 1) { return true }; return false
        case let .not(e): return !(try e.match(row, depth: depth + 1))
        case let .leaf(f, op, v):
            let raw = Expr.norm(row[f] ?? .null)
            let absent = raw.isNull
            func inList() -> Bool { !absent && (v.arrayValue ?? []).contains { Expr.norm($0) == raw } }
            switch op {
            case .eq: return v.isNull ? absent : !absent && Expr.norm(v) == raw
            case .ne: return v.isNull ? !absent : absent || Expr.norm(v) != raw
            case .in: return inList()
            case .nin: return !inList()
            default:
                if absent { return false }
                let c = Expr.cmpScalar(raw, Expr.norm(v))
                switch op { case .lt: return c < 0; case .le: return c <= 0; case .gt: return c > 0; default: return c >= 0 }
            }
        }
    }

    /// SQL text for the expression over real columns; `params` receives the bound values in order.
    public func sql(_ params: inout [JSON], depth: Int = 0) throws -> String {
        if depth > Expr.maxDepth { throw JSONError(description: "predicate too deep") }
        func val(_ v: JSON) -> JSON { if case let .bool(b) = v { return .int(b ? 1 : 0) }; return v }
        switch self {
        case .all: return "1"
        case let .and(a): return a.isEmpty ? "1" : "(" + (try a.map { try $0.sql(&params, depth: depth + 1) }).joined(separator: " AND ") + ")"
        case let .or(a): return a.isEmpty ? "0" : "(" + (try a.map { try $0.sql(&params, depth: depth + 1) }).joined(separator: " OR ") + ")"
        case let .not(e): return "(NOT COALESCE(\(try e.sql(&params, depth: depth + 1)), 0))"
        case let .leaf(f, op, v):
            let col = try q(f)
            switch op {
            case .eq: if v.isNull { return "\(col) IS NULL" }; params.append(val(v)); return "\(col) = ?"
            case .ne: if v.isNull { return "\(col) IS NOT NULL" }; params.append(val(v)); return "\(col) IS NOT ?"
            case .in, .nin:
                let list = v.arrayValue ?? []
                if list.count > Expr.maxIn { throw JSONError(description: "in-list too long") }
                if list.isEmpty { return op == .in ? "0" : "1" }
                params.append(contentsOf: list.map(val))
                let marks = list.map { _ in "?" }.joined(separator: ",")
                return op == .in ? "\(col) IN (\(marks))" : "(\(col) IS NULL OR \(col) NOT IN (\(marks)))"
            default: params.append(val(v)); return "\(col) \(op.rawValue) ?"
            }
        }
    }
}

/// Compare strings by code point, which is the order of their UTF-8 bytes (SQLite's BINARY collation).
public func cmpText(_ a: String, _ b: String) -> Int {
    var i = a.utf8.makeIterator(), j = b.utf8.makeIterator()
    while true {
        switch (i.next(), j.next()) {
        case (nil, nil): return 0
        case (nil, _): return -1
        case (_, nil): return 1
        case let (x?, y?): if x != y { return x < y ? -1 : 1 }
        }
    }
}
