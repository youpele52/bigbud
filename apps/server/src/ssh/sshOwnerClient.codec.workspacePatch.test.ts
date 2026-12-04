import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { decodeMessage, WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { bytesValue, uintValue } from "./sshOwnerClient.codec.wire.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import {
  readWorkspacePatchOutcome,
  writeWorkspacePatchOperation,
  type WorkspacePatchOperation,
} from "./sshOwnerClient.codec.workspacePatch.ts";

const frames = new Map(
  readFileSync(new URL("../../../../protocol/ssh-owner/v1.golden.frames", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.includes("=") && !line.startsWith("#"))
    .map((line) => line.split("=") as [string, string]),
);
const encode = (operation: WorkspacePatchOperation) => {
  const writer = new WireWriter();
  writeWorkspacePatchOperation(writer, operation);
  return Buffer.from(writer.finish()).toString("hex");
};
// Reply 120's tag and length come right after the correlation fields.
const outcome = (name: string) => {
  const hex = frames.get(name)!;
  const at = hex.indexOf("c207");
  return Buffer.from(hex.slice(at + 6), "hex");
};
const id = Buffer.from("0123456789abcdef0123456789abcdef", "hex");
const at = {
  kind: "workspacePatch",
  workspaceRoot: "/srv/work",
  relativePath: "notes.txt",
} as const;

describe("E4c patch-save owner codec", () => {
  it("encodes exactly the golden request operations", () => {
    const begin = encode({
      ...at,
      step: "begin",
      binding: {
        baseSha256: Buffer.alloc(32, 0xab),
        baseSize: 12,
        resultSha256: Buffer.alloc(32, 0xcd),
        resultSize: 18,
        edits: [{ offset: 6, deleteLength: 0, insertLength: 6 }],
      },
    });
    expect(frames.get("workspace_patch_begin")?.endsWith(begin)).toBe(true);
    const part = encode({
      ...at,
      step: "part",
      uploadId: id,
      offset: 1_048_576,
      data: Buffer.from("there "),
    });
    expect(frames.get("workspace_patch_part")?.endsWith(part)).toBe(true);
    const commit = encode({ ...at, step: "commit", uploadId: id });
    expect(frames.get("workspace_patch_commit")?.endsWith(commit)).toBe(true);
  });

  it("decodes the golden replies", () => {
    expect(readWorkspacePatchOutcome(outcome("workspace_patch_state_committed"))).toEqual({
      kind: "workspacePatchState",
      value: {
        uploadId: Buffer.from(id),
        state: 4,
        received: 6,
        composed: 18,
        refusal: "none",
        resultSha256: "cd".repeat(32),
      },
    });
    expect(readWorkspacePatchOutcome(outcome("workspace_patch_state_conflict"))).toEqual({
      kind: "workspacePatchState",
      value: {
        uploadId: Buffer.from(id),
        state: 5,
        received: 0,
        composed: 0,
        refusal: "conflict",
        currentSha256: "ef".repeat(32),
      },
    });
  });

  it("encodes the exact transfer-stage opt-in and rejects malformed paths", () => {
    const stage = ".bigbud-xfer-0123456789abcdef0123456789abcdef";
    const encoded = encode({
      ...at,
      relativePath: `${stage}/file`,
      step: "status",
      uploadId: id,
      transferStage: true,
    });
    let transferField: number | undefined;
    decodeMessage(Buffer.from(encoded, "hex"), (field, wire, reader) => {
      if (field !== 220) return reader.skip(wire);
      decodeMessage(bytesValue(wire, reader), (inner, innerWire, innerReader) => {
        if (inner === 12) transferField = uintValue(innerWire, innerReader);
        else innerReader.skip(innerWire);
      });
    });
    expect(transferField).toBe(1);
    expect(() =>
      encode({ ...at, relativePath: `${stage}/file`, step: "status", uploadId: id }),
    ).toThrow();
    for (const relativePath of [
      "ordinary/path",
      ".bigbud-xfer-0123456789abcdef0123456789abcdeg/file",
      ".bigbud-other-0123456789abcdef0123456789abcdef/file",
      `${stage}/${stage}/file`,
    ]) {
      expect(() =>
        encode({ ...at, relativePath, step: "status", uploadId: id, transferStage: true }),
      ).toThrow();
    }
  });

  it("refuses unsafe operands before the wire", () => {
    for (const operation of [
      { ...at, workspaceRoot: "srv/work", step: "status", uploadId: id },
      { ...at, relativePath: "../x", step: "status", uploadId: id },
      { ...at, step: "status" },
      { ...at, step: "status", uploadId: new Uint8Array(15) },
      { ...at, step: "begin" },
      { ...at, step: "part", uploadId: id, offset: 0, data: new Uint8Array() },
      { ...at, step: "part", uploadId: id, offset: 0, data: new Uint8Array(48 * 1024 + 1) },
    ] as const)
      expect(() => encode(operation as WorkspacePatchOperation)).toThrow(SshOwnerClientOwnerError);
  });
});
