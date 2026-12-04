import { createHash } from "node:crypto";
import { posix } from "node:path";

import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { DirectSshTransferError } from "./errors.ts";
import { openDirectSshDownload } from "./download.ts";
import type {
  DirectSshFolderFileManifest,
  DirectSshFolderManifest,
} from "./execution.folderManifest.ts";

export interface DirectSshPublishedFolder {
  readonly path: string;
  readonly markerPath: string;
}

export async function verifyRemoteStagedFile(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly relativePath: string;
  },
  expected: Pick<DirectSshFolderFileManifest, "size" | "sha256">,
  signal?: AbortSignal,
): Promise<boolean> {
  const info = await owner.workspaceEntryInfo(input);
  if (info.kind === "missing") return false;
  if (info.kind !== "file" || info.size !== expected.size) {
    throw new DirectSshTransferError(
      "DIRECT_SSH_INTEGRITY",
      "A staged folder entry does not match the saved transfer manifest.",
    );
  }
  const download = await openDirectSshDownload(owner, input, signal);
  if (download.sizeBytes !== expected.size) throw folderIntegrity();
  const hash = createHash("sha256");
  for await (const chunk of download.chunks) {
    signal?.throwIfAborted();
    hash.update(chunk);
  }
  if (hash.digest("hex") !== expected.sha256) throw folderIntegrity();
  return true;
}

export async function removePublishedFolderMarker(
  owner: SshOwnerClientWorkspaceClient,
  executionTargetId: string,
  workspaceRoot: string,
  markerPath: string,
): Promise<void> {
  await owner.deleteSshOwnerWorkspaceEntry({
    executionTargetId,
    workspaceRoot,
    relativePath: markerPath,
    expectedDirectory: false,
  });
}

export async function findPublishedFolder(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly destinationParent: string;
    readonly requestedPath: string;
    readonly transferId: string;
    readonly rootIndex: number;
  },
  manifest: DirectSshFolderManifest,
  signal?: AbortSignal,
): Promise<DirectSshPublishedFolder | undefined> {
  const requestedName = posix.basename(input.requestedPath);
  const extension = posix.extname(requestedName);
  const stem = extension ? requestedName.slice(0, -extension.length) : requestedName;
  for (let suffix = 1; suffix <= 100; suffix++) {
    signal?.throwIfAborted();
    const name = suffix === 1 ? requestedName : `${stem} (${suffix})${extension}`;
    const candidate = posix.join(input.destinationParent, name);
    const info = await owner.workspaceEntryInfo({
      executionTargetId: input.executionTargetId,
      workspaceRoot: input.workspaceRoot,
      relativePath: candidate,
    });
    if (info.kind !== "directory") continue;
    const markerPath = posix.join(candidate, manifest.markerName);
    const marker = await readFolderMarker(owner, input, markerPath);
    const record = marker ? parseFolderMarker(marker) : undefined;
    if (!record || record.transferId !== input.transferId || record.rootIndex !== input.rootIndex)
      continue;
    if (record.manifestDigest !== manifest.digest) {
      await removePublishedFolderMarker(
        owner,
        input.executionTargetId,
        input.workspaceRoot,
        markerPath,
      ).catch(() => undefined);
      throw new DirectSshTransferError(
        "DIRECT_SSH_SOURCE_CHANGED",
        "The local folder changed after its staged copy was published.",
      );
    }
    if (!(await verifyRemoteFolder(owner, input, candidate, manifest, manifest.markerName, signal)))
      throw folderIntegrity();
    return { path: candidate, markerPath };
  }
  return undefined;
}

export async function verifyRemoteFolder(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
  },
  folderPath: string,
  expected: DirectSshFolderManifest,
  markerName: string,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!(await verifyRemoteFolderShape(owner, input, folderPath, expected, markerName, signal)))
    return false;
  for (const file of expected.files) {
    if (
      !(await verifyRemoteStagedFile(
        owner,
        { ...input, relativePath: posix.join(folderPath, file.relativePath) },
        file,
        signal,
      ))
    )
      return false;
  }
  return true;
}

export async function verifyRemoteFolderShape(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
  },
  folderPath: string,
  expected: DirectSshFolderManifest,
  markerName: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const info = await owner.workspaceEntryInfo({ ...input, relativePath: folderPath });
  if (info.kind !== "directory") return false;
  const entries = await owner.listSshOwnerWorkspaceDirectory(
    { ...input, relativeDir: folderPath },
    signal,
  );
  if (entries.truncated) throw folderIntegrity();
  const dirs = new Set<string>([""]);
  const remoteFiles = new Map<string, number>();
  const pending = [folderPath];
  while (pending.length > 0) {
    signal?.throwIfAborted();
    const current = pending.pop()!;
    const listing =
      current === folderPath
        ? entries
        : await owner.listSshOwnerWorkspaceDirectory({ ...input, relativeDir: current }, signal);
    if (listing.truncated) throw folderIntegrity();
    for (const child of listing.entries) {
      if (child.nameNotUtf8) throw folderIntegrity();
      if (current === folderPath && child.name === markerName) continue;
      const path = posix.join(current, child.name);
      const relativePath = posix.relative(folderPath, path);
      if (child.directory) {
        dirs.add(relativePath);
        pending.push(path);
      } else {
        const fileInfo = await owner.workspaceEntryInfo({ ...input, relativePath: path });
        if (fileInfo.kind !== "file") throw folderIntegrity();
        remoteFiles.set(relativePath, fileInfo.size);
      }
    }
  }
  return (
    dirs.size === expected.directories.length &&
    expected.directories.every((path) => dirs.has(path)) &&
    remoteFiles.size === expected.files.length &&
    expected.files.every((file) => remoteFiles.get(file.relativePath) === file.size)
  );
}

export async function readFolderMarker(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly transferId: string;
    readonly rootIndex: number;
  },
  markerPath: string,
): Promise<string | undefined> {
  const info = await owner.workspaceEntryInfo({ ...input, relativePath: markerPath });
  if (info.kind === "missing") return undefined;
  if (info.kind !== "file" || info.size > 4096) throw folderIntegrity();
  const marker = await owner.readSshOwnerWorkspaceFile({
    executionTargetId: input.executionTargetId,
    workspaceRoot: input.workspaceRoot,
    relativePath: markerPath,
    kind: "preview",
  });
  return Buffer.from(marker.data).toString("utf8");
}

export function markerValue(
  input: { readonly transferId: string; readonly rootIndex: number },
  manifestDigest: string,
): string {
  return JSON.stringify({
    version: 1,
    transferId: input.transferId,
    rootIndex: input.rootIndex,
    manifestDigest,
  });
}

export function parseFolderMarker(
  value: string,
):
  | { readonly transferId: string; readonly rootIndex: number; readonly manifestDigest: string }
  | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "version" in parsed &&
      parsed.version === 1 &&
      "transferId" in parsed &&
      typeof parsed.transferId === "string" &&
      "rootIndex" in parsed &&
      typeof parsed.rootIndex === "number" &&
      Number.isInteger(parsed.rootIndex) &&
      "manifestDigest" in parsed &&
      typeof parsed.manifestDigest === "string" &&
      /^[0-9a-f]{64}$/u.test(parsed.manifestDigest)
    ) {
      return {
        transferId: parsed.transferId,
        rootIndex: parsed.rootIndex,
        manifestDigest: parsed.manifestDigest,
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const folderIntegrity = () =>
  new DirectSshTransferError(
    "DIRECT_SSH_INTEGRITY",
    "Remote folder content does not match its saved transfer manifest.",
  );
