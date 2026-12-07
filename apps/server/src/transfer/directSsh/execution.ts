import { createReadStream } from "node:fs";
import { lstat, mkdir } from "node:fs/promises";
import { join, posix } from "node:path";

import type {
  TransferPublished,
  TransferWarning,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import { withProductionWorkspaceOwner } from "../../ws/wsSshOwnerProduction.workspace.ts";
import { readSshOwnerProductionOwner } from "../../ssh/sshOwnerProductionRegistry.ts";
import type { TransferExecutionOptions } from "../transferExecution.ts";
import { mergeSourceEndpoints } from "../transferExecution.paths.ts";
import { assertDirectSshFileSize, DirectSshTransferError } from "./errors.ts";
import { uploadDirectSshFile } from "./upload.ts";
import {
  collectDirectSshLocalTree,
  collectDirectSshWorkspaceTree,
  publishLocalDirectoryNoReplace,
  type DirectSshLocalTree,
} from "./execution.tree.ts";
import { makeDirectSshFolderManifest } from "./execution.folderManifest.ts";
import type { DirectSshFolderManifest } from "./execution.folderManifest.ts";
import { prepareDirectSshFolderRoots } from "./execution.folderResume.ts";
import {
  removePublishedFolderMarker,
  verifyRemoteFolderShape,
  verifyRemoteStagedFile,
} from "./execution.folderResume.verify.ts";
import {
  cleanupRemoteDirectory,
  createLocalDirectoryStage,
  ensureRemoteDirectories,
  publishRemoteDirectory,
  removeOwnedLocalStage,
  type OwnedLocalStage,
} from "./execution.staging.ts";
import { downloadDirectSshFileToLocal } from "./execution.download.ts";

export async function runDirectSshExecution(options: TransferExecutionOptions): Promise<void> {
  const { spec, callbacks } = options;
  if (spec.kind !== "directSsh" || spec.placement !== "tree")
    throw new DirectSshTransferError(
      "DIRECT_SSH_OWNER",
      "Direct SSH supports tree placement only.",
    );
  const source = mergeSourceEndpoints(spec.sources);
  const destination = spec.destination;
  if (!source || source.kind === destination.kind)
    throw new DirectSshTransferError(
      "DIRECT_SSH_OWNER",
      "Direct SSH requires one local and one workspace endpoint.",
    );
  const signal = options.signal;
  const tree: DirectSshLocalTree =
    source.kind === "local"
      ? await collectDirectSshLocalTree(source.paths, signal)
      : await withProductionWorkspaceOwner(
          readSshOwnerProductionOwner,
          source.executionTargetId,
          (owner) =>
            collectDirectSshWorkspaceTree(
              owner,
              source.executionTargetId,
              source.workspaceRoot,
              source.relativePaths,
              signal,
            ),
        );
  const files = tree.files;
  const bytesTotal = files.reduce((total, file) => total + file.bytes, 0);
  await callbacks.progress({
    bytesDone: options.initialSnapshot?.bytesDone ?? 0,
    bytesTotal,
    filesDone: options.initialSnapshot?.filesDone ?? 0,
    filesTotal: files.length,
    savedByDelta: options.initialSnapshot?.savedByDelta ?? 0,
    now: Date.now(),
  });
  const folderManifests = new Map<string, DirectSshFolderManifest>();
  if (source.kind === "local" && destination.kind === "workspace") {
    for (const [rootIndex, root] of tree.roots.entries()) {
      if (!root.directory) continue;
      folderManifests.set(
        root.path,
        await makeDirectSshFolderManifest(
          root.path,
          root.name,
          rootIndex,
          spec.transferId,
          tree,
          signal,
        ),
      );
    }
  }
  await callbacks.transition({ type: "lanesOpened" });
  await callbacks.transition({ type: "manifestComplete" });
  const published: TransferPublished[] = [...(options.initialSnapshot?.published ?? [])];
  let bytesDone = 0;
  let filesDone = 0;
  const remoteStages = new Map<string, string>();
  const localStages = new Map<string, OwnedLocalStage>();
  const alreadyPublishedRoots = new Set<string>();
  const folderMarkersToRemove: string[] = [];
  const warnings: TransferWarning[] = [];
  try {
    if (source.kind === "local" && destination.kind === "workspace") {
      await withProductionWorkspaceOwner(
        readSshOwnerProductionOwner,
        destination.executionTargetId,
        (owner) =>
          prepareDirectSshFolderRoots(
            owner,
            {
              executionTargetId: destination.executionTargetId,
              workspaceRoot: destination.workspaceRoot,
              destinationParent: destination.relativePaths[0]!,
              transferId: spec.transferId,
              resume: options.resume,
              tree,
              manifests: folderManifests,
              previouslyPublished: options.initialSnapshot?.published ?? [],
            },
            { remoteStages, alreadyPublishedRoots, published, folderMarkersToRemove },
            signal,
          ),
        signal,
      );
    }
    if (source.kind === "workspace" && destination.kind === "local") {
      const target = destination.paths[0]!;
      await mkdir(target, { recursive: true });
      for (const root of tree.roots.filter((entry) => entry.directory)) {
        const stage = await createLocalDirectoryStage(target);
        localStages.set(root.path, stage);
        for (const directory of tree.directories.filter((entry) => entry.rootPath === root.path)) {
          const suffix = posix.relative(root.name, directory.relativePath);
          if (suffix && suffix !== ".") await mkdir(join(stage.path, suffix), { recursive: true });
        }
      }
    }
    for (const [fileIndex, file] of files.entries()) {
      signal?.throwIfAborted();
      if (
        source.kind === "local" &&
        destination.kind === "workspace" &&
        file.rootDirectory &&
        alreadyPublishedRoots.has(file.rootPath)
      ) {
        filesDone++;
        bytesDone += file.bytes;
        await callbacks.progress({
          bytesDone,
          bytesTotal,
          filesDone,
          filesTotal: files.length,
          savedByDelta: 0,
          now: Date.now(),
        });
        continue;
      }
      if (source.kind === "local" && destination.kind === "workspace") {
        await withProductionWorkspaceOwner(
          readSshOwnerProductionOwner,
          destination.executionTargetId,
          async (owner) => {
            const sourcePath = file.path;
            const sourceStat = await lstat(sourcePath);
            if (!sourceStat.isFile())
              throw new DirectSshTransferError(
                "DIRECT_SSH_OWNER",
                "Local source is not a regular file.",
              );
            assertDirectSshFileSize(sourcePath, sourceStat.size);
            const outputPath = destination.relativePaths[0]!;
            const stageRoot = file.rootDirectory ? remoteStages.get(file.rootPath) : undefined;
            const relativePath = stageRoot
              ? posix.join(stageRoot, posix.relative(file.rootName, file.relativePath))
              : posix.join(outputPath, file.relativePath);
            await ensureRemoteDirectories(
              owner,
              destination.executionTargetId,
              destination.workspaceRoot,
              posix.dirname(relativePath),
              Boolean(stageRoot),
            );
            const uploadRecovery = callbacks.directSshUpload;
            const manifest = stageRoot ? folderManifests.get(file.rootPath) : undefined;
            const relativeFilePath = file.rootDirectory
              ? posix.relative(file.rootName, file.relativePath)
              : file.relativePath;
            const expected = manifest?.filesByPath.get(relativeFilePath);
            let stagedFileComplete = false;
            if (stageRoot && options.resume && expected) {
              stagedFileComplete = await verifyRemoteStagedFile(
                owner,
                {
                  executionTargetId: destination.executionTargetId,
                  workspaceRoot: destination.workspaceRoot,
                  relativePath,
                },
                expected,
                signal,
              );
              if (stagedFileComplete) await uploadRecovery?.clear(fileIndex);
            }
            if (!stagedFileComplete) {
              const checkpoint = options.resume ? await uploadRecovery?.load(fileIndex) : undefined;
              const result = await uploadDirectSshFile(
                owner,
                {
                  executionTargetId: destination.executionTargetId,
                  workspaceRoot: destination.workspaceRoot,
                  relativePath,
                },
                {
                  sizeBytes: sourceStat.size,
                  openChunks: () => createReadStream(sourcePath),
                  ...(expected ? { expectedSha256: expected.sha256 } : {}),
                },
                signal,
                async (fileBytesDone) => {
                  await callbacks.progress({
                    bytesDone: bytesDone + fileBytesDone,
                    bytesTotal,
                    filesDone,
                    filesTotal: files.length,
                    savedByDelta: 0,
                    now: Date.now(),
                  });
                },
                uploadRecovery
                  ? {
                      ...(checkpoint ? { checkpoint } : {}),
                      save: (state) => uploadRecovery.save({ ...state, entryIndex: fileIndex }),
                      clear: () => uploadRecovery.clear(fileIndex),
                    }
                  : undefined,
              );
              if (result.warning) warnings.push(result.warning);
              if (!stageRoot)
                published.push({
                  sourcePath,
                  destinationPath: `${destination.workspaceRoot}/${result.relativePath}`,
                  renamed: result.renamed,
                  kind: "file",
                });
            }
          },
          signal,
        );
      } else if (source.kind === "workspace" && destination.kind === "local") {
        const result = await withProductionWorkspaceOwner(
          readSshOwnerProductionOwner,
          source.executionTargetId,
          (owner) =>
            downloadDirectSshFileToLocal(
              owner,
              source,
              destination.paths[0]!,
              file,
              file.rootDirectory ? localStages.get(file.rootPath)?.path : undefined,
              signal,
            ),
          signal,
        );
        if (result) published.push(result);
      }
      filesDone++;
      bytesDone += file.bytes;
      await callbacks.progress({
        bytesDone,
        bytesTotal,
        filesDone,
        filesTotal: files.length,
        savedByDelta: 0,
        now: Date.now(),
      });
    }
    if (source.kind === "local" && destination.kind === "workspace") {
      await withProductionWorkspaceOwner(
        readSshOwnerProductionOwner,
        destination.executionTargetId,
        async (owner) => {
          for (const root of tree.roots.filter((entry) => entry.directory)) {
            if (alreadyPublishedRoots.has(root.path)) continue;
            signal?.throwIfAborted();
            const stage = remoteStages.get(root.path)!;
            const manifest = folderManifests.get(root.path)!;
            if (
              !(await verifyRemoteFolderShape(
                owner,
                {
                  executionTargetId: destination.executionTargetId,
                  workspaceRoot: destination.workspaceRoot,
                },
                stage,
                manifest,
                manifest.markerName,
                signal,
              ))
            ) {
              throw new DirectSshTransferError(
                "DIRECT_SSH_INTEGRITY",
                "Staged folder entries do not match the saved transfer manifest.",
              );
            }
            const requested = posix.join(destination.relativePaths[0]!, root.name);
            const actual = await publishRemoteDirectory(
              owner,
              destination.executionTargetId,
              destination.workspaceRoot,
              stage,
              requested,
              signal,
            );
            published.push({
              sourcePath: root.path,
              destinationPath: `${destination.workspaceRoot}/${actual.path}`,
              renamed: actual.renamed,
              kind: "directory",
            });
            folderMarkersToRemove.push(
              posix.join(actual.path, folderManifests.get(root.path)!.markerName),
            );
          }
        },
        signal,
      );
    }
    if (source.kind === "workspace" && destination.kind === "local") {
      const target = destination.paths[0]!;
      for (const root of tree.roots.filter((entry) => entry.directory)) {
        signal?.throwIfAborted();
        const stage = localStages.get(root.path)!;
        const requested = join(target, root.name);
        const actual = await publishLocalDirectoryNoReplace(stage.path, requested, signal);
        await removeOwnedLocalStage(stage);
        published.push({
          sourcePath: `${source.workspaceRoot}/${root.path}`,
          destinationPath: actual,
          renamed: actual !== requested,
          kind: "directory",
        });
      }
    }
  } catch (error) {
    await Promise.all([...localStages.values()].map(removeOwnedLocalStage));
    const cancelled = signal?.aborted && /cancelled by user/i.test(String(signal.reason ?? ""));
    const interrupted = signal?.aborted && !cancelled;
    const retryableTransport = !(error instanceof DirectSshTransferError);
    if (
      !interrupted &&
      (cancelled || !retryableTransport) &&
      (error as { code?: string }).code !== "DIRECT_SSH_OUTCOME_UNKNOWN"
    ) {
      if (destination.kind === "workspace") {
        for (const stage of remoteStages.values()) {
          await withProductionWorkspaceOwner(
            readSshOwnerProductionOwner,
            destination.executionTargetId,
            (owner) =>
              cleanupRemoteDirectory(
                owner,
                destination.executionTargetId,
                destination.workspaceRoot,
                stage,
              ),
          ).catch(() => undefined);
        }
      }
    }
    throw error;
  }
  const hasWarnings = warnings.length > 0;
  await callbacks.transition({ type: "entriesSettled", hasWarnings });
  await callbacks.publish(published, hasWarnings, warnings);
  if (destination.kind === "workspace" && folderMarkersToRemove.length > 0) {
    await withProductionWorkspaceOwner(
      readSshOwnerProductionOwner,
      destination.executionTargetId,
      async (owner) => {
        for (const markerPath of folderMarkersToRemove) {
          await removePublishedFolderMarker(
            owner,
            destination.executionTargetId,
            destination.workspaceRoot,
            markerPath,
          );
        }
      },
      signal,
    );
  }
  await callbacks.transition({ type: "commitAcknowledged", hasWarnings });
}
