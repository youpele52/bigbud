import { createHash } from "node:crypto";

import { vi } from "vitest";

import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";

export function makeUploadOwner(bytes: Uint8Array) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  const steps: string[] = [];
  const requests: {
    step: string;
    transferStage?: boolean;
    offset?: number;
    data?: Uint8Array;
    relativePath?: string;
    uploadId?: Uint8Array;
  }[] = [];
  let received = 0;
  let generatedUploadIdByte = 0;
  const workspacePatch = vi.fn(
    async (input: {
      step: string;
      transferStage?: boolean;
      offset?: number;
      data?: Uint8Array;
      relativePath?: string;
      uploadId?: Uint8Array;
    }) => {
      requests.push(input);
      steps.push(input.step);
      const uploadId =
        input.uploadId ??
        (input.step === "begin"
          ? Uint8Array.from({ length: 16 }, () => ++generatedUploadIdByte)
          : new Uint8Array(16));
      if (input.step === "begin")
        return { uploadId, state: 1, received, composed: 0, refusal: "none" };
      if (input.step === "part") {
        received = (input.offset ?? 0) + (input.data?.byteLength ?? 0);
        return {
          uploadId,
          state: 1,
          received,
          composed: 0,
          refusal: "none",
        };
      }
      if (input.step === "compose")
        return {
          uploadId,
          state: 3,
          received: bytes.byteLength,
          composed: bytes.byteLength,
          refusal: "none",
        };
      if (input.step === "commit")
        return {
          uploadId,
          state: 4,
          received: bytes.byteLength,
          composed: bytes.byteLength,
          refusal: "none",
          resultSha256: digest,
        };
      return { uploadId, state: 5, received: 0, composed: 0, refusal: "none" };
    },
  );
  const renameWorkspaceEntry = vi
    .fn()
    .mockResolvedValueOnce("alreadyExists" as const)
    .mockResolvedValueOnce("done" as const);
  const deleteSshOwnerWorkspaceEntry = vi.fn(async () => "deleted" as const);
  const createSshOwnerWorkspaceFile = vi.fn(async () => "created" as const);
  const workspaceEntryInfo = vi.fn(async () => ({ kind: "missing" as const }));
  return {
    owner: {
      createSshOwnerWorkspaceFile,
      workspacePatch,
      renameWorkspaceEntry,
      deleteSshOwnerWorkspaceEntry,
      workspaceEntryInfo,
    } as unknown as SshOwnerClientWorkspaceClient,
    steps,
    requests,
    createSshOwnerWorkspaceFile,
    renameWorkspaceEntry,
    deleteSshOwnerWorkspaceEntry,
    workspaceEntryInfo,
  };
}
