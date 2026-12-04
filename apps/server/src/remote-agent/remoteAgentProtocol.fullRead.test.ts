import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { decodeDelimitedFrame, encodeDelimitedFrame } from "./remoteAgentProtocol.codec.ts";
import { fullReadGoldenFrames } from "./remoteAgentProtocol.fullRead.fixtures.ts";
import { RemoteAgentProtocolDecodeError } from "./remoteAgentProtocol.ts";

const goldenFrames = Object.fromEntries(
  readFileSync(
    new URL("../../../../protocol/remote-agent/v1.golden.frames", import.meta.url),
    "utf8",
  )
    .split("\n")
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((line) => {
      const [name, hex] = line.split("=", 2);
      return [name, Uint8Array.from(hex!.match(/.{2}/g)!.map((byte) => Number.parseInt(byte, 16)))];
    }),
);

describe("remote agent full read protocol (E4b)", () => {
  it("matches the Rust protobuf golden frames", () => {
    for (const [name, frame] of fullReadGoldenFrames) {
      expect(encodeDelimitedFrame(frame), name).toEqual(goldenFrames[name]);
      expect(decodeDelimitedFrame(goldenFrames[name]!), name).toEqual(frame);
    }
  });

  it("refuses a final hash that is not exactly 32 bytes", () => {
    const final = goldenFrames["read_file_response_full_read_final"]!;
    // Cut the last digest byte and fix up both length prefixes.
    const cut = Uint8Array.from(final.subarray(0, final.length - 1));
    const view = new DataView(cut.buffer);
    view.setUint32(0, view.getUint32(0) - 1);
    cut[5] = cut[5]! - 1;
    cut[cut.length - 32] = 31;
    expect(() => decodeDelimitedFrame(cut)).toThrow(RemoteAgentProtocolDecodeError);
  });
});
