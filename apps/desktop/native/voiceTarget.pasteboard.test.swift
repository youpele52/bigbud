import AppKit

@main
private enum PasteboardTest {
  static func main() {
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    let paste = VoicePasteboard(board)
    let rich = NSPasteboardItem()
    let opaque = NSPasteboard.PasteboardType("example.binary")
    let bytes = Data([0, 1, 255, 0, 2])
    precondition(rich.setString("original", forType: .string))
    precondition(rich.setData(bytes, forType: opaque))
    let other = NSPasteboardItem()
    precondition(other.setString("second", forType: .string))
    precondition(board.writeObjects([rich, other]))
    precondition(paste.stage("café\nsecond line") { true })
    precondition(paste.ownsText)
    precondition(board.types?.contains(.init("org.nspasteboard.TransientType")) == true)
    precondition(board.string(forType: .string) == "café\nsecond line")
    precondition(paste.waitForRead(minimum: 0, maximum: 0.1))
    precondition(paste.restore())
    let saved = board.pasteboardItems
    precondition(saved?.count == 2)
    precondition(saved?.first?.data(forType: opaque) == bytes)
    precondition(saved?.first?.string(forType: .string) == "original")
    precondition(saved?.last?.string(forType: .string) == "second")
    precondition(!paste.stage("blocked") { false })
    precondition(paste.restore())
    precondition(board.string(forType: .string) == "original\nsecond")
    precondition(paste.stage("unread") { true })
    precondition(!paste.waitForRead(minimum: 0, maximum: 0.01))
    precondition(paste.restore())
    precondition(board.string(forType: .string) == "original\nsecond")
    precondition(
      !paste.stage("blocked") {
        board.clearContents()
        return board.setString("changed during staging", forType: .string)
      })
    precondition(paste.restore())
    precondition(board.string(forType: .string) == "changed during staging")
    precondition(paste.stage("pending") { true })
    let overlapping = VoicePasteboard(board)
    precondition(!overlapping.stage("must not overwrite") { true })
    precondition(overlapping.restore())
    precondition(paste.ownsText)
    board.clearContents()
    precondition(board.setString("newer copy", forType: .string))
    precondition(!paste.ownsText)
    precondition(paste.restore())
    precondition(board.string(forType: .string) == "newer copy")
    board.clearContents()
    precondition(paste.stage("first") { true })
    precondition(paste.restore())
    precondition(board.pasteboardItems?.isEmpty == true)
    print(
      "Private pasteboard: multi-item, binary, Unicode, cancellation, unread, ownership and empty passed"
    )
  }
}
