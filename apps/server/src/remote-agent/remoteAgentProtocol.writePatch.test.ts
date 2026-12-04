import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { decodeDelimitedFrame, encodeDelimitedFrame } from "./remoteAgentProtocol.codec.ts";
import { WRITE_PATCH_GOLDEN_FRAMES } from "./remoteAgentProtocol.writePatch.fixtures.ts";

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

describe("remote agent patch-save protocol (E4c)", () => {
  it("matches the Rust protobuf golden frames", () => {
    for (const [name, frame] of WRITE_PATCH_GOLDEN_FRAMES) {
      expect(goldenFrames[name], name).toBeDefined();
      expect(encodeDelimitedFrame(frame)).toEqual(goldenFrames[name]);
      expect(decodeDelimitedFrame(goldenFrames[name]!)).toEqual(frame);
    }
  });
});
