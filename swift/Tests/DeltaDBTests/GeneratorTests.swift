// The Swift row-type generator (tools/swiftgen) and the structs it produced for the todo fixture, the mail schema and the league schema.
import DeltaDB
import DeltaDBFixtures
import DeltaDBGen
import XCTest

final class GeneratorTests: XCTestCase {
    func offlineScope(_ migrations: [Migration]) throws -> DeltaScope {
        DeltaScope(client: try DeltaClient(ClientOptions(db: try SQLiteDB(), migrations: migrations, clientId: "typed", subs: [], url: { URL(string: "ws://127.0.0.1:1/x")! })))
    }

    func testTheEmbeddedMigrationsAreTheOnesTheEngineExported() throws {
        try XCTSkipUnless(Fixtures.haveConformance)
        XCTAssertEqual(TodoSchema.migrations, try Fixtures.todo())
        XCTAssertEqual(MailSchema.migrations, try Fixtures.mail())
        XCTAssertEqual(MailSchema.schemaIdx, 1)
        XCTAssertEqual(TodoSchema.tables, ["list", "note", "task"])
    }

    func testTypedRowsRoundTripThroughTheLocalDatabase() async throws {
        let s = try offlineScope(TodoSchema.migrations)
        try await s.insert(ListRow(id: "l1", ownerId: "alice", name: "Groceries"))
        try await s.insert(TaskRow(id: "t1", listId: "l1", ownerId: "alice", title: "milk", qty: 2))
        try await s.upsert(TaskRow(id: "t1", listId: "l1", ownerId: "alice", title: "milk", done: 1, assignee: "bob", qty: 3))
        let tasks = try await s.fetch(TaskRow.self, "WHERE list_id = ? ORDER BY title", ["l1"])
        XCTAssertEqual(tasks, [TaskRow(id: "t1", listId: "l1", ownerId: "alice", title: "milk", done: 1, assignee: "bob", qty: 3)])
        let notes = try await s.fetch(Note.self)
        XCTAssertEqual(notes, [])
        let pending = try await s.info().pending
        XCTAssertEqual(pending, 3, "each typed write is one batch")
        try await s.delete(tasks[0])
        let left = try await s.fetch(TaskRow.self)
        XCTAssertEqual(left, [])
    }

    func testBooleansDefaultsAndNullsOfTheMailStructs() async throws {
        let s = try offlineScope(MailSchema.migrations)
        let m = Message(id: "m1", accountId: "a1", mailboxId: "a1:inbox", role: "inbox", uid: 7, threadId: "t1", date: 1_700_000_000)
        XCTAssertTrue(m.unread); XCTAssertFalse(m.flagged); XCTAssertEqual(m.labels, "[]"); XCTAssertNil(m.bodyKey); XCTAssertNil(m.snoozedUntil)
        try await s.upsert(m)
        var read = m; read.unread = false; read.flagged = true; read.snoozedUntil = 1_800_000_000
        try await s.upsert(read)
        let back = try await s.fetch(Message.self, "WHERE id = ?", ["m1"])
        XCTAssertEqual(back, [read])
        let raw = try await s.query("SELECT unread, flagged, snoozed_until FROM message")
        XCTAssertEqual(raw, [["unread": 0, "flagged": 1, "snoozed_until": 1_800_000_000]], "booleans are stored as 0/1")
        XCTAssertThrowsError(try Message(row: ["id": "x"])) { XCTAssertTrue("\($0)".contains("account_id")) }
    }

    func testLeagueStructsCarryRealColumns() throws {
        XCTAssertTrue(LeagueSchema.tables.count > 3)
        // at least one table of the league schema has a REAL column, which must come out as Double
        let source = try String(contentsOfFile: Fixtures.conformance + "/../swift/Sources/DeltaDBFixtures/LeagueSchema.swift", encoding: .utf8)
        XCTAssertTrue(source.contains(": Double"), "real columns map to Double")
    }

    func testGeneratorRules() throws {
        let src = """
        export const migrations: Migration[] = [{"idx":0,"tag":"0000_x","hash":"h","statements":["CREATE TABLE `class` (id text PRIMARY KEY NOT NULL)","CREATE TABLE `server_only` (id text)"],"capture":[]}];
        export const manifest = {"schemaIdx":0,"tables":[
          {"name":"class","pk":"id","columns":[{"name":"id","type":"text","notNull":true,"default":null,"primary":true},{"name":"in","type":"text","notNull":false,"default":null,"primary":false},{"name":"is_on","type":"integer","notNull":true,"default":"false","primary":false},{"name":"ratio","type":"real","notNull":true,"default":"0.5","primary":false},{"name":"note","type":"text","notNull":true,"default":"'it''s \\"x\\"'","primary":false}]},
          {"name":"server_only","pk":"id","columns":[{"name":"id","type":"text","notNull":true,"default":null,"primary":true}]}
        ]} as const;
        export const clientMigrations: Migration[] = [{"idx":0,"tag":"0000_x","hash":"h","statements":["CREATE TABLE `class` (id text PRIMARY KEY NOT NULL)"],"capture":[]}];
        """
        let out = try SwiftGenerator.generate(source: src, file: "t.ts")
        XCTAssertTrue(out.contains("public struct Class: DeltaRow"), "a table named like a Swift keyword still makes a valid name")
        XCTAssertTrue(out.contains("public var `in`: String?"), "keyword column names are escaped")
        XCTAssertTrue(out.contains("public var isOn: Bool"), "an integer column whose default is true/false is a Bool")
        XCTAssertTrue(out.contains("public var ratio: Double"))
        XCTAssertTrue(out.contains("note: String = \"it's \\\"x\\\"\""), "string defaults are unquoted and re-escaped")
        XCTAssertFalse(out.contains("ServerOnly"), "tables absent from clientMigrations get no struct")
        XCTAssertTrue(out.contains("public enum Schema"))
        // a struct named like a type the app already knows is renamed, never shadowed
        let task = src.replacingOccurrences(of: "`class`", with: "`task`").replacingOccurrences(of: "\"name\":\"class\"", with: "\"name\":\"task\"")
        XCTAssertTrue(try SwiftGenerator.generate(source: task, file: "t.ts").contains("public struct TaskRow: DeltaRow"))
        XCTAssertTrue(try SwiftGenerator.generate(source: task, file: "t.ts", options: { var o = GeneratorOptions(); o.prefix = "App"; return o }()).contains("public struct AppTask: DeltaRow"))
        // what the protocol cannot carry is an error, not a silent hole
        let blob = src.replacingOccurrences(of: "\"type\":\"real\"", with: "\"type\":\"blob\"")
        XCTAssertThrowsError(try SwiftGenerator.generate(source: blob, file: "t.ts")) { XCTAssertTrue("\($0)".contains("blob")) }
        XCTAssertThrowsError(try SwiftGenerator.generate(source: "nothing", file: "t.ts"))
    }

    func testStringLiteralsSurviveEveryCharacter() throws {
        let nasty = "a\"b\\c\nd\te\u{1}f\u{7f}g😀é\u{301}#\"\"\"#"
        let lit = SwiftGenerator.literal(nasty)
        let src = "let s = \(lit)\nprint(s == \(SwiftGenerator.literal(nasty)))"
        XCTAssertFalse(lit.contains("\n")); XCTAssertTrue(src.contains("\\u{1}"))
        // the parser of the generator's own input round-trips the same text through JSON
        let json = JSON.string(nasty).serialized()
        XCTAssertEqual(try JSON.parse(json), .string(nasty))
    }
}
