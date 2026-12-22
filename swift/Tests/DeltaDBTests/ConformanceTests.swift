// The acceptance tests: the language-neutral vectors of ../conformance replayed against the Swift implementation, with the counts asserted.
import DeltaDB
import DeltaDBConformance
import XCTest

final class ConformanceTests: XCTestCase {
    override func setUpWithError() throws { try XCTSkipUnless(Fixtures.haveConformance, "conformance/ not found next to the package") }

    func testCapture22of22() throws {
        let s = try Conformance.runCapture()
        XCTAssertEqual(s.results.count, 22)
        XCTAssertTrue(s.failures.isEmpty, s.failures.map { "\($0.name): \($0.detail)" }.joined(separator: "\n"))
        print("capture vectors: \(s.passed)/\(s.results.count)")
    }
    func testSystemDDLEqualsTheSharedFile() throws { XCTAssertTrue(try Conformance.systemDDLMatchesFile()) }

    func testPredicate200of200InCodeAndInSQL() throws {
        let (code, sql) = try Conformance.runPredicate()
        XCTAssertEqual(code.results.count, 200)
        XCTAssertTrue(code.failures.isEmpty, code.failures.prefix(5).map { "\($0.name): \($0.detail)" }.joined(separator: "\n"))
        XCTAssertTrue(sql.failures.isEmpty, sql.failures.prefix(5).map { "\($0.name): \($0.detail)" }.joined(separator: "\n"))
        print("predicate vectors: code \(code.passed)/200, sql \(sql.passed)/200")
    }

    func testEveryClientFrameTranscript() throws {
        let suites = try Conformance.runFrames()
        XCTAssertEqual(suites.map { $0.title }.sorted(), ["frame transcripts: client.json", "frame transcripts: window-client.json"])
        XCTAssertEqual(suites.reduce(0) { $0 + $1.results.count }, 20)
        for s in suites { XCTAssertTrue(s.failures.isEmpty, s.failures.map { "\($0.name): \($0.detail)" }.joined(separator: "\n")); print("\(s.title): \(s.passed)/\(s.results.count)") }
    }

    /// A runner that cannot fail proves nothing: corrupt one expectation of each kind and the runner must notice.
    func testTheRunnersNoticeWrongExpectations() throws {
        func corrupt(_ file: inout JSON) {
            guard var vs = file["vectors"].arrayValue else { return }
            for vi in vs.indices where vs[vi]["name"].stringValue == "write-and-ack" || vs[vi]["name"].stringValue == "window-scroll-back-extends-to-the-end" {
                var steps = vs[vi]["steps"].arrayValue!
                for si in steps.indices where steps[si].has("expect") {
                    if vs[vi]["name"].stringValue == "write-and-ack" { steps[si]["expect"]["status"] = "wrong" }
                    else if steps[si]["expect"].has("windows") { steps[si]["expect"]["windows"] = [["id": "inbox", "held": 999]] }
                }
                vs[vi]["steps"] = .array(steps)
            }
            file["vectors"] = .array(vs)
        }
        let suites = try Conformance.runFrames(mutate: corrupt)
        let failed = suites.flatMap { $0.failures }.map { $0.name }.sorted()
        XCTAssertEqual(failed, ["window-scroll-back-extends-to-the-end", "write-and-ack"])
    }
}
