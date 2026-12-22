// Unit tests of the pieces under the engine: JSON, the bundled SQLite (FTS5, JSON functions, transactions), migrations, windows, observe.
import DeltaDB
import XCTest

final class CoreTests: XCTestCase {
    func testJSONKeepsIntegersAndRealsApartAndComparesLikeJavaScript() throws {
        let j = try JSON.parse(#"{"a":2,"b":2.0,"c":"é","d":[1,null,true],"e":9007199254740993,"f":"é😀"}"#)
        XCTAssertEqual(j["a"], .int(2)); XCTAssertEqual(j["b"], .double(2.0))
        XCTAssertEqual(j["a"], j["b"], "2 equals 2.0 like in JavaScript")
        XCTAssertEqual(j["e"], .int(9007199254740993))
        XCTAssertEqual(j["f"], .string("é😀"))
        // the decomposed form is a different string to JavaScript (and to SQLite), though Swift's own == says equal
        XCTAssertNotEqual(JSON.string("e\u{301}"), JSON.string("\u{e9}"))
        XCTAssertEqual(JSON.double(2.0).serialized(), "2")
        XCTAssertEqual(try JSON.parse(j.serialized()), j)
        XCTAssertThrowsError(try JSON.parse("{\"a\":}"))
    }

    func testBundledSQLiteHasWhatTheEngineNeeds() throws {
        let db = try SQLiteDB()
        XCTAssertEqual(SQLiteDB.version, "3.55.0")
        let opts = try db.compileOptions()
        XCTAssertTrue(opts.contains("ENABLE_FTS5")); XCTAssertTrue(opts.contains("OMIT_LOAD_EXTENSION"))
        XCTAssertEqual(try db.values("SELECT json_object('a', 1, 'b', NULL)")[0][0], .string(#"{"a":1,"b":null}"#))
        XCTAssertEqual(try db.values("SELECT json_set('{\"a\":1}', '$.b', NULL)")[0][0], .string(#"{"a":1,"b":null}"#))
        try db.exec("CREATE VIRTUAL TABLE f USING fts5(subject, body, tokenize='unicode61 remove_diacritics 2'); INSERT INTO f VALUES ('Café menu', 'lunch specials'), ('Invoice', 'due friday')")
        XCTAssertEqual(try db.values("SELECT subject FROM f WHERE f MATCH ?", ["cafe"]).first?.first, .string("Café menu"))
        XCTAssertEqual(try db.values("SELECT subject FROM f WHERE f MATCH ?", ["\"inv\"*"]).first?.first, .string("Invoice"))
    }

    func testTransactionsNestAndRollBack() throws {
        let db = try SQLiteDB()
        try db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL)")
        try db.tx {
            try db.run("INSERT INTO t VALUES (1, 'a')")
            XCTAssertThrowsError(try db.tx { try db.run("INSERT INTO t VALUES (2, 'b')"); try db.run("INSERT INTO t VALUES (3, NULL)") })
            try db.run("INSERT INTO t VALUES (4, 'd')")
        }
        XCTAssertEqual(try db.all("SELECT id FROM t ORDER BY id").compactMap { $0["id"]?.intValue }, [1, 4])
        XCTAssertThrowsError(try db.tx { try db.run("INSERT INTO t VALUES (5, 'e')"); throw JSONError(description: "boom") })
        XCTAssertEqual(try db.count("SELECT count(*) FROM t"), 2)
    }

    func testMigrationsApplyOnceAndRefuseAChangedHistory() throws {
        let ms = try Fixtures.todo()
        let db = try SQLiteDB()
        let r = try Migrator.migrate(db, ms)
        XCTAssertEqual(r.applied.count, ms.count)
        XCTAssertEqual(try Migrator.migrate(db, ms).applied, [])
        var tampered = ms; tampered[0].hash = "0000" + ms[0].hash.dropFirst(4)
        XCTAssertThrowsError(try Migrator.migrate(db, tampered)) { XCTAssertTrue("\($0)".contains("changed after it was applied")) }
        XCTAssertThrowsError(try Migrator.migrate(db, [])) { XCTAssertTrue("\($0)".contains("refusing to run older code")) }
    }

    func testObserveRedeliversWhenAReadTableChangesAndOnlyThen() throws {
        let r = try Replica(ReplicaOptions(db: try SQLiteDB(), migrations: try Fixtures.todo(), clientId: "c"))
        var seen: [Int] = []
        let off = try r.observe("SELECT id FROM list ORDER BY id") { seen.append($0.count) }
        try r.write { try r.db.run("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'a', 'x')") }
        try r.write { try r.db.run("INSERT INTO note(id, owner_id) VALUES ('n1', 'a')") }   // another table: no delivery
        try r.write { try r.db.run("DELETE FROM list WHERE id = 'l1'") }
        XCTAssertEqual(seen, [0, 1, 0])
        off()
        try r.write { try r.db.run("INSERT INTO list(id, owner_id, name) VALUES ('l2', 'a', 'y')") }
        XCTAssertEqual(seen, [0, 1, 0], "a cancelled observer hears nothing")
    }

    func testOneWriteIsOneBatchAndAFailedWriteQueuesNothing() throws {
        let r = try Replica(ReplicaOptions(db: try SQLiteDB(), migrations: try Fixtures.todo(), clientId: "c"))
        try r.batch([Stmt("INSERT INTO list(id, owner_id, name) VALUES ('l1', 'a', 'x')"), Stmt("INSERT INTO task(id, list_id, owner_id, title) VALUES ('t1', 'l1', 'a', 'milk')")])
        XCTAssertEqual(try r.pendingBatches(), 1)
        // a local CHECK violation throws at once and queues nothing, and the half of the batch that ran is rolled back
        XCTAssertThrowsError(try r.batch([Stmt("INSERT INTO task(id, list_id, owner_id, title) VALUES ('t2', 'l1', 'a', 'ok')"), Stmt("INSERT INTO task(id, list_id, owner_id, title, qty) VALUES ('t3', 'l1', 'a', 'bad', -1)")]))
        XCTAssertEqual(try r.pendingBatches(), 1)
        XCTAssertEqual(try r.db.count("SELECT count(*) FROM task"), 1)
        // the primary key of a synced row cannot change
        XCTAssertThrowsError(try r.write { try r.db.run("UPDATE list SET id = 'zz' WHERE id = 'l1'") }) { XCTAssertTrue("\($0)".contains("immutable")) }
    }

    func testSpaceInfoAndVacuumRebuildTheFTSIndexOfTheMailSchema() throws {
        let r = try Replica(ReplicaOptions(db: try SQLiteDB(), migrations: try Fixtures.mail(), clientId: "c"))
        XCTAssertEqual(try r.spaceInfo().fts, ["message_fts"])
        let v = try r.vacuum()
        XCTAssertEqual(v.rebuilt, ["message_fts"])
        XCTAssertGreaterThan(v.bytesAfter, 0)
    }

    func testStringsCompareByCodePointNotByCanonicalEquivalence() {
        XCTAssertEqual(cmpText("a", "b"), -1)
        XCTAssertEqual(cmpText("\u{FF5E}", "\u{1F600}"), -1, "U+FF5E (bytes EF BD 9E) sorts before U+1F600 (F0 ...) as UTF-8 bytes, which UTF-16 order gets wrong")
        XCTAssertEqual(cmpText("e\u{301}", "\u{e9}"), -1)
    }
}
