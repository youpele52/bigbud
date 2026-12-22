import type {
  MaintenanceOperation,
  MaintenanceOperationState,
  MaintenancePackageChange,
} from "@bigbud/contracts/server/maintenance.operation.ts";

const FINISHED_STATES: ReadonlySet<MaintenanceOperationState> = new Set([
  "done",
  "failed",
  "cancelled",
  "expired",
]);

export function isOperationActive(
  operation: MaintenanceOperation | null | undefined,
): operation is MaintenanceOperation {
  return operation != null && !FINISHED_STATES.has(operation.state);
}

export function joinNames(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function describeState(operation: MaintenanceOperation): string | null {
  switch (operation.state) {
    case "refreshing":
    case "previewing":
    case "rechecking":
    case "snapshotting":
      return "Preparing…";
    case "needs_approval":
      return "Ready for you to review";
    case "waiting_for_tool":
      return operation.waitingFor.length > 0
        ? `Waiting for ${joinNames(operation.waitingFor)}`
        : "Waiting for the tool to be free";
    case "installing":
      return "Installing…";
    case "verifying":
      return "Checking…";
    case "restarting_service":
      return "Restarting service…";
    case "reconnecting":
      return "Reconnecting…";
    case "expired":
      return "The update expired before it could start. Choose Update now to try again.";
    case "cancelled":
      return "Update cancelled";
    // The row's own status and reason describe these.
    case "done":
    case "failed":
      return null;
  }
}

/** Plain-words progress for the row, or null when the row already says it. */
export function describeOperation(operation: MaintenanceOperation): string | null {
  const label = describeState(operation);
  if (operation.stalled && operation.state === "installing")
    return "Still installing after an hour. bigbud won’t stop it, because that could break the tool. Check your system’s process list for the installer, and close any window where it is waiting for you.";
  return label && operation.slow && isOperationActive(operation)
    ? `${label} Taking longer than usual.`
    : label;
}

export function describePackageChange(change: MaintenancePackageChange): string {
  return change.from ? `${change.from} to ${change.to}` : `${change.to} (new)`;
}

const startedPrograms = new Set<string>();
const startedOperations = new Set<string>();
const openedApprovals = new Set<string>();

/** Remembers, for this window session, that the user asked for this program's next operation. */
export function markUpdateStarted(programId: string): void {
  startedPrograms.add(programId);
}

export function forgetUpdateStarted(programId: string): void {
  startedPrograms.delete(programId);
}

/**
 * True once per change list, and only for an operation this window started. Closing the dialog
 * without deciding leaves the row's Review button instead of opening it again.
 */
export function takeApprovalAutoOpen(
  programId: string,
  operation: MaintenanceOperation | null | undefined,
): boolean {
  if (!isOperationActive(operation)) return false;
  if (startedPrograms.delete(programId)) startedOperations.add(operation.id);
  if (operation.state !== "needs_approval" || !startedOperations.has(operation.id)) return false;
  const key = `${operation.id}:${operation.digest}`;
  if (openedApprovals.has(key)) return false;
  openedApprovals.add(key);
  return true;
}
