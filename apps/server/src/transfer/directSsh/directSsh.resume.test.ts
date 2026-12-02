import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { makeUploadOwner } from "./directSsh.test-helpers.ts";
import { removeDirectSshUploadStages } from "./upload.recovery.ts";
import { uploadDirectSshFile } from "./upload.ts";

describe("Direct SSH upload recovery", () => {
  it("resumes the same staged upload ID from the owner acknowledged offset", async () => {
    const bytes = Uint8Array.from({ length: 120_000 }, (_, index) => index % 251);
    const mock = makeUploadOwner(bytes);
    const checkpoints: {
      entryIndex: number;
      stagePath: string;
      uploadId: string;
      sourceSize: number;
      sourceSha256: string;
      phase: "claiming" | "uploading";
    }[] = [];
    const recovery = {
      save: async (checkpoint: Omit<(typeof checkpoints)[number], "entryIndex">) => {
        checkpoints.push({ ...checkpoint, entryIndex: 0 });
      },
      clear: vi.fn(async () => undefined),
    };
    const input = {
      executionTargetId: "target",
      workspaceRoot: "/workspace",
      relativePath: "drop/file.bin",
    };
    const source = {
      sizeBytes: bytes.byteLength,
      openChunks: async function* () {
        for (let offset = 0; offset < bytes.byteLength; offset += 48 * 1024) {
          yield bytes.subarray(offset, Math.min(offset + 48 * 1024, bytes.byteLength));
        }
      },
    };
    const paused = new AbortController();
    await expect(
      uploadDirectSshFile(
        mock.owner,
        input,
        source,
        paused.signal,
        () => paused.abort(new Error("Transfer paused by user.")),
        recovery,
      ),
    ).rejects.toThrow("Transfer paused by user.");
    expect(checkpoints.map((checkpoint) => checkpoint.phase)).toEqual(["claiming", "uploading"]);
    expect(mock.steps).toEqual(["begin", "part"]);

    const checkpoint = checkpoints.at(-1)!;
    await uploadDirectSshFile(mock.owner, input, source, undefined, undefined, {
      checkpoint,
      save: recovery.save,
      clear: recovery.clear,
    });
    const begins = mock.requests.filter((request) => request.step === "begin");
    expect(begins).toHaveLength(2);
    expect(begins[1]).toMatchObject({
      relativePath: checkpoint.stagePath,
      uploadId: Buffer.from(checkpoint.uploadId, "hex"),
    });
    expect(mock.requests.filter((request) => request.step === "part")[1]?.offset).toBe(48 * 1024);
    expect(mock.renameWorkspaceEntry).toHaveBeenCalledTimes(2);
    expect(recovery.clear).toHaveBeenCalledOnce();
  });

  it("claims a saved stage after a crash before the first remote create", async () => {
    const bytes = new TextEncoder().encode("first part");
    const mock = makeUploadOwner(bytes);
    const checkpoint = {
      entryIndex: 0,
      stagePath: ".bigbud-xfer-0123456789abcdef0123456789abcdef",
      uploadId: "0123456789abcdef0123456789abcdef",
      sourceSize: bytes.byteLength,
      sourceSha256: createHash("sha256").update(bytes).digest("hex"),
      phase: "claiming" as const,
    };
    const recovery = {
      checkpoint,
      save: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined),
    };
    await uploadDirectSshFile(
      mock.owner,
      { executionTargetId: "target", workspaceRoot: "/workspace", relativePath: "file.txt" },
      {
        sizeBytes: bytes.byteLength,
        openChunks: async function* () {
          yield bytes;
        },
      },
      undefined,
      undefined,
      recovery,
    );
    expect(mock.createSshOwnerWorkspaceFile).toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: checkpoint.stagePath, transferStage: true }),
    );
    expect(mock.requests[0]).toMatchObject({
      step: "begin",
      relativePath: checkpoint.stagePath,
      uploadId: Buffer.from(checkpoint.uploadId, "hex"),
    });
    expect(recovery.save).toHaveBeenCalledWith(expect.objectContaining({ phase: "uploading" }));
    expect(recovery.clear).toHaveBeenCalledOnce();
  });

  it("cleans a saved stage and refuses to publish when resumed source identity changed", async () => {
    const bytes = new TextEncoder().encode("new source");
    const mock = makeUploadOwner(bytes);
    const recovery = {
      checkpoint: {
        entryIndex: 0,
        stagePath: ".bigbud-xfer-0123456789abcdef0123456789abcdef",
        uploadId: "0123456789abcdef0123456789abcdef",
        sourceSize: bytes.byteLength,
        sourceSha256: createHash("sha256").update("old source").digest("hex"),
        phase: "uploading" as const,
      },
      save: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined),
    };
    await expect(
      uploadDirectSshFile(
        mock.owner,
        { executionTargetId: "target", workspaceRoot: "/workspace", relativePath: "file.bin" },
        {
          sizeBytes: bytes.byteLength,
          openChunks: async function* () {
            yield bytes;
          },
        },
        undefined,
        undefined,
        recovery,
      ),
    ).rejects.toMatchObject({ code: "DIRECT_SSH_SOURCE_CHANGED" });
    expect(mock.renameWorkspaceEntry).not.toHaveBeenCalled();
    expect(mock.deleteSshOwnerWorkspaceEntry).toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: recovery.checkpoint.stagePath, transferStage: true }),
    );
    expect(recovery.clear).toHaveBeenCalledOnce();
  });

  it("retains the checkpoint when remote stage deletion cannot be confirmed", async () => {
    const bytes = new TextEncoder().encode("new source");
    const mock = makeUploadOwner(bytes);
    mock.deleteSshOwnerWorkspaceEntry.mockImplementation(async () => {
      throw new Error("owner disconnected");
    });
    const recovery = {
      checkpoint: {
        entryIndex: 0,
        stagePath: ".bigbud-xfer-0123456789abcdef0123456789abcdef",
        uploadId: "0123456789abcdef0123456789abcdef",
        sourceSize: bytes.byteLength,
        sourceSha256: createHash("sha256").update("old source").digest("hex"),
        phase: "uploading" as const,
      },
      save: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined),
    };
    await expect(
      uploadDirectSshFile(
        mock.owner,
        { executionTargetId: "target", workspaceRoot: "/workspace", relativePath: "file.bin" },
        {
          sizeBytes: bytes.byteLength,
          openChunks: async function* () {
            yield bytes;
          },
        },
        undefined,
        undefined,
        recovery,
      ),
    ).rejects.toMatchObject({ code: "DIRECT_SSH_SOURCE_CHANGED" });
    expect(mock.deleteSshOwnerWorkspaceEntry).toHaveBeenCalledOnce();
    expect(recovery.clear).not.toHaveBeenCalled();
  });

  it("cancels only the indexed file stage or its unique folder stage root", async () => {
    const workspacePatch = vi.fn(
      async (_request: {
        readonly relativePath: string;
        readonly step: string;
        readonly transferStage?: boolean;
      }) => ({
        uploadId: new Uint8Array(16),
        state: 5,
        received: 0,
        composed: 0,
        refusal: "none" as const,
      }),
    );
    const deleteSshOwnerWorkspaceEntry = vi.fn(
      async (_request: {
        readonly relativePath: string;
        readonly expectedDirectory: boolean;
        readonly transferStage?: boolean;
      }) => "deleted" as const,
    );
    const stageOwner = {
      workspacePatch,
      deleteSshOwnerWorkspaceEntry,
    } as unknown as SshOwnerClientWorkspaceClient;
    await removeDirectSshUploadStages(stageOwner, "target", "/workspace", [
      {
        entryIndex: 0,
        stagePath: "drop/.bigbud-xfer-0123456789abcdef0123456789abcdef",
        uploadId: "0".repeat(32),
        sourceSize: 1,
        sourceSha256: "a".repeat(64),
        phase: "uploading" as const,
      },
      {
        entryIndex: 1,
        stagePath:
          "drop/.bigbud-xfer-fedcba9876543210fedcba9876543210/sub/.xfer-part-0123456789abcdef01234567",
        uploadId: "1".repeat(32),
        sourceSize: 2,
        sourceSha256: "b".repeat(64),
        phase: "uploading" as const,
      },
    ]);
    expect(workspacePatch.mock.calls.map(([request]) => request)).toEqual([
      expect.objectContaining({
        relativePath: "drop/.bigbud-xfer-0123456789abcdef0123456789abcdef",
        step: "abort",
        transferStage: true,
      }),
      expect.objectContaining({
        relativePath:
          "drop/.bigbud-xfer-fedcba9876543210fedcba9876543210/sub/.xfer-part-0123456789abcdef01234567",
        step: "abort",
        transferStage: true,
      }),
    ]);
    expect(deleteSshOwnerWorkspaceEntry.mock.calls.map(([request]) => request)).toEqual([
      expect.objectContaining({
        relativePath: "drop/.bigbud-xfer-0123456789abcdef0123456789abcdef",
        expectedDirectory: false,
      }),
      expect.objectContaining({
        relativePath: "drop/.bigbud-xfer-fedcba9876543210fedcba9876543210",
        expectedDirectory: true,
      }),
    ]);
  });
});
