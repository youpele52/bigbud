import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it } from "vitest";

import type { DirectSshUploadCheckpoint } from "../transferJournal.directSshUpload.ts";
import {
  executionCallbacks,
  installOwner,
  makeSpec,
  memoryOwner,
  snapshot,
} from "./execution.folderResume.integration.test-helpers.ts";
import { runDirectSshExecution } from "./execution.ts";

describe("Direct SSH folder resume execution", () => {
  it("copies every separately granted source in a multi-file Finder drop", async () => {
    const parent = await mkdtemp(join(tmpdir(), "bigbud-multi-drop-"));
    const paths = [join(parent, "one.txt"), join(parent, "two.txt")];
    const id = "a".repeat(32);
    const state = memoryOwner();
    const unregister = installOwner(state.owner, "target");
    try {
      await Promise.all(paths.map((path, i) => writeFile(path, `payload ${i}`)));
      const spec = {
        ...makeSpec(id, paths[0]!),
        sources: paths.map((path) => ({ kind: "local" as const, paths: [path] })),
      };
      const callbacks = executionCallbacks(id, new Map());
      await runDirectSshExecution({ spec, resume: false, callbacks });
      expect(callbacks.publish).toHaveBeenCalledWith(
        paths.map((sourcePath) => expect.objectContaining({ sourcePath, kind: "file" })),
        false,
        [],
      );
    } finally {
      unregister();
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("publishes local manifest totals before remote folder staging", async () => {
    const parent = await mkdtemp(join(tmpdir(), "bigbud-folder-manifest-progress-"));
    const root = join(parent, "bundle");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "entry.txt"), "payload");
    const transferId = "3".repeat(32);
    const state = memoryOwner();
    const unregister = installOwner(state.owner, "target");
    const recovery = new Map<number, DirectSshUploadCheckpoint>();
    const samples: Array<{
      bytesDone: number;
      bytesTotal: number;
      filesDone: number;
      filesTotal: number;
    }> = [];
    let stagedDirectoriesAtFirstProgress: number | undefined;
    try {
      await runDirectSshExecution({
        spec: makeSpec(transferId, root),
        resume: false,
        callbacks: executionCallbacks(transferId, recovery, (progress) => {
          if (samples.length === 0) {
            stagedDirectoriesAtFirstProgress = state.createDirectoryPaths.length;
          }
          samples.push(progress);
        }),
      });

      expect(samples[0]).toMatchObject({
        bytesDone: 0,
        bytesTotal: 7,
        filesDone: 0,
        filesTotal: 1,
      });
      expect(stagedDirectoriesAtFirstProgress).toBe(0);
    } finally {
      unregister();
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("skips a verified completed file and resumes remaining files in the same folder root", async () => {
    const parent = await mkdtemp(join(tmpdir(), "bigbud-folder-run-"));
    const root = join(parent, "bundle");
    await mkdir(join(root, "empty"), { recursive: true });
    await writeFile(join(root, "first.txt"), "first payload");
    await writeFile(join(root, "second.txt"), "second payload");
    const transferId = "1".repeat(32);
    const spec = makeSpec(transferId, root);
    const state = memoryOwner();
    const unregister = installOwner(state.owner, "target");
    const recovery = new Map<number, DirectSshUploadCheckpoint>();
    let completedFirstFile = false;
    try {
      await expect(
        runDirectSshExecution({
          spec,
          resume: false,
          callbacks: executionCallbacks(transferId, recovery, (progress) => {
            if (!completedFirstFile && progress.filesDone === 1) {
              completedFirstFile = true;
              throw new Error("simulate disconnect after one staged file");
            }
          }),
        }),
      ).rejects.toThrow("simulate disconnect");
      expect(state.begins).toHaveLength(1);
      expect(
        new Set(
          state.createDirectoryPaths.filter((path) =>
            /^drop\/\.bigbud-xfer-[0-9a-f]{32}$/u.test(path),
          ),
        ).size,
      ).toBe(1);

      const resumed = executionCallbacks(transferId, recovery);
      await runDirectSshExecution({
        spec,
        resume: true,
        initialSnapshot: snapshot(transferId),
        callbacks: resumed,
      });
      expect(state.begins).toHaveLength(2);
      expect(new Set(state.begins.map((begin) => begin.digest))).toEqual(
        new Set([
          createHash("sha256").update("first payload").digest("hex"),
          createHash("sha256").update("second payload").digest("hex"),
        ]),
      );
      expect(state.directories.has("drop/bundle/empty")).toBe(true);
      expect(state.files.has(`drop/bundle/.xfer-root-${transferId}-0`)).toBe(false);
      expect(Buffer.from(state.files.get("drop/bundle/first.txt") ?? [])).toEqual(
        Buffer.from("first payload"),
      );
      expect(Buffer.from(state.files.get("drop/bundle/second.txt") ?? [])).toEqual(
        Buffer.from("second payload"),
      );
      expect(resumed.publish).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            sourcePath: root,
            destinationPath: "/workspace/drop/bundle",
            kind: "directory",
          }),
        ],
        false,
        [],
      );
    } finally {
      unregister();
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("recovers a folder published before result persistence with its directory kind", async () => {
    const parent = await mkdtemp(join(tmpdir(), "bigbud-folder-publish-recovery-"));
    const root = join(parent, "bundle");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "file.txt"), "payload");
    const transferId = "5".repeat(32);
    const state = memoryOwner();
    const unregister = installOwner(state.owner, "target");
    try {
      const interrupted = executionCallbacks(transferId, new Map());
      interrupted.publish.mockRejectedValueOnce(new Error("simulate result persistence failure"));
      await expect(
        runDirectSshExecution({
          spec: makeSpec(transferId, root),
          resume: false,
          callbacks: interrupted,
        }),
      ).rejects.toThrow("simulate result persistence failure");

      const resumed = executionCallbacks(transferId, new Map());
      await runDirectSshExecution({
        spec: makeSpec(transferId, root),
        resume: true,
        initialSnapshot: snapshot(transferId),
        callbacks: resumed,
      });
      expect(resumed.publish).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            sourcePath: root,
            destinationPath: "/workspace/drop/bundle",
            kind: "directory",
            sizeBytes: 7,
          }),
        ],
        false,
        [],
      );
    } finally {
      unregister();
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("reattaches the same upload ID and offset inside a folder after interruption", async () => {
    const parent = await mkdtemp(join(tmpdir(), "bigbud-folder-partial-"));
    const root = join(parent, "bundle");
    await mkdir(root, { recursive: true });
    const content = Uint8Array.from({ length: 120_000 }, (_, index) => index % 251);
    await writeFile(join(root, "large.bin"), content);
    const transferId = "2".repeat(32);
    const spec = makeSpec(transferId, root);
    const state = memoryOwner();
    const unregister = installOwner(state.owner, "target");
    const recovery = new Map<number, DirectSshUploadCheckpoint>();
    let interrupted = false;
    try {
      await expect(
        runDirectSshExecution({
          spec,
          resume: false,
          callbacks: executionCallbacks(transferId, recovery, (progress) => {
            if (!interrupted && progress.filesDone === 0 && progress.bytesDone > 0) {
              interrupted = true;
              throw new Error("simulate interrupted partial file");
            }
          }),
        }),
      ).rejects.toThrow("simulate interrupted");
      const firstUploadId = state.begins[0]?.uploadId;
      expect(firstUploadId).toBeDefined();
      expect(recovery.get(0)?.phase).toBe("uploading");
      await runDirectSshExecution({
        spec,
        resume: true,
        initialSnapshot: snapshot(transferId),
        callbacks: executionCallbacks(transferId, recovery),
      });
      expect(state.begins).toHaveLength(2);
      expect(state.begins[1]?.uploadId).toBe(firstUploadId);
      expect(state.begins[1]?.path).toBe(state.begins[0]?.path);
      expect(state.begins[1]?.received).toBe(48 * 1024);
      expect(Buffer.from(state.files.get("drop/bundle/large.bin") ?? [])).toEqual(
        Buffer.from(content),
      );
      expect(recovery.size).toBe(0);
    } finally {
      unregister();
      await rm(parent, { recursive: true, force: true });
    }
  });
});
