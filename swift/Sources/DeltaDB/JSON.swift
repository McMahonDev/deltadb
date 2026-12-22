// JSON values as the wire and the journal use them. Not Foundation's JSONSerialization: that turns numbers into NSNumber and loses the
// difference between 2 and 2.0, which PROTOCOL 13 says must be read from the SQLite value, and it compares strings by canonical
// equivalence while JavaScript (the reference implementation) compares them by code unit. This type keeps INTEGER and REAL apart
// and compares exactly like `===` on JSON values in the TypeScript engine.
import Foundation

public enum JSON: Sendable {
    case null
    case bool(Bool)
    case int(Int64)
    case double(Double)
    case string(String)
    case array([JSON])
    case object([String: JSON])
}

public struct JSONError: Error, CustomStringConvertible {
    public let description: String
    public init(description: String) { self.description = description }
}

extension JSON: Equatable {
    /// JavaScript semantics: 2 equals 2.0, strings are equal when their code points are, objects ignore key order.
    public static func == (a: JSON, b: JSON) -> Bool {
        switch (a, b) {
        case (.null, .null): return true
        case let (.bool(x), .bool(y)): return x == y
        case let (.int(x), .int(y)): return x == y
        case let (.double(x), .double(y)): return x == y
        case let (.int(x), .double(y)): return Double(x) == y
        case let (.double(x), .int(y)): return x == Double(y)
        case let (.string(x), .string(y)): return x.utf8.elementsEqual(y.utf8)
        case let (.array(x), .array(y)): return x == y
        case let (.object(x), .object(y)):
            if x.count != y.count { return false }
            for (k, v) in x { guard let w = y[k], v == w else { return false } }
            return true
        default: return false
        }
    }
}

extension JSON: ExpressibleByStringInterpolation, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral, ExpressibleByFloatLiteral, ExpressibleByBooleanLiteral, ExpressibleByNilLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral {
    public init(stringLiteral value: String) { self = .string(value) }
    public init(stringInterpolation: DefaultStringInterpolation) { self = .string(String(stringInterpolation: stringInterpolation)) }
    public init(integerLiteral value: Int64) { self = .int(value) }
    public init(floatLiteral value: Double) { self = .double(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(nilLiteral: ()) { self = .null }
    public init(arrayLiteral elements: JSON...) { self = .array(elements) }
    public init(dictionaryLiteral elements: (String, JSON)...) {
        var d: [String: JSON] = [:]
        for (k, v) in elements { d[k] = v }
        self = .object(d)
    }
}

public extension JSON {
    var isNull: Bool { if case .null = self { return true }; return false }
    var stringValue: String? { if case let .string(s) = self { return s }; return nil }
    var arrayValue: [JSON]? { if case let .array(a) = self { return a }; return nil }
    var objectValue: [String: JSON]? { if case let .object(o) = self { return o }; return nil }
    /// An integral number as Int64 (an INTEGER, or a REAL with no fraction).
    var int64Value: Int64? {
        switch self {
        case let .int(i): return i
        case let .double(d): return d == d.rounded() && abs(d) < 9.2e18 ? Int64(d) : nil
        case let .bool(b): return b ? 1 : 0
        default: return nil
        }
    }
    var intValue: Int? { int64Value.map { Int($0) } }
    var doubleValue: Double? {
        switch self {
        case let .int(i): return Double(i)
        case let .double(d): return d
        default: return nil
        }
    }
    var boolValue: Bool? {
        switch self {
        case let .bool(b): return b
        case let .int(i): return i != 0
        default: return nil
        }
    }
    subscript(key: String) -> JSON {
        get { if case let .object(o) = self { return o[key] ?? .null }; return .null }
        set { if case var .object(o) = self { o[key] = newValue; self = .object(o) } else { self = .object([key: newValue]) } }
    }
    /// The key is present (even with a null value).
    func has(_ key: String) -> Bool { if case let .object(o) = self { return o[key] != nil }; return false }
    subscript(index: Int) -> JSON { if case let .array(a) = self, a.indices.contains(index) { return a[index] }; return .null }
}

// MARK: parsing

public extension JSON {
    static func parse(_ text: String) throws -> JSON {
        var s = text
        return try s.withUTF8 { try parse(bytes: $0) }
    }
    static func parse(_ data: Data) throws -> JSON { try data.withUnsafeBytes { try parse(bytes: $0.bindMemory(to: UInt8.self)) } }

    static func parse(bytes: UnsafeBufferPointer<UInt8>) throws -> JSON {
        var p = Parser(b: bytes)
        p.ws()
        let v = try p.value(depth: 0)
        p.ws()
        if p.i != bytes.count { throw JSONError(description: "trailing characters at \(p.i)") }
        return v
    }

    private struct Parser {
        let b: UnsafeBufferPointer<UInt8>
        var i = 0
        init(b: UnsafeBufferPointer<UInt8>) { self.b = b }
        mutating func ws() { while i < b.count, b[i] == 0x20 || b[i] == 0x0A || b[i] == 0x0D || b[i] == 0x09 { i += 1 } }
        func fail(_ m: String) -> JSONError { JSONError(description: "\(m) at \(i)") }

        mutating func value(depth: Int) throws -> JSON {
            if depth > 512 { throw fail("nesting too deep") }
            guard i < b.count else { throw fail("unexpected end") }
            switch b[i] {
            case UInt8(ascii: "{"):
                i += 1; ws()
                var o: [String: JSON] = [:]
                if i < b.count, b[i] == UInt8(ascii: "}") { i += 1; return .object(o) }
                while true {
                    ws()
                    guard i < b.count, b[i] == UInt8(ascii: "\"") else { throw fail("expected a key") }
                    let k = try string()
                    ws()
                    guard i < b.count, b[i] == UInt8(ascii: ":") else { throw fail("expected ':'") }
                    i += 1; ws()
                    o[k] = try value(depth: depth + 1)
                    ws()
                    guard i < b.count else { throw fail("unexpected end") }
                    if b[i] == UInt8(ascii: ",") { i += 1; continue }
                    if b[i] == UInt8(ascii: "}") { i += 1; return .object(o) }
                    throw fail("expected ',' or '}'")
                }
            case UInt8(ascii: "["):
                i += 1; ws()
                var a: [JSON] = []
                if i < b.count, b[i] == UInt8(ascii: "]") { i += 1; return .array(a) }
                while true {
                    ws()
                    a.append(try value(depth: depth + 1))
                    ws()
                    guard i < b.count else { throw fail("unexpected end") }
                    if b[i] == UInt8(ascii: ",") { i += 1; continue }
                    if b[i] == UInt8(ascii: "]") { i += 1; return .array(a) }
                    throw fail("expected ',' or ']'")
                }
            case UInt8(ascii: "\""): return .string(try string())
            case UInt8(ascii: "t"): try lit("true"); return .bool(true)
            case UInt8(ascii: "f"): try lit("false"); return .bool(false)
            case UInt8(ascii: "n"): try lit("null"); return .null
            default: return try number()
            }
        }
        mutating func lit(_ s: StaticString) throws {
            let n = s.utf8CodeUnitCount
            guard i + n <= b.count else { throw fail("bad literal") }
            for k in 0..<n where b[i + k] != s.utf8Start[k] { throw fail("bad literal") }
            i += n
        }
        mutating func number() throws -> JSON {
            let start = i
            var isInt = true
            if i < b.count, b[i] == UInt8(ascii: "-") { i += 1 }
            guard i < b.count, b[i] >= 0x30, b[i] <= 0x39 else { throw fail("bad number") }
            while i < b.count, b[i] >= 0x30, b[i] <= 0x39 { i += 1 }
            if i < b.count, b[i] == UInt8(ascii: ".") { isInt = false; i += 1; guard i < b.count, b[i] >= 0x30, b[i] <= 0x39 else { throw fail("bad number") }; while i < b.count, b[i] >= 0x30, b[i] <= 0x39 { i += 1 } }
            if i < b.count, b[i] == UInt8(ascii: "e") || b[i] == UInt8(ascii: "E") {
                isInt = false; i += 1
                if i < b.count, b[i] == UInt8(ascii: "+") || b[i] == UInt8(ascii: "-") { i += 1 }
                guard i < b.count, b[i] >= 0x30, b[i] <= 0x39 else { throw fail("bad number") }
                while i < b.count, b[i] >= 0x30, b[i] <= 0x39 { i += 1 }
            }
            let s = String(decoding: UnsafeBufferPointer(rebasing: b[start..<i]), as: UTF8.self)
            if isInt, let v = Int64(s) { return .int(v) }
            guard let d = Double(s) else { throw fail("bad number") }
            return .double(d)
        }
        mutating func hex4() throws -> UInt32 {
            guard i + 4 <= b.count else { throw fail("bad \\u escape") }
            var v: UInt32 = 0
            for _ in 0..<4 {
                let c = b[i]; i += 1
                v <<= 4
                switch c {
                case 0x30...0x39: v |= UInt32(c - 0x30)
                case 0x41...0x46: v |= UInt32(c - 0x41 + 10)
                case 0x61...0x66: v |= UInt32(c - 0x61 + 10)
                default: throw fail("bad \\u escape")
                }
            }
            return v
        }
        mutating func string() throws -> String {
            i += 1 // opening quote
            let start = i
            // fast path: no escapes
            while i < b.count, b[i] != UInt8(ascii: "\""), b[i] != UInt8(ascii: "\\") { i += 1 }
            guard i < b.count else { throw fail("unterminated string") }
            if b[i] == UInt8(ascii: "\"") {
                let s = String(decoding: UnsafeBufferPointer(rebasing: b[start..<i]), as: UTF8.self)
                i += 1
                return s
            }
            var out = [UInt8](UnsafeBufferPointer(rebasing: b[start..<i]))
            while i < b.count {
                let c = b[i]
                if c == UInt8(ascii: "\"") { i += 1; return String(decoding: out, as: UTF8.self) }
                if c != UInt8(ascii: "\\") { out.append(c); i += 1; continue }
                i += 1
                guard i < b.count else { break }
                let e = b[i]; i += 1
                switch e {
                case UInt8(ascii: "\""): out.append(0x22)
                case UInt8(ascii: "\\"): out.append(0x5C)
                case UInt8(ascii: "/"): out.append(0x2F)
                case UInt8(ascii: "b"): out.append(0x08)
                case UInt8(ascii: "f"): out.append(0x0C)
                case UInt8(ascii: "n"): out.append(0x0A)
                case UInt8(ascii: "r"): out.append(0x0D)
                case UInt8(ascii: "t"): out.append(0x09)
                case UInt8(ascii: "u"):
                    var u = try hex4()
                    if u >= 0xD800, u < 0xDC00 {
                        if i + 6 <= b.count, b[i] == UInt8(ascii: "\\"), b[i + 1] == UInt8(ascii: "u") {
                            i += 2
                            let lo = try hex4()
                            if lo >= 0xDC00, lo < 0xE000 { u = 0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00) } else { u = 0xFFFD }
                        } else { u = 0xFFFD }
                    } else if u >= 0xDC00, u < 0xE000 { u = 0xFFFD }
                    out.append(contentsOf: Array(String(Character(Unicode.Scalar(u) ?? "\u{FFFD}")).utf8))
                default: throw fail("bad escape")
                }
            }
            throw fail("unterminated string")
        }
    }
}

// MARK: serializing

public extension JSON {
    /// Compact JSON with sorted keys (deterministic). REAL values with no fraction are written without ".0", as JavaScript does.
    func serialized() -> String {
        var out = ""
        write(to: &out)
        return out
    }
    private func write(to out: inout String) {
        switch self {
        case .null: out += "null"
        case let .bool(b): out += b ? "true" : "false"
        case let .int(i): out += String(i)
        case let .double(d):
            if !d.isFinite { out += "null" }
            else if d == d.rounded(), abs(d) < 1e15 { out += String(Int64(d)) }
            else { out += "\(d)" }
        case let .string(s): JSON.escape(s, into: &out)
        case let .array(a):
            out += "["
            for (n, v) in a.enumerated() { if n > 0 { out += "," }; v.write(to: &out) }
            out += "]"
        case let .object(o):
            out += "{"
            var first = true
            for k in o.keys.sorted(by: { $0.utf8.lexicographicallyPrecedes($1.utf8) }) {
                if !first { out += "," }
                first = false
                JSON.escape(k, into: &out)
                out += ":"
                o[k]!.write(to: &out)
            }
            out += "}"
        }
    }
    private static func escape(_ s: String, into out: inout String) {
        out += "\""
        for u in s.unicodeScalars {
            switch u {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            default:
                if u.value < 0x20 { out += String(format: "\\u%04x", u.value) } else { out.unicodeScalars.append(u) }
            }
        }
        out += "\""
    }
}

/// A row: column name to value (INTEGER, REAL, TEXT or NULL).
public typealias Row = [String: JSON]

public extension Dictionary where Key == String, Value == JSON {
    var json: JSON { .object(self) }
}
