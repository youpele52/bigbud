import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { RemoteAgentTransferProxyShape } from "../remote-agent/remoteAgentTransferProxy.ts";
import type { ResolvedTransferSpec } from "./transferResolvedSpec.ts";
import type { TransferExecutionRow } from "./transferJournal.ts";
import type { TransferJobEvent } from "./transferJob.state.ts";
import type {
  TransferManagerRuntime,
  TransferManagerSchedulerDependencies,
} from "./transferManager.scheduler.types.ts";
import { executionRowToResolvedSpec } from "./transferResolvedSpec.recovery.ts";

export async function loadTransferRuntime(
  dependencies: Pick<TransferManagerSchedulerDependencies, "listJobs" | "list">,
  transferId: string,
  proxy?: RemoteAgentTransferProxyShape,
) {
  const row = (await dependencies.listJobs()).find((item) => item.transferId === transferId);
  const snapshot = (await dependencies.list()).find((item) => item.transferId === transferId);
  if (!row || !snapshot) throw new Error(`Transfer ${transferId} does not exist.`);
  const spec = executionRowToResolvedSpec(row);
  if (!spec) throw new Error(`Transfer ${transferId} cannot be resumed by the agent manager.`);
  if (!proxy && spec.kind !== "directSsh")
    throw new Error("Transfer execution services are unavailable.");
  return restoredTransferRuntime(spec, proxy, snapshot, row.expiresAt);
}

export function restoredTransferRuntime(
  spec: ResolvedTransferSpec,
  proxy: RemoteAgentTransferProxyShape | undefined,
  snapshot: TransferSnapshot,
  expiresAt: string,
): TransferManagerRuntime {
  return {
    spec,
    ...(proxy ? { proxy } : {}),
    state: { state: snapshot.state, ...(snapshot.reason ? { reason: snapshot.reason } : {}) },
    resume: true,
    runs: 0,
    expiresAt: Date.parse(expiresAt),
  };
}

export function coldStartEvent(
  row: Pick<TransferExecutionRow, "kind" | "expiresAt">,
  snapshot: TransferSnapshot,
  now: number,
): TransferJobEvent | undefined {
  switch (snapshot.state) {
    case "queued":
    case "scanning":
    case "running":
      return { type: "pause", reason: "interrupted" };
    case "finalizing":
    case "outcomeUnknown":
      if (row.kind === "directSsh") {
        return directSshCommitResult(snapshot);
      }
      if (Date.parse(row.expiresAt) <= now) return { type: "expired" };
      return snapshot.state === "finalizing" ? { type: "commitOutcomeUnknown" } : undefined;
    default:
      return undefined;
  }
}

export function directSshCommitResult(snapshot: TransferSnapshot): TransferJobEvent {
  if (snapshot.published.length > 0) {
    return {
      type: snapshot.state === "finalizing" ? "commitAcknowledged" : "statusCommitted",
      hasWarnings: snapshot.warnings.length > 0,
    };
  }
  return {
    type: "failed",
    reason: "Could not confirm what Direct SSH saved. Check the destination before retrying.",
  };
}

export function reconnectAction(snapshot: TransferSnapshot, knownRuntime: boolean) {
  if (snapshot.state === "outcomeUnknown" && !knownRuntime) return "reconcile";
  if (snapshot.state === "cancelling") return "cancel";
  if (
    snapshot.state === "paused" &&
    ["interrupted", "reconnecting"].includes(snapshot.reason ?? "")
  )
    return "resume";
  return undefined;
}
