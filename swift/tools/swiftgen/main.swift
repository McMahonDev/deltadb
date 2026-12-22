// deltadb-swiftgen: Swift row types and embedded migrations from the file `npx deltadb generate` writes.
//   deltadb-swiftgen <generated.ts> [-o Out.swift] [--namespace Name] [--prefix P] [--bool table.column]... [--skip table.column]...
import DeltaDB
import DeltaDBGen
import Foundation

var args = Array(CommandLine.arguments.dropFirst())
var input: String?, output: String?
var opts = GeneratorOptions()
func fail(_ m: String) -> Never { FileHandle.standardError.write(Data((m + "\n").utf8)); exit(2) }
while !args.isEmpty {
    let a = args.removeFirst()
    func value() -> String { guard !args.isEmpty else { fail("\(a) needs a value") }; return args.removeFirst() }
    switch a {
    case "-o", "--out": output = value()
    case "--namespace": opts.namespace = value()
    case "--prefix": opts.prefix = value()
    case "--bool": opts.bools.insert(value())
    case "--skip": opts.skip.insert(value())
    case "-h", "--help": print("usage: deltadb-swiftgen <generated.ts> [-o Out.swift] [--namespace Name] [--prefix P] [--bool table.column]... [--skip table.column]..."); exit(0)
    default: if input == nil { input = a } else { fail("unexpected argument \(a)") }
    }
}
guard let input else { fail("usage: deltadb-swiftgen <generated.ts> [-o Out.swift] [options]") }
do {
    let source = try String(contentsOfFile: input, encoding: .utf8)
    let swift = try SwiftGenerator.generate(source: source, file: URL(fileURLWithPath: input).lastPathComponent, options: opts)
    if let output { try swift.write(toFile: output, atomically: true, encoding: .utf8); print("wrote \(output)") } else { print(swift, terminator: "") }
} catch { fail("deltadb-swiftgen: \(error)") }
