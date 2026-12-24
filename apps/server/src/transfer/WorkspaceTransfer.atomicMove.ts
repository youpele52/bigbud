import { isDeepStrictEqual } from "node:util";
import type {
  WorkspaceTransferAuthority,
  WorkspaceTransferCheckpoint,
  WorkspaceTransferLease,
  WorkspaceTransferRequest,
  WorkspaceTransferResult,
} from "./WorkspaceTransfer.types.ts";

// Only an owner that can test the source identity AND content version, require
// destination absence and move in ONE transaction may implement this contract.
// A POSIX rename, even exclusive and descriptor-relative, does not qualify.
export interface AtomicMoveClaim {
  readonly transferId: string;
  readonly taskId: string;
  readonly operationId: string;
  readonly source: WorkspaceTransferRequest["source"];
  readonly destination: WorkspaceTransferRequest["destination"];
}
export type AtomicMoveStatus =
  | "unknown"
  | { claim: AtomicMoveClaim; outcome: "moved" | "retained"; receiptId: string };
export interface AtomicMoveOwner {
  readonly ownerId: string;
  readonly capability: "atomic-versioned-move-v1";
  move(
    claim: AtomicMoveClaim,
    leases: {
      read: WorkspaceTransferLease<"read">;
      write: WorkspaceTransferLease<"write">;
      remove: WorkspaceTransferLease<"remove">;
    },
    signal: AbortSignal,
  ): Promise<AtomicMoveStatus>;
  // A durable operation receipt, never inferred from pathname existence.
  status(claim: AtomicMoveClaim, signal: AbortSignal): Promise<AtomicMoveStatus>;
}
export async function runAtomicMove(
  request: WorkspaceTransferRequest,
  owner: AtomicMoveOwner | undefined,
  pair: Awaited<ReturnType<WorkspaceTransferAuthority["authorize"]>>,
  current: WorkspaceTransferCheckpoint | undefined,
  operationId: string,
  save: (next: WorkspaceTransferCheckpoint) => Promise<void>,
  signal: AbortSignal,
): Promise<WorkspaceTransferResult> {
  const { source, destination, transferId, taskId } = request;
  const uncertain = { status: "publicationUncertain" } as const;
  if (
    !owner ||
    owner.capability !== "atomic-versioned-move-v1" ||
    owner.ownerId !== source.ownerId ||
    source.ownerId !== destination.ownerId ||
    source.kind !== destination.kind ||
    request.operation !== "move" ||
    request.overwrite !== "create" ||
    destination.version !== null ||
    !/^[0-9a-f]{64}$/u.test(source.version) ||
    !operationId
  )
    throw new Error("An atomic version-conditional move owner is required.");
  const claim = { source, destination, transferId, taskId, operationId };
  const prefix = { offset: source.size, digest: source.version };
  const checkpoint = { request, stagingId: operationId, prefix };
  if (current && !isDeepStrictEqual(current.prefix, prefix)) return uncertain;
  if (current?.phase === "retained") return { status: "retained" };
  if (current && current.phase !== "moving") return uncertain;
  let evidence: AtomicMoveStatus;
  if (current) {
    // Even a crash after the write-ahead marker but before sending the command
    // never authorizes a second mutation. A missing receipt is not a negative ACK.
    evidence = await owner.status(structuredClone(claim), signal).catch(() => "unknown" as const);
  } else {
    const remove = await pair.authorizeRemoval();
    if (
      remove.role !== "remove" ||
      !remove.id ||
      remove.id === pair.read.id ||
      remove.id === pair.write.id
    )
      throw new Error("Distinct source removal authority required.");
    signal.throwIfAborted();
    await save({ ...checkpoint, phase: "moving" });
    await pair.recheck("publish");
    signal.throwIfAborted();
    evidence = await owner
      .move(structuredClone(claim), { read: pair.read, write: pair.write, remove }, signal)
      .catch(() => "unknown" as const);
  }
  if (
    evidence === "unknown" ||
    !isDeepStrictEqual(evidence.claim, claim) ||
    !evidence.receiptId?.trim()
  )
    return uncertain;
  if (evidence.outcome === "retained") {
    await save({ ...checkpoint, phase: "retained" });
    return { status: "retained" };
  }
  if (evidence.outcome !== "moved") return uncertain;
  const result = {
    status: "moved" as const,
    receipt: {
      ...prefix,
      transferId,
      stagingId: operationId,
      endpoint: destination,
      publicationId: evidence.receiptId,
    },
  };
  await save({ ...checkpoint, phase: "finished", result });
  return result;
}
