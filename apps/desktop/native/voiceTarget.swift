import AppKit
import ApplicationServices

private func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
  var result: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, key as CFString, &result) == .success else {
    return nil
  }
  return result
}

private func element(_ parent: AXUIElement, _ key: String) -> AXUIElement? {
  guard let value = attribute(parent, key), CFGetTypeID(value) == AXUIElementGetTypeID() else {
    return nil
  }
  return (value as! AXUIElement)
}

private struct Target {
  let pid: pid_t
  let field: AXUIElement
  let window: AXUIElement
  let selection: CFRange

  init?() {
    guard AXIsProcessTrusted(), let process = NSWorkspace.shared.frontmostApplication else {
      return nil
    }
    pid = process.processIdentifier
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.2)
    guard let focused = element(app, kAXFocusedUIElementAttribute) else { return nil }
    if (attribute(focused, kAXSubroleAttribute) as? String) == kAXSecureTextFieldSubrole {
      report("secure")
      exit(0)
    }
    guard let active = element(app, kAXFocusedWindowAttribute),
      let role = attribute(focused, kAXRoleAttribute) as? String,
      [kAXTextAreaRole, kAXTextFieldRole].contains(role),
      let range = attribute(focused, kAXSelectedTextRangeAttribute),
      CFGetTypeID(range) == AXValueGetTypeID()
    else { return nil }
    var selectedRange = CFRange(location: 0, length: 0)
    guard AXValueGetValue(range as! AXValue, .cfRange, &selectedRange),
      selectedRange.location >= 0,
      selectedRange.length >= 0,
      selectedRange.location <= Int.max - selectedRange.length
    else { return nil }
    var focusedPid: pid_t = 0
    var windowPid: pid_t = 0
    guard AXUIElementGetPid(focused, &focusedPid) == .success,
      AXUIElementGetPid(active, &windowPid) == .success,
      focusedPid == pid,
      windowPid == pid,
      NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    else { return nil }
    var writable = DarwinBoolean(false)
    guard
      AXUIElementIsAttributeSettable(focused, kAXSelectedTextAttribute as CFString, &writable)
        == .success,
      writable.boolValue
    else { return nil }
    field = focused
    window = active
    selection = selectedRange
  }

  func matches() -> Bool {
    guard let current = Target() else { return false }
    return current.pid == pid && CFEqual(field, current.field) && CFEqual(window, current.window)
      && selection.location == current.selection.location
      && selection.length == current.selection.length
  }
}

private let maxPayloadBytes = 65536
private let maxFrameBytes = maxPayloadBytes + 4

private func readInput() -> String? {
  var data = Data()
  do {
    while true {
      let remaining = maxFrameBytes - data.count
      guard let chunk = try FileHandle.standardInput.read(upToCount: min(8192, remaining + 1)),
        !chunk.isEmpty
      else { break }
      guard chunk.count <= remaining else { return nil }
      data.append(chunk)
    }
  } catch {
    return nil
  }
  guard data.count >= 4 else { return nil }
  let payloadLength = data.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
  guard payloadLength > 0,
    payloadLength <= UInt32(maxPayloadBytes),
    data.count == 4 + Int(payloadLength)
  else { return nil }
  return String(data: data.dropFirst(4), encoding: .utf8)
}

private func report(_ value: String) {
  FileHandle.standardOutput.write(Data((value + "\n").utf8))
}

guard let target = Target() else {
  report("unavailable")
  exit(0)
}
report("ready-v1")
let timer = Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { _ in
  if !target.matches() {
    report("lost")
    exit(0)
  }
}
DispatchQueue.global().async {
  guard let text = readInput() else { exit(0) }
  DispatchQueue.main.async {
    guard target.matches() else {
      report("lost")
      exit(0)
    }
    let result = AXUIElementSetAttributeValue(
      target.field, kAXSelectedTextAttribute as CFString, text as CFString)
    report(result == .success ? "inserted" : "uncertain")
    exit(0)
  }
}
RunLoop.main.run()
