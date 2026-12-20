// Server-resolved identities only. fileId is canonical across aliases and mounts.
export interface WorkspaceTransferEndpoint {
  readonly kind: "local" | "remote";
  readonly ownerId: string;
  readonly rootId: string;
  readonly path: string;
  readonly fileId: string;
  readonly version: string | null; // null pins absence, never an unconditional overwrite
}

export interface WorkspaceTransferRequest {
  readonly transferId: string;
  readonly taskId: string;
  readonly revision: number;
  readonly source: WorkspaceTransferEndpoint & { readonly version: string; readonly size: number };
  readonly destination: WorkspaceTransferEndpoint;
  readonly operation: "copy" | "move";
  readonly overwrite: "create" | "replace" | "ask";
}

export interface WorkspaceTransferLease<Role extends "read" | "write" | "remove"> {
  readonly role: Role;
  readonly id: string;
}

export interface WorkspaceTransferAuthority {
  // Verify the exact ordered pair, policy and current task, not two independent grants.
  authorize(
    request: WorkspaceTransferRequest,
    signal: AbortSignal,
  ): Promise<{
    readonly read: WorkspaceTransferLease<"read">;
    readonly write: WorkspaceTransferLease<"write">;
    readonly revoked: AbortSignal;
    recheck(action: "open" | "write" | "publish"): Promise<void>;
    authorizeRemoval(): Promise<WorkspaceTransferLease<"remove">>;
    release(): Promise<void>;
  }>;
}

export interface WorkspaceTransferPrefix {
  readonly offset: number;
  readonly digest: string; // SHA-256 of exactly [0, offset), hex
}

interface PinnedStream<Endpoint extends WorkspaceTransferEndpoint = WorkspaceTransferEndpoint> {
  // Independently verify pinned identity/version and durable prefix. Maintain incremental
  // digests between calls; only recovery needs to scan the prior prefix.
  attest(offset: number): Promise<WorkspaceTransferPrefix & { readonly endpoint: Endpoint }>;
  close(): Promise<void>;
}

export interface WorkspaceTransferReader extends PinnedStream<WorkspaceTransferRequest["source"]> {
  read(offset: number, limit: number): Promise<Uint8Array>;
}

export interface WorkspaceTransferSource {
  open(
    endpoint: WorkspaceTransferRequest["source"],
    lease: WorkspaceTransferLease<"read">,
    signal: AbortSignal,
  ): Promise<WorkspaceTransferReader>;
  // Optional durable lookup for this exact deletion. Never inspect a pathname
  // to guess whether an earlier attempt removed it.
  reconcileRemoval?(
    source: WorkspaceTransferRequest["source"],
    receipt: WorkspaceTransferReceipt,
    signal: AbortSignal,
  ): Promise<"removed" | "retained" | "unknown">;
  // Atomic identity/version-conditional deletion. A lost response is not a refusal.
  remove(
    endpoint: WorkspaceTransferRequest["source"],
    lease: WorkspaceTransferLease<"remove">,
    signal: AbortSignal,
    publication: WorkspaceTransferReceipt,
  ): Promise<"removed" | "retained">;
}

export interface WorkspaceTransferStage {
  readonly endpoint: WorkspaceTransferEndpoint;
  readonly stagingId: string;
  readonly transferId: string;
}

export interface WorkspaceTransferReceipt extends WorkspaceTransferPrefix, WorkspaceTransferStage {
  readonly publicationId: string;
}

export interface WorkspaceTransferWriter extends PinnedStream {
  write(offset: number, bytes: Uint8Array): Promise<number>;
  // Atomically check lease, destination version and sealed staging digest, then publish once.
  publish(prefix: WorkspaceTransferPrefix): Promise<WorkspaceTransferReceipt>;
}

export interface WorkspaceTransferDestination {
  // Exclusive creation or reopen owned staging only; never append blindly on resume.
  open(
    stage: WorkspaceTransferStage,
    lease: WorkspaceTransferLease<"write">,
    signal: AbortSignal,
  ): Promise<WorkspaceTransferWriter>;
  // "absent" fences any earlier publication attempt before allowing another one.
  reconcile(
    stage: WorkspaceTransferStage,
    lease: WorkspaceTransferLease<"write">,
    signal: AbortSignal,
  ): Promise<"absent" | "unknown" | WorkspaceTransferReceipt>;
  discardOwned(stage: WorkspaceTransferStage): Promise<void>;
}

export type WorkspaceTransferOutcome = "copied" | "moved" | "bothCopies" | "removalUncertain";
export type WorkspaceTransferResult =
  | { readonly status: WorkspaceTransferOutcome; readonly receipt: WorkspaceTransferReceipt }
  | { readonly status: "overwriteConfirmationRequired" | "publicationUncertain" | "retained" };

export type WorkspaceTransferCheckpoint = {
  readonly request: WorkspaceTransferRequest;
  readonly stagingId: string;
  readonly prefix: WorkspaceTransferPrefix;
} & (
  | { readonly phase: "staging" | "publishing" | "discarding" | "moving" | "retained" }
  | { readonly phase: "published" | "removing"; readonly receipt: WorkspaceTransferReceipt }
  | {
      readonly phase: "finished";
      readonly result: Extract<WorkspaceTransferResult, { receipt: WorkspaceTransferReceipt }>;
    }
);

export interface WorkspaceTransferJournal<Checkpoint = WorkspaceTransferCheckpoint> {
  // Serialize across recovery and live calls. Each save must commit durably before returning,
  // even when a later operation in the callback fails. Never reuse transfer IDs.
  exclusive<T>(
    transferId: string,
    run: (current: Checkpoint | undefined, save: (next: Checkpoint) => Promise<void>) => Promise<T>,
  ): Promise<T>;
}

export interface WorkspaceTransferDependencies {
  readonly atomicMove?: import("./WorkspaceTransfer.atomicMove.ts").AtomicMoveOwner;
  readonly authority: WorkspaceTransferAuthority;
  readonly source: WorkspaceTransferSource;
  readonly destination: WorkspaceTransferDestination;
  readonly journal: WorkspaceTransferJournal;
  readonly progress?: (verifiedBytes: number, totalBytes: number) => void;
}
