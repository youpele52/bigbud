import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it, vi } from "vitest";

import { createHash } from "node:crypto";
import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { addDownloadedFolderSize, downloadDirectSshFileToLocal } from "./execution.download.ts";
import { runDirectSshExecution } from "./execution.ts";
import {
  collectDirectSshLocalTree,
  collectDirectSshWorkspaceTree,
  publishLocalDirectoryNoReplace,
} from "./execution.tree.ts";
import {
  cleanupRemoteDirectory,
  createLocalDirectoryStage,
  createRemoteDirectoryStage,
  publishRemoteDirectory,
  removeOwnedLocalStage,
} from "./execution.staging.ts";

describe("Direct SSH tree path mapping and staging", () => {
  it("accumulates folder bytes from completed download streams", () => {
    const sizes = new Map<string, number | undefined>([["bundle", 0]]);
    addDownloadedFolderSize(sizes, "bundle", 4);
    addDownloadedFolderSize(sizes, "bundle", 3);
    expect(sizes.get("bundle")).toBe(7);
  });

  it("publishes a downloaded file with its authoritative kind", async () => {
    const destinationRoot = await mkdtemp(join(tmpdir(), "bigbud-direct-ssh-download-"));
    const data = Buffer.from("payload");
    const version = {
      sizeBytes: data.length,
      modifiedUnixSeconds: 1,
      changedUnixSeconds: 1,
      inode: 1,
    };
    const owner = {
      readSshOwnerWorkspaceFile: vi.fn(async (input: { readonly kind: string }) => ({
        data: input.kind === "chunk" ? data : new Uint8Array(),
        sizeBytes: data.length,
        truncated: false,
        version,
        ...(input.kind === "digest"
          ? { sha256: createHash("sha256").update(data).digest("hex") }
          : {}),
      })),
    } as unknown as SshOwnerClientWorkspaceClient;
    try {
      const published = await downloadDirectSshFileToLocal(
        owner,
        { executionTargetId: "target", workspaceRoot: "/workspace" },
        destinationRoot,
        {
          path: "report.txt",
          relativePath: "report.txt",
          bytes: data.length,
          rootPath: "report.txt",
          rootName: "report.txt",
          rootDirectory: false,
        },
        undefined,
      );
      expect(published).toMatchObject({
        sizeBytes: data.byteLength,
        published: {
          kind: "file",
          sourcePath: "/workspace/report.txt",
          sizeBytes: data.byteLength,
        },
      });
      expect(await readFile(join(destinationRoot, "report.txt"), "utf8")).toBe("payload");
    } finally {
      await rm(destinationRoot, { recursive: true, force: true });
    }
  });

  it("exports the manager-facing execution entry point", () => {
    expect(runDirectSshExecution).toBeTypeOf("function");
  });
  it("keeps a top-level single-file basename", async () => {
    const root = await mkdtemp(join(tmpdir(), "bigbud-direct-ssh-"));
    try {
      const file = join(root, "report.txt");
      await writeFile(file, "payload");
      const tree = await collectDirectSshLocalTree([file]);
      expect(tree.files[0]).toMatchObject({ path: file, relativePath: basename(file), bytes: 7 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves nested paths and empty directories without following symlinks", async () => {
    const parent = await mkdtemp(join(tmpdir(), "bigbud-direct-ssh-"));
    const root = join(parent, "bundle");
    try {
      await mkdir(join(root, "nested", "empty"), { recursive: true });
      await writeFile(join(root, "nested", "item.bin"), "data");
      await symlink(parent, join(root, "linked"));
      const tree = await collectDirectSshLocalTree([root]);
      expect(tree.files).toEqual([
        expect.objectContaining({ relativePath: "bundle/nested/item.bin", bytes: 4 }),
      ]);
      expect(tree.files.reduce((total, file) => total + file.bytes, 0)).toBe(4);
      expect(tree.directories.map((entry) => entry.relativePath)).toEqual([
        "bundle",
        "bundle/nested",
        "bundle/nested/empty",
      ]);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("reserves a U1 root on collision and populates it without merging", async () => {
    const parent = await mkdtemp(join(tmpdir(), "bigbud-direct-ssh-"));
    const stage = join(parent, ".bigbud-xfer-stage");
    try {
      await mkdir(join(parent, "bundle"));
      await writeFile(join(parent, "bundle", "keep.txt"), "user");
      await mkdir(join(stage, "nested", "empty"), { recursive: true });
      await writeFile(join(stage, "nested", "item.bin"), "transfer");
      const published = await publishLocalDirectoryNoReplace(stage, join(parent, "bundle"));
      expect(basename(published)).toBe("bundle (2)");
      expect(await readdir(join(parent, "bundle"))).toEqual(["keep.txt"]);
      expect(await readdir(join(published, "nested", "empty"))).toEqual([]);
      expect(await readdir(join(published, "nested"))).toContain("item.bin");
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("removes a hidden stage when cancellation occurs before publication", async () => {
    const parent = await mkdtemp(join(tmpdir(), "bigbud-direct-ssh-"));
    const owned = await createLocalDirectoryStage(parent);
    await mkdir(join(owned.path, "nested"), { recursive: true });
    await writeFile(join(owned.path, "nested", "partial"), "partial");
    await removeOwnedLocalStage(owned);
    await expect(readdir(owned.path)).rejects.toMatchObject({ code: "ENOENT" });
    await rm(parent, { recursive: true, force: true });
  });

  it("keeps cancellation before root reservation private and cleans its stage", async () => {
    const parent = await mkdtemp(join(tmpdir(), "bigbud-direct-ssh-"));
    const stage = await createLocalDirectoryStage(parent);
    await writeFile(join(stage.path, "verified"), "payload");
    const abort = new AbortController();
    abort.abort();
    await expect(
      publishLocalDirectoryNoReplace(stage.path, join(parent, "bundle"), abort.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(readdir(join(parent, "bundle"))).rejects.toMatchObject({ code: "ENOENT" });
    await removeOwnedLocalStage(stage);
    await rm(parent, { recursive: true, force: true });
  });

  it("retains empty remote directories in the transfer manifest", async () => {
    const owner = {
      workspaceEntryInfo: vi.fn(async ({ relativePath }: { relativePath: string }) =>
        relativePath === "bundle"
          ? { kind: "directory", size: 0, mtimeMs: 0, birthtimeMs: 0 }
          : { kind: "file", size: 4, mtimeMs: 0, birthtimeMs: 0 },
      ),
      listSshOwnerWorkspaceDirectory: vi.fn(async ({ relativeDir }: { relativeDir: string }) => ({
        truncated: false,
        entries:
          relativeDir === "bundle"
            ? [
                { name: "nested", directory: true },
                { name: "empty", directory: true },
              ]
            : relativeDir === "bundle/nested"
              ? [{ name: "item.bin", directory: false }]
              : [],
      })),
    } as unknown as SshOwnerClientWorkspaceClient;
    const tree = await collectDirectSshWorkspaceTree(owner, "target", "/workspace", ["bundle"]);
    expect(tree.directories.map((entry) => entry.relativePath)).toEqual([
      "bundle",
      "bundle/nested",
      "bundle/empty",
    ]);
    expect(tree.files[0]?.relativePath).toBe("bundle/nested/item.bin");
  });

  it("marks only a 32-hex hidden remote stage and no-replace root renames", async () => {
    const created: unknown[] = [];
    const renamed: unknown[] = [];
    const owner = {
      createSshOwnerWorkspaceDirectory: vi.fn(async (input: unknown) => {
        created.push(input);
        return "created" as const;
      }),
      renameWorkspaceEntry: vi.fn(async (input: unknown) => {
        renamed.push(input);
        return renamed.length === 1 ? ("alreadyExists" as const) : ("done" as const);
      }),
    } as unknown as SshOwnerClientWorkspaceClient;
    const stage = await createRemoteDirectoryStage(owner, "target", "/workspace", "drop");
    expect(stage.split("/")[1]).toMatch(/^\.bigbud-xfer-[0-9a-f]{32}$/);
    expect(created[0]).toMatchObject({ transferStage: true, relativePath: stage });
    const published = await publishRemoteDirectory(
      owner,
      "target",
      "/workspace",
      stage,
      "drop/bundle",
    );
    expect(published).toEqual({ path: "drop/bundle (2)", renamed: true });
    expect(renamed[0]).toMatchObject({ relativePath: stage });
    expect(renamed[1]).toMatchObject({ destinationPath: "drop/bundle (2)" });
    expect(
      renamed.every(
        (request) =>
          !(typeof request === "object" && request !== null && "transferStage" in request),
      ),
    ).toBe(true);
    expect(renamed[1]).not.toHaveProperty("replace", true);
  });

  it("recursively deletes only the uniquely claimed remote stage root", async () => {
    const deleteStage = vi.fn(async () => "deleted" as const);
    const owner = {
      deleteSshOwnerWorkspaceEntry: deleteStage,
    } as unknown as SshOwnerClientWorkspaceClient;
    await cleanupRemoteDirectory(owner, "target", "/workspace", "drop/.bigbud-xfer-stage");
    expect(deleteStage).toHaveBeenCalledWith({
      executionTargetId: "target",
      workspaceRoot: "/workspace",
      relativePath: "drop/.bigbud-xfer-stage",
      expectedDirectory: true,
      transferStage: true,
    });
  });
});
