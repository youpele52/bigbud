import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  openWorkspaceCopyReader,
  openWorkspaceCopyWriter,
  rebuildWorkspaceCopyPrefix,
  WORKSPACE_COPY_CHUNK_BYTES,
  WORKSPACE_COPY_MAX_BYTES,
  type WorkspaceCopyReader,
  type WorkspaceCopyWriter,
} from "../workspace-access/WorkspaceOwner.copy.ts";
import { workspaceOwnerBinding } from "../workspace-access/WorkspaceOwner.lease.ts";
import type { Binding, Grant, TaskRef } from "../workspace-access/WorkspaceTaskAccess.types.ts";
import type { scopedCopyOwners } from "./WorkspaceTransfer.copyOwners.ts";
import { copyRequest } from "./WorkspaceTransfer.copyReplay.ts";
import type { WorkspaceCopyCheckpoint } from "./WorkspaceTransfer.journal.ts";

const empty = { offset: 0, digest: createHash("sha256").digest("hex") };
const hex = /^[a-f0-9]{64}$/u;

type Streaming = Extract<WorkspaceCopyCheckpoint, { phase: "streaming" }>;

// A fresh admission can replace the grant rows before it opens a reader. Keep
// the incarnations that produced this prefix, not any later admission's values.
export function bindCheckpointOwners(checkpoint: Streaming, grants: readonly [Grant, Grant]) {
  return checkpoint.ownerRevisions
    ? checkpoint
    : {
        ...checkpoint,
        ownerRevisions: {
          read: grants[0].destination.revision,
          create: grants[1].destination.revision,
        },
      };
}

export function matchesStream(
  task: TaskRef,
  id: string,
  grants: readonly [Grant, Grant],
  checkpoint: WorkspaceCopyCheckpoint,
) {
  const { version, size } = checkpoint.request.source;
  const { offset, digest } = checkpoint.prefix;
  return (
    checkpoint.phase === "streaming" &&
    checkpoint.request.revision <= task.revision &&
    hex.test(version) &&
    size <= WORKSPACE_COPY_MAX_BYTES &&
    offset <= size &&
    hex.test(digest) &&
    (offset !== 0 || digest === empty.digest) &&
    isDeepStrictEqual(
      checkpoint.request,
      copyRequest({ ...task, revision: checkpoint.request.revision }, id, grants, version, size),
    )
  );
}

export async function streamWorkspaceCopy(input: {
  owners: ReturnType<typeof scopedCopyOwners>;
  task: Binding;
  transferId: string;
  grants: readonly [Grant, Grant];
  signal: AbortSignal;
  current: WorkspaceCopyCheckpoint | undefined;
  save: (next: WorkspaceCopyCheckpoint) => Promise<void>;
  progress: (bytes: number, total: number) => void;
}) {
  const { owners, task, transferId, grants, signal, current, save, progress } = input;
  const readBinding = workspaceOwnerBinding(grants[0].destination, task);
  const createBinding = workspaceOwnerBinding(grants[1].destination, task);
  const leafIdentity = grants[0].destination.leafIdentity;
  if (!leafIdentity || grants[1].destination.leafIdentity !== null)
    return { status: "denied" } as const;
  let reader: WorkspaceCopyReader | undefined;
  let writer: WorkspaceCopyWriter | undefined;
  let checkpoint = current;
  let publishing = false;
  try {
    reader = await openWorkspaceCopyReader(
      readBinding,
      async (abort) => {
        await owners.verify(abort);
        return { ...owners.reader(), binding: readBinding, leafIdentity };
      },
      signal,
      current?.request.source,
    );
    const pinnedReader = reader;
    const { size, version } = pinnedReader;
    const request = copyRequest(task, transferId, grants, version, size);
    const saved = current?.prefix ?? empty;
    checkpoint = bindCheckpointOwners({ phase: "streaming", request, prefix: saved }, grants);
    await save(checkpoint);
    writer = await openWorkspaceCopyWriter(
      createBinding,
      async (abort) => {
        await owners.verify(abort);
        // Metadata revalidation cannot detect same-inode edits. The writer calls
        // this after ticket reservation, immediately before sending publish.
        if (publishing) {
          const final = await pinnedReader.attest(size);
          abort.throwIfAborted();
          if (final.offset !== size || final.digest !== version)
            throw new Error("Workspace copy source changed before publication.");
        }
        return { ...owners.creator(), binding: createBinding, leafIdentity: null };
      },
      signal,
      { size, version },
      randomUUID(),
    );
    // Anonymous staging is connection-local. Do not advance the old offset until
    // both fresh descriptors have rebuilt and attested its exact verified prefix.
    let prefix = await rebuildWorkspaceCopyPrefix(
      reader,
      writer,
      { size, version, ...saved },
      signal,
    );
    progress(prefix.offset, size);
    while (prefix.offset < size) {
      signal.throwIfAborted();
      const limit = Math.min(WORKSPACE_COPY_CHUNK_BYTES, size - prefix.offset);
      const chunk = await reader.read(prefix.offset, limit);
      signal.throwIfAborted();
      if (
        !chunk.length ||
        chunk.length > limit ||
        (await writer.write(prefix.offset, chunk)) !== chunk.length
      )
        throw new Error("Invalid scoped copy chunk.");
      const offset = prefix.offset + chunk.length;
      const a = await reader.attest(offset);
      const b = await writer.attest(offset);
      signal.throwIfAborted();
      if (a.offset !== offset || !isDeepStrictEqual(a, b))
        throw new Error("Scoped copy prefix mismatch.");
      prefix = a;
      checkpoint = bindCheckpointOwners({ phase: "streaming", request, prefix }, grants);
      await save(checkpoint);
      progress(offset, size);
    }
    if (prefix.digest !== version) throw new Error("Scoped copy version mismatch.");
    await owners.verify(signal);
    await save({ phase: "publishing", request, prefix });
    signal.throwIfAborted();
    publishing = true;
    const result = await writer.publish(prefix);
    if (result.kind === "denied") {
      await save({ phase: "denied", request, prefix });
      return {
        status: result.reason === "receipt-capacity" ? "receiptCapacity" : "denied",
      } as const;
    }
    if (result.kind !== "written" || result.version !== version)
      return { status: "publicationUncertain" } as const;
    await save({ phase: "confirmed", request, prefix, ownerVersion: result.version });
    return { status: "copied", version, size } as const;
  } catch {
    if (publishing) return { status: "publicationUncertain" } as const;
    if (!signal.aborted && checkpoint) return { status: "interrupted" } as const;
    if (checkpoint)
      await save({
        request: { ...checkpoint.request, revision: task.revision },
        prefix: checkpoint.prefix,
        phase: "denied",
      });
    return { status: "denied" } as const;
  } finally {
    await Promise.allSettled([reader?.close(), writer?.close()]);
  }
}
