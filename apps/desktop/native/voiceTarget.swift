import AppKit
import ApplicationServices
import Carbon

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

// A busy app can briefly return no value. Never switch to a different foreground process.
private func focusedElement(_ app: AXUIElement, _ key: String, pid: pid_t) -> AXUIElement? {
  let deadline = ProcessInfo.processInfo.systemUptime + 0.25
  repeat {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return nil }
    if let value = element(app, key) { return value }
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.025))
  } while ProcessInfo.processInfo.systemUptime < deadline
  return nil
}

private func secure(_ field: AXUIElement) -> Bool {
  attribute(field, kAXRoleAttribute) as? String == kAXSecureTextFieldSubrole
    || attribute(field, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole
    || attribute(field, "AXProtectedContent") as? Bool == true
}

private func webArea(_ field: AXUIElement) -> AXUIElement? {
  var node = field
  for _ in 0..<24 {
    let role = attribute(node, kAXRoleAttribute) as? String
    if role == "AXWebArea" { return node }
    guard role != kAXWindowRole, let parent = element(node, kAXParentAttribute) else { break }
    node = parent
  }
  return nil
}

private struct Target {
  let pid: pid_t
  let app: AXUIElement
  let window: AXUIElement
  let document: AXUIElement?
  let field: AXUIElement

  static func capture() -> Int32 {
    guard AXIsProcessTrusted() else { return -3 }
    guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier,
      pid != getppid(), pid != getpid()
    else { return 0 }
    if IsSecureEventInputEnabled() { return -1 }
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.2)
    // Chromium enables its web accessibility tree when assistive clients query the app role.
    _ = attribute(app, kAXRoleAttribute)
    guard let window = focusedElement(app, kAXFocusedWindowAttribute, pid: pid) else { return 0 }
    var field = element(app, kAXFocusedUIElementAttribute)
    // Chromium can expose just a web area until it builds its accessibility tree.
    let role = field.flatMap { attribute($0, kAXRoleAttribute) as? String }
    if role == nil || role == "AXWebArea" || role == kAXGroupRole {
      if let field, secure(field) { return -1 }
      let activating =
        attribute(app, "AXManualAccessibility") as? Bool != true
        && AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
          == .success
      let deadline = ProcessInfo.processInfo.systemUptime + (activating ? 2.6 : 0.6)
      repeat {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
          let active = element(app, kAXFocusedWindowAttribute), CFEqual(active, window)
        else { return 0 }
        field = element(app, kAXFocusedUIElementAttribute)
        if let field, let role = attribute(field, kAXRoleAttribute) as? String,
          role != "AXWebArea" && role != kAXGroupRole
        {
          break
        }
      } while ProcessInfo.processInfo.systemUptime < deadline
    }
    // GPU-drawn terminals (Warp, Ghostty-based apps) may expose no focused text element at all.
    // Target their focused window instead; delivery still verifies the same app and window. This
    // deliberately applies to any app without a focused element: if the user can type there, paste.
    let resolved = field ?? window
    if secure(resolved) { return -1 }
    let captured = Target(
      pid: pid, app: app, window: window, document: webArea(resolved), field: resolved)
    target = captured
    return captured.validate(delivering: false)
  }

  func validate(delivering: Bool) -> Int32 {
    if IsSecureEventInputEnabled() { return -1 }
    guard attribute(app, kAXFrontmostAttribute) as? Bool != false,
      let current = focusedElement(app, kAXFocusedWindowAttribute, pid: pid),
      CFEqual(current, window)
    else { return 0 }
    let candidate =
      delivering
      ? focusedElement(app, kAXFocusedUIElementAttribute, pid: pid)
      : element(app, kAXFocusedUIElementAttribute)
    if candidate == nil && !(delivering && windowLevel) { return delivering ? 0 : 1 }
    if let focused = candidate {
      if secure(focused) { return -1 }
      if !delivering { return 1 }
      var owner: pid_t = 0
      guard AXUIElementGetPid(focused, &owner) == .success, owner == pid,
        attribute(focused, kAXRoleAttribute) != nil,
        attribute(focused, kAXEnabledAttribute) as? Bool != false,
        attribute(focused, "AXReadOnly") as? Bool != true
      else { return 0 }
      if let document {
        guard let now = webArea(focused), CFEqual(document, now) else { return 0 }
      } else if !CFEqual(focused, field) {
        // A window target only accepts the window itself; a newly focused control is a new target.
        return 0
      }
    }
    let modifiers: CGEventFlags = [.maskCommand, .maskAlternate, .maskControl, .maskShift]
    if !CGEventSource.flagsState(.combinedSessionState).intersection(modifiers).isEmpty {
      return -2
    }
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
      let finalWindow = element(app, kAXFocusedWindowAttribute), CFEqual(finalWindow, window)
    else { return 0 }
    return 1
  }

  /// No accessible text element: likely a terminal, where a newline would run a partial command.
  var windowLevel: Bool { document == nil && CFEqual(field, window) }

  func typeText(_ text: String) -> Int32 {
    guard text.utf16.count <= 2048 else { return -7 }
    guard let role = attribute(field, kAXRoleAttribute) as? String,
      [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(role),
      let chunks = directTextChunks(text)
    else { return -4 }
    for (index, chunk) in chunks.enumerated() {
      // After any typed chunk, report a partial insert so the user can still copy the transcript.
      let fail = { (status: Int32) in index == 0 ? status : -5 }
      let status = validate(delivering: true)
      if status != 1 { return fail(status) }
      guard let active = element(app, kAXFocusedUIElementAttribute),
        CFEqual(active, field)
      else { return fail(0) }
      if secure(active) { return fail(-1) }
      guard waitInput(0) == 0,
        let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
        let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
      else { return fail(0) }
      for event in [down, up] {
        event.flags = []
        event.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
        event.postToPid(pid)
      }
    }
    return 1
  }
}

private var target: Target?
private let pasteboard = VoicePasteboard(.general)
private var directText: String?

@_cdecl("voice_capture")
func capture() -> Int32 { Target.capture() }

@_cdecl("voice_watch")
func watch() -> Int32 { autoreleasepool { target?.validate(delivering: false) ?? 0 } }

@_cdecl("voice_wait_input")
func waitInput(_ milliseconds: UInt32) -> Int32 {
  var fd = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
  let count = poll(&fd, 1, Int32(milliseconds))
  if count < 0 && errno == EINTR { return 0 }
  if count < 0 || fd.revents & Int16(POLLHUP | POLLERR | POLLNVAL) != 0 { return -1 }
  return count
}

@_cdecl("voice_check")
func check() -> Int32 { target?.validate(delivering: true) ?? 0 }

@_cdecl("voice_stage")
func stage(_ bytes: UnsafePointer<UInt8>, _ length: Int) -> Int32 {
  guard CGPreflightPostEventAccess() else { return -3 }
  guard
    let decoded = String(
      bytes: UnsafeBufferPointer(start: bytes, count: length), encoding: .utf8)
  else { return 0 }
  let text = target?.windowLevel == true ? singleLine(decoded) : decoded
  var status: Int32 = 1
  let staged = pasteboard.stage(
    text, unavailable: { directText = text },
    allowed: {
      status = check()
      return status == 1 && waitInput(0) == 0
    })
  if staged || directText != nil { return 1 }
  return status == 1 ? -4 : status
}

@_cdecl("voice_post")
func post() -> Int32 {
  guard let target else { return 0 }
  if let directText { return target.typeText(directText) }
  guard
    let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_V), keyDown: true),
    let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_V), keyDown: false)
  else { return -6 }
  down.flags = .maskCommand
  up.flags = .maskCommand
  let status = check()
  guard status == 1 else { return status }
  guard pasteboard.ownsText, waitInput(0) == 0 else { return 0 }
  down.postToPid(target.pid)
  up.postToPid(target.pid)
  return 1
}

@_cdecl("voice_wait_read")
func waitRead(_ minimum: UInt32, _ maximum: UInt32) -> Int32 {
  if directText != nil {
    // Quartz dispatch is asynchronous; an immediate helper exit can drop the final key events.
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.18))
    return 1
  }
  return pasteboard.waitForRead(minimum: Double(minimum) / 1000, maximum: Double(maximum) / 1000)
    ? 1 : 0
}

@_cdecl("voice_restore")
func restore() -> Int32 {
  directText = nil
  return pasteboard.restore() ? 1 : 0
}

@main
private enum VoiceTarget {
  static func main() { exit(voice_delivery_run()) }
}
