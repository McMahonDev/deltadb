// ScopeManager: many scopes (a league, a user's mailbox, a project) per app, each its own local database and its own hub, opened LAZILY.
// `use(key)` opens the database and connects; `release()` lets it cool; a scope idle for `idleMs` (and with nothing left to send) closes
// its socket and its database. A port of src/client/scopes.ts.
//   - refcounted: two screens using the same scope share one replica and one socket
//   - bounded: at most `maxActive` scopes stay open, idle ones are evicted first (LRU)
//   - connects are queued by priority with a small concurrency, so the scope on screen does not wait behind background scopes
import Foundation

public struct ScopeManagerOptions {
    /// the client schema of a scope: one list for all, or a function of the scope key when one app has scopes of different kinds
    public var migrations: (String) -> [Migration]
    /// open (or create) the local database of a scope
    public var openDB: (String) throws -> SQLiteDB
    /// called when a scope goes cold, after its client stopped
    public var closeDB: ((String, SQLiteDB) -> Void)?
    public var url: (String) -> (() async throws -> URL)
    /// stable per installation and scope (the hub dedupes batches by it)
    public var clientId: (String) -> String
    /// how long a scope with no users stays warm (default 30 s)
    public var idleMs = 30_000
    /// open scopes at most (default 8)
    public var maxActive = 8
    /// sockets being established at once (default 2)
    public var maxConnecting = 2
    /// false: never connect (offline-only tests)
    public var connect = true
    public var factory: WebSocketFactory?
    public var keepaliveMs = 25_000
    public var backoff: (minMs: Int, maxMs: Int) = (500, 30_000)
    public var connectTimeoutMs = 10_000
    public var onUpgradeRequired: ((String, Int?) -> Void)?
    public var onForbidden: ((String) -> Void)?
    /// slices of an earlier session to want again from the start: see `ReplicaOptions.restore`
    public var restore: ((Sub) -> Bool)?

    public init(migrations: @escaping (String) -> [Migration], openDB: @escaping (String) throws -> SQLiteDB, url: @escaping (String) -> (() async throws -> URL), clientId: @escaping (String) -> String) {
        self.migrations = migrations; self.openDB = openDB; self.url = url; self.clientId = clientId
    }
    public init(migrations: [Migration], openDB: @escaping (String) throws -> SQLiteDB, url: @escaping (String) -> (() async throws -> URL), clientId: @escaping (String) -> String) {
        self.init(migrations: { _ in migrations }, openDB: openDB, url: url, clientId: clientId)
    }

    /// One SQLite file per scope under `directory` (a hash of the key in the name, so any key is a safe file name).
    public static func files(in directory: URL) -> (String) throws -> SQLiteDB {
        { key in
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            return try SQLiteDB(path: directory.appendingPathComponent(ScopeManagerOptions.fileName(key)).path)
        }
    }
    public static func fileName(_ key: String) -> String {
        let safe = key.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? $0 : Character("_") }
        var h: UInt64 = 0xcbf29ce484222325
        for b in key.utf8 { h = (h ^ UInt64(b)) &* 0x100000001b3 }
        return String(safe.prefix(40)) + "-" + String(h, radix: 16) + ".sqlite"
    }
}

/// A scope obtained from a ScopeManager: use it, then release it (the scope may stay warm for a while).
public final class ScopeHandle: @unchecked Sendable {
    public let key: String
    public let scope: DeltaScope
    fileprivate var onRelease: (() -> Void)?
    fileprivate let firstSync: Task<Void, Never>
    fileprivate init(key: String, scope: DeltaScope, firstSync: Task<Void, Never>) { self.key = key; self.scope = scope; self.firstSync = firstSync }
    /// resolves when the first sync with the hub completed (it may never, offline: local data is readable regardless)
    public func synced() async { await firstSync.value }
    public func release() { let r = onRelease; onRelease = nil; r?() }
    deinit { release() }
}

public final class ScopeManager: @unchecked Sendable {
    private final class Active {
        let key: String; let db: SQLiteDB; let client: DeltaClient; let scope: DeltaScope
        var refs = 0; var subRefs: [String: Int] = [:]; var idleTimer: DispatchWorkItem?; var lastUsed = Date()
        let synced = SyncedFlag()
        init(key: String, db: SQLiteDB, client: DeltaClient, scope: DeltaScope) { self.key = key; self.db = db; self.client = client; self.scope = scope }
    }
    private final class SyncedFlag: @unchecked Sendable {
        private let lock = NSLock(); private var done = false; private var waiters: [CheckedContinuation<Void, Never>] = []
        func mark() { lock.lock(); done = true; let w = waiters; waiters = []; lock.unlock(); for c in w { c.resume() } }
        func wait() async { await withCheckedContinuation { c in lock.lock(); if done { lock.unlock(); c.resume() } else { waiters.append(c); lock.unlock() } } }
    }

    private let o: ScopeManagerOptions
    private let lock = NSRecursiveLock()
    private var active: [String: Active] = [:]
    private var opening: [String: Task<Active, Error>] = [:]
    private var connecting = 0
    private var queue: [(key: String, priority: Int, seq: Int, run: () -> Void)] = []
    private var seq = 0
    /// counters for tests and diagnostics
    public private(set) var stats = (opened: 0, closed: 0, evicted: 0)

    public init(_ options: ScopeManagerOptions) { o = options }

    /// Names of the scopes currently open.
    public func open() -> [String] { lock.lock(); defer { lock.unlock() }; return Array(active.keys).sorted() }
    public func refs(_ key: String) -> Int { lock.lock(); defer { lock.unlock() }; return active[key]?.refs ?? 0 }

    private func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }

    public func use(_ key: String, subs: [Sub] = [], priority: Int = 0) async throws -> ScopeHandle {
        let a: Active
        let (have, task): (Active?, Task<Active, Error>?) = locked {
            if let have = active[key] { return (have, nil) }
            if let t = opening[key] { return (nil, t) }
            let t = Task { try await self.activate(key, subs, priority) }
            opening[key] = t
            return (nil, t)
        }
        if let have { a = have }
        else {
            do { a = try await task!.value } catch { locked { opening[key] = nil }; throw error }
            locked { opening[key] = nil }
        }
        locked {
            a.refs += 1
            a.idleTimer?.cancel(); a.idleTimer = nil
            a.lastUsed = Date()
            for s in subs { a.subRefs[s.id, default: 0] += 1 }
        }
        let active = a
        try await a.client.call { for s in subs { try active.client.replica.addSub(s) } }
        let handle = ScopeHandle(key: key, scope: a.scope, firstSync: Task { await active.synced.wait() })
        handle.onRelease = { [weak self] in self?.release(active, subs) }
        return handle
    }

    private func release(_ a: Active, _ subs: [Sub]) {
        lock.lock()
        var drop: [String] = []
        for s in subs {
            let n = (a.subRefs[s.id] ?? 1) - 1
            if n <= 0 { a.subRefs[s.id] = nil; if active[a.key] === a { drop.append(s.id) } } else { a.subRefs[s.id] = n }
        }
        a.refs -= 1
        let cool = a.refs <= 0
        lock.unlock()
        if !drop.isEmpty { a.client.async { for id in drop { try? a.client.replica.removeSub(id) } } }
        if cool { self.cool(a) }
    }

    private func activate(_ key: String, _ subs: [Sub], _ priority: Int) async throws -> Active {
        try await makeRoom(self: key)
        let db = try o.openDB(key)
        var co = ClientOptions(db: db, migrations: o.migrations(key), clientId: o.clientId(key), subs: subs, url: o.url(key))
        co.factory = o.factory; co.keepaliveMs = o.keepaliveMs; co.backoff = o.backoff; co.connectTimeoutMs = o.connectTimeoutMs; co.restore = o.restore
        co.onUpgradeRequired = { [o] need in o.onUpgradeRequired?(key, need) }
        co.onForbidden = { [o] in o.onForbidden?(key) }
        let client = try DeltaClient(co)
        let a = Active(key: key, db: db, client: client, scope: DeltaScope(client: client))
        client.sync { _ = client.replica.onSynced { [weak a] in a?.synced.mark() } }
        locked { active[key] = a; stats.opened += 1 }
        if o.connect { enqueueConnect(a, priority) }
        return a
    }

    private func enqueueConnect(_ a: Active, _ priority: Int) {
        let run = { [weak self] in
            guard let self else { return }
            self.lock.lock(); self.connecting += 1; self.lock.unlock()
            let done = DoneOnce()
            let finish = { [weak self] in
                guard done.take(), let self else { return }
                self.lock.lock(); self.connecting -= 1; self.lock.unlock()
                self.pump()
            }
            a.client.async {
                _ = a.client.replica.onStatus { s in if s == .live { finish() } }
                a.client.start()
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + 5) { finish() } // a slow or dead hub must not hold the queue
        }
        lock.lock()
        queue.append((a.key, priority, seq, run)); seq += 1
        queue.sort { $0.priority != $1.priority ? $0.priority > $1.priority : $0.seq < $1.seq }
        lock.unlock()
        pump()
    }
    private final class DoneOnce: @unchecked Sendable { private let l = NSLock(); private var d = false; func take() -> Bool { l.lock(); defer { l.unlock() }; if d { return false }; d = true; return true } }
    private func pump() {
        while true {
            lock.lock()
            guard connecting < o.maxConnecting, !queue.isEmpty else { lock.unlock(); return }
            let next = queue.removeFirst()
            lock.unlock()
            next.run()
        }
    }

    private func cool(_ a: Active) {
        lock.lock()
        a.idleTimer?.cancel()
        let idle = o.idleMs
        var check: (() -> Void)!
        check = { [weak self, weak a] in
            guard let self, let a else { return }
            self.lock.lock(); a.idleTimer = nil; let refs = a.refs; self.lock.unlock()
            if refs > 0 { return }
            // do not close a scope that still has writes to send: it stays warm until the hub took them
            let pending: Bool = a.client.sync { a.client.status == .live && ((try? a.client.replica.pendingBatches()) ?? 0) > 0 }
            if pending {
                let again = DispatchWorkItem { check() }
                self.lock.lock(); a.idleTimer = again; self.lock.unlock()
                DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(min(idle, 5000)), execute: again)
                return
            }
            self.close(a)
        }
        let item = DispatchWorkItem { check() }
        a.idleTimer = item
        lock.unlock()
        DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(idle), execute: item)
    }

    private func close(_ a: Active) {
        lock.lock()
        guard active[a.key] === a else { lock.unlock(); return }
        active[a.key] = nil
        a.idleTimer?.cancel()
        queue.removeAll { $0.key == a.key }
        stats.closed += 1
        lock.unlock()
        a.client.sync { a.client.stop() }
        o.closeDB?(a.key, a.db)
        a.client.sync { a.db.close() }
    }

    /// Evict idle scopes (oldest first) until there is room for one more. Scopes in use are never evicted.
    private func makeRoom(self selfKey: String) async throws {
        while true {
            let victim: Active? = locked {
                let others = active.count + opening.keys.filter { $0 != selfKey }.count
                guard others + 1 > o.maxActive else { return nil }
                guard let idle = active.values.filter({ $0.refs == 0 }).sorted(by: { $0.lastUsed < $1.lastUsed }).first else { return nil } // everything is in use: go over the limit rather than break a screen
                stats.evicted += 1
                return idle
            }
            guard let victim else { return }
            close(victim)
        }
    }

    /// The network may have changed (online, foreground again): every open scope reconnects at once if it is not connected, or checks its socket is alive.
    public func nudge() {
        lock.lock(); let all = Array(active.values); lock.unlock()
        for a in all { a.client.async { a.client.nudge() } }
    }

    /// Close everything now (app shutdown, tests).
    public func closeAll() {
        lock.lock(); let all = Array(active.values); lock.unlock()
        for a in all { close(a) }
    }
}
