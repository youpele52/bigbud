import { runAtomicMove } from "./WorkspaceTransfer.atomicMove.ts";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { TRANSFER_LITERAL_MAX_BYTES } from "./transferLiteralSender.ts";
import type {
  WorkspaceTransferDependencies,
  WorkspaceTransferOutcome,
  WorkspaceTransferPrefix,
  WorkspaceTransferReader,
  WorkspaceTransferReceipt,
  WorkspaceTransferRequest,
  WorkspaceTransferResult,
  WorkspaceTransferStage,
  WorkspaceTransferWriter,
} from "./WorkspaceTransfer.types.ts";

const emptyPrefix = { offset: 0, digest: createHash("sha256").digest("hex") };

// Only a recoverable transport interruption retains uncommitted staging.
export class WorkspaceTransferDisconnected extends Error {}

function validate(request: WorkspaceTransferRequest) {
  const { source, destination, revision } = request;
  if (
    !request.taskId ||
    !request.transferId ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    !source.version ||
    !Number.isSafeInteger(source.size) ||
    source.size < 0 ||
    ![source, destination].every(
      (endpoint) => endpoint.ownerId && endpoint.rootId && endpoint.path && endpoint.fileId,
    ) ||
    source.fileId === destination.fileId ||
    (source.ownerId === destination.ownerId &&
      source.rootId === destination.rootId &&
      source.path === destination.path) ||
    (request.operation !== "copy" && request.operation !== "move")
  )
    throw new Error("Invalid or aliased workspace transfer.");
}

function verifyReceipt(
  stage: WorkspaceTransferStage,
  prefix: WorkspaceTransferPrefix,
  receipt: WorkspaceTransferReceipt,
) {
  return (
    Boolean(receipt.publicationId.trim()) &&
    isDeepStrictEqual(receipt, { ...stage, ...prefix, publicationId: receipt.publicationId })
  );
}

async function verifyPrefix(
  request: WorkspaceTransferRequest,
  reader: WorkspaceTransferReader,
  writer: WorkspaceTransferWriter,
  offset: number,
  signal: AbortSignal,
): Promise<WorkspaceTransferPrefix> {
  signal.throwIfAborted();
  const source = await reader.attest(offset);
  signal.throwIfAborted();
  const destination = await writer.attest(offset);
  signal.throwIfAborted();
  if (
    !isDeepStrictEqual(source.endpoint, request.source) ||
    !isDeepStrictEqual(destination.endpoint, request.destination) ||
    source.offset !== offset ||
    destination.offset !== offset ||
    !/^[a-f0-9]{64}$/.test(source.digest) ||
    source.digest !== destination.digest
  )
    throw new Error("Workspace transfer identity or integrity mismatch.");
  return { offset, digest: source.digest };
}

export async function runWorkspaceTransfer(
  input: WorkspaceTransferRequest,
  dependencies: WorkspaceTransferDependencies,
  signal: AbortSignal,
): Promise<WorkspaceTransferResult> {
  const request = structuredClone(input);
  validate(request);
  const { source, destination, journal, authority } = dependencies;
  const { transferId, overwrite } = request;
  const { size } = request.source;
  signal.throwIfAborted();
  return journal.exclusive<WorkspaceTransferResult>(transferId, async (current, save) => {
    if (current && !isDeepStrictEqual(current.request, request))
      throw new Error("Workspace transfer replay mismatch.");
    signal.throwIfAborted();
    const pair = await authority.authorize(request, signal);
    const stop = new AbortController();
    const live = AbortSignal.any([signal, pair.revoked, stop.signal]);
    const stagingId = current ? current.stagingId : randomUUID();
    const stage = { stagingId, transferId, endpoint: request.destination };
    let prefix = current ? current.prefix : emptyPrefix;
    const checkpoint = () => ({ request, stagingId, prefix });
    const discard = async () => {
      await save({ ...checkpoint(), phase: "discarding" });
      await destination.discardOwned(stage);
    };
    try {
      live.throwIfAborted();
      if (
        !pair.read.id ||
        !pair.write.id ||
        pair.read.id === pair.write.id ||
        pair.read.role !== "read" ||
        pair.write.role !== "write"
      ) {
        throw new Error("Distinct workspace transfer leases required.");
      }
      if (
        overwrite === "ask" ||
        (overwrite === "replace"
          ? !request.destination.version
          : overwrite !== "create" || request.destination.version !== null)
      ) {
        return { status: "overwriteConfirmationRequired" };
      }
      if (current?.phase === "finished") {
        // A terminal checkpoint is evidence, not permission to repair or repeat
        // the operation. Reject a receipt transplanted from another stage/pair.
        const { result } = current;
        if (
          !stagingId ||
          prefix.offset !== size ||
          !/^[a-f0-9]{64}$/u.test(prefix.digest) ||
          (request.operation === "copy") !== (result.status === "copied") ||
          !verifyReceipt(stage, prefix, result.receipt)
        )
          return { status: "publicationUncertain" };
        return result;
      }
      if (request.operation === "move" && request.source.ownerId === request.destination.ownerId)
        return await runAtomicMove(
          request,
          dependencies.atomicMove,
          pair,
          current,
          stagingId,
          save,
          live,
        );
      if (current?.phase === "discarding") {
        await destination.discardOwned(stage);
        throw new Error("Workspace transfer discarded.");
      }
      if (
        (current && !["staging", "publishing", "published", "removing"].includes(current.phase)) ||
        !stagingId ||
        !/^[a-f0-9]{64}$/.test(prefix.digest) ||
        !Number.isSafeInteger(prefix.offset) ||
        prefix.offset < 0 ||
        prefix.offset > size ||
        (current && current.phase !== "staging" && prefix.offset !== size)
      )
        throw new Error("Invalid workspace checkpoint.");

      let receipt: WorkspaceTransferReceipt | undefined;
      if (current?.phase === "publishing" || current?.phase === "published") {
        const found = await destination
          .reconcile(stage, pair.write, live)
          .catch(() => "unknown" as const);
        if (
          found === "unknown" ||
          (current.phase === "published" && !isDeepStrictEqual(current.receipt, found))
        )
          return { status: "publicationUncertain" };
        if (found !== "absent") receipt = found;
      } else if (current?.phase === "removing") {
        receipt = current.receipt;
      }
      if (!receipt) {
        await save({ ...checkpoint(), phase: "staging" });
        let reader: WorkspaceTransferReader | undefined;
        let writer: WorkspaceTransferWriter | undefined;
        let publishing = false;
        let cleanup = false;
        try {
          await pair.recheck("open");
          live.throwIfAborted();
          reader = await source.open(request.source, pair.read, live);
          await pair.recheck("write");
          live.throwIfAborted();
          writer = await destination.open(stage, pair.write, live);
          const observed = await verifyPrefix(request, reader, writer, prefix.offset, live);
          if (!isDeepStrictEqual(observed, prefix))
            throw new Error("Workspace transfer prefix changed.");
          while (prefix.offset < size) {
            live.throwIfAborted();
            const limit = Math.min(TRANSFER_LITERAL_MAX_BYTES, size - prefix.offset);
            const bytes = await reader.read(prefix.offset, limit);
            if (!bytes.length || bytes.length > limit)
              throw new Error("Invalid workspace transfer chunk.");
            let written = 0;
            while (written < bytes.length) {
              live.throwIfAborted();
              await pair.recheck("write");
              live.throwIfAborted();
              const count = await writer.write(prefix.offset + written, bytes.subarray(written));
              if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - written)
                throw new Error("Invalid workspace write count.");
              written += count;
            }
            prefix = await verifyPrefix(request, reader, writer, prefix.offset + written, live);
            await save({ ...checkpoint(), phase: "staging" });
            dependencies.progress?.(prefix.offset, size);
          }
          live.throwIfAborted();
          await save({ ...checkpoint(), phase: "publishing" });
          await pair.recheck("publish");
          live.throwIfAborted();
          publishing = true;
          receipt = await writer.publish(prefix);
        } catch (error) {
          const cancelled = live.aborted;
          stop.abort();
          if (publishing) return { status: "publicationUncertain" };
          cleanup = cancelled || !(error instanceof WorkspaceTransferDisconnected);
          throw error;
        } finally {
          stop.abort();
          await Promise.allSettled([reader?.close(), writer?.close()]);
          if (cleanup) await discard();
        }
      }
      if (!verifyReceipt(stage, prefix, receipt)) return { status: "publicationUncertain" };
      const finish = async (status: WorkspaceTransferOutcome) => {
        const result = { status, receipt };
        await save({ ...checkpoint(), phase: "finished", result });
        return result;
      };
      if (current?.phase === "removing") {
        if (request.operation !== "move") return { status: "publicationUncertain" };
        const status = await source
          .reconcileRemoval?.(request.source, receipt, live)
          .catch(() => "unknown" as const);
        if (status === "removed" || status === "retained")
          return finish(status === "removed" ? "moved" : "bothCopies");
        return { status: "removalUncertain", receipt };
      }
      await save({ ...checkpoint(), phase: "published", receipt });
      if (request.operation === "copy") return finish("copied");

      const removalSignal = AbortSignal.any([signal, pair.revoked]);
      if (removalSignal.aborted) return finish("bothCopies");
      const removal = await pair.authorizeRemoval().catch(() => undefined);
      if (
        !removal?.id ||
        removal.role !== "remove" ||
        removal.id === pair.read.id ||
        removal.id === pair.write.id ||
        removalSignal.aborted
      )
        return finish("bothCopies");
      await save({ ...checkpoint(), phase: "removing", receipt });
      if (removalSignal.aborted) return finish("bothCopies");
      const removed = await source
        .remove(request.source, removal, removalSignal, receipt)
        .catch(() => "unknown" as const);
      if (removed !== "retained" && removed !== "removed")
        return { status: "removalUncertain", receipt };
      return finish(removed === "removed" ? "moved" : "bothCopies");
    } finally {
      await pair.release();
    }
  });
}
