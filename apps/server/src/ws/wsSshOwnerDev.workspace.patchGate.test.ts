import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { decodeOwnerFrame } from "../ssh/sshOwnerPickerProof.codec.decode.ts";
import { guardedPatchSupported, guardedPreview } from "./wsSshOwnerDev.workspace.guarded.ts";

const preview = {
  relativePath: "a.txt",
  contents: "こんにちは",
  sizeBytes: 15,
  truncated: false,
  sha256: "a".repeat(64),
  textFormat: { encoding: "shift_jis", bom: false, lineEnding: "none", lossless: true },
} as const;

const lane = (supported?: boolean) => ({
  apply: async () => ({}) as never,
  patch: async () => ({}) as never,
  ...(supported === undefined ? {} : { patchSupported: async () => supported }),
});

describe("Direct SSH patch saves only on owners that announce them (review finding 16)", () => {
  it("offers patch saves when the owner announced workspace.patch", async () => {
    const guarded = lane(true);
    const supported = await guardedPatchSupported(guarded);
    expect(supported).toBe(true);
    expect(guardedPreview(preview, guarded, supported).edit).toEqual({
      mode: "guarded",
      maxBytes: 256 * 1024 * 1024,
      patch: true,
    });
  });

  it("keeps an older owner on whole UTF-8 saves (other encodings read only)", async () => {
    const guarded = lane(false);
    const supported = await guardedPatchSupported(guarded);
    expect(supported).toBe(false);
    expect(guardedPreview(preview, guarded, supported).edit).toMatchObject({
      mode: "readOnly",
      reason: "encodingNotSaveable",
    });
    const failing = { ...lane(), patchSupported: async () => Promise.reject(new Error("gone")) };
    expect(await guardedPatchSupported(failing)).toBe(false);
  });

  it("decodes the owner's announced capabilities from HelloAccepted field 14", () => {
    const frames = readFileSync(
      new URL("../../../../protocol/ssh-owner/v1.golden.frames", import.meta.url),
      "utf8",
    );
    const hex = /^hello_accepted_capabilities=([0-9a-f]+)$/m.exec(frames)?.[1];
    expect(hex).toBeDefined();
    const frame = decodeOwnerFrame(Buffer.from(hex!, "hex").subarray(4));
    expect(frame).toMatchObject({ kind: "helloAccepted", capabilities: ["workspace.patch"] });
    const older = /^hello_accepted_multi_target=([0-9a-f]+)$/m.exec(frames)?.[1];
    expect(decodeOwnerFrame(Buffer.from(older!, "hex").subarray(4))).toMatchObject({
      capabilities: [],
    });
  });
});
