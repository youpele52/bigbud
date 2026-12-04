import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import {
  DirectSshTransferError,
  assertDirectSshFileSize,
  isDirectSshInternalName,
} from "./errors.ts";
import { listDirectSshTree } from "./tree.ts";
import { makeUploadOwner } from "./directSsh.test-helpers.ts";
import { makeDirectSshUploadId } from "./upload.checkpoint.ts";
import { uploadDirectSshFile } from "./upload.ts";

const owner = {
  listSshOwnerWorkspaceDirectory: vi.fn(async ({ relativeDir }: { relativeDir: string }) => ({
    truncated: false,
    entries:
      relativeDir === "root"
        ? [
            { name: "sub", directory: true },
            { name: ".bigbud-xfer-secret", directory: false },
            { name: ".xfer-root-0123456789abcdef01234567", directory: false },
            { name: "ordinary", directory: false },
          ]
        : [{ name: "nested", directory: false }],
  })),
} as unknown as SshOwnerClientWorkspaceClient;

describe("Direct SSH transfer helpers", () => {
  it("refuses files over the direct route limit with the agent remedy", () => {
    expect(() => assertDirectSshFileSize("large.bin", 256 * 1024 * 1024 + 1)).toThrow(
      expect.objectContaining({ code: "DIRECT_SSH_TOO_LARGE" }),
    );
    try {
      assertDirectSshFileSize("large.bin", 256 * 1024 * 1024 + 1);
    } catch (error) {
      expect(error).toBeInstanceOf(DirectSshTransferError);
      expect((error as Error).message).toContain("Install the bigbud agent");
    }
  });

  it("hides internal stage names and recursively lists visible paths", async () => {
    const entries = await listDirectSshTree(owner, "target", "/workspace", "root");
    expect(entries).toEqual([
      { relativePath: "root/sub", directory: true },
      { relativePath: "root/ordinary", directory: false },
      { relativePath: "root/sub/nested", directory: false },
    ]);
    expect(isDirectSshInternalName(".bigbud-xfer-stage")).toBe(true);
    expect(isDirectSshInternalName(".xfer-root-marker")).toBe(true);
    expect(isDirectSshInternalName("regular-file")).toBe(false);
  });

  it("matches the Rust owner upload-ID binding digest", () => {
    const uploadId = makeDirectSshUploadId(
      "/workspace",
      ".bigbud-xfer-00000000000000000000000000000000",
      3,
      createHash("sha256").update("abc").digest("hex"),
    );
    expect(uploadId).toHaveLength(16);
    expect(Buffer.from(uploadId).toString("hex").slice(16)).toBe("19ffc1c9a0f47eb9");
  });

  it("creates a private stage, patches it, then publishes with U1 no-replace naming", async () => {
    const bytes = new TextEncoder().encode("direct ssh payload");
    const mock = makeUploadOwner(bytes);
    const result = await uploadDirectSshFile(
      mock.owner,
      {
        executionTargetId: "target",
        workspaceRoot: "/workspace",
        relativePath: "drop/file.txt",
      },
      {
        sizeBytes: bytes.byteLength,
        openChunks: () =>
          (async function* () {
            yield bytes;
          })(),
      },
    );
    expect(mock.steps).toEqual(["begin", "part", "compose", "commit"]);
    expect(result).toEqual({
      relativePath: "drop/file (2).txt",
      renamed: true,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    expect(mock.createSshOwnerWorkspaceFile).toHaveBeenCalledWith(
      expect.objectContaining({
        transferStage: true,
        relativePath: expect.stringMatching(/(?:^|\/)\.bigbud-xfer-[0-9a-f]{32}$/),
      }),
    );
    expect(mock.requests.every((request) => request.transferStage)).toBe(true);
    expect(mock.renameWorkspaceEntry.mock.calls[0]?.[0]).not.toHaveProperty("transferStage");
    expect(mock.renameWorkspaceEntry).toHaveBeenCalledTimes(2);
    expect(mock.deleteSshOwnerWorkspaceEntry).not.toHaveBeenCalled();
  });

  it("recovers a stage nested by the destination-directory rename race and reports its path", async () => {
    const bytes = new TextEncoder().encode("race payload");
    const mock = makeUploadOwner(bytes);
    mock.renameWorkspaceEntry.mockReset();
    mock.renameWorkspaceEntry.mockResolvedValueOnce("done").mockResolvedValueOnce("done");
    mock.workspaceEntryInfo
      .mockResolvedValueOnce({ kind: "directory" } as never)
      .mockResolvedValueOnce({ kind: "file", size: 0 } as never)
      .mockResolvedValueOnce({ kind: "file", size: bytes.byteLength } as never)
      .mockResolvedValue({ kind: "missing" } as never);

    const result = await uploadDirectSshFile(
      mock.owner,
      { executionTargetId: "target", workspaceRoot: "/workspace", relativePath: "drop/file.txt" },
      {
        sizeBytes: bytes.byteLength,
        openChunks: async function* () {
          yield bytes;
        },
      },
    );

    expect(mock.renameWorkspaceEntry.mock.calls.map(([request]) => request)).toEqual([
      expect.objectContaining({ destinationPath: "drop/file.txt" }),
      expect.objectContaining({
        relativePath: expect.stringMatching(/drop\/file\.txt\/\.bigbud-xfer-[0-9a-f]{32}$/),
        destinationPath: "drop/file (2).txt",
      }),
    ]);
    expect(result.relativePath).toBe("drop/file (2).txt");
    expect(result.warning).toMatchObject({
      code: "DIRECT_SSH_NEST_RACE",
      entryPath: expect.stringMatching(/drop\/file\.txt\/\.bigbud-xfer-[0-9a-f]{32}$/),
    });
    expect(result.warning?.message).toContain("drop/file.txt/.bigbud-xfer-");
  });

  it("gives the install-agent remedy when owner SHA-256 tools are unavailable", async () => {
    const bytes = new TextEncoder().encode("payload");
    const owner = {
      createSshOwnerWorkspaceFile: vi.fn(async () => "created" as const),
      workspacePatch: vi.fn(async () => ({
        uploadId: new Uint8Array(),
        state: 0,
        received: 0,
        composed: 0,
        refusal: "hostToolUnavailable" as const,
      })),
      deleteSshOwnerWorkspaceEntry: vi.fn(async () => "deleted" as const),
    } as unknown as SshOwnerClientWorkspaceClient;
    await expect(
      uploadDirectSshFile(
        owner,
        { executionTargetId: "target", workspaceRoot: "/workspace", relativePath: "file.txt" },
        {
          sizeBytes: bytes.length,
          openChunks: async function* () {
            yield bytes;
          },
        },
      ),
    ).rejects.toMatchObject({
      code: "DIRECT_SSH_HOST_TOOLS",
      message: expect.stringContaining("Install the bigbud agent"),
    });
  });

  it("cancels an active upload and removes its private stage", async () => {
    const bytes = new TextEncoder().encode("cancel payload");
    const mock = makeUploadOwner(bytes);
    const controller = new AbortController();
    await expect(
      uploadDirectSshFile(
        mock.owner,
        { executionTargetId: "target", workspaceRoot: "/workspace", relativePath: "cancel.txt" },
        {
          sizeBytes: bytes.byteLength,
          openChunks: async function* () {
            yield bytes;
          },
        },
        controller.signal,
        () => controller.abort(new Error("Transfer cancelled by user.")),
      ),
    ).rejects.toThrow("Transfer cancelled by user.");
    expect(mock.steps).toContain("abort");
    expect(mock.deleteSshOwnerWorkspaceEntry).toHaveBeenCalledWith(
      expect.objectContaining({ expectedDirectory: false, transferStage: true }),
    );
    expect(mock.renameWorkspaceEntry).not.toHaveBeenCalled();
  });

  it("aborts patch and removes the private stage when source bytes change", async () => {
    const expected = new TextEncoder().encode("same");
    const changed = new TextEncoder().encode("diff");
    const mock = makeUploadOwner(expected);
    let pass = 0;
    await expect(
      uploadDirectSshFile(
        mock.owner,
        {
          executionTargetId: "target",
          workspaceRoot: "/workspace",
          relativePath: "file.txt",
        },
        {
          sizeBytes: expected.byteLength,
          openChunks: () => {
            pass += 1;
            return (async function* () {
              yield pass === 1 ? expected : changed;
            })();
          },
        },
      ),
    ).rejects.toMatchObject({ code: "DIRECT_SSH_SOURCE_CHANGED" });
    expect(mock.steps).toContain("abort");
    expect(mock.deleteSshOwnerWorkspaceEntry).toHaveBeenCalledOnce();
    expect(mock.renameWorkspaceEntry).not.toHaveBeenCalled();
  });
});
