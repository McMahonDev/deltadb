// ScopeManager: lazy activation, refcounts, idle cooling, LRU eviction, one file per scope; and a live scope through the manager.
import DeltaDB
import XCTest

final class ScopeManagerTests: XCTestCase {
    var dir: URL!
    override func setUpWithError() throws {
        try XCTSkipUnless(Fixtures.haveConformance)
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("deltadb-scopes-\(UUID().uuidString)")
    }
    override func tearDown() { if let d = dir { try? FileManager.default.removeItem(at: d) } }

    func manager(idleMs: Int = 30_000, maxActive: Int = 8, url: @escaping (String) -> (() async throws -> URL) = { _ in { URL(string: "ws://127.0.0.1:1/x")! } }, connect: Bool = false) throws -> ScopeManager {
        var o = ScopeManagerOptions(migrations: try Fixtures.todo(), openDB: ScopeManagerOptions.files(in: dir), url: url, clientId: { "device-\($0)" })
        o.idleMs = idleMs; o.maxActive = maxActive; o.connect = connect
        return ScopeManager(o)
    }

    func testScopesOpenLazilyShareOneReplicaAndCoolWhenReleased() async throws {
        let m = try manager(idleMs: 150)
        XCTAssertEqual(m.open(), [])
        let a1 = try await m.use("league:1"), a2 = try await m.use("league:1")
        XCTAssertTrue(a1.scope === a2.scope, "two users of one scope share it")
        XCTAssertEqual(m.refs("league:1"), 2); XCTAssertEqual(m.open(), ["league:1"])
        _ = try await a1.scope.execute("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'a', 'kept')")
        a1.release(); a1.release()
        XCTAssertEqual(m.refs("league:1"), 1)
        a2.release()
        try await Task.sleep(nanoseconds: 700_000_000)
        XCTAssertEqual(m.open(), [], "a scope nobody uses closes after the idle time")
        XCTAssertEqual(m.stats.closed, 1)
        // its file is still there: reopening finds the row (and the queued write, which a cold scope with a pending write would have kept warm if connected)
        let again = try await m.use("league:1")
        let kept = try await again.scope.query("SELECT name FROM list").first?["name"]
        XCTAssertEqual(kept, "kept")
        let pending = try await again.scope.info().pending
        XCTAssertEqual(pending, 1)
        again.release()
        m.closeAll()
        XCTAssertEqual(m.open(), [])
    }

    func testAtMostMaxActiveScopesAndTheOldestIdleOneGoesFirst() async throws {
        let m = try manager(maxActive: 2)
        let a = try await m.use("a"); a.release()
        let b = try await m.use("b")
        let c = try await m.use("c")
        XCTAssertEqual(m.open(), ["b", "c"], "a was idle, so it made room")
        XCTAssertEqual(m.stats.evicted, 1)
        let d = try await m.use("d")   // b and c are both in use: nothing may be evicted, the limit gives way
        XCTAssertEqual(m.open(), ["b", "c", "d"])
        for h in [b, c, d] { h.release() }
        m.closeAll()
    }

    func testEachScopeIsItsOwnFile() async throws {
        let m = try manager()
        let a = try await m.use("one"), b = try await m.use("two")
        _ = try await a.scope.execute("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'a', 'in one')")
        let inTwo = try await b.scope.query("SELECT * FROM list").count
        XCTAssertEqual(inTwo, 0)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".sqlite") }.count, 2)
        XCTAssertNotEqual(ScopeManagerOptions.fileName("a/b"), ScopeManagerOptions.fileName("a_b"))
        a.release(); b.release(); m.closeAll()
    }

    func testALiveScopeThroughTheManagerSyncsAndKeepsAPendingWriteWarm() async throws {
        let hub = try requireHub()
        let scopeName = "mgr-\(UUID().uuidString.prefix(8).lowercased())"
        let m = try manager(idleMs: 100, url: { _ in { hub.wsURL("todo", scopeName, token: "alice:member") } }, connect: true)
        let h = try await m.use("todo", subs: todoSubs)
        await h.synced()
        _ = try await h.scope.execute("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'alice', 'via manager')")
        h.release()
        // released with a write still on its way: it stays warm until the hub has it, then cools
        try await Task.sleep(nanoseconds: 1_200_000_000)
        XCTAssertEqual(m.open(), [])
        let answer = try await hub.rpc("todo", scopeName, "query", ["sql": "SELECT name FROM list", "params": []])
        XCTAssertEqual(answer.arrayValue?.first?["name"], "via manager")
        m.closeAll()
    }
}
