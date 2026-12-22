// End to end against the LOCAL mail proving-ground hub (examples/mail-proving-ground via tests/workerd): a window over the mail schema.
import DeltaDB
import DeltaDBFixtures
import XCTest

final class LiveMailTests: XCTestCase {
    var hub: LiveHub!
    var scope = ""
    var clients: [DeltaClient] = []

    override func setUpWithError() throws {
        try XCTSkipUnless(Fixtures.haveConformance)
        hub = try requireHub()
        scope = "mail-\(UUID().uuidString.prefix(8).lowercased())"
    }
    override func tearDown() { for c in clients { c.sync { c.stop() } }; clients = [] }

    func message(_ i: Int, box: String, base: Int = 1_700_000_000) -> JSON {
        let role = box.hasSuffix("inbox") ? "inbox" : "archive"
        return ["id": "m\(box)-\(i)", "account_id": "a1", "mailbox_id": .string(box), "role": .string(role), "uid": .int(Int64(i)), "message_id": "<\(i)@example.test>",
                "thread_id": "a1:t\(i / 3)", "subject": "Subject number \(i)", "sender": "Sender \(i % 7)", "from_addr": "s\(i % 7)@example.test", "to_text": "me@example.test",
                "date": .int(Int64(base + i * 60)), "snippet": "snippet \(i)", "unread": .int(i % 2 == 0 ? 1 : 0), "flagged": 0, "answered": 0, "draft": 0, "labels": "[]", "size": 1000, "has_attachments": 0]
    }
    func seed(inbox: Int, archive: Int) async throws {
        try await hub.rpc("mail", scope, "ingestAccounts", ["key": "acc", "t": "account", "rows": [["id": "a1", "address": "me@example.test", "name": "Me", "provider": "imap", "window_days": 30, "created_at": 1_690_000_000]]])
        try await hub.rpc("mail", scope, "ingestAccounts", ["key": "box", "t": "mailbox", "rows": [
            ["id": "a1:inbox", "account_id": "a1", "name": "Inbox", "role": "inbox", "unread_count": 0, "total_count": 0],
            ["id": "a1:archive", "account_id": "a1", "name": "Archive", "role": "archive", "unread_count": 0, "total_count": 0]]])
        for (box, n) in [("a1:inbox", inbox), ("a1:archive", archive)] {
            var i = 0
            while i < n {
                let rows = (i..<min(n, i + 200)).map { message($0, box: box) }
                try await hub.rpc("mail", scope, "ingestMessages", ["key": .string("\(box)-\(i)"), "rows": .array(rows)])
                i += 200
            }
        }
    }
    func device(_ id: String, subs: [Sub]) throws -> DeltaClient {
        let c = try makeClient(hub: hub, kind: "mail", scope: scope, token: "casey", migrations: try Fixtures.mail(), subs: subs, clientId: id)
        clients.append(c)
        c.sync { c.start() }
        return c
    }
    let base: [Sub] = [Sub(id: "accounts", table: "account"), Sub(id: "mailboxes", table: "mailbox")]
    func inbox(_ limit: Int, whole: Bool = false) -> Sub {
        Sub(id: "inbox", table: "message", where: .leaf(f: "mailbox_id", op: .eq, v: "a1:inbox"), window: WireWindow(order: "date", dir: .desc, limit: limit, whole: whole))
    }

    func testAWindowHoldsTheNewestRowsAndExtendsShrinksAndPins() async throws {
        try await seed(inbox: 450, archive: 50)
        let c = try device("phone", subs: base + [inbox(100)])
        let s = DeltaScope(client: c)
        try await eventually(c) { c.status == .live && c.rows("SELECT count(*) AS n FROM message")[0]["n"] == 100 }
        // the newest 100 of the folder, nothing of the archive
        XCTAssertEqual(c.rows("SELECT min(date) AS d FROM message")[0]["d"], .int(Int64(1_700_000_000 + 350 * 60)))
        XCTAssertEqual(c.rows("SELECT count(*) AS n FROM message WHERE mailbox_id = 'a1:archive'")[0]["n"], 0)
        var w = try await s.windowInfo("inbox")!
        XCTAssertEqual(w.held, 100); XCTAssertEqual(w.remaining, 350); XCTAssertFalse(w.complete)
        // the folder counters are ordinary rows
        XCTAssertEqual(c.rows("SELECT total_count, unread_count FROM mailbox WHERE id = 'a1:inbox'").first, ["total_count": 450, "unread_count": 225])

        // scroll to the end of the list: extend by a page
        let asked = try await s.extend("inbox", more: 100)
        XCTAssertTrue(asked)
        try await eventually(c) { c.rows("SELECT count(*) AS n FROM message")[0]["n"] == 200 }
        w = try await s.windowInfo("inbox")!
        XCTAssertEqual(w.held, 200); XCTAssertEqual(w.remaining, 250)

        // rows that leave the window leave the device
        try await s.shrink("inbox", 100)
        XCTAssertEqual(c.rows("SELECT count(*) AS n FROM message")[0]["n"], 100)
        XCTAssertEqual(c.rows("SELECT min(date) AS d FROM message")[0]["d"], .int(Int64(1_700_000_000 + 350 * 60)))

        // a message arrives on the hub: it enters the window at the top; the window may run a little over its size (slack = max(20, target/4)) before it is trimmed
        try await hub.rpc("mail", scope, "ingestMessages", ["key": "arrival", "rows": [message(9000, box: "a1:inbox", base: 1_700_000_000 + 10_000_000)]])
        try await eventually(c) { c.rows("SELECT id FROM message WHERE id = 'ma1:inbox-9000'").count == 1 }
        XCTAssertEqual(c.rows("SELECT count(*) AS n FROM message")[0]["n"], 101)
        XCTAssertEqual(c.rows("SELECT id FROM message ORDER BY date DESC LIMIT 1")[0]["id"], "ma1:inbox-9000")
        // thirty more: past the slack, the oldest rows leave the device and the window is its size again
        try await hub.rpc("mail", scope, "ingestMessages", ["key": "arrivals", "rows": .array((9001..<9031).map { message($0, box: "a1:inbox", base: 1_700_000_000 + 10_000_000) })])
        try await eventually(c) { c.rows("SELECT id FROM message WHERE id = 'ma1:inbox-9030'").count == 1 }
        try await eventually(c) { c.rows("SELECT count(*) AS n FROM message")[0]["n"] == 100 }
        XCTAssertEqual(c.rows("SELECT id FROM message WHERE id = 'ma1:inbox-350'").count, 0, "the oldest rows fell out of the window")
        XCTAssertEqual(c.rows("SELECT min(date) AS d FROM message")[0]["d"], .int(Int64(1_700_000_000 + 381 * 60)))

        // keep everything: the window grows page by page until it is complete
        try await s.pin("inbox", true)
        try await eventually(c) { (try? c.replica.windowInfo("inbox"))?.complete == true }
        XCTAssertEqual(c.rows("SELECT count(*) AS n FROM message")[0]["n"], 481)
        let space = try await s.spaceInfo()
        XCTAssertGreaterThan(space.bytes, 0)
        try await s.pin("inbox", false)
        try await s.shrink("inbox", 100)
        XCTAssertEqual(c.rows("SELECT count(*) AS n FROM message")[0]["n"], 100)
    }

    func testAFlagWriteBackGoesThroughThePolicyAndKeepsTheCounters() async throws {
        try await seed(inbox: 30, archive: 0)
        let a = try device("a", subs: base + [inbox(100)]), b = try device("b", subs: base + [inbox(100)])
        try await c(a); try await c(b)
        try await eventually(a) { a.rows("SELECT * FROM message").count == 30 }
        let typed = try await DeltaScope(client: a).fetch(Message.self, "WHERE id = ?", ["ma1:inbox-0"])
        XCTAssertEqual(typed.first?.subject, "Subject number 0"); XCTAssertEqual(typed.first?.unread, true); XCTAssertEqual(typed.first?.date, 1_700_000_000)
        try a.exec("UPDATE message SET flagged = 1, unread = 0 WHERE id = 'ma1:inbox-0'")
        try await eventually(b) { b.rows("SELECT flagged, unread FROM message WHERE id = 'ma1:inbox-0'").first == ["flagged": 1, "unread": 0] }
        try await eventually(b) { b.rows("SELECT unread_count FROM mailbox WHERE id = 'a1:inbox'").first?["unread_count"] == 14 }   // 15 unread before, one read
        // a client may not insert a message, and the refusal comes back as a rejection with the hub's reason
        let seen = RejectionBox()
        _ = a.sync { a.replica.onRejected { seen.add($0) } }
        try a.exec("INSERT INTO message(id, account_id, mailbox_id, role, uid, thread_id, date) VALUES ('forged', 'a1', 'a1:inbox', 'inbox', 1, 't', 1)")
        try await eventually(a) { seen.count == 1 }
        XCTAssertEqual(seen.first?.reason, "forbidden_column", "the hub says why: only the columns the rules list as writable may be sent")
        XCTAssertEqual(a.rows("SELECT * FROM message WHERE id = 'forged'").count, 0)
    }

    func testObserveAndPendingCountThroughTheScopeAPI() async throws {
        try await seed(inbox: 20, archive: 0)
        let c = try device("phone", subs: base + [inbox(100)])
        let s = DeltaScope(client: c)
        let latest = Latest()
        let q = DispatchQueue(label: "test.observer")
        let cancel = s.observe("SELECT id FROM message WHERE flagged = 1", deliverOn: q) { latest.set($0.count) }
        try await eventually(c) { c.rows("SELECT * FROM message").count == 20 }
        try await eventually(c) { latest.value == 0 }
        c.sync { c.stop() }
        _ = try await s.execute("UPDATE message SET flagged = 1 WHERE id IN ('ma1:inbox-1', 'ma1:inbox-2')")
        try await eventually(c) { latest.value == 2 }
        var info = try await s.info()
        XCTAssertEqual(info.pending, 1); XCTAssertEqual(info.status, .offline)
        c.sync { c.start() }
        try await eventually(c) { (try? s.infoSync())?.pending == 0 && c.status == .live }
        info = try await s.info()
        XCTAssertEqual(info.status, .live)
        cancel.cancel()
    }
    func testALargeSnapshotOfMultiByteTextArrivesWhole() async throws {
        try await hub.rpc("mail", scope, "ingestAccounts", ["key": "acc", "t": "account", "rows": [["id": "a1", "address": "me@example.test", "name": "Me", "provider": "imap", "window_days": 30, "created_at": 1_690_000_000]]])
        try await hub.rpc("mail", scope, "ingestAccounts", ["key": "box", "t": "mailbox", "rows": [["id": "a1:inbox", "account_id": "a1", "name": "Inbox", "role": "inbox", "unread_count": 0, "total_count": 0]]])
        var rows: [JSON] = []
        for i in 0..<120 {
            var m = message(i, box: "a1:inbox")
            m["subject"] = .string(String(repeating: "日本語の件名 ", count: i % 5 + 1) + "é\u{301}")   // 3-byte characters and a decomposed accent: chunk boundaries land inside characters
            m["snippet"] = .string(String(repeating: "😀é", count: i % 9 + 3))
            rows.append(m)
        }
        try await hub.rpc("mail", scope, "ingestMessages", ["key": "big", "rows": .array(rows)])
        let c = try device("phone", subs: base + [Sub(id: "all", table: "message")])
        try await eventually(c) { c.rows("SELECT count(*) AS n FROM message")[0]["n"] == 120 }
        for i in [0, 7, 119] {
            let got = c.rows("SELECT subject, snippet FROM message WHERE id = ?", [.string("ma1:inbox-\(i)")])[0]
            XCTAssertEqual(got["subject"], rows[i]["subject"]); XCTAssertEqual(got["snippet"], rows[i]["snippet"])
        }
    }
    private func c(_ d: DeltaClient) async throws { try await eventually(d) { d.status == .live } }
}

final class Latest: @unchecked Sendable { private let l = NSLock(); private var v: Int?; func set(_ n: Int) { l.lock(); v = n; l.unlock() }; var value: Int? { l.lock(); defer { l.unlock() }; return v } }
