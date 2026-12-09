import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { posix } from "node:path";

import type { DirectSshLocalTree } from "./execution.tree.ts";
import { assertDirectSshFileSize, DirectSshTransferError } from "./errors.ts";

export interface DirectSshFolderFileManifest {
  readonly sourcePath: string;
  readonly relativePath: string;
  readonly size: number;
  readonly sha256: string;
}

export interface DirectSshFolderManifest {
  readonly directories: ReadonlyArray<string>;
  readonly files: ReadonlyArray<DirectSshFolderFileManifest>;
  readonly digest: string;
  readonly markerName: string;
  readonly filesByPath: ReadonlyMap<string, DirectSshFolderFileManifest>;
  readonly sizeBytes: number | undefined;
}

export async function makeDirectSshFolderManifest(
  rootPath: string,
  rootName: string,
  rootIndex: number,
  transferId: string,
  tree: DirectSshLocalTree,
  signal?: AbortSignal,
): Promise<DirectSshFolderManifest> {
  const directories = tree.directories
    .filter((entry) => entry.rootPath === rootPath)
    .map((entry) => {
      const relativePath = posix.relative(rootName, entry.relativePath);
      return relativePath === "." ? "" : relativePath;
    })
    .toSorted();
  const files: DirectSshFolderFileManifest[] = [];
  for (const entry of tree.files.filter((file) => file.rootPath === rootPath)) {
    signal?.throwIfAborted();
    assertDirectSshFileSize(entry.path, entry.bytes);
    files.push({
      sourcePath: entry.path,
      relativePath: posix.relative(rootName, entry.relativePath),
      size: entry.bytes,
      sha256: await digestLocalFile(entry.path, entry.bytes, signal),
    });
  }
  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  const manifestData = JSON.stringify({
    directories,
    files: files.map(({ relativePath, size, sha256 }) => [relativePath, size, sha256]),
  });
  const markerName = directSshFolderMarkerName(transferId, rootIndex);
  if (files.some((file) => file.relativePath === markerName)) {
    throw new DirectSshTransferError(
      "DIRECT_SSH_OWNER",
      "The source folder contains a reserved Direct SSH recovery marker name.",
    );
  }
  return {
    directories,
    files,
    digest: createHash("sha256").update(manifestData).digest("hex"),
    markerName,
    filesByPath: new Map(files.map((file) => [file.relativePath, file])),
    sizeBytes: sumManifestFileSizes(files),
  };
}

export function directSshFolderMarkerName(transferId: string, rootIndex: number): string {
  return `.xfer-root-${transferId}-${rootIndex}`;
}

async function digestLocalFile(
  path: string,
  expectedSize: number,
  signal?: AbortSignal,
): Promise<string> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    signal?.throwIfAborted();
    size += chunk.byteLength;
    hash.update(chunk);
  }
  if (size !== expectedSize)
    throw new DirectSshTransferError(
      "DIRECT_SSH_SOURCE_CHANGED",
      "Local folder source changed while its manifest was prepared.",
    );
  return hash.digest("hex");
}

function sumManifestFileSizes(
  files: ReadonlyArray<DirectSshFolderFileManifest>,
): number | undefined {
  let total = 0;
  for (const file of files) {
    total += file.size;
    if (!Number.isSafeInteger(total)) return undefined;
  }
  return total;
}
