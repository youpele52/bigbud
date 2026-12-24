import { describe, it, expect } from "vitest";
import { VoiceFrames, encodeVoiceFrame } from "./protocol";
import { parsePreferences } from "./preferences";

describe("voice transport", () => {
  it("matches the native protobuf hello envelope", () => {
    const payload = Buffer.from('{"type":"hello","version":1}');
    expect(encodeVoiceFrame({ type: "hello", version: 1 })).toEqual(
      Buffer.concat([Buffer.from([30, 0, 0, 0, 10, 28]), payload]),
    );
  });
  it("decodes split and coalesced frames with multibyte sizes", () => {
    const expected = [
      { type: "partial", stable: "é".repeat(17000) },
      { type: "final", text: "bonjour" },
    ];
    const bytes = Buffer.concat(expected.map(encodeVoiceFrame));
    const frames = new VoiceFrames();
    const events: unknown[] = [];
    for (let i = 0; i < bytes.length; i += 7)
      frames.push(bytes.subarray(i, i + 7), (e) => events.push(e));
    expect(events).toEqual(expected);
  });
  it("rejects invalid lengths, malformed payloads and oversized requests", () => {
    for (const frame of [
      [0, 0, 0, 0],
      [1, 0, 16, 0],
      [3, 0, 0, 0, 10, 1, 255],
      [3, 0, 0, 0, 11, 1, 0],
    ])
      expect(() => new VoiceFrames().push(Buffer.from(frame), () => {})).toThrow();
    expect(() => encodeVoiceFrame({ type: "x".repeat(1024 * 1024) })).toThrow();
  });
  it("rejects unapproved settings or unmodified shortcuts", () => {
    for (const input of [
      { shortcut: "V" },
      { model: "../../voice" },
      { enabled: 1 },
      { cleanup: "model" },
      { root: "/tmp" },
    ])
      expect(() => parsePreferences(input)).toThrow();
    expect(parsePreferences({ shortcut: "Alt+V", cleanup: "local" })).toEqual({
      shortcut: "Alt+V",
      cleanup: "local",
    });
  });
});
