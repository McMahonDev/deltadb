// End to end against a LOCAL hub (`wrangler dev`, the todo fixture hub of tests/workerd): two Swift clients, offline writes, a rejection.
import DeltaDB
import XCTest

final class LiveTodoTests: XCTestCase {
    var hub: LiveHub!
    var scope = ""
    var clients: [DeltaClient] = []

    override func setUpWithError() throws {
        try XCTSkipUnless(Fixtures.haveConformance)
        hub = try requireHub()
        scope = "swift-\(UUID().uuidString.prefix(8).lowercased())"
    }
    override func tearDown() { for c in clients { c.sync { c.stop() } }; clients = [] }

    func device(_ id: String, token: String = "alice:member", subs: [Sub] = todoSubs, start: Bool = true, factory: WebSocketFactory? = nil, connectTimeoutMs: Int = 10_000, keepaliveMs: Int = 25_000, onForbidden: (() -> Void)? = nil) throws -> DeltaClient {
        let c = try makeClient(hub: hub, kind: "todo", scope: scope, token: token, migrations: try Fixtures.todo(), subs: subs, clientId: id, factory: factory, connectTimeoutMs: connectTimeoutMs, keepaliveMs: keepaliveMs, onForbidden: onForbidden)
        clients.append(c)
        if start { c.sync { c.start() } }
        return c
    }
    func live(_ c: DeltaClient) async throws { try await c.waitFor { c.status == .live } }

    func testAWriteOnOneClientReachesTheOther() async throws {
        let a = try device("a"), b = try device("b")
        try await live(a); try await live(b)
        try a.exec("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'alice', 'Groceries')")
        try a.exec("INSERT INTO task(id, list_id, owner_id, title, qty) VALUES ('t1', 'l1', 'alice', 'milk', 2)")
        try await b.waitFor { b.rows("SELECT * FROM task").count == 1 && a.pending() == 0 }
        XCTAssertEqual(b.rows("SELECT name FROM list").first?["name"], "Groceries")
        XCTAssertEqual(b.rows("SELECT title, qty FROM task").first, ["title": "milk", "qty": 2])
        // and back: B changes the row, A (holding the same slice) sees it; the version column of _dd_row follows the hub's seq
        try b.exec("UPDATE task SET done = 1 WHERE id = 't1'")
        try await a.waitFor { a.rows("SELECT done FROM task WHERE id = 't1'").first?["done"] == 1 }
        XCTAssertEqual(a.rows("SELECT v FROM _dd_row WHERE tbl = 'task' AND pk = 't1'").first?["v"], b.rows("SELECT v FROM _dd_row WHERE tbl = 'task' AND pk = 't1'").first?["v"])
        XCTAssertEqual(a.sync { a.replica.lastSeq }, b.sync { b.replica.lastSeq })
        // a bob client of the same scope does not see alice's rows (the hub's read policy)
        let bob = try device("bob-phone", token: "bob:member")
        try await live(bob)
        XCTAssertEqual(bob.rows("SELECT * FROM list").count, 0)
    }

    func testQueuedWritesSurviveTheAppBeingKilledAndReopened() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("deltadb-restart-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent("scope.sqlite").path
        var first: DeltaClient? = try makeClient(hub: hub, kind: "todo", scope: scope, token: "alice:member", migrations: try Fixtures.todo(), subs: todoSubs, clientId: "phone", db: try SQLiteDB(path: file))
        try first!.exec("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'alice', 'written before the kill')")
        try first!.exec("INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1', 'l1', 'alice', 'also queued')")
        XCTAssertEqual(first!.pending(), 2)
        first = nil   // never connected; the process "dies" with two batches in _dd_out
        let second = try makeClient(hub: hub, kind: "todo", scope: scope, token: "alice:member", migrations: try Fixtures.todo(), subs: todoSubs, clientId: "phone", db: try SQLiteDB(path: file))
        clients.append(second)
        XCTAssertEqual(second.pending(), 2, "the queue is in the database file")
        XCTAssertEqual(second.rows("SELECT name FROM list").first?["name"], "written before the kill", "and so is the optimistic state")
        second.sync { second.start() }
        try await second.waitFor { second.pending() == 0 && second.status == .live }
        let other = try device("laptop")
        try await live(other)
        try await other.waitFor { other.rows("SELECT * FROM task").count == 1 }
        XCTAssertEqual(other.rows("SELECT title FROM task").first?["title"], "also queued")
    }

    func testAnOfflineWriteIsQueuedThenSentOnReconnect() async throws {
        let a = try device("a"), b = try device("b")
        try await live(a); try await live(b)
        a.sync { a.stop() }
        XCTAssertEqual(a.status, .offline)
        try a.exec("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'alice', 'offline list')")
        try a.exec("UPDATE list SET name = 'renamed offline' WHERE id = 'l1'")
        XCTAssertEqual(a.pending(), 2)
        XCTAssertEqual(b.rows("SELECT * FROM list").count, 0)
        a.sync { a.start() }
        try await b.waitFor { b.rows("SELECT name FROM list").first?["name"] == "renamed offline" }
        try await a.waitFor { a.pending() == 0 }
        XCTAssertEqual(a.rows("SELECT * FROM _dd_log").count, 0, "an acknowledged batch leaves no journal behind")
    }

    func testARejectedWriteIsRolledBackToTheServerStateAndLogged() async throws {
        let a = try device("a"), b = try device("b")
        try await live(a); try await live(b)
        try a.exec("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'alice', 'original')")
        try await b.waitFor { b.rows("SELECT * FROM list").count == 1 }
        try await a.waitFor { a.pending() == 0 }
        a.sync { a.stop() }
        try a.exec("UPDATE list SET name = 'mine' WHERE id = 'l1'")
        XCTAssertEqual(a.rows("SELECT name FROM list").first?["name"], "mine")
        try b.exec("UPDATE list SET name = 'theirs' WHERE id = 'l1'")
        try await b.waitFor { b.pending() == 0 }
        let seen = RejectionBox()
        _ = a.sync { a.replica.onRejected { seen.add($0) } }
        a.sync { a.start() }
        try await a.waitFor { seen.count == 1 }
        let rej = seen.first!
        XCTAssertEqual(rej.reason, "stale_base")
        XCTAssertEqual(rej.tables, ["list"])
        XCTAssertEqual(rej.attempted.first?["set"], ["name": "mine"], "what the user tried is kept")
        XCTAssertEqual(a.rows("SELECT name FROM list").first?["name"], "theirs", "rolled back to the SERVER state, not to the old local one")
        XCTAssertEqual(a.pending(), 0)
        // the hub's conflict-log row arrives as an ordinary row, and says what was attempted
        try await a.waitFor { !a.rows("SELECT * FROM dd_conflict").isEmpty }
        let c = a.rows("SELECT reason, tbl, pk, attempted, status FROM dd_conflict")[0]
        XCTAssertEqual(c["reason"], "stale_base"); XCTAssertEqual(c["tbl"], "list"); XCTAssertEqual(c["status"], "open")
        XCTAssertTrue(c["attempted"]!.stringValue!.contains("\"mine\""))
    }

    func testAUniqueViolationTheDeviceCouldNotSeeIsRejected() async throws {
        let only: [Sub] = [Sub(id: "lists", table: "list"), Sub(id: "conflicts", table: "dd_conflict")]
        let a = try device("a", subs: todoSubs)
        try await live(a)
        try a.exec("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'alice', 'L')")
        try a.exec("INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1', 'l1', 'alice', 'milk')")
        try await a.waitFor { a.pending() == 0 }
        let c = try device("c", subs: only)
        try await live(c)
        XCTAssertEqual(c.rows("SELECT * FROM task").count, 0)
        let seen = RejectionBox()
        _ = c.sync { c.replica.onRejected { seen.add($0) } }
        try c.exec("INSERT INTO task(id, list_id, owner_id, title) VALUES ('t2', 'l1', 'alice', 'milk')")
        try await c.waitFor { seen.count == 1 }
        XCTAssertEqual(seen.first?.reason, "unique")
        XCTAssertEqual(c.rows("SELECT * FROM task").count, 0, "the optimistic row is gone again")
    }

    func testSubscribingLazilyAndDroppingASlice() async throws {
        let a = try device("a", subs: [Sub(id: "lists", table: "list")])
        try await live(a)
        try a.exec("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'alice', 'L')")
        let b = try device("b")
        try await live(b)
        try b.exec("INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1', 'l1', 'alice', 'x')")
        try await b.waitFor { b.pending() == 0 }
        XCTAssertEqual(a.rows("SELECT * FROM task").count, 0)
        let scopeA = DeltaScope(client: a)
        try await scopeA.subscribe(Sub(id: "tasks:l1", table: "task", where: .leaf(f: "list_id", op: .eq, v: "l1")))
        XCTAssertEqual(a.rows("SELECT id FROM task").count, 1)
        try await scopeA.unsubscribe("tasks:l1")
        XCTAssertEqual(a.rows("SELECT id FROM task").count, 0)
    }

    func testTheServerClosingWith4403BlocksTheClientAndASignInStartsItAgain() async throws {
        let forbidden = Flag()
        let a = try device("a", onForbidden: { forbidden.set() })
        try await live(a)
        try await hub.rpc("todo", scope, "disconnect", ["userId": "alice"])
        try await a.waitFor { a.state == .blocked }
        XCTAssertEqual(a.blocked, .forbidden); XCTAssertTrue(forbidden.value)
        XCTAssertEqual(a.status, .offline)
        a.sync { a.start() }
        try await live(a)
    }

    func testTheKeepalivePingsAreAnswered() async throws {
        let a = try device("a", keepaliveMs: 200)
        try await live(a)
        try await a.waitFor { a.pongs >= 2 }
    }
}

final class Flag: @unchecked Sendable { private let l = NSLock(); private var v = false; func set() { l.lock(); v = true; l.unlock() }; var value: Bool { l.lock(); defer { l.unlock() }; return v } }
final class RejectionBox: @unchecked Sendable {
    private let l = NSLock(); private var items: [Rejection] = []
    func add(_ r: Rejection) { l.lock(); items.append(r); l.unlock() }
    var count: Int { l.lock(); defer { l.unlock() }; return items.count }
    var first: Rejection? { l.lock(); defer { l.unlock() }; return items.first }
}
