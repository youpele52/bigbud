import type { TransferState, TransferWarning } from "@bigbud/contracts/transfer/transfer.schema.ts";

export type TransferJobEvent =
  | { readonly type: "lanesOpened" }
  | { readonly type: "laneUnavailable"; readonly reason: string }
  | { readonly type: "manifestComplete" }
  | {
      readonly type: "entriesSettled";
      readonly hasWarnings: boolean;
      readonly warnings?: ReadonlyArray<TransferWarning>;
    }
  | { readonly type: "commitAcknowledged"; readonly hasWarnings: boolean }
  | { readonly type: "commitOutcomeUnknown" }
  | { readonly type: "statusCommitted"; readonly hasWarnings: boolean }
  | { readonly type: "statusUncommitted" }
  | { readonly type: "statusUnknown" }
  | { readonly type: "pause"; readonly reason: "user" | "reconnecting" | "interrupted" }
  | { readonly type: "resume" }
  | { readonly type: "cancel" }
  | { readonly type: "cancelAcknowledged" }
  | { readonly type: "failed"; readonly reason: string }
  | { readonly type: "expired" };

export interface TransferJobTransition {
  readonly state: TransferState;
  readonly reason?: string;
}

const terminalStates = new Set<TransferState>([
  "done",
  "doneWithWarnings",
  "failed",
  "cancelled",
  "expired",
]);

const transition = (state: TransferState, reason?: string): TransferJobTransition =>
  reason === undefined ? { state } : { state, reason };

/** Pure lifecycle reducer shared by reconnect, user control and COMMIT recovery. */
export function reduceTransferJob(
  current: TransferJobTransition,
  event: TransferJobEvent,
): TransferJobTransition {
  const { state } = current;
  if (terminalStates.has(state)) return current;

  switch (event.type) {
    case "lanesOpened":
      return state === "queued" ? transition("scanning") : current;
    case "laneUnavailable":
      return state === "queued" ? transition("queued", event.reason) : current;
    case "manifestComplete":
      return state === "scanning" ? transition("running") : current;
    case "entriesSettled":
      return state === "running" ? transition("finalizing") : current;
    case "commitAcknowledged":
      return state === "finalizing"
        ? transition(event.hasWarnings ? "doneWithWarnings" : "done")
        : current;
    case "commitOutcomeUnknown":
      return state === "finalizing" ? transition("outcomeUnknown") : current;
    case "statusCommitted":
      return state === "outcomeUnknown"
        ? transition(event.hasWarnings ? "doneWithWarnings" : "done")
        : current;
    case "statusUncommitted":
      return state === "outcomeUnknown" ? transition("finalizing") : current;
    case "statusUnknown":
      return state === "outcomeUnknown" ? transition("failed", "TRANSFER_UNKNOWN") : current;
    case "pause":
      return state === "queued" || state === "scanning" || state === "running"
        ? transition("paused", event.reason)
        : current;
    case "resume":
      return state === "paused" ? transition("queued", "resume") : current;
    case "cancel":
      return state === "queued" ||
        state === "scanning" ||
        state === "running" ||
        state === "paused" ||
        state === "finalizing" ||
        state === "outcomeUnknown"
        ? transition("cancelling")
        : current;
    case "cancelAcknowledged":
      return state === "cancelling" ? transition("cancelled") : current;
    case "failed":
      return transition("failed", event.reason);
    case "expired":
      if (state === "outcomeUnknown" || state === "finalizing")
        return transition(
          "failed",
          "The transfer expired before publication could be confirmed. Check the destination before retrying.",
        );
      return state === "queued" || state === "paused" ? transition("expired") : current;
  }
}
