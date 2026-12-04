import { createHash } from "node:crypto";

import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import {
  PROOF_FILE_CHUNK_BYTES,
  PROOF_FILE_DIGEST_MAX_BYTES,
} from "../../ssh/sshOwnerClient.codec.workspace.read.ts";
import { DirectSshTransferError, assertDirectSshFileSize } from "./errors.ts";

export interface DirectSshDownload {
  readonly sizeBytes: number;
  readonly chunks: AsyncIterable<Uint8Array>;
}

/** Reads a stable owner file in bounded chunks and verifies its host SHA-256 before yielding. */
export async function openDirectSshDownload(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly relativePath: string;
  },
  signal?: AbortSignal,
): Promise<DirectSshDownload> {
  const stat = await owner.readSshOwnerWorkspaceFile({ ...input, kind: "stat" }, signal);
  const version = stat.version;
  if (!version)
    throw new DirectSshTransferError("DIRECT_SSH_OWNER", "Remote file stat was unavailable.");
  assertDirectSshFileSize(input.relativePath, version.sizeBytes);
  const chunkCount = Math.ceil(version.sizeBytes / PROOF_FILE_CHUNK_BYTES);
  const digests: string[] = [];
  for (let offset = 0; offset < version.sizeBytes; offset += 32 * PROOF_FILE_CHUNK_BYTES) {
    signal?.throwIfAborted();
    const remaining = version.sizeBytes - offset;
    const length = Math.min(
      PROOF_FILE_DIGEST_MAX_BYTES,
      Math.ceil(remaining / PROOF_FILE_CHUNK_BYTES) * PROOF_FILE_CHUNK_BYTES,
    );
    const digest = await owner.readSshOwnerWorkspaceFile(
      { ...input, kind: "digest", offset, length },
      signal,
    );
    if (!digest.sha256)
      throw new DirectSshTransferError("DIRECT_SSH_OWNER", "Remote checksum unavailable.");
    digests.push(digest.sha256);
  }
  const chunks = (async function* () {
    let total = 0;
    let segmentHash = createHash("sha256");
    let segmentIndex = 0;
    for (let index = 0; index < chunkCount; index++) {
      signal?.throwIfAborted();
      const part = await owner.readSshOwnerWorkspaceFile(
        { ...input, kind: "chunk", offset: index * PROOF_FILE_CHUNK_BYTES },
        signal,
      );
      if (
        part.version &&
        (part.version.inode !== version.inode ||
          part.version.changedUnixSeconds !== version.changedUnixSeconds)
      ) {
        throw new DirectSshTransferError(
          "DIRECT_SSH_SOURCE_CHANGED",
          "Remote file changed during download.",
        );
      }
      if (!part.data.byteLength || part.data.byteLength > version.sizeBytes - total) {
        if (version.sizeBytes !== 0)
          throw new DirectSshTransferError(
            "DIRECT_SSH_SOURCE_CHANGED",
            "Remote file size changed during download.",
          );
      }
      segmentHash.update(part.data);
      total += part.data.byteLength;
      const segmentLength = Math.min(
        32 * PROOF_FILE_CHUNK_BYTES,
        version.sizeBytes - segmentIndex * 32 * PROOF_FILE_CHUNK_BYTES,
      );
      if (
        total === (segmentIndex + 1) * 32 * PROOF_FILE_CHUNK_BYTES ||
        total === version.sizeBytes
      ) {
        if (segmentHash.digest("hex") !== digests[segmentIndex]) {
          throw new DirectSshTransferError(
            "DIRECT_SSH_INTEGRITY",
            "Remote file checksum did not match.",
          );
        }
        segmentIndex++;
        segmentHash = createHash("sha256");
      }
      if (part.data.byteLength > segmentLength) {
        throw new DirectSshTransferError(
          "DIRECT_SSH_SOURCE_CHANGED",
          "Remote file chunk exceeded its expected segment.",
        );
      }
      yield part.data;
    }
    if (total !== version.sizeBytes) {
      throw new DirectSshTransferError(
        "DIRECT_SSH_SOURCE_CHANGED",
        "Remote file size changed during download.",
      );
    }
  })();
  return { sizeBytes: version.sizeBytes, chunks };
}
