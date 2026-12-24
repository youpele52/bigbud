import Foundation

private final class Listener: ProbeListener, @unchecked Sendable {
  private let lock = NSLock()
  private var received: [UInt32] = []

  func ready(revision: UInt32) {
    lock.withLock { received.append(revision) }
  }

  func verify() {
    precondition(lock.withLock { received == [1] })
  }
}

@main
struct ProbeSmoke {
  static func main() throws {
    let probe = GatewayProbe()
    let listener = Listener()
    try probe.check(listener: listener)
    try probe.shutdown()
    try probe.shutdown()
    do {
      try probe.check(listener: listener)
      fatalError("closed probe accepted a callback")
    } catch ProbeError.Closed {
      listener.verify()
    }
  }
}
