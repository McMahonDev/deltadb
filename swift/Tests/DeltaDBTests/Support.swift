// Shared test support: the vectors' migrations, a local `wrangler dev` hub (started once per test run, stopped by pid), small helpers.
import DeltaDB
import DeltaDBConformance
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Glibc)
import Glibc
#endif
import XCTest

enum Fixtures {
    static let conformance = Conformance.defaultDirectory()
    static func migrations(_ file: String) throws -> [Migration] {
        try Migration.list(json: try JSON.parse(try String(contentsOfFile: conformance + "/frames/" + file, encoding: .utf8)))
    }
    static func todo() throws -> [Migration] { try migrations("todo.migrations.json") }
    static func mail() throws -> [Migration] { try migrations("mail.migrations.json") }
    static var haveConformance: Bool { FileManager.default.fileExists(atPath: conformance + "/frames/client.json") }
}

/// A local hub: `wrangler dev` over tests/workerd/wrangler.jsonc (the todo fixture hub and the mail proving-ground hub), local state only.
/// Set DELTADB_HUB_URL (http://127.0.0.1:PORT) to use one that is already running instead.
final class LiveHub {
    static let shared: LiveHub? = LiveHub.start()
    let base: String
    private var pid: pid_t = 0
    private var stateDir: String?

    private init(base: String, pid: pid_t, stateDir: String?) { self.base = base; self.pid = pid; self.stateDir = stateDir }

    static func start() -> LiveHub? {
        if let url = ProcessInfo.processInfo.environment["DELTADB_HUB_URL"] { return LiveHub(base: url, pid: 0, stateDir: nil) }
        let repo = URL(fileURLWithPath: Conformance.defaultDirectory()).deletingLastPathComponent()
        let wrangler = repo.appendingPathComponent("node_modules/.bin/wrangler").path
        guard FileManager.default.isExecutableFile(atPath: wrangler), FileManager.default.isExecutableFile(atPath: "/usr/bin/setsid") else { return nil }
        let port = freePort()
        let state = repo.appendingPathComponent("swift/.tmp/hub-state-\(UUID().uuidString.prefix(8))").path
        let p = Process()
        // setsid: its own process group, so the whole wrangler tree can be stopped by pid. The shell also watches the test process and takes
        // the group down when it is gone (a test run that is killed or never reaches its tear-down must not leave a server behind).
        p.executableURL = URL(fileURLWithPath: "/usr/bin/setsid")
        let script = "parent=$1; shift; \"$@\" & while kill -0 \"$parent\" 2>/dev/null; do sleep 1; done; kill -s TERM -- -$$"
        p.arguments = ["sh", "-c", script, "sh", String(getpid()), wrangler, "dev", "--config", repo.appendingPathComponent("tests/workerd/wrangler.jsonc").path, "--port", String(port), "--persist-to", state, "--log-level", "warn"]
        p.currentDirectoryURL = repo
        var env = ProcessInfo.processInfo.environment; env["WRANGLER_HIDE_BANNER"] = "true"; p.environment = env
        p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return nil }
        let hub = LiveHub(base: "http://127.0.0.1:\(port)", pid: p.processIdentifier, stateDir: state)
        LiveHub.running = hub
        atexit { LiveHub.stopAtExit() }
        XCTestObservationCenter.shared.addTestObserver(HubStopper.shared)
        for _ in 0..<240 {
            if (try? Data(contentsOf: URL(string: hub.base + "/")!)) != nil { return hub }
            Thread.sleep(forTimeInterval: 0.25)
        }
        hub.stop()
        return nil
    }

    /// not through `shared`: a lazily initialised static must not be touched while the process is shutting down
    nonisolated(unsafe) static var running: LiveHub?
    static func stopAtExit() { running?.stop() }

    func stop() {
        if pid > 0 { kill(-pid, SIGTERM); Thread.sleep(forTimeInterval: 0.8); kill(-pid, SIGKILL); pid = 0 }
        if let d = stateDir {
            try? FileManager.default.removeItem(atPath: d); stateDir = nil
            let tmp = URL(fileURLWithPath: d).deletingLastPathComponent().path
            if (try? FileManager.default.contentsOfDirectory(atPath: tmp))?.isEmpty == true { try? FileManager.default.removeItem(atPath: tmp) }
        }
    }

    static func freePort() -> Int {
        let s = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
        defer { close(s) }
        var addr = sockaddr_in(); addr.sin_family = sa_family_t(AF_INET); addr.sin_addr.s_addr = inet_addr("127.0.0.1"); addr.sin_port = 0
        _ = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(s, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(s, $0, &len) } }
        return Int(UInt16(bigEndian: addr.sin_port))
    }

    func wsURL(_ kind: String, _ scope: String, token: String) -> URL { URL(string: base.replacingOccurrences(of: "http", with: "ws") + "/\(kind)/\(scope)/ws?token=\(token)")! }

    /// What a trusted Worker does over RPC with the hub stub (local test only).
    @discardableResult
    func rpc(_ kind: String, _ scope: String, _ op: String, _ body: JSON = [:]) async throws -> JSON {
        var req = URLRequest(url: URL(string: base + "/\(kind)/\(scope)/rpc/\(op)")!)
        req.httpMethod = "POST"; req.httpBody = Data(body.serialized().utf8)
        let (data, resp) = try await URLSession.shared.data(for: req)
        let j = try JSON.parse(data)
        if (resp as? HTTPURLResponse)?.statusCode != 200 { throw NSError(domain: "rpc", code: 1, userInfo: [NSLocalizedDescriptionKey: "\(op): \(j["error"].stringValue ?? "?")"]) }
        return j
    }
}

/// Stops the local hub when the whole test bundle is done.
final class HubStopper: NSObject, XCTestObservation {
    static let shared = HubStopper()
    func testBundleDidFinish(_ testBundle: Bundle) { LiveHub.stopAtExit() }
}

func requireHub() throws -> LiveHub {
    guard let hub = LiveHub.shared else { throw XCTSkip("no local hub: wrangler dev could not be started (see swift/README.md)") }
    return hub
}

/// A client on a todo or mail scope of the local hub, for tests.
func makeClient(hub: LiveHub, kind: String, scope: String, token: String, migrations: [Migration], subs: [Sub], clientId: String, db: SQLiteDB? = nil,
                factory: WebSocketFactory? = nil, backoff: (Int, Int) = (100, 400), connectTimeoutMs: Int = 10_000, keepaliveMs: Int = 25_000,
                onForbidden: (() -> Void)? = nil) throws -> DeltaClient {
    let url = hub.wsURL(kind, scope, token: token)
    var n = 0
    var o = ClientOptions(db: try db ?? SQLiteDB(), migrations: migrations, clientId: clientId, subs: subs, url: { url })
    o.uuid = { n += 1; return "\(clientId)-b\(n)" }
    o.backoff = backoff; o.connectTimeoutMs = connectTimeoutMs; o.keepaliveMs = keepaliveMs; o.factory = factory; o.onForbidden = onForbidden
    return try DeltaClient(o)
}

let todoSubs: [Sub] = [Sub(id: "lists", table: "list"), Sub(id: "tasks", table: "task"), Sub(id: "notes", table: "note"), Sub(id: "conflicts", table: "dd_conflict")]

extension DeltaClient {
    func rows(_ sql: String, _ params: [JSON] = []) -> [Row] { sync { (try? replica.all(sql, params)) ?? [] } }
    func exec(_ sql: String, _ params: [JSON] = []) throws { try sync { try replica.write { try replica.db.run(sql, params) } } }
    func pending() -> Int { sync { (try? replica.pendingBatches()) ?? -1 } }
}

/// waitFor that reports the line of the wait that timed out.
func eventually(_ c: DeltaClient, file: StaticString = #filePath, line: UInt = #line, _ pred: @escaping () -> Bool) async throws {
    do { try await c.waitFor(pred) } catch { XCTFail("\(error)", file: file, line: line); throw error }
}
