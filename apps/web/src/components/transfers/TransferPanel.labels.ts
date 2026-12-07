import type { TransferState } from "@bigbud/contracts/transfer/transfer.schema.ts";

export const transferStateLabel: Record<TransferState, string> = {
  queued: "Queued",
  scanning: "Scanning",
  running: "Transferring",
  paused: "Paused",
  finalizing: "Finalizing",
  outcomeUnknown: "Transfer status unknown",
  done: "Completed",
  doneWithWarnings: "Completed with warnings",
  failed: "Transfer failed",
  cancelling: "Cancelling",
  cancelled: "Cancelled",
  expired: "Transfer expired",
};

export function transferItemName(path: string) {
  return path.split(/[\\/]/).findLast((segment) => segment.length > 0) ?? path;
}
