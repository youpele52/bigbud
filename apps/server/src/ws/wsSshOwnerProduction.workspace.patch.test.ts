import { describe, expect, it } from "vitest";

import { SshOwnerClientOwnerError } from "../ssh/sshOwnerClient.codec.wire.ts";
import type { WorkspacePatchState } from "../ssh/sshOwnerClient.codec.workspacePatch.ts";
import { makeOwnerPatchPort, type OwnerPatchStep } from "./wsSshOwnerProduction.workspace.patch.ts";

const id = new Uint8Array(16).fill(0xab);
const reply = (overrides: Partial<WorkspacePatchState> = {}): WorkspacePatchState => ({
  uploadId: id,
  state: 1,
  received: 0,
  composed: 0,
  refusal: "none",
  ...overrides,
});
const binding = {
  baseSha256: "a".repeat(64),
  baseSize: 3,
  resultSha256: "b".repeat(64),
  resultSize: 4,
  edits: [{ offset: 1, deleteLength: 0, insertLength: 1 }],
};

describe("Direct SSH patch port (E4c)", () => {
  it("sends the binding on begin and maps replies to the driver's states", async () => {
    const sent: OwnerPatchStep[] = [];
    const port = makeOwnerPatchPort({
      run: async (step) => {
        sent.push(step);
        return step.step === "commit"
          ? reply({ state: 4, resultSha256: "b".repeat(64) })
          : reply({
              refusal: step.step === "compose" ? "conflict" : "none",
              currentSha256: "c".repeat(64),
            });
      },
      binding,
    });
    expect(await port.begin(undefined)).toMatchObject({
      uploadId: "ab".repeat(16),
      state: "uploading",
    });
    expect(sent[0]).toMatchObject({ step: "begin", binding: { baseSize: 3, resultSize: 4 } });
    expect(sent[0]!.uploadId).toBeUndefined();
    await port.begin("ab".repeat(16));
    expect(Array.from(sent[1]!.uploadId!)).toEqual(Array.from(id));
    expect(await port.compose("ab".repeat(16))).toMatchObject({
      refusal: "conflict",
      currentSha256: "c".repeat(64),
    });
    expect(await port.commit("ab".repeat(16))).toMatchObject({ state: "committed" });
    expect(port.partBytes).toBe(48 * 1024);
  });

  it("treats a lost connection as resumable and a too-large file as a refusal", async () => {
    const port = makeOwnerPatchPort({
      run: async () => {
        throw new SshOwnerClientOwnerError("workspaceFileTooLarge");
      },
      binding,
    });
    expect(await port.begin(undefined)).toMatchObject({ refusal: "tooLarge" });
    expect(port.isTransient(new SshOwnerClientOwnerError("transportLost"))).toBe(true);
    expect(port.isTransient(new SshOwnerClientOwnerError("targetConnecting"))).toBe(true);
    expect(port.isTransient(new SshOwnerClientOwnerError("workspacePathDenied"))).toBe(false);
    expect(port.isTransient(new Error("other"))).toBe(false);
  });
});
