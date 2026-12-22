// Apple only: tell a ScopeManager (or one DeltaClient) when the network path changes or the app returns to the foreground, so it does not
// wait for a backoff timer (DESIGN 25: a phone that was offline sat for minutes before it noticed the network was back).
// Compiled only where Network.framework exists; the Linux build skips it. NOT compiled or run on this machine (no Apple toolchain).
#if canImport(Network)
import Foundation
import Network
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

public final class NetworkNudger {
    private let monitor = NWPathMonitor()
    private let queue = DispatchQueue(label: "deltadb.network")
    private var observers: [NSObjectProtocol] = []
    private var wasSatisfied: Bool?

    /// `nudge` is called when the path becomes satisfied (or changes while satisfied) and when the app becomes active.
    public init(nudge: @escaping () -> Void) {
        monitor.pathUpdateHandler = { [weak self] path in
            let ok = path.status == .satisfied
            let changed = self?.wasSatisfied != ok
            self?.wasSatisfied = ok
            if ok && changed { nudge() }
        }
        monitor.start(queue: queue)
        #if canImport(UIKit)
        let name = UIApplication.didBecomeActiveNotification
        #elseif canImport(AppKit)
        let name = NSApplication.didBecomeActiveNotification
        #endif
        #if canImport(UIKit) || canImport(AppKit)
        observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in nudge() })
        #endif
    }
    public func stop() {
        monitor.cancel()
        for o in observers { NotificationCenter.default.removeObserver(o) }
        observers = []
    }
    deinit { stop() }
}
#endif
