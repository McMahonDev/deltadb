// The connection policy of DeltaClient (PROTOCOL.md section 2) against a scripted socket: backoff with jitter, the close codes, the connect
// timeout, keepalive and half-open detection, nudge. No network.
import DeltaDB
import XCTest

final class FakeSocket: WebSocketConnection, @unchecked Sendable {
    let events: WebSocketEvents
    let openedAt = Date()
    private let lock = NSLock()
    private var _sent: [String] = []
    private(set) var closedByClient: Int?
    init(events: WebSocketEvents) { self.events = events }
    func send(_ text: String) { lock.lock(); _sent.append(text); lock.unlock() }
    func close(code: Int) { lock.lock(); closedByClient = code; lock.unlock() }
    var sent: [String] { lock.lock(); defer { lock.unlock() }; return _sent }
    func open() { events.onOpen() }
    func receive(_ t: String) { events.onText(t) }
    func serverClose(_ code: Int, _ reason: String? = nil) { events.onClose(code, reason) }
}
final class FakeFactory: WebSocketFactory, @unchecked Sendable {
    private let lock = NSLock()
    private var all: [FakeSocket] = []
    func open(url: URL, events: WebSocketEvents) -> WebSocketConnection { let s = FakeSocket(events: events); lock.lock(); all.append(s); lock.unlock(); return s }
    var sockets: [FakeSocket] { lock.lock(); defer { lock.unlock() }; return all }
}

final class ClientPolicyTests: XCTestCase {
    var clients: [DeltaClient] = []
    override func setUpWithError() throws { try XCTSkipUnless(Fixtures.haveConformance) }
    override func tearDown() { for c in clients { c.sync { c.stop() } }; clients = [] }

    func make(_ f: FakeFactory, backoff: (Int, Int) = (100, 400), connectTimeoutMs: Int = 10_000, keepaliveMs: Int = 25_000, forbidden: (() -> Void)? = nil, upgrade: ((Int?) -> Void)? = nil, long: (Int, Int) = (300, 300)) throws -> DeltaClient {
        var o = ClientOptions(db: try SQLiteDB(), migrations: try Fixtures.todo(), clientId: "policy", subs: [Sub(id: "lists", table: "list")], url: { URL(string: "ws://policy.test/x")! })
        o.factory = f; o.backoff = backoff; o.connectTimeoutMs = connectTimeoutMs; o.keepaliveMs = keepaliveMs; o.onForbidden = forbidden; o.onUpgradeRequired = upgrade; o.longBackoff = long
        let c = try DeltaClient(o)
        clients.append(c)
        return c
    }
    func until(_ what: String, _ timeout: TimeInterval = 5, file: StaticString = #filePath, line: UInt = #line, _ pred: () -> Bool) async throws {
        let t0 = Date()
        while !pred() { if Date().timeIntervalSince(t0) > timeout { XCTFail("timeout: \(what)", file: file, line: line); throw CancellationError() }; try await Task.sleep(nanoseconds: 5_000_000) }
    }

    func testReconnectsWithExponentialBackoffAndJitter() async throws {
        let f = FakeFactory()
        let c = try make(f, backoff: (100, 400))
        c.sync { c.start() }
        var gaps: [TimeInterval] = []
        for n in 1...4 {
            try await until("socket \(n)") { f.sockets.count == n }
            f.sockets[n - 1].serverClose(1006)
            if n > 1 { gaps.append(f.sockets[n - 1].openedAt.timeIntervalSince(f.sockets[n - 2].openedAt)) }
        }
        try await until("socket 5") { f.sockets.count == 5 }
        gaps.append(f.sockets[4].openedAt.timeIntervalSince(f.sockets[3].openedAt))
        // delays: 100, 200, 400, 400 ms, each x0.75..1.25 (plus scheduling)
        let base = [0.100, 0.200, 0.400, 0.400]
        for (g, b) in zip(gaps, base) { XCTAssertGreaterThanOrEqual(g, b * 0.75 - 0.01); XCTAssertLessThan(g, b * 1.25 + 0.35) }
        XCTAssertEqual(c.sync { c.state }, .connecting)
    }

    func testAFreshOpenResetsTheBackoffOnlyWhenTheSyncGoesLive() async throws {
        let f = FakeFactory()
        let c = try make(f, backoff: (100, 800))
        c.sync { c.start() }
        for n in 1...3 { try await until("socket \(n)") { f.sockets.count == n }; f.sockets[n - 1].serverClose(1006) }
        try await until("socket 4") { f.sockets.count == 4 }
        f.sockets[3].open()
        try await until("hello") { f.sockets[3].sent.first?.contains("\"hello\"") == true }
        XCTAssertEqual(c.sync { c.replica.status }, .syncing)
        // the hub answers: a snapshot makes the replica live, and the attempt counter starts over
        f.sockets[3].receive(#"{"t":"sync","mode":"snapshot","epoch":"e1","seq":0,"rows":[],"done":true}"#)
        try await until("live") { c.sync { c.replica.status } == .live }
        f.sockets[3].serverClose(1006)
        try await until("socket 5") { f.sockets.count == 5 }
        XCTAssertLessThan(f.sockets[4].openedAt.timeIntervalSince(f.sockets[3].openedAt), 0.1 * 1.25 + 0.35)
    }

    func testForbiddenUpgradeRequiredAndUnsupportedVersionStopTheClientUntilTheAppActs() async throws {
        for (code, expect) in [(4403, Blocked.forbidden), (4401, .upgradeRequired), (4400, .unsupportedVersion)] {
            let f = FakeFactory()
            let flag = Flag(), upgrade = Flag()
            let c = try make(f, forbidden: { flag.set() }, upgrade: { _ in upgrade.set() })
            c.sync { c.start() }
            try await until("socket") { f.sockets.count == 1 }
            f.sockets[0].open()
            f.sockets[0].serverClose(code)
            try await until("blocked \(code)") { c.sync { c.state } == .blocked }
            XCTAssertEqual(c.sync { c.blocked }, expect)
            XCTAssertEqual(flag.value, code == 4403); XCTAssertEqual(upgrade.value, code == 4401)
            try await Task.sleep(nanoseconds: 600_000_000)
            XCTAssertEqual(f.sockets.count, 1, "no reconnect storm after \(code)")
            // start() again (a new sign-in, or the upgraded app) connects
            c.sync { c.start() }
            try await until("socket 2") { f.sockets.count == 2 }
            c.sync { c.stop() }
        }
    }

    func testASliceHeldLastSessionIsWantedFromTheStartOfTheNextAndNotDropped() throws {
        let db = try SQLiteDB()
        let mig = try Fixtures.todo()
        let lists = Sub(id: "lists", table: "list"), notes = Sub(id: "notes", table: "note")
        func session(restore: Bool) throws -> (Replica, [JSON]) {
            var o = ReplicaOptions(db: db, migrations: mig, clientId: "restore", subs: [lists])
            if restore { o.restore = { $0.table == "note" } }
            let r = try Replica(o)
            var sent: [JSON] = []
            try r.connected { if let j = try? JSON.parse($0) { sent.append(j) } }
            return (r, sent)
        }
        let (one, _) = try session(restore: true)
        try one.receive(#"{"t":"sync","mode":"snapshot","epoch":"e1","seq":1,"schema":0,"changes":[],"done":true}"#)
        try one.addSub(notes)
        try one.receive(#"{"t":"subsync","id":"notes","mode":"snapshot","epoch":"e1","seq":1,"schema":0,"changes":[{"t":"note","k":"n1","v":1,"d":{"id":"n1","owner_id":"alice","body":"kept"}}],"done":true}"#)
        XCTAssertTrue(one.isSynced("notes"))
        one.disconnected()
        let (two, hello) = try session(restore: true)
        XCTAssertEqual(hello.first?["subs"].arrayValue?.compactMap { $0["id"].stringValue }.sorted(), ["lists", "notes"])
        XCTAssertEqual(try two.all("SELECT body FROM note").first?["body"]?.stringValue, "kept")
        two.disconnected()
        // no cursor (a reset is coming): not restored, so the first sync stays without it
        try two.resetCursor()
        let (three, hello3) = try session(restore: true)
        XCTAssertEqual(hello3.first?["subs"].arrayValue?.compactMap { $0["id"].stringValue }, ["lists"])
        XCTAssertFalse(three.subs().contains { $0.id == "notes" })
    }

    func testResyncRequiredResetsTheCursorAndReconnectsAtOnce() async throws {
        let f = FakeFactory()
        let c = try make(f)
        c.sync { c.start() }
        try await until("socket 1") { f.sockets.count == 1 }
        f.sockets[0].open()
        f.sockets[0].receive(#"{"t":"sync","mode":"snapshot","epoch":"e1","seq":42,"rows":[],"done":true}"#)
        try await until("live") { c.sync { c.replica.status } == .live }
        XCTAssertEqual(c.sync { c.replica.lastSeq }, 42)
        f.sockets[0].serverClose(4408)
        try await until("socket 2") { f.sockets.count == 2 }
        f.sockets[1].open()
        try await until("hello 2") { f.sockets[1].sent.first?.contains("\"hello\"") == true }
        XCTAssertTrue(f.sockets[1].sent[0].contains("\"lastSeq\":null"), "the cursor was reset: the hub sends a snapshot")
        XCTAssertLessThan(f.sockets[1].openedAt.timeIntervalSince(f.sockets[0].openedAt), 0.5)
    }

    func testMaintenanceAndRateLimitedWaitLonger() async throws {
        for (code, ms) in [(4503, 300), (4429, 300)] {
            let f = FakeFactory()
            let c = try make(f, backoff: (50, 100), long: (ms, ms))
            c.sync { c.start() }
            try await until("socket 1") { f.sockets.count == 1 }
            f.sockets[0].serverClose(code)
            try await until("socket 2") { f.sockets.count == 2 }
            XCTAssertGreaterThanOrEqual(f.sockets[1].openedAt.timeIntervalSince(f.sockets[0].openedAt), Double(ms) / 1000 * 0.75 - 0.01, "code \(code)")
            c.sync { c.stop() }
        }
    }

    func testAnAttemptThatNeverOpensIsAbandonedAndRetried() async throws {
        let f = FakeFactory()
        let c = try make(f, connectTimeoutMs: 200)
        c.sync { c.start() }
        try await until("socket 1") { f.sockets.count == 1 }
        try await until("retry") { f.sockets.count == 2 }
        XCTAssertEqual(f.sockets[0].closedByClient, 1000)
        XCTAssertGreaterThanOrEqual(c.sync { c.connectTimeouts }, 1)
    }

    func testKeepalivePingsAndAHalfOpenSocketIsReplaced() async throws {
        let f = FakeFactory()
        let c = try make(f, keepaliveMs: 100)
        c.sync { c.start() }
        try await until("socket 1") { f.sockets.count == 1 }
        f.sockets[0].open()
        try await until("a ping") { f.sockets[0].sent.contains("ping") }
        f.sockets[0].receive("pong")
        try await until("pong counted") { c.sync { c.pongs } == 1 }
        // nothing arrives for 2.5 intervals: the socket is half-open, the client drops it and connects again
        try await until("replaced", 3) { f.sockets.count == 2 }
        XCTAssertEqual(f.sockets[0].closedByClient, 1000)
    }

    func testNudgeConnectsAtOnceWhenOfflineAndChecksALiveSocketWithAPing() async throws {
        let f = FakeFactory()
        let c = try make(f, backoff: (5_000, 5_000))
        c.sync { c.start() }
        try await until("socket 1") { f.sockets.count == 1 }
        f.sockets[0].serverClose(1006)                       // now in a 5 s backoff
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(f.sockets.count, 1)
        c.sync { c.nudge() }
        try await until("socket 2 right away", 1) { f.sockets.count == 2 }
        // connected: nudge pings; an answer keeps the socket, silence replaces it after the wait
        f.sockets[1].open()
        c.sync { c.nudge(pingWait: 0.3) }
        try await until("ping sent") { f.sockets[1].sent.filter { $0 == "ping" }.count == 1 }
        f.sockets[1].receive("pong")
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertEqual(f.sockets.count, 2, "answered: kept")
        c.sync { c.nudge(pingWait: 0.2) }
        try await until("replaced after silence", 2) { f.sockets.count == 3 }
    }
}
