// DeltaScope: the async API an app programs against (src/client/api.ts `DeltaDb` and local.ts `LocalScope`) over one DeltaClient.
// Reads and writes are plain SQL on the local database; a write is applied at once and synced in the background. The engine runs on the
// client's serial queue; every method here hops there, so callers may be on any thread or actor.
import Foundation

public struct ScopeInfo: Sendable {
    public var status: Status
    /// hub commit seq this database has caught up to
    public var lastSeq: Int64?
    /// batches written locally and not yet confirmed by the hub
    public var pending: Int
    public var schema: Int
    public var online: Bool
}

/// Stops an observer, a listener, a subscription. Safe to call more than once and from any thread.
public final class Cancellable: @unchecked Sendable {
    private var fn: (() -> Void)?
    private let lock = NSLock()
    public init(_ fn: @escaping () -> Void) { self.fn = fn }
    public func cancel() { lock.lock(); let f = fn; fn = nil; lock.unlock(); f?() }
    deinit { cancel() }
}

public func mayWrite(_ sql: String) -> Bool {
    sql.range(of: "\\b(insert|update|delete|replace)\\b", options: [.regularExpression, .caseInsensitive]) != nil
}

public final class DeltaScope: @unchecked Sendable {
    public let client: DeltaClient
    public var replica: Replica { client.replica }
    public init(client: DeltaClient) { self.client = client }

    // MARK: synchronous variants (call on the client's queue, or use them in tests next to the database)

    public func executeSync(_ sql: String, _ params: [JSON] = []) throws -> [[JSON]] {
        let db = replica.db
        return try client.sync { mayWrite(sql) ? try replica.write { try db.values(sql, params) } : try db.values(sql, params) }
    }
    public func batchSync(_ stmts: [Stmt]) throws -> [[[JSON]]] {
        let db = replica.db
        return try client.sync { try replica.write { try stmts.map { try db.values($0.sql, $0.params) } } }
    }

    // MARK: DeltaDb

    /// Run one statement and return rows as value arrays. A write (INSERT/UPDATE/DELETE) is applied locally and queued for the hub.
    @discardableResult
    public func execute(_ sql: String, _ params: [JSON] = []) async throws -> [[JSON]] { try await client.call { try self.executeSync(sql, params) } }
    /// Run statements as ONE atomic write (one batch on the hub). Returns each statement's rows.
    @discardableResult
    public func batch(_ stmts: [Stmt]) async throws -> [[[JSON]]] { try await client.call { try self.batchSync(stmts) } }
    /// Read rows as objects.
    public func query(_ sql: String, _ params: [JSON] = []) async throws -> [Row] { try await client.call { try self.replica.all(sql, params) } }

    /// Re-deliver the query's rows whenever a table it reads changes (local write or hub change). The first delivery follows promptly.
    /// Bursts (a batch touching three tables, a frame carrying many rows) are coalesced into one run. `callback` runs on `deliverOn`.
    public func observe(_ sql: String, _ params: [JSON] = [], deliverOn: DispatchQueue = .main, _ callback: @escaping ([Row]) -> Void) -> Cancellable {
        let state = ObserveState()
        let c = client
        c.queue.async {
            guard !state.stopped, let tables = try? readSet(c.replica.db, sql) else { return }
            let run = {
                state.scheduled = false
                guard !state.stopped, let rows = try? c.replica.db.all(sql, params) else { return }
                deliverOn.async { if !state.stopped { callback(rows) } }
            }
            state.off = c.replica.onChange { changed in
                if !state.scheduled, tables.contains(where: { changed.contains($0) }) { state.scheduled = true; c.queue.async(execute: run) }
            }
            state.scheduled = true
            c.queue.async(execute: run)
        }
        return Cancellable { c.queue.async { state.stopped = true; state.off?() } }
    }
    private final class ObserveState: @unchecked Sendable { var stopped = false; var scheduled = false; var off: (() -> Void)? }

    /// Hold one more slice of the scope (lazy loading); resolves when its rows are local (or at once when offline).
    public func subscribe(_ sub: Sub) async throws {
        try await client.call { try self.replica.addSub(sub) }
        try await client.waitFor { self.replica.status != .live || self.replica.isSynced(sub.id) }
    }
    public func unsubscribe(_ id: String) async throws { try await client.call { try self.replica.removeSub(id) } }

    public func windowInfo(_ id: String) async throws -> WindowInfo? { try await client.call { try self.replica.windowInfo(id) } }
    /// Ask for more rows beyond the window's end (default: its page). False when nothing was asked (offline, complete, a request already in flight).
    @discardableResult
    public func extend(_ id: String, more: Int? = nil) async throws -> Bool { try await client.call { try self.replica.extend(id, more: more) } }
    /// Make the window n rows again; the rows beyond leave the local database.
    public func shrink(_ id: String, _ n: Int) async throws { try await client.call { try self.replica.shrink(id, n) } }
    /// Hold every matching row ("keep everything"; the window grows page by page until complete) or stop doing so.
    public func pin(_ id: String, _ on: Bool = true) async throws { try await client.call { try self.replica.pin(id, on) } }
    public func spaceInfo() async throws -> SpaceInfo { try await client.call { try self.replica.spaceInfo() } }
    /// Rebuild the FTS5 indexes and VACUUM the local database: call after unpin, shrink or releasing a big slice, when the user is not waiting.
    public func vacuum() async throws -> VacuumResult { try await client.call { try self.replica.vacuum() } }
    /// A window's state changed (rows arrived, it grew or shrank, a request started or ended). `callback` runs on `deliverOn`.
    public func onWindow(deliverOn: DispatchQueue = .main, _ callback: @escaping (WindowInfo) -> Void) -> Cancellable {
        let c = client
        let off = Box()
        c.queue.async { off.fn = c.replica.onWindow { id in if let i = try? c.replica.windowInfo(id) { deliverOn.async { callback(i) } } } }
        return Cancellable { c.queue.async { off.fn?() } }
    }
    private final class Box: @unchecked Sendable { var fn: (() -> Void)? }

    public func info() async throws -> ScopeInfo { try await client.call { try self.infoSync() } }
    public func infoSync() throws -> ScopeInfo {
        let r = replica
        return ScopeInfo(status: r.status, lastSeq: r.lastSeq, pending: try r.pendingBatches(), schema: try r.schemaIdx(), online: r.status != .offline)
    }
    /// Conflict and validation rejections of this device's writes (the write was rolled back locally).
    public func onRejected(deliverOn: DispatchQueue = .main, _ callback: @escaping (Rejection) -> Void) -> Cancellable {
        let c = client
        let off = Box()
        c.queue.async { off.fn = c.replica.onRejected { r in deliverOn.async { callback(r) } } }
        return Cancellable { c.queue.async { off.fn?() } }
    }
    public func onStatus(deliverOn: DispatchQueue = .main, _ callback: @escaping (Status) -> Void) -> Cancellable {
        let c = client
        let off = Box()
        c.queue.async { off.fn = c.replica.onStatus { s in deliverOn.async { callback(s) } } }
        return Cancellable { c.queue.async { off.fn?() } }
    }
}
