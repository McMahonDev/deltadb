// The WebSocket transport, behind a protocol so the engine never touches a concrete socket. `URLSessionWebSocketFactory` is the real one
// (Apple platforms, and Linux through FoundationNetworking: MEASURED against a local `wrangler dev` hub). Tests and other platforms can
// supply their own `WebSocketFactory`.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public protocol WebSocketConnection: AnyObject {
    /// Send one text frame.
    func send(_ text: String)
    /// Close the socket (1000 by default).
    func close(code: Int)
}

/// Callbacks of one socket. They may be called from any thread; DeltaClient hops to its own queue.
public struct WebSocketEvents {
    public var onOpen: () -> Void
    public var onText: (String) -> Void
    /// The socket is gone: a close code (and reason) from the peer, or 1006 when it never opened or dropped without a close frame.
    public var onClose: (Int, String?) -> Void
    public init(onOpen: @escaping () -> Void, onText: @escaping (String) -> Void, onClose: @escaping (Int, String?) -> Void) { self.onOpen = onOpen; self.onText = onText; self.onClose = onClose }
}

public protocol WebSocketFactory {
    func open(url: URL, events: WebSocketEvents) -> WebSocketConnection
}

public final class URLSessionWebSocketFactory: NSObject, WebSocketFactory, URLSessionWebSocketDelegate, @unchecked Sendable {
    private final class Conn: WebSocketConnection {
        let task: URLSessionWebSocketTask
        let events: WebSocketEvents
        var opened = false
        var closed = false
        init(task: URLSessionWebSocketTask, events: WebSocketEvents) { self.task = task; self.events = events }
        func send(_ text: String) { task.send(.string(text)) { _ in } }
        func close(code: Int) { task.cancel(with: URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure, reason: nil) }
    }

    private let lock = NSLock()
    private var conns: [Int: Conn] = [:]
    private var session: URLSession!

    public override init() {
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
    }

    public func open(url: URL, events: WebSocketEvents) -> WebSocketConnection {
        let task = session.webSocketTask(with: url)
        task.maximumMessageSize = 32 << 20
        let c = Conn(task: task, events: events)
        lock.lock(); conns[task.taskIdentifier] = c; lock.unlock()
        task.resume()
        receive(c)
        return c
    }

    private func conn(_ task: URLSessionTask) -> Conn? { lock.lock(); defer { lock.unlock() }; return conns[task.taskIdentifier] }
    private func finish(_ c: Conn, code: Int, reason: String? = nil) {
        lock.lock()
        if c.closed { lock.unlock(); return }
        c.closed = true
        conns[c.task.taskIdentifier] = nil
        lock.unlock()
        c.events.onClose(code, reason)
    }

    private func receive(_ c: Conn) {
        c.task.receive { [weak self, weak c] result in
            guard let self, let c else { return }
            switch result {
            case let .success(m):
                if case let .string(s) = m { c.events.onText(s) }
                else if case let .data(d) = m, let s = String(data: d, encoding: .utf8) { c.events.onText(s) }
                self.receive(c)
            case .failure:
                // the delegate reports the close code (didCloseWith) or the failure (didCompleteWithError); this is only the receive loop ending
                break
            }
        }
    }

    public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard let c = conn(webSocketTask) else { return }
        c.opened = true
        c.events.onOpen()
    }
    public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        guard let c = conn(webSocketTask) else { return }
        finish(c, code: closeCode.rawValue == 0 ? 1005 : closeCode.rawValue, reason: reason.flatMap { String(data: $0, encoding: .utf8) })
    }
    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let c = conn(task) else { return }
        // refused, timed out, reset, or a plain HTTP answer to the upgrade (401/403/503): the hub's close codes do not exist yet. 1006 = abnormal.
        var code = 1006
        if let http = task.response as? HTTPURLResponse, [401, 403].contains(http.statusCode) { code = CloseCode.forbidden }
        finish(c, code: code)
    }
}
