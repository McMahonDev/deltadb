// `swift run deltadb-conformance [path/to/conformance]` prints the real counts for capture, predicate and frame vectors.
import DeltaDB
import DeltaDBConformance
import Foundation

let dir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : nil
print("SQLite \(SQLiteDB.version) (bundled, \(SQLiteDB.sourceId.prefix(24))...)")
if let opts = try? SQLiteDB().compileOptions() { print("FTS5=\(opts.contains("ENABLE_FTS5")) JSON=builtin \(opts.first { $0.hasPrefix("THREADSAFE") } ?? "THREADSAFE=?") OMIT_LOAD_EXTENSION=\(opts.contains("OMIT_LOAD_EXTENSION"))") }
var failed = 0
func show(_ s: Suite) {
    for r in s.results { print((r.ok ? "PASS  " : "FAIL  ") + r.name + (r.ok ? "" : "  " + r.detail)) }
    print("== \(s.title): \(s.passed)/\(s.results.count)\n")
    failed += s.failures.count
}
do {
    print("system DDL equals conformance/capture/system.sql: \(try Conformance.systemDDLMatchesFile(directory: dir))")
    show(try Conformance.runCapture(directory: dir))
    let p = try Conformance.runPredicate(directory: dir)
    show(p.code); show(p.sql)
    for s in try Conformance.runFrames(directory: dir) { show(s) }
} catch { print("harness error: \(error)"); exit(2) }
print(failed == 0 ? "ALL CONFORMANCE VECTORS PASSED" : "\(failed) FAILED")
exit(failed == 0 ? 0 : 1)
