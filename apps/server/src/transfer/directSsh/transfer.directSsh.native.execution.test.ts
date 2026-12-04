import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { DirectSshUploadCheckpoint } from "../transferJournal.directSshUpload.ts";
import { executionCallbacks, snapshot } from "./execution.folderResume.integration.test-helpers.ts";
import { makeResolvedTransferSpec } from "../transferResolvedSpec.ts";
import { enabled, runNativeTests } from "./transfer.directSsh.native.fixture.ts";

describe("Direct SSH production-owner execution qualification", () => {
  it.skipIf(!enabled)(
    "uploads a nested folder through production-owner execution",
    async () => {
      await runNativeTests(async (owner, { root, targetId, runExecution }) => {
        const localRoot = await mkdtemp(join(tmpdir(), "bigbud-direct-ssh-folder-"));
        const source = join(localRoot, "bundle");
        const remoteParent = `m4-folder-${randomBytes(8).toString("hex")}`;
        const remoteFolder = `${remoteParent}/bundle`;
        await mkdir(join(source, "nested"), { recursive: true });
        await mkdir(join(source, "empty"));
        await writeFile(join(source, "nested", "payload.txt"), "folder payload\n");
        await owner.createSshOwnerWorkspaceDirectory({
          executionTargetId: targetId,
          workspaceRoot: root,
          relativePath: remoteParent,
        });
        const transferId = randomBytes(16).toString("hex");
        const spec = makeResolvedTransferSpec({
          transferId,
          direction: "upload",
          kind: "directSsh",
          sources: [{ kind: "local", paths: [source] }],
          destination: {
            kind: "workspace",
            executionTargetId: targetId,
            workspaceRoot: root,
            relativePaths: [remoteParent],
          },
          placement: "tree",
        });
        try {
          await runExecution({
            spec,
            resume: false,
            callbacks: executionCallbacks(transferId, new Map()),
          });
          expect(
            await owner.workspaceEntryInfo({
              executionTargetId: targetId,
              workspaceRoot: root,
              relativePath: `${remoteFolder}/nested/payload.txt`,
            }),
          ).toMatchObject({ kind: "file" });
          expect(
            await owner.workspaceEntryInfo({
              executionTargetId: targetId,
              workspaceRoot: root,
              relativePath: `${remoteFolder}/empty`,
            }),
          ).toMatchObject({ kind: "directory" });
          const read = await owner.readSshOwnerWorkspaceFile({
            executionTargetId: targetId,
            workspaceRoot: root,
            relativePath: `${remoteFolder}/nested/payload.txt`,
            kind: "range",
            offset: 0,
            maxBytes: Buffer.byteLength("folder payload\n"),
          });
          expect(Buffer.from(read.data).toString()).toBe("folder payload\n");
        } finally {
          await owner
            .deleteSshOwnerWorkspaceEntry({
              executionTargetId: targetId,
              workspaceRoot: root,
              relativePath: remoteFolder,
              expectedDirectory: true,
            })
            .catch(() => undefined);
          await owner
            .deleteSshOwnerWorkspaceEntry({
              executionTargetId: targetId,
              workspaceRoot: root,
              relativePath: remoteParent,
              expectedDirectory: true,
            })
            .catch(() => undefined);
          await rm(localRoot, { recursive: true, force: true });
        }
      });
    },
    240_000,
  );

  it.skipIf(!enabled)(
    "resumes a staged upload after the production owner process restarts",
    async () => {
      const localRoot = await mkdtemp(join(tmpdir(), "bigbud-direct-ssh-owner-restart-"));
      const sourceName = `payload-${randomBytes(8).toString("hex")}.bin`;
      const sourcePath = join(localRoot, sourceName);
      const bytes = Buffer.from(Array.from({ length: 140_000 }, (_, index) => index % 251));
      const remoteParent = `m4-owner-restart-${randomBytes(8).toString("hex")}`;
      const transferId = randomBytes(16).toString("hex");
      const recovery = new Map<number, DirectSshUploadCheckpoint>();
      let checkpoint: DirectSshUploadCheckpoint | undefined;
      let remoteDirectoryCreated = false;
      await writeFile(sourcePath, bytes);
      try {
        await runNativeTests(async (owner, { root, targetId, runExecution }) => {
          // Rebind the spec to the actual fixture target; the first owner process
          // is shut down by runNativeTests before the second invocation starts.
          const boundSpec = makeResolvedTransferSpec({
            transferId,
            direction: "upload",
            kind: "directSsh",
            sources: [{ kind: "local", paths: [sourcePath] }],
            destination: {
              kind: "workspace",
              executionTargetId: targetId,
              workspaceRoot: root,
              relativePaths: [remoteParent],
            },
            placement: "tree",
          });
          await owner.createSshOwnerWorkspaceDirectory({
            executionTargetId: targetId,
            workspaceRoot: root,
            relativePath: remoteParent,
          });
          remoteDirectoryCreated = true;
          let interrupted = false;
          await expect(
            runExecution({
              spec: boundSpec,
              resume: false,
              callbacks: executionCallbacks(transferId, recovery, (progress) => {
                if (!interrupted && progress.bytesDone > 0) {
                  interrupted = true;
                  throw new Error("simulate owner process restart");
                }
              }),
            }),
          ).rejects.toThrow("simulate owner process restart");
          checkpoint = recovery.get(0);
          expect(checkpoint?.uploadId).toMatch(/^[0-9a-f]{32}$/u);
          expect(
            await owner.workspaceEntryInfo({
              executionTargetId: targetId,
              workspaceRoot: root,
              relativePath: checkpoint!.stagePath,
            }),
          ).toMatchObject({ kind: "file" });
        });

        await runNativeTests(async (owner, { root, targetId, runExecution, uploadBeginIds }) => {
          const boundSpec = makeResolvedTransferSpec({
            transferId,
            direction: "upload",
            kind: "directSsh",
            sources: [{ kind: "local", paths: [sourcePath] }],
            destination: {
              kind: "workspace",
              executionTargetId: targetId,
              workspaceRoot: root,
              relativePaths: [remoteParent],
            },
            placement: "tree",
          });
          try {
            await runExecution({
              spec: boundSpec,
              resume: true,
              initialSnapshot: snapshot(transferId),
              callbacks: executionCallbacks(transferId, recovery),
            });
            expect(uploadBeginIds).toHaveLength(1);
            expect(uploadBeginIds[0]).toBe(checkpoint?.uploadId);
            expect(
              await owner.workspaceEntryInfo({
                executionTargetId: targetId,
                workspaceRoot: root,
                relativePath: `${remoteParent}/${sourceName}`,
              }),
            ).toMatchObject({ kind: "file", size: bytes.length });
            expect(recovery.size).toBe(0);
          } finally {
            await owner
              .deleteSshOwnerWorkspaceEntry({
                executionTargetId: targetId,
                workspaceRoot: root,
                relativePath: remoteParent,
                expectedDirectory: true,
              })
              .catch(() => undefined);
            remoteDirectoryCreated = false;
          }
        });
      } finally {
        if (remoteDirectoryCreated) {
          await runNativeTests(async (owner, { root, targetId }) => {
            await owner
              .deleteSshOwnerWorkspaceEntry({
                executionTargetId: targetId,
                workspaceRoot: root,
                relativePath: remoteParent,
                expectedDirectory: true,
              })
              .catch(() => undefined);
          }).catch(() => undefined);
        }
        await rm(localRoot, { recursive: true, force: true });
      }
    },
    240_000,
  );

  it.skipIf(!enabled)(
    "resumes after reconnect using the same upload ID",
    async () => {
      await runNativeTests(
        async (owner, { root, targetId, runExecution, freshBoundTarget, uploadBeginIds }) => {
          const localRoot = await mkdtemp(join(tmpdir(), "bigbud-direct-ssh-reconnect-"));
          const sourceName = `payload-${randomBytes(8).toString("hex")}.bin`;
          const sourcePath = join(localRoot, sourceName);
          const bytes = Buffer.from(Array.from({ length: 140_000 }, (_, index) => index % 251));
          await writeFile(sourcePath, bytes);
          const remoteParent = `m4-resume-${randomBytes(8).toString("hex")}`;
          await owner.createSshOwnerWorkspaceDirectory({
            executionTargetId: targetId,
            workspaceRoot: root,
            relativePath: remoteParent,
          });
          const transferId = randomBytes(16).toString("hex");
          const spec = makeResolvedTransferSpec({
            transferId,
            direction: "upload",
            kind: "directSsh",
            sources: [{ kind: "local", paths: [sourcePath] }],
            destination: {
              kind: "workspace",
              executionTargetId: targetId,
              workspaceRoot: root,
              relativePaths: [remoteParent],
            },
            placement: "tree",
          });
          const recovery = new Map<number, DirectSshUploadCheckpoint>();
          let interrupted = false;
          try {
            await expect(
              runExecution({
                spec,
                resume: false,
                callbacks: executionCallbacks(transferId, recovery, (progress) => {
                  if (!interrupted && progress.bytesDone > 0) {
                    interrupted = true;
                    throw new Error("simulate client reconnect");
                  }
                }),
              }),
            ).rejects.toThrow("simulate client reconnect");
            const checkpoint = recovery.get(0);
            expect(checkpoint?.uploadId).toMatch(/^[0-9a-f]{32}$/u);
            const firstUploadId = checkpoint!.uploadId;

            // Explicitly bind a fresh production target and confirm its remote stage survived.
            const reconnectedTarget = freshBoundTarget();
            expect(reconnectedTarget).not.toBe(owner);
            expect(
              await reconnectedTarget.workspaceEntryInfo({
                executionTargetId: targetId,
                workspaceRoot: root,
                relativePath: checkpoint!.stagePath,
              }),
            ).toMatchObject({ kind: "file" });

            // The resumed execution obtains another fresh owner-bound target and reuses the checkpoint.
            await runExecution({
              spec,
              resume: true,
              initialSnapshot: snapshot(transferId),
              callbacks: executionCallbacks(transferId, recovery),
            });
            expect(uploadBeginIds).toHaveLength(2);
            expect(uploadBeginIds[1]).toBe(firstUploadId);
            expect(
              await owner.workspaceEntryInfo({
                executionTargetId: targetId,
                workspaceRoot: root,
                relativePath: `${remoteParent}/${sourceName}`,
              }),
            ).toMatchObject({ kind: "file", size: bytes.length });
            expect(recovery.size).toBe(0);
          } finally {
            await owner
              .deleteSshOwnerWorkspaceEntry({
                executionTargetId: targetId,
                workspaceRoot: root,
                relativePath: remoteParent,
                expectedDirectory: true,
              })
              .catch(() => undefined);
            await rm(localRoot, { recursive: true, force: true });
          }
        },
      );
    },
    240_000,
  );
});
