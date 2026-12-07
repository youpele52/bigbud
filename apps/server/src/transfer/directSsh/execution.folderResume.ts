import { createHash } from "node:crypto";
import { basename, posix, resolve } from "node:path";

import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import type { TransferPublished } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { DirectSshLocalTree } from "./execution.tree.ts";
import type { DirectSshFolderManifest } from "./execution.folderManifest.ts";
import {
  findPublishedFolder,
  markerValue,
  parseFolderMarker,
  readFolderMarker,
  removePublishedFolderMarker,
  verifyRemoteFolder,
  type DirectSshPublishedFolder,
} from "./execution.folderResume.verify.ts";
import { DirectSshTransferError } from "./errors.ts";
import {
  cleanupRemoteDirectory,
  createRemoteDirectoryStage,
  ensureRemoteDirectories,
} from "./execution.staging.ts";
import { directSshFolderMarkerName } from "./execution.folderManifest.ts";

export function directSshFolderStageName(transferId: string, rootIndex: number): string {
  const identity = createHash("sha256").update(`${transferId}:${rootIndex}`).digest("hex");
  return `.bigbud-xfer-${identity.slice(0, 32)}`;
}

export async function createOrRecoverDirectSshFolderStage(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly destinationParent: string;
    readonly requestedPath: string;
    readonly transferId: string;
    readonly rootIndex: number;
    readonly reconcilePublished: boolean;
  },
  manifest: DirectSshFolderManifest,
  signal?: AbortSignal,
): Promise<{ readonly stagePath?: string; readonly published?: DirectSshPublishedFolder }> {
  const stableName = directSshFolderStageName(input.transferId, input.rootIndex);
  if (input.reconcilePublished) {
    const stablePath = posix.join(input.destinationParent, stableName);
    const stageInfo = await owner.workspaceEntryInfo({
      executionTargetId: input.executionTargetId,
      workspaceRoot: input.workspaceRoot,
      relativePath: stablePath,
    });
    if (stageInfo.kind === "directory") {
      await ensureFolderMarker(
        owner,
        input,
        posix.join(stablePath, manifest.markerName),
        manifest.digest,
      );
      return { stagePath: stablePath };
    }
    if (stageInfo.kind !== "missing") throw folderIntegrity();
    const recovered = await findPublishedFolder(owner, input, manifest, signal);
    if (recovered) return { published: recovered };
  }

  const stagePath = await createRemoteDirectoryStage(
    owner,
    input.executionTargetId,
    input.workspaceRoot,
    input.destinationParent,
    signal,
    stableName,
  );
  const markerPath = posix.join(stagePath, manifest.markerName);
  await ensureFolderMarker(owner, input, markerPath, manifest.digest);
  return { stagePath };
}

export async function prepareDirectSshFolderRoots(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly destinationParent: string;
    readonly transferId: string;
    readonly resume: boolean;
    readonly tree: DirectSshLocalTree;
    readonly manifests: ReadonlyMap<string, DirectSshFolderManifest>;
    readonly previouslyPublished: ReadonlyArray<TransferPublished>;
  },
  state: {
    readonly remoteStages: Map<string, string>;
    readonly alreadyPublishedRoots: Set<string>;
    readonly published: TransferPublished[];
    readonly folderMarkersToRemove: string[];
  },
  signal?: AbortSignal,
): Promise<void> {
  await ensureRemoteDirectories(
    owner,
    input.executionTargetId,
    input.workspaceRoot,
    input.destinationParent,
  );
  for (const [rootIndex, root] of input.tree.roots.entries()) {
    if (!root.directory) continue;
    const manifest = input.manifests.get(root.path);
    if (!manifest) throw new Error("Direct SSH folder manifest is missing.");
    const prior = input.previouslyPublished.find((entry) => entry.sourcePath === root.path);
    if (prior) {
      const publishedPath = posix.relative(
        posix.normalize(input.workspaceRoot),
        posix.normalize(prior.destinationPath),
      );
      if (
        !publishedPath ||
        publishedPath === "." ||
        publishedPath.startsWith("../") ||
        !(await verifyRemoteFolder(
          owner,
          {
            executionTargetId: input.executionTargetId,
            workspaceRoot: input.workspaceRoot,
          },
          publishedPath,
          manifest,
          manifest.markerName,
          signal,
        ))
      ) {
        throw new DirectSshTransferError(
          "DIRECT_SSH_SOURCE_CHANGED",
          "A previously published folder no longer matches its saved source.",
        );
      }
      if (prior.sizeBytes === undefined && manifest.sizeBytes !== undefined) {
        const publishedIndex = state.published.findIndex(
          (entry) => entry.destinationPath === prior.destinationPath,
        );
        if (publishedIndex >= 0)
          state.published[publishedIndex] = { ...prior, sizeBytes: manifest.sizeBytes };
      }
      state.alreadyPublishedRoots.add(root.path);
      state.folderMarkersToRemove.push(posix.join(publishedPath, manifest.markerName));
      continue;
    }
    const requestedPath = posix.join(input.destinationParent, root.name);
    const recovered = await createOrRecoverDirectSshFolderStage(
      owner,
      {
        executionTargetId: input.executionTargetId,
        workspaceRoot: input.workspaceRoot,
        destinationParent: input.destinationParent,
        requestedPath,
        transferId: input.transferId,
        rootIndex,
        reconcilePublished: input.resume,
      },
      manifest,
      signal,
    );
    if (recovered.published) {
      state.published.push({
        sourcePath: root.path,
        destinationPath: `${input.workspaceRoot}/${recovered.published.path}`,
        renamed: recovered.published.path !== requestedPath,
        kind: "directory",
        ...(manifest.sizeBytes !== undefined ? { sizeBytes: manifest.sizeBytes } : {}),
      });
      state.alreadyPublishedRoots.add(root.path);
      state.folderMarkersToRemove.push(recovered.published.markerPath);
      continue;
    }
    const stage = recovered.stagePath!;
    state.remoteStages.set(root.path, stage);
    for (const directory of input.tree.directories.filter(
      (entry) => entry.rootPath === root.path,
    )) {
      const suffix = posix.relative(root.name, directory.relativePath);
      if (suffix && suffix !== ".")
        await ensureRemoteDirectories(
          owner,
          input.executionTargetId,
          input.workspaceRoot,
          posix.join(stage, suffix),
          true,
        );
    }
  }
}

export async function removeDirectSshFolderResumeArtifacts(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly destinationParent: string;
    readonly transferId: string;
    readonly sourcePaths: ReadonlyArray<string>;
  },
): Promise<void> {
  for (const [rootIndex, sourcePath] of input.sourcePaths.entries()) {
    const rootPath = resolve(sourcePath);
    const rootName = basename(rootPath);
    const hiddenStage = posix.join(
      input.destinationParent,
      directSshFolderStageName(input.transferId, rootIndex),
    );
    const stageInfo = await owner.workspaceEntryInfo({
      executionTargetId: input.executionTargetId,
      workspaceRoot: input.workspaceRoot,
      relativePath: hiddenStage,
    });
    if (stageInfo.kind === "directory") {
      await cleanupRemoteDirectory(
        owner,
        input.executionTargetId,
        input.workspaceRoot,
        hiddenStage,
      );
    }

    const markerName = directSshFolderMarkerName(input.transferId, rootIndex);
    const requestedName = rootName;
    const extension = posix.extname(requestedName);
    const stem = extension ? requestedName.slice(0, -extension.length) : requestedName;
    for (let suffix = 1; suffix <= 100; suffix++) {
      const name = suffix === 1 ? requestedName : `${stem} (${suffix})${extension}`;
      const candidate = posix.join(input.destinationParent, name);
      const info = await owner.workspaceEntryInfo({
        executionTargetId: input.executionTargetId,
        workspaceRoot: input.workspaceRoot,
        relativePath: candidate,
      });
      if (info.kind !== "directory") continue;
      const markerPath = posix.join(candidate, markerName);
      const record = parseFolderMarker(
        (await readFolderMarker(
          owner,
          {
            executionTargetId: input.executionTargetId,
            workspaceRoot: input.workspaceRoot,
            transferId: input.transferId,
            rootIndex,
          },
          markerPath,
        )) ?? "",
      );
      if (record?.transferId === input.transferId && record.rootIndex === rootIndex) {
        await removePublishedFolderMarker(
          owner,
          input.executionTargetId,
          input.workspaceRoot,
          markerPath,
        );
      }
    }
  }
}

async function ensureFolderMarker(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly transferId: string;
    readonly rootIndex: number;
  },
  markerPath: string,
  manifestDigest: string,
): Promise<void> {
  const existing = await owner.workspaceEntryInfo({ ...input, relativePath: markerPath });
  if (existing.kind === "missing") {
    const created = await owner.createSshOwnerWorkspaceFile({
      executionTargetId: input.executionTargetId,
      workspaceRoot: input.workspaceRoot,
      relativePath: markerPath,
      contents: new TextEncoder().encode(markerValue(input, manifestDigest)),
      transferStage: true,
    });
    if (created === "created") return;
  } else if (existing.kind !== "file") {
    throw folderIntegrity();
  }
  if ((await readFolderMarker(owner, input, markerPath)) !== markerValue(input, manifestDigest))
    throw new DirectSshTransferError(
      "DIRECT_SSH_SOURCE_CHANGED",
      "The staged folder belongs to a different source manifest.",
    );
}

const folderIntegrity = () =>
  new DirectSshTransferError(
    "DIRECT_SSH_INTEGRITY",
    "Remote folder content does not match its saved transfer manifest.",
  );
