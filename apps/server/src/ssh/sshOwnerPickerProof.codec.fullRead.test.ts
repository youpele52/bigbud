import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { writeWorkspaceRead } from "./sshOwnerPickerProof.codec.workspace.ts";
import { readWorkspaceFile } from "./sshOwnerPickerProof.codec.workspaceFile.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

const frames = new Map(
  readFileSync(new URL("../../../../protocol/ssh-owner/v1.golden.frames", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.includes("=") && !line.startsWith("#"))
    .map((line) => line.split("=") as [string, string]),
);
const paths = { workspaceRoot: "/fixture/root", relativePath: "data.bin" } as const;
const encode = (read: Parameters<typeof writeWorkspaceRead>[1]["read"]) => {
  const writer = new WireWriter();
  writeWorkspaceRead(writer, { kind: "proofWorkspaceRead", ...paths, read });
  return Buffer.from(writer.finish()).toString("hex");
};
/** The outcome body after its field key and length, from a golden reply frame. */
const body = (name: string) => {
  const hex = frames.get(name)!;
  // After the golden target generation (`1a0104`) comes Reply field 15 (`7a`) and a length.
  const at = hex.indexOf("1a01047a") + 8;
  return Buffer.from(hex.slice(at + 2), "hex");
};

describe("E4b owner full-read codec (v1.proto ProofWorkspaceRead 5 and 6)", () => {
  it("encodes exactly the golden chunk and digest operands", () => {
    expect(
      frames.get("proof_workspace_chunk")?.endsWith(encode({ kind: "chunk", offset: 1_048_576 })),
    ).toBe(true);
    const segment = { kind: "digest", offset: 32 * 1_048_576, length: 32 * 1_048_576 } as const;
    expect(frames.get("proof_workspace_digest")?.endsWith(encode(segment))).toBe(true);
    // Only whole parts: the owner admits offsets that are multiples of 1 MiB.
    expect(() => encode({ kind: "chunk", offset: 7 })).toThrow(PickerProofOwnerError);
    expect(() => encode({ kind: "chunk", offset: -1_048_576 })).toThrow(PickerProofOwnerError);
    // Digest segments: aligned, non-empty and at most 32 MiB per owner step.
    for (const [offset, length] of [
      [7, 1_048_576],
      [0, 0],
      [0, 1_048_577],
      [0, 33 * 1_048_576],
    ] as const)
      expect(() => encode({ kind: "digest", offset, length })).toThrow(PickerProofOwnerError);
  });

  it("decodes the golden part and digest replies with their version", () => {
    const version = {
      sizeBytes: 1_048_578,
      modifiedUnixSeconds: 1_764_288_000,
      changedUnixSeconds: 1_764_288_001,
      inode: 4242,
    };
    expect(readWorkspaceFile(body("proof_workspace_result_chunk"))).toEqual({
      data: Uint8Array.of(0x00, 0xff),
      sizeBytes: 1_048_578,
      truncated: true,
      fileWritable: false,
      folderWritable: true,
      version,
    });
    expect(readWorkspaceFile(body("proof_workspace_result_digest"))).toEqual({
      data: new Uint8Array(),
      sizeBytes: 1_048_578,
      truncated: false,
      sha256: "ab".repeat(32),
      version,
    });
  });
});
