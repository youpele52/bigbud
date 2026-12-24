// Internal coordinator inputs only. Never deserialize from tool arguments.
export interface Caller {
  readonly backendId: string;
  readonly threadId: string;
}
export interface TaskRef extends Caller {
  readonly taskId: string;
  readonly revision: number;
}
export interface Turn {
  readonly sessionEpoch: string;
  readonly turnId: string;
}
export interface NativeTurn {
  readonly nativeThreadId: string;
  readonly nativeTurnId: string;
}
export interface Binding extends TaskRef, Turn, NativeTurn {
  readonly publicationId?: string;
  readonly bindTicket?: NonNullable<
    import("./WorkspaceOwner.ts").WorkspaceOwnerBinding["bindTicket"]
  >;
  readonly handle: string;
}

/** Original verified segment, not a queue flush or provider invocation. */
export interface Origin {
  readonly threadId: string;
  readonly commandId: string;
  readonly messageId: string;
  readonly sourceSequence: number;
  readonly turnSequence: number;
}
export interface Grant {
  readonly destination: import("@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts").WorkspaceDestination;
  readonly operation: string;
}
export type Status =
  | "pending"
  | "active"
  | "waiting"
  | "suspended"
  | "completed"
  | "abandoned"
  | "superseded"
  | "revoked";
export interface Task extends TaskRef {
  readonly status: Status;
  readonly grants: readonly Grant[];
  readonly challengeId: string | null;
  readonly assignmentId: string | null;
}
export interface PendingTurn extends Task {
  readonly handle: string | null;
}
export type Admission = Caller &
  Turn & { readonly origin: Origin; readonly additionalOrigins?: readonly Origin[] } & (
    | {
        readonly kind: "new" | "question";
        readonly grants: readonly Grant[];
        readonly assignmentId?: string;
      }
    | {
        readonly kind: "continue";
        readonly askWhich?: true;
        readonly copyRenewal?: import("./WorkspaceCopyRenew.ts").WorkspaceCopyRenewal;
        readonly taskId: string;
        readonly revision: number;
        readonly grants: readonly Grant[];
      }
  );
export type Invocation = Binding & {
  readonly grant: Grant;
  readonly invocationId: string;
  readonly digest: string;
};
export type Outcome = "succeeded" | "failed" | "unknown";
export interface Receipt {
  readonly status: "reserved" | "dispatched" | Outcome;
  readonly resultId: string | null;
}
