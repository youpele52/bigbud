import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { DirectSshUploadCheckpoint } from "../transferJournal.directSshUpload.ts";
import { openDirectSshDownload } from "./download.ts";
import { assertDirectSshFileSize, DIRECT_SSH_MAX_FILE_BYTES } from "./errors.ts";
import {
  enabled,
  noSha256sum,
  runNativeTests,
  sha256,
} from "./transfer.directSsh.native.fixture.ts";
import { listDirectSshTree } from "./tree.ts";
import { uploadDirectSshFile } from "./upload.ts";

describe("Direct SSH production-owner transfer qualification", () => {
  it.skipIf(!enabled)(
    "uploads and downloads a file, applies U1 collision naming, and hides private stages",
    async () => {
      await runNativeTests(async (owner, { root, targetId }) => {
        const relativePath = `m4-${randomBytes(8).toString("hex")}.txt`;
        const input = { executionTargetId: targetId, workspaceRoot: root, relativePath };
        const bytes = Buffer.from("Direct SSH native transfer payload\n");
        await owner.createSshOwnerWorkspaceFile({ ...input, contents: bytes });
        const first = await uploadDirectSshFile(owner, input, {
          sizeBytes: bytes.length,
          openChunks: async function* () {
            yield bytes;
          },
        });
        expect(first.relativePath).toBe(relativePath.replace(/\.txt$/u, " (2).txt"));
        expect(first.sha256).toBe(sha256(bytes));
        const collision = await uploadDirectSshFile(owner, input, {
          sizeBytes: bytes.length,
          openChunks: async function* () {
            yield bytes;
          },
        });
        expect(collision.relativePath).toBe(relativePath.replace(/\.txt$/u, " (3).txt"));
        const download = await openDirectSshDownload(owner, {
          executionTargetId: targetId,
          workspaceRoot: root,
          relativePath: collision.relativePath,
        });
        const downloaded: Uint8Array[] = [];
        for await (const chunk of download.chunks) downloaded.push(chunk);
        expect(Buffer.concat(downloaded)).toEqual(bytes);
        const markerPath = `.bigbud-xfer-${randomBytes(16).toString("hex")}`;
        await owner.createSshOwnerWorkspaceFile({
          executionTargetId: targetId,
          workspaceRoot: root,
          relativePath: markerPath,
          contents: new Uint8Array(),
          transferStage: true,
        });
        const listed = await listDirectSshTree(owner, targetId, root, "");
        expect(listed.some((entry) => entry.relativePath.startsWith(".bigbud-xfer-"))).toBe(false);
        for (const path of [relativePath, first.relativePath, collision.relativePath]) {
          await owner.deleteSshOwnerWorkspaceEntry({
            executionTargetId: targetId,
            workspaceRoot: root,
            relativePath: path,
            expectedDirectory: false,
          });
        }
        await owner.deleteSshOwnerWorkspaceEntry({
          executionTargetId: targetId,
          workspaceRoot: root,
          relativePath: markerPath,
          expectedDirectory: false,
          transferStage: true,
        });
      });
    },
    240_000,
  );

  it.skipIf(!enabled)(
    "resumes a partial upload with the same upload ID and removes a cancelled stage",
    async () => {
      await runNativeTests(async (owner, { root, targetId }) => {
        const relativePath = `m4-resume-${randomBytes(8).toString("hex")}.bin`;
        const bytes = Buffer.from(Array.from({ length: 130_000 }, (_, i) => i % 251));
        let checkpoint: DirectSshUploadCheckpoint | undefined;
        const recoveryEvents: string[] = [];
        const input = { executionTargetId: targetId, workspaceRoot: root, relativePath };
        const recovery = {
          save: async (value: Omit<DirectSshUploadCheckpoint, "entryIndex">) => {
            recoveryEvents.push(`save:${value.phase}`);
            checkpoint = { ...value, entryIndex: 0 };
          },
          clear: async () => {
            recoveryEvents.push("clear");
            checkpoint = undefined;
          },
        };
        const controller = new AbortController();
        let sourcePass = 0;
        await expect(
          uploadDirectSshFile(
            owner,
            input,
            {
              sizeBytes: bytes.length,
              openChunks: async function* () {
                sourcePass++;
                yield bytes.subarray(0, 48 * 1024);
                if (sourcePass > 1) controller.abort(new Error("pause"));
                yield bytes.subarray(48 * 1024);
              },
            },
            controller.signal,
            undefined,
            recovery,
          ),
        ).rejects.toThrow();
        if (!checkpoint)
          throw new Error(`Checkpoint missing after pause (${recoveryEvents.join(",")}).`);
        const savedCheckpoint = checkpoint;
        expect(savedCheckpoint.uploadId).toMatch(/^[0-9a-f]{32}$/u);
        await uploadDirectSshFile(
          owner,
          input,
          {
            sizeBytes: bytes.length,
            openChunks: async function* () {
              yield bytes;
            },
          },
          undefined,
          undefined,
          { ...recovery, checkpoint: savedCheckpoint },
        );
        expect(await owner.workspaceEntryInfo({ ...input, relativePath })).toMatchObject({
          kind: "file",
          size: bytes.length,
        });
        await owner.deleteSshOwnerWorkspaceEntry({ ...input, expectedDirectory: false });

        const cancelPath = `m4-cancel-${randomBytes(8).toString("hex")}.bin`;
        const cancel = new AbortController();
        const cancellationRecovery = { save: async () => undefined, clear: async () => undefined };
        await expect(
          uploadDirectSshFile(
            owner,
            { ...input, relativePath: cancelPath },
            {
              sizeBytes: bytes.length,
              openChunks: async function* () {
                yield bytes.subarray(0, 48 * 1024);
                cancel.abort(new Error("cancelled by user"));
                yield bytes.subarray(48 * 1024);
              },
            },
            cancel.signal,
            undefined,
            cancellationRecovery,
          ),
        ).rejects.toThrow("cancelled by user");
        expect((await owner.workspaceEntryInfo({ ...input, relativePath: cancelPath })).kind).toBe(
          "missing",
        );
      });
    },
    240_000,
  );

  it("refuses files larger than 256 MiB with the agent-install remedy", () => {
    expect(() => assertDirectSshFileSize("large.bin", DIRECT_SSH_MAX_FILE_BYTES + 1)).toThrow(
      expect.objectContaining({ code: "DIRECT_SSH_TOO_LARGE" }),
    );
    try {
      assertDirectSshFileSize("large.bin", DIRECT_SSH_MAX_FILE_BYTES + 1);
    } catch (error) {
      expect(String(error)).toContain("Install the bigbud agent");
      return;
    }
    throw new Error("Expected a file over 256 MiB to be refused.");
  });

  it.skipIf(!enabled || !noSha256sum)(
    "offers the agent remedy when the target lacks sha256sum",
    async () => {
      await runNativeTests(async (owner, { root, targetId }) => {
        const bytes = Buffer.from("host tool probe");
        await expect(
          uploadDirectSshFile(
            owner,
            {
              executionTargetId: targetId,
              workspaceRoot: root,
              relativePath: `m4-tools-${randomBytes(8).toString("hex")}.txt`,
            },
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
    },
    240_000,
  );
});
