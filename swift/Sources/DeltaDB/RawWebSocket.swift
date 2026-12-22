// A minimal RFC 6455 client over a plain POSIX socket, for LINUX only (ws:// only, no TLS).
//
// Why it exists: swift-corelibs-foundation's URLSessionWebSocketTask (libcurl underneath) is not usable for this protocol on Linux. MEASURED with
// Swift 6.4.3 against a local hub (see NOTES.md): it hands a message to `receive` in pieces of at most 4096 bytes instead of as one message, and with a
// ~30 KB snapshot of multi-byte text it aborts the process (`try!` in FoundationNetworking/MultiHandle.swift:286, libcurl.multi code 8). Apple platforms
// use URLSessionWebSocketTask (URLSessionWebSocketFactory). This client is what the Linux test suite talks to the local hub through; production iOS
// code never touches it. It does framing, fragmentation, ping/pong and close handshakes, and nothing else (no extensions, no proxies, no TLS).
#if os(Linux)
import Foundation
import Glibc

public final class RawWebSocketFactory: WebSocketFactory {
    public init() {}
    public func open(url: URL, events: WebSocketEvents) -> WebSocketConnection {
        let c = RawWebSocketConnection(url: url, events: events)
        let t = Thread { c.run() }
        t.name = "deltadb.websocket"
        t.start()
        return c
    }
}

final class RawWebSocketConnection: WebSocketConnection, @unchecked Sendable {
    private let url: URL
    private let events: WebSocketEvents
    private let lock = NSLock()
    private let writeLock = NSLock()
    private var fd: Int32 = -1
    private var wantClose: Int?
    private var finished = false
    private var buffer: [UInt8] = []
    private var bufferStart = 0

    init(url: URL, events: WebSocketEvents) { self.url = url; self.events = events }

    // MARK: WebSocketConnection

    func send(_ text: String) { writeFrame(opcode: 0x1, payload: Array(text.utf8)) }

    func close(code: Int) {
        lock.lock()
        if wantClose != nil { lock.unlock(); return }
        wantClose = code
        let open = fd
        lock.unlock()
        guard open >= 0 else { return }
        writeFrame(opcode: 0x8, payload: [UInt8(code >> 8 & 0xff), UInt8(code & 0xff)])
        // a peer that never answers the close frame must not keep the thread alive
        DispatchQueue.global().asyncAfter(deadline: .now() + 1) { [weak self] in self?.hardClose() }
    }

    private func hardClose() { lock.lock(); let f = fd; lock.unlock(); if f >= 0 { shutdown(f, Int32(SHUT_RDWR)) } }

    // MARK: the connection thread

    func run() {
        guard url.scheme == "ws", let host = url.host else { return finish(1006, nil) }   // wss would need TLS: not available in this client
        let port = url.port ?? 80
        guard let sock = connectSocket(host: host, port: port) else { return finish(1006, nil) }
        lock.lock()
        fd = sock
        let early = wantClose
        lock.unlock()
        if early != nil { return endSocket(sock, 1006, nil) }

        // handshake
        var key = [UInt8](repeating: 0, count: 16)
        for i in key.indices { key[i] = UInt8.random(in: 0...255) }
        var target = url.path.isEmpty ? "/" : url.path
        if let q = url.query { target += "?" + q }
        let request = "GET \(target) HTTP/1.1\r\nHost: \(host):\(port)\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: \(Data(key).base64EncodedString())\r\nSec-WebSocket-Version: 13\r\n\r\n"
        writeAll(Array(request.utf8))
        guard let head = readHeader() else { return endSocket(sock, 1006, nil) }
        let status = head.split(separator: "\r\n").first.flatMap { $0.split(separator: " ").dropFirst().first }.flatMap { Int($0) } ?? 0
        guard status == 101 else { return endSocket(sock, [401, 403].contains(status) ? CloseCode.forbidden : 1006, nil) }
        events.onOpen()

        var message: [UInt8] = []
        var closeCode = 1006
        var closeReason: String?
        loop: while true {
            guard let h = readExact(2) else { break }
            let fin = h[0] & 0x80 != 0, opcode = h[0] & 0x0f, masked = h[1] & 0x80 != 0
            var len = UInt64(h[1] & 0x7f)
            if len == 126 { guard let e = readExact(2) else { break }; len = UInt64(e[0]) << 8 | UInt64(e[1]) }
            else if len == 127 { guard let e = readExact(8) else { break }; len = e.reduce(0) { $0 << 8 | UInt64($1) } }
            guard len <= 64 << 20 else { break }
            var mask: [UInt8] = []
            if masked { guard let m = readExact(4) else { break }; mask = m }
            guard var payload = readExact(Int(len)) else { break }
            if masked { for i in payload.indices { payload[i] ^= mask[i & 3] } }
            switch opcode {
            case 0x0, 0x1, 0x2:
                message += payload
                if fin {
                    events.onText(String(decoding: message, as: UTF8.self))
                    message = []
                }
            case 0x8:
                if payload.count >= 2 { closeCode = Int(payload[0]) << 8 | Int(payload[1]); closeReason = String(data: Data(payload.dropFirst(2)), encoding: .utf8) } else { closeCode = 1005 }
                lock.lock(); let ours = wantClose; lock.unlock()
                if ours == nil { writeFrame(opcode: 0x8, payload: Array(payload.prefix(2))) }
                break loop
            case 0x9: writeFrame(opcode: 0xA, payload: payload)
            default: break   // pong and unknown opcodes
            }
        }
        lock.lock(); let ours = wantClose; lock.unlock()
        if closeCode == 1006, let ours { closeCode = ours }
        endSocket(sock, closeCode, closeReason)
    }

    private func endSocket(_ sock: Int32, _ code: Int, _ reason: String?) {
        lock.lock(); fd = -1; lock.unlock()
        Glibc.close(sock)
        finish(code, reason)
    }
    private func finish(_ code: Int, _ reason: String?) {
        lock.lock()
        if finished { lock.unlock(); return }
        finished = true
        lock.unlock()
        events.onClose(code, reason)
    }

    private func connectSocket(host: String, port: Int) -> Int32? {
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = Int32(SOCK_STREAM.rawValue)
        var res: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host, String(port), &hints, &res) == 0, let first = res else { return nil }
        defer { freeaddrinfo(res) }
        var p: UnsafeMutablePointer<addrinfo>? = first
        while let ai = p {
            let s = socket(ai.pointee.ai_family, ai.pointee.ai_socktype, ai.pointee.ai_protocol)
            if s >= 0 {
                lock.lock(); fd = s; let early = wantClose != nil; lock.unlock()
                if !early, Glibc.connect(s, ai.pointee.ai_addr, ai.pointee.ai_addrlen) == 0 {
                    var one: Int32 = 1
                    setsockopt(s, Int32(IPPROTO_TCP), TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
                    return s
                }
                lock.lock(); fd = -1; lock.unlock()
                Glibc.close(s)
                if early { return nil }
            }
            p = ai.pointee.ai_next
        }
        return nil
    }

    // MARK: bytes

    private func readMore() -> Bool {
        lock.lock(); let f = fd; lock.unlock()
        guard f >= 0 else { return false }
        if bufferStart > 0 && bufferStart == buffer.count { buffer.removeAll(keepingCapacity: true); bufferStart = 0 }
        var chunk = [UInt8](repeating: 0, count: 65536)
        let n = chunk.withUnsafeMutableBytes { Glibc.recv(f, $0.baseAddress, $0.count, 0) }
        if n <= 0 { return false }
        buffer.append(contentsOf: chunk[0..<n])
        return true
    }
    private func readExact(_ n: Int) -> [UInt8]? {
        while buffer.count - bufferStart < n { if !readMore() { return nil } }
        let out = Array(buffer[bufferStart..<bufferStart + n])
        bufferStart += n
        return out
    }
    private func readHeader() -> String? {
        let end: [UInt8] = [13, 10, 13, 10]
        while true {
            if let r = buffer[bufferStart...].firstRange(of: end) {
                let head = String(decoding: buffer[bufferStart..<r.lowerBound], as: UTF8.self)
                bufferStart = r.upperBound
                return head
            }
            if buffer.count - bufferStart > 32 << 10 || !readMore() { return nil }
        }
    }
    private func writeAll(_ bytes: [UInt8]) {
        lock.lock(); let f = fd; lock.unlock()
        guard f >= 0 else { return }
        writeLock.lock(); defer { writeLock.unlock() }
        var off = 0
        while off < bytes.count {
            let n = bytes.withUnsafeBytes { Glibc.send(f, $0.baseAddress! + off, bytes.count - off, Int32(MSG_NOSIGNAL)) }
            if n <= 0 { return }
            off += n
        }
    }
    private func writeFrame(opcode: UInt8, payload: [UInt8]) {
        var f: [UInt8] = [0x80 | opcode]
        let n = payload.count
        if n < 126 { f.append(0x80 | UInt8(n)) }
        else if n < 65536 { f += [0x80 | 126, UInt8(n >> 8), UInt8(n & 0xff)] }
        else { f.append(0x80 | 127); for s in stride(from: 56, through: 0, by: -8) { f.append(UInt8((UInt64(n) >> UInt64(s)) & 0xff)) } }
        let mask = (0..<4).map { _ in UInt8.random(in: 0...255) }
        f += mask
        for (i, b) in payload.enumerated() { f.append(b ^ mask[i & 3]) }
        writeAll(f)
    }
}
#endif

/// The WebSocket client a DeltaClient uses when none is given: URLSession on Apple platforms, a small raw-socket client (ws:// only) on Linux.
public func defaultWebSocketFactory() -> WebSocketFactory {
    #if os(Linux)
    return RawWebSocketFactory()
    #else
    return URLSessionWebSocketFactory()
    #endif
}
