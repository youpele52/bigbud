import { createHash } from "node:crypto";

import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { MAX_WORKSPACE_PATCH_FRAME_BYTES } from "../../ssh/sshOwnerClient.codec.workspacePatch.ts";
import { DirectSshTransferError } from "./errors.ts";
import { asTransferStageOwner } from "./stageOwner.ts";
import { ownerError } from "./upload.commit.ts";

export interface DirectSshUploadSource {
  readonly sizeBytes: number;
  readonly openChunks: () => AsyncIterable<Uint8Array>;
  readonly expectedSha256?: string;
}

export async function digestSource(
  source: DirectSshUploadSource,
  signal?: AbortSignal,
): Promise<string> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of source.openChunks()) {
    signal?.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > source.sizeBytes) throw sourceChanged();
    hash.update(chunk);
  }
  if (bytes !== source.sizeBytes) throw sourceChanged();
  return hash.digest("hex");
}

export async function sendChunks(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly relativePath: string;
  },
  stagePath: string,
  source: DirectSshUploadSource,
  uploadId: Uint8Array,
  expectedDigest: string,
  resumeOffset: number,
  signal?: AbortSignal,
  onBytes?: (bytesDone: number) => void | Promise<void>,
): Promise<void> {
  const hash = createHash("sha256");
  let sourceOffset = 0;
  let offset = resumeOffset;
  for await (const chunk of source.openChunks()) {
    signal?.throwIfAborted();
    hash.update(chunk);
    for (let cursor = 0; cursor < chunk.byteLength; cursor += MAX_WORKSPACE_PATCH_FRAME_BYTES) {
      const frameEnd = Math.min(cursor + MAX_WORKSPACE_PATCH_FRAME_BYTES, chunk.byteLength);
      const skip = Math.max(0, Math.min(frameEnd - cursor, resumeOffset - sourceOffset - cursor));
      if (skip === frameEnd - cursor) continue;
      const data = chunk.subarray(cursor + skip, frameEnd);
      if (offset + data.byteLength > source.sizeBytes) throw sourceChanged();
      const part = await asTransferStageOwner(owner).workspacePatch({
        ...input,
        relativePath: stagePath,
        transferStage: true,
        step: "part",
        uploadId,
        offset,
        data,
      });
      if (part.refusal !== "none" || part.received !== offset + data.byteLength) {
        throw ownerError("Remote upload part failed.", part.refusal);
      }
      offset += data.byteLength;
      await onBytes?.(offset);
    }
    sourceOffset += chunk.byteLength;
  }
  if (sourceOffset !== source.sizeBytes || hash.digest("hex") !== expectedDigest)
    throw sourceChanged();
}

export function sourceChanged(): DirectSshTransferError {
  return new DirectSshTransferError(
    "DIRECT_SSH_SOURCE_CHANGED",
    "Local source changed during upload.",
  );
}
