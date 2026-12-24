import AppKit

@main
private enum PasteboardTest {
  static func main() {
    precondition(singleLine("ls\n  rm -rf build \r\n\nnext") == "ls rm -rf build next")
    precondition(singleLine("one line") == "one line")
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
    let promised = NSPasteboard.PasteboardType("example.file-promise")
    precondition(board.setData(bytes, forType: promised))
    let before = board.changeCount
    var direct = false
    precondition(!paste.stage("blocked", unavailable: { direct = true }, allowed: { false }))
    precondition(!direct)
    precondition(!paste.stage("type instead", unavailable: { direct = true }, allowed: { true }))
    precondition(direct && board.changeCount == before && board.data(forType: promised) == bytes)
    precondition(paste.restore())
    precondition(board.changeCount == before)
    let emoji = directTextChunks(String(repeating: "a", count: 15) + "😀b")!
    precondition(emoji.map(\.count) == [15, 3])
    precondition(String(utf16CodeUnits: emoji[1], count: 3) == "😀b")
    precondition(directTextChunks(String(repeating: "x", count: 2048))!.count == 128)
    let joined = String(repeating: "a", count: 15) + "👩\u{200D}💻 café"
    precondition(directTextChunks(joined)!.map(\.count) == [15, 10])
    precondition(directTextChunks("line\nbreak") == nil && directTextChunks("tab\there") == nil)
    print(
      "Private pasteboard: multi-item, binary, Unicode, cancellation, unread, ownership and empty passed"
    )
  }
}
