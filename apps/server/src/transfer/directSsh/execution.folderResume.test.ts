import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it, vi } from "vitest";

import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { validTransferStageOperand } from "../../ssh/sshOwnerClient.codec.workspace.ts";
import { collectDirectSshLocalTree } from "./execution.tree.ts";
import { makeDirectSshFolderManifest } from "./execution.folderManifest.ts";
import {
  createOrRecoverDirectSshFolderStage,
  directSshFolderStageName,
  prepareDirectSshFolderRoots,
  removeDirectSshFolderResumeArtifacts,
} from "./execution.folderResume.ts";
import { verifyRemoteStagedFile } from "./execution.folderResume.verify.ts";

function ownerHarness() {
  const directories = new Set<string>();
  const files = new Map<string, Uint8Array>();
  const workspaceEntryInfo = vi.fn(async ({ relativePath }: { relativePath: string }) => {
    if (directories.has(relativePath))
      return { kind: "directory" as const, size: 0, mtimeMs: 0, birthtimeMs: 0 };
    const data = files.get(relativePath);
    return data
      ? { kind: "file" as const, size: data.byteLength, mtimeMs: 0, birthtimeMs: 0 }
      : { kind: "missing" as const, size: 0, mtimeMs: 0, birthtimeMs: 0 };
  });
  const createSshOwnerWorkspaceDirectory = vi.fn(
    async ({ relativePath, transferStage }: { relativePath: string; transferStage?: boolean }) => {
      if (transferStage === true) expect(validTransferStageOperand(relativePath, true)).toBe(true);
      if (directories.has(relativePath)) return "alreadyExists" as const;
      directories.add(relativePath);
      return "created" as const;
    },
  );
  const createSshOwnerWorkspaceFile = vi.fn(
    async ({ relativePath, contents }: { relativePath: string; contents: Uint8Array }) => {
      if (files.has(relativePath)) return "alreadyExists" as const;
      files.set(relativePath, Uint8Array.from(contents));
      return "created" as const;
    },
  );
  const owner = {
    workspaceEntryInfo,
    createSshOwnerWorkspaceDirectory,
    createSshOwnerWorkspaceFile,
    listSshOwnerWorkspaceDirectory: vi.fn(async ({ relativeDir }: { relativeDir: string }) => {
      const prefix = `${relativeDir}/`;
      const names = new Set(
        [...directories, ...files.keys()]
          .filter((path) => path.startsWith(prefix))
          .map((path) => path.slice(prefix.length).split("/")[0]!),
      );
      return {
        truncated: false,
        entries: [...names].map((name) => ({
          name,
          directory: directories.has(join(relativeDir, name)),
        })),
      };
    }),
    readSshOwnerWorkspaceFile: vi.fn(
      async ({ relativePath, kind }: { relativePath: string; kind: string }) => {
        const data = files.get(relativePath) ?? new Uint8Array();
        const version = {
          sizeBytes: data.byteLength,
          modifiedUnixSeconds: 1,
          changedUnixSeconds: 1,
          inode: 1,
        };
        if (kind === "stat")
          return { data: new Uint8Array(), sizeBytes: data.length, truncated: false, version };
        if (kind === "digest")
          return {
            data: new Uint8Array(),
            sizeBytes: data.length,
            truncated: false,
            sha256: createHash("sha256").update(data).digest("hex"),
            version,
          };
        return { data, sizeBytes: data.length, truncated: false, version };
      },
    ),
    deleteSshOwnerWorkspaceEntry: vi.fn(async ({ relativePath }: { relativePath: string }) => {
      files.delete(relativePath);
      directories.delete(relativePath);
      return "deleted" as const;
    }),
  } as unknown as SshOwnerClientWorkspaceClient;
  return {
    owner,
    directories,
    files,
    createSshOwnerWorkspaceDirectory,
    createSshOwnerWorkspaceFile,
  };
}

function makeFolderState() {
  return {
    remoteStages: new Map<string, string>(),
    alreadyPublishedRoots: new Set<string>(),
    published: [] as { sourcePath: string; destinationPath: string; renamed: boolean }[],
    folderMarkersToRemove: [] as string[],
  };
}

async function makeEmptyFolderManifest() {
  const parent = await mkdtemp(join(tmpdir(), "bigbud-folder-resume-"));
  const root = join(parent, "bundle");
  await mkdir(join(root, "empty"), { recursive: true });
  await writeFile(join(root, "file.txt"), "data");
  const tree = await collectDirectSshLocalTree([root]);
  const manifest = await makeDirectSshFolderManifest(root, basename(root), 0, "a".repeat(32), tree);
  expect(manifest.sizeBytes).toBe(4);
  return { parent, root, tree, manifest };
}

describe("Direct SSH folder resume helpers", () => {
  it("reuses a transfer-stable hidden root and its manifest marker after restart", async () => {
    const fixture = await makeEmptyFolderManifest();
    const { owner, createSshOwnerWorkspaceDirectory, createSshOwnerWorkspaceFile, directories } =
      ownerHarness();
    const input = {
      executionTargetId: "target",
      workspaceRoot: "/workspace",
      destinationParent: "drop",
      requestedPath: "drop/bundle",
      transferId: "a".repeat(32),
      rootIndex: 0,
      reconcilePublished: false,
    };
    try {
      const first = await createOrRecoverDirectSshFolderStage(owner, input, fixture.manifest);
      expect(first.stagePath).toMatch(/^drop\/\.bigbud-xfer-[0-9a-f]{32}$/u);
      expect(directories.has(first.stagePath!)).toBe(true);
      const second = await createOrRecoverDirectSshFolderStage(
        owner,
        { ...input, reconcilePublished: true },
        fixture.manifest,
      );
      expect(second.stagePath).toBe(first.stagePath);
      expect(createSshOwnerWorkspaceDirectory).toHaveBeenCalledTimes(1);
      expect(createSshOwnerWorkspaceFile).toHaveBeenCalledOnce();
    } finally {
      await rm(fixture.parent, { recursive: true, force: true });
    }
  });

  it("preserves empty subdirectories while resuming the same remote folder root", async () => {
    const fixture = await makeEmptyFolderManifest();
    const { owner, directories } = ownerHarness();
    const input = {
      executionTargetId: "target",
      workspaceRoot: "/workspace",
      destinationParent: "drop",
      transferId: "a".repeat(32),
      tree: fixture.tree,
      manifests: new Map([[fixture.root, fixture.manifest]]),
      previouslyPublished: [],
    };
    try {
      const firstState = makeFolderState();
      await prepareDirectSshFolderRoots(owner, { ...input, resume: false }, firstState);
      const stage = firstState.remoteStages.get(fixture.root)!;
      expect(directories.has(join(stage, "empty"))).toBe(true);
      const resumedState = makeFolderState();
      await prepareDirectSshFolderRoots(owner, { ...input, resume: true }, resumedState);
      expect(resumedState.remoteStages.get(fixture.root)).toBe(stage);
      expect(directories.has(join(stage, "empty"))).toBe(true);
    } finally {
      await rm(fixture.parent, { recursive: true, force: true });
    }
  });

  it("cleans a hidden folder stage and only its matching public marker", async () => {
    const fixture = await makeEmptyFolderManifest();
    const { owner, directories, files } = ownerHarness();
    const transferId = "a".repeat(32);
    const hiddenStage = join("drop", directSshFolderStageName(transferId, 0));
    directories.add(hiddenStage);
    directories.add("drop/bundle");
    const markerPath = join("drop/bundle", fixture.manifest.markerName);
    files.set(
      markerPath,
      new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          transferId,
          rootIndex: 0,
          manifestDigest: fixture.manifest.digest,
        }),
      ),
    );
    try {
      await removeDirectSshFolderResumeArtifacts(owner, {
        executionTargetId: "target",
        workspaceRoot: "/workspace",
        destinationParent: "drop",
        transferId,
        sourcePaths: [fixture.root],
      });
      expect(directories.has(hiddenStage)).toBe(false);
      expect(directories.has("drop/bundle")).toBe(true);
      expect(files.has(markerPath)).toBe(false);
    } finally {
      await rm(fixture.parent, { recursive: true, force: true });
    }
  });

  it("verifies a completed staged file by size and SHA-256 before skipping it", async () => {
    const { owner, files } = ownerHarness();
    files.set("drop/.bigbud-xfer-stage/file.txt", new TextEncoder().encode("data"));
    await expect(
      verifyRemoteStagedFile(
        owner,
        {
          executionTargetId: "target",
          workspaceRoot: "/workspace",
          relativePath: "drop/.bigbud-xfer-stage/file.txt",
        },
        {
          size: 4,
          sha256: createHash("sha256").update("data").digest("hex"),
        },
      ),
    ).resolves.toBe(true);
    await expect(
      verifyRemoteStagedFile(
        owner,
        {
          executionTargetId: "target",
          workspaceRoot: "/workspace",
          relativePath: "drop/.bigbud-xfer-stage/file.txt",
        },
        { size: 4, sha256: "f".repeat(64) },
      ),
    ).rejects.toMatchObject({ code: "DIRECT_SSH_INTEGRITY" });
  });

  it("reconciles an empty-directory folder published before a server crash", async () => {
    const fixture = await makeEmptyFolderManifest();
    const { owner, directories, files } = ownerHarness();
    directories.add("drop/bundle");
    directories.add("drop/bundle/empty");
    files.set("drop/bundle/file.txt", new TextEncoder().encode("data"));
    const markerPath = `drop/bundle/${fixture.manifest.markerName}`;
    files.set(
      markerPath,
      new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          transferId: "a".repeat(32),
          rootIndex: 0,
          manifestDigest: fixture.manifest.digest,
        }),
      ),
    );
    const input = {
      executionTargetId: "target",
      workspaceRoot: "/workspace",
      destinationParent: "drop",
      requestedPath: "drop/bundle",
      transferId: "a".repeat(32),
      rootIndex: 0,
      reconcilePublished: true,
    };
    try {
      const recovered = await createOrRecoverDirectSshFolderStage(owner, input, fixture.manifest);
      expect(recovered).toEqual({ published: { path: "drop/bundle", markerPath } });
    } finally {
      await rm(fixture.parent, { recursive: true, force: true });
    }
  });

  it("refuses to reuse a published marker with a different source manifest", async () => {
    const fixture = await makeEmptyFolderManifest();
    const { owner, directories, files } = ownerHarness();
    directories.add("drop/bundle");
    const markerPath = `drop/bundle/${fixture.manifest.markerName}`;
    files.set(
      markerPath,
      new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          transferId: "a".repeat(32),
          rootIndex: 0,
          manifestDigest: "0".repeat(64),
        }),
      ),
    );
    await expect(
      createOrRecoverDirectSshFolderStage(
        owner,
        {
          executionTargetId: "target",
          workspaceRoot: "/workspace",
          destinationParent: "drop",
          requestedPath: "drop/bundle",
          transferId: "a".repeat(32),
          rootIndex: 0,
          reconcilePublished: true,
        },
        fixture.manifest,
      ),
    ).rejects.toMatchObject({ code: "DIRECT_SSH_SOURCE_CHANGED" });
    await rm(fixture.parent, { recursive: true, force: true });
  });
});
