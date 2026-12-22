// DeltaClient: a Replica connected to a hub over a WebSocket, with reconnect (backoff + jitter), keepalive that detects half-open
// connections, the close-code policy of PROTOCOL.md section 2, the connect timeout and nudge(). A port of src/client/client.ts.
//
// Threading: a DeltaClient owns ONE serial queue and everything about it (the Replica, its SQLite connection, the socket callbacks, the
// timers) runs there. Its methods must be called on that queue; `sync`/`async`/`call` are the doors for everyone else.
import Foundation

public enum ConnState: String, Sendable { case stopped, connecting, open, backoff, blocked }
public enum Blocked: String, Sendable { case upgradeRequired = "upgrade_required", forbidden, unsupportedVersion = "unsupported_version" }

public struct ClientOptions {
    public var db: SQLiteDB
    public var migrations: [Migration]
    public var clientId: String
    public var subs: [Sub] = []
    /// slices of an earlier session to want again from the start: see `ReplicaOptions.restore`
    public var restore: ((Sub) -> Bool)?
    public var claimSchema: Int?
    /// a fresh hub URL (ws:// or wss://) per attempt: tickets expire. Throwing counts as a failed attempt (backoff).
    public var url: () async throws -> URL
    /// send "ping" this often while connected (default 25 s; hubs answer "pong" without waking a hibernated object)
    public var keepaliveMs = 25_000
    /// reconnect delay bounds in ms (default 500 .. 30000, exponential with jitter)
    public var backoff: (minMs: Int, maxMs: Int) = (500, 30_000)
    /// give up on a connection attempt that has not opened after this long and retry (default 10 s)
    public var connectTimeoutMs = 10_000
    public var factory: WebSocketFactory?
    /// the waits PROTOCOL.md section 2 prescribes after 4503 (maintenance, at least) and 4429 (rate limited); tests shorten them
    public var longBackoff: (maintenanceMs: Int, rateLimitedMs: Int) = (5_000, 10_000)
    public var now: () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
    public var uuid: () -> String = { UUID().uuidString.lowercased() }
    /// the hub says this client's schema is too old (4401): the app must upgrade before it can sync again
    public var onUpgradeRequired: ((Int?) -> Void)?
    /// the hub refused this user (4403 or HTTP 401/403 on upgrade): stop and sign in again
    public var onForbidden: (() -> Void)?
    public var queue: DispatchQueue?

    public init(db: SQLiteDB, migrations: [Migration], clientId: String, subs: [Sub] = [], url: @escaping () async throws -> URL) {
        self.db = db; self.migrations = migrations; self.clientId = clientId; self.subs = subs; self.url = url
    }
}

public final class DeltaClient {
    public let replica: Replica
    public let queue: DispatchQueue
    public private(set) var state: ConnState = .stopped
    public private(set) var closes: [(code: Int, at: Date)] = []
    public private(set) var pongs = 0
    /// why we are blocked: needs an app upgrade or a new sign-in
    public private(set) var blocked: Blocked?
    /// connection attempts abandoned for taking too long (diagnostics)
    public private(set) var connectTimeouts = 0

    private var o: ClientOptions
    private let factory: WebSocketFactory
    private var ws: WebSocketConnection?
    private var attempt = 0
    private var timer: DispatchWorkItem?
    private var ka: DispatchSourceTimer?
    private var ct: DispatchWorkItem?
    private var lastPong = Date()
    private var wantRunning = false
    private var cursorReset = false
    private let key = DispatchSpecificKey<Void>()

    public init(_ options: ClientOptions) throws {
        o = options
        let q = options.queue ?? DispatchQueue(label: "deltadb.client.\(options.clientId)")
        queue = q
        factory = options.factory ?? defaultWebSocketFactory()
        q.setSpecific(key: key, value: ())
        // `replica` needs `self` for its callbacks: build it through a box that is filled in right after
        let box = Box()
        replica = try Replica(ReplicaOptions(db: options.db, migrations: options.migrations, clientId: options.clientId, subs: options.subs, claimSchema: options.claimSchema,
                                             now: options.now, uuid: options.uuid, onReconnect: { box.client?.reconnectNow() },
                                             after: { delay, fn in q.asyncAfter(deadline: .now() + delay, execute: fn) }, restore: options.restore))
        box.client = self
        _ = replica.onStatus { [weak self] s in if s == .live { self?.attempt = 0 } }
    }
    private final class Box { weak var client: DeltaClient? }

    public var status: Status { replica.status }

    // MARK: running on the queue

    public var isOnQueue: Bool { DispatchQueue.getSpecific(key: key) != nil }
    /// Run fn on the client's queue and wait for it (runs inline when already there).
    public func sync<T>(_ fn: () throws -> T) rethrows -> T { if isOnQueue { return try fn() }; return try queue.sync(execute: fn) }
    public func async(_ fn: @escaping () -> Void) { queue.async(execute: fn) }
    /// Run fn on the client's queue from async code.
    public func call<T>(_ fn: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<T, Error>) in
            queue.async { do { c.resume(returning: try fn()) } catch { c.resume(throwing: error) } }
        }
    }

    // MARK: control

    /// Begin (and keep) syncing.
    public func start() {
        wantRunning = true
        if state == .stopped || state == .backoff || state == .blocked { open() }
    }
    /// Stop syncing and close the connection. Local data and the write queue stay.
    public func stop() {
        wantRunning = false
        clearTimers()
        state = .stopped
        let w = ws; ws = nil
        replica.disconnected()
        w?.close(code: 1000)
    }
    /// Drop the connection and connect again at once (network came back, the engine saw a gap).
    public func reconnectNow() {
        guard wantRunning else { return }
        clearTimers()
        let w = ws; ws = nil
        replica.disconnected()
        w?.close(code: 1000)
        attempt = 0
        open()
    }
    /// Tell the client the app moved to a new schema (new migrations were applied): reconnect with it.
    public func schemaChanged() { blocked = nil; reconnectNow() }

    /// The network may have changed (it came back, the app returned to the foreground, the device woke): do not wait for a timer.
    /// Not connected: connect now. Connected: check the socket is alive (a live hub answers a ping at once), else reconnect.
    public func nudge(pingWait: TimeInterval = 3) {
        guard wantRunning, state != .blocked else { return }
        if state != .open { return reconnectNow() }
        let w = ws, before = pongs
        w?.send("ping")
        queue.asyncAfter(deadline: .now() + pingWait) { [weak self] in
            guard let self, self.ws === w, self.state == .open, self.pongs == before else { return }
            self.reconnectNow()
        }
    }

    private func clearTimers() {
        timer?.cancel(); timer = nil
        ka?.cancel(); ka = nil
        ct?.cancel(); ct = nil
    }

    private func open() {
        guard wantRunning else { return }
        clearTimers()
        state = .connecting
        let provider = o.url
        let token = UUID()
        pendingOpen = token
        let q = queue, me = WeakClient(self)
        Task {
            let result: Result<URL, Error>
            do { result = .success(try await provider()) } catch { result = .failure(error) }
            q.async { me.client?.opened(url: result, token: token) }
        }
    }
    private var pendingOpen = UUID()

    private func opened(url result: Result<URL, Error>, token: UUID) {
        guard wantRunning, state == .connecting, pendingOpen == token else { return }
        guard case let .success(url) = result else { return later() }
        let holder = WeakHolder()
        let q = queue, me = WeakClient(self)
        let events = WebSocketEvents(
            onOpen: { q.async { if let c = me.client, let w = holder.ws { c.socketOpened(w) } } },
            onText: { t in q.async { if let c = me.client, let w = holder.ws { c.socketText(w, t) } } },
            onClose: { code, reason in q.async { if let c = me.client, let w = holder.ws { c.socketClosed(w, CloseCode.resolve(code, reason: reason)) } } })
        let w = factory.open(url: url, events: events)
        holder.ws = w
        ws = w
        let item = DispatchWorkItem { [weak self] in
            guard let self, self.ws === w, self.state == .connecting else { return }
            self.connectTimeouts += 1
            self.ws = nil
            self.replica.disconnected()
            w.close(code: 1000)
            self.later()
        }
        ct = item
        queue.asyncAfter(deadline: .now() + .milliseconds(o.connectTimeoutMs), execute: item)
    }
    private final class WeakHolder: @unchecked Sendable { var ws: WebSocketConnection? }
    private final class WeakClient: @unchecked Sendable { weak var client: DeltaClient?; init(_ c: DeltaClient) { client = c } }

    private func socketOpened(_ w: WebSocketConnection) {
        guard ws === w else { return }
        ct?.cancel(); ct = nil
        state = .open
        lastPong = Date()
        let kaMs = o.keepaliveMs
        if kaMs > 0 {
            let t = DispatchSource.makeTimerSource(queue: queue)
            t.schedule(deadline: .now() + .milliseconds(kaMs), repeating: .milliseconds(kaMs))
            t.setEventHandler { [weak self] in
                guard let self else { return }
                if Date().timeIntervalSince(self.lastPong) > Double(kaMs) * 2.5 / 1000 { self.reconnectSoon(); return } // half-open: nothing came back for 2.5 intervals
                w.send("ping")
            }
            ka = t
            t.resume()
        }
        if cursorReset { try? replica.resetCursor(); cursorReset = false }
        do { try replica.connected { [weak w] text in w?.send(text) } } catch { fault(error) }
    }
    private func socketText(_ w: WebSocketConnection, _ text: String) {
        guard ws === w else { return }
        lastPong = Date()
        if text == "pong" { pongs += 1; return }
        do { try replica.receive(text) } catch { fault(error) }
    }
    private func socketClosed(_ w: WebSocketConnection, _ code: Int) {
        guard ws === w else { return }
        ws = nil
        clearTimers()
        closes.append((code, Date()))
        replica.disconnected()
        onClose(code)
    }

    /// An engine error while handling a frame: the local state may no longer match the hub's, so start over with a fresh hello.
    public private(set) var faults: [String] = []
    private func fault(_ error: Error) {
        faults.append("\(error)")
        reconnectNow()
    }

    private func reconnectSoon() {
        let w = ws; ws = nil
        replica.disconnected()
        w?.close(code: 1000)
        later(fixed: 0)
    }

    private func onClose(_ code: Int) {
        guard wantRunning else { state = .stopped; return }
        switch code {
        case CloseCode.upgradeRequired:
            blocked = .upgradeRequired; state = .blocked
            o.onUpgradeRequired?(replica.errors.last { $0.code == "upgrade_required" }?.need)
        case CloseCode.forbidden: blocked = .forbidden; state = .blocked; o.onForbidden?()
        case CloseCode.unsupportedVersion: blocked = .unsupportedVersion; state = .blocked
        case CloseCode.resyncRequired: cursorReset = true; later(fixed: 0)
        case CloseCode.maintenance: later(fixed: max(o.longBackoff.maintenanceMs, o.backoff.minMs))
        case CloseCode.rateLimited: later(fixed: o.longBackoff.rateLimitedMs)
        default: later()
        }
    }

    private func later(fixed: Int? = nil) {
        state = .backoff
        let (minMs, maxMs) = o.backoff
        var base: Int
        if let fixed { base = fixed } else { base = min(maxMs, minMs * (1 << min(attempt, 20))); attempt += 1 }
        let delay = fixed == 0 ? 0 : Double(base) * (0.75 + Double.random(in: 0..<1) * 0.5)
        let item = DispatchWorkItem { [weak self] in self?.open() }
        timer = item
        queue.asyncAfter(deadline: .now() + .milliseconds(Int(delay)), execute: item)
    }

    /// Wait until `pred` holds (polls on the queue; for tests and startup code).
    public func waitFor(timeout: TimeInterval = 8, _ pred: @escaping () -> Bool) async throws {
        let t0 = Date()
        while true {
            if try await call({ pred() }) { return }
            if Date().timeIntervalSince(t0) > timeout {
                let d = try await call { "state=\(self.state.rawValue) status=\(self.status.rawValue) errors=\(self.replica.errors.map { $0.code }) rejections=\(self.replica.rejections.map { $0.reason }) closes=\(self.closes.map { $0.code }) faults=\(self.faults)" }
                throw ClientTimeout(description: "timeout waiting for condition; \(d)")
            }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
    }
}

public struct ClientTimeout: Error, CustomStringConvertible { public let description: String }
