// The wire contract (PROTOCOL.md) as Swift types and constants, mirroring src/core/protocol.ts.
import Foundation

public let protocolVersion = 1

/// WebSocket close codes the hub uses (PROTOCOL.md section 2).
public enum CloseCode {
    public static let normal = 1000
    public static let unsupportedData = 1003
    public static let unsupportedVersion = 4400
    public static let upgradeRequired = 4401
    public static let serverBehind = 4402
    public static let forbidden = 4403
    public static let resyncRequired = 4408
    public static let rateLimited = 4429
    public static let maintenance = 4503
}

public extension CloseCode {
    /// Close codes the hub uses are 4xxx, and a platform WebSocket API may not pass them through (swift-corelibs-foundation turns an unknown code
    /// into 1003; MEASURED on Linux against a local hub). The hub also writes the reason it closed for, so a code outside 4000..4999 with a
    /// known reason is read as that hub code. (Not verified on Apple's URLSession, where the 4xxx code may well arrive intact.)
    static func resolve(_ code: Int, reason: String?) -> Int {
        if (4000..<5000).contains(code) { return code }
        switch reason {
        case "reauthorize"?: return forbidden
        case "unsupported_version"?: return unsupportedVersion
        case "upgrade_required"?: return upgradeRequired
        case "server_behind"?: return 4402
        case "rate_limited"?: return rateLimited
        case "maintenance"?: return maintenance
        default: return code
        }
    }
}

public enum Status: String, Sendable { case offline, syncing, live }

/// A slice: the rows of `table` matching `where`; with `window`, only the first rows of an order (DESIGN 23).
public struct Sub: Equatable, Sendable {
    public var id: String
    public var table: String
    public var `where`: Expr?
    public var window: WireWindow?

    public init(id: String, table: String, where: Expr? = nil, window: WireWindow? = nil) { self.id = id; self.table = table; self.where = `where`; self.window = window }
    public init(json: JSON) throws {
        guard let id = json["id"].stringValue, let table = json["table"].stringValue else { throw JSONError(description: "bad sub: \(json.serialized())") }
        self.id = id; self.table = table
        `where` = json.has("where") && !json["where"].isNull ? try Expr(json: json["where"]) : nil
        window = json.has("window") && !json["window"].isNull ? try WireWindow(json: json["window"]) : nil
    }
    public var json: JSON {
        var o: [String: JSON] = ["id": .string(id), "table": .string(table)]
        if let w = `where` { o["where"] = w.json }
        if let w = window { o["window"] = w.json }
        return .object(o)
    }
    /// The same slice: id, table, predicate and (for a window) the order. The size of a window is where it starts, not what it is.
    func same(_ b: Sub) -> Bool {
        id == b.id && table == b.table && (`where`?.json.serialized() ?? "null") == (b.where?.json.serialized() ?? "null") && (window?.sig ?? "") == (b.window?.sig ?? "")
    }
}

/// A row as it is after a commit, from the point of view of one socket: `d` nil means "not in your slice (any more)".
struct RowChange { var t: String; var k: String; var v: Int64; var d: Row?
    init?(_ j: JSON) {
        guard let t = j["t"].stringValue, let k = j["k"].stringValue else { return nil }
        self.t = t; self.k = k; v = j["v"].int64Value ?? 0
        d = j["d"].objectValue
    }
}

/// What the app knows about one window.
public struct WindowInfo: Equatable, Sendable {
    public var id: String
    /// rows of the window held locally now
    public var held: Int
    /// how many rows the window tries to hold (infinity: pinned)
    public var target: Double
    public var bound: WinBound
    /// rows beyond the bound when the hub last said so (a hint: it is not kept current by live changes)
    public var remaining: Int
    /// every matching row is held
    public var complete: Bool
    /// a request for more rows is in flight
    public var loading: Bool
    public var pinned: Bool
}

public struct Rejection: Sendable {
    public var batchId: String
    public var reason: String
    public var detail: String
    public var conflict: String?
    public var opIndex: Int?
    public var tables: [String]
    public var attempted: [JSON]
}

public struct ServerError: Sendable { public var code: String; public var message: String; public var need: Int? }

public struct SpaceInfo: Sendable { public var bytes: Int; public var freeBytes: Int; public var fts: [String] }
public struct VacuumResult: Sendable { public var bytesBefore: Int; public var bytesAfter: Int; public var rebuilt: [String]; public var ms: Int }

public struct Stmt: Sendable {
    public var sql: String
    public var params: [JSON]
    public init(_ sql: String, _ params: [JSON] = []) { self.sql = sql; self.params = params }
}
