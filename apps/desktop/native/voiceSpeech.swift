import AVFAudio
import Foundation
import Speech

private enum Failure: Error {
  case unavailable, audio, invalidCommand
}

@available(macOS 26.0, *)
private func transcribe(_ module: SpeechTranscriber) async throws -> String {
  let input = try FileHandle.standardInput.readToEnd() ?? Data()
  guard !input.isEmpty, input.count <= 9_600_000, input.count % 2 == 0,
    let format = AVAudioFormat(
      commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: false),
    let pcm = AVAudioPCMBuffer(
      pcmFormat: format, frameCapacity: AVAudioFrameCount(input.count / 2)),
    let samples = pcm.int16ChannelData,
    let output = await SpeechAnalyzer.bestAvailableAudioFormat(
      compatibleWith: [module], considering: format)
  else { throw Failure.audio }
  pcm.frameLength = pcm.frameCapacity
  input.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples[0], count: input.count))
  let buffer: AVAudioPCMBuffer
  if output == format {
    buffer = pcm
  } else {
    let count = ceil(Double(pcm.frameLength) * output.sampleRate / format.sampleRate) + 2048
    guard
      let converted = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: AVAudioFrameCount(count)),
      let converter = AVAudioConverter(from: format, to: output)
    else { throw Failure.audio }
    var error: NSError?
    var sent = false
    let result = converter.convert(to: converted, error: &error) { _, status in
      if sent {
        status.pointee = .endOfStream
        return nil
      }
      sent = true
      status.pointee = .haveData
      return pcm
    }
    guard result != .error, converted.frameLength > 0 else { throw Failure.audio }
    buffer = converted
  }
  let analyzer = SpeechAnalyzer(modules: [module])
  let stream = AsyncStream<AnalyzerInput>.makeStream()
  let reader = Task {
    var transcript = ""
    for try await result in module.results { transcript += String(result.text.characters) }
    return transcript
  }
  defer { reader.cancel() }
  try await analyzer.start(inputSequence: stream.stream)
  stream.continuation.yield(AnalyzerInput(buffer: buffer))
  stream.continuation.finish()
  try await analyzer.finalizeAndFinishThroughEndOfInput()
  return try await reader.value
}

@available(macOS 26.0, *)
private func run(_ action: String, _ language: String) async throws -> String {
  guard SpeechTranscriber.isAvailable, language != "auto",
    let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: language))
  else { throw Failure.unavailable }
  let module = SpeechTranscriber(locale: locale, preset: .transcription)
  let status = await AssetInventory.status(forModules: [module])
  guard status != .unsupported else { throw Failure.unavailable }
  switch action {
  case "status": return status == .installed ? "installed" : "available"
  case "install":
    if status != .installed {
      guard let request = try await AssetInventory.assetInstallationRequest(supporting: [module])
      else { throw Failure.unavailable }
      try await request.downloadAndInstall()
    }
    guard await AssetInventory.status(forModules: [module]) == .installed else {
      throw Failure.unavailable
    }
    return "installed"
  case "transcribe":
    guard status == .installed else { throw Failure.unavailable }
    return try await transcribe(module)
  default: throw Failure.invalidCommand
  }
}

if #available(macOS 26.0, *), CommandLine.arguments.count == 3 {
  do {
    let output = try await run(CommandLine.arguments[1], CommandLine.arguments[2])
    FileHandle.standardOutput.write(Data(output.utf8))
  } catch { exit(1) }
} else {
  exit(1)
}
