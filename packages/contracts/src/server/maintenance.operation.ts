/** State of one tool update, from the click on Update now to the verified result. */
export const MAINTENANCE_OPERATION_STATES = [
  "refreshing",
  "previewing",
  "needs_approval",
  "waiting_for_tool",
  "rechecking",
  "snapshotting",
  "installing",
  "verifying",
  "restarting_service",
  "reconnecting",
  "done",
  "failed",
  "cancelled",
  "expired",
] as const;
export type MaintenanceOperationState = (typeof MAINTENANCE_OPERATION_STATES)[number];

export interface MaintenancePackageChange {
  name: string;
  from: string | null;
  to: string;
  kind: "requested" | "dependency" | "dependent";
}

export interface MaintenanceOperation {
  id: string;
  state: MaintenanceOperationState;
  version: string;
  /** Everything the installer will change, including the tool itself. Empty until previewed. */
  changes: readonly MaintenancePackageChange[];
  /** Background services bigbud restarts after the update. */
  services: readonly string[];
  /** Whether other apps may be using one of those services. */
  servicesShared: boolean;
  keepsOldCopy: boolean;
  /** Identifies the exact change list to approve. Null unless approval is needed. */
  digest: string | null;
  /** Chats and programs the update is waiting for, in plain words. */
  waitingFor: readonly string[];
  /** bigbud can't tell whether the tool is idle, and continues without waiting once approved. */
  idleUnconfirmed: boolean;
  /** Providers whose new messages wait in their queues right now. */
  holds: readonly string[];
  /** The installer has run for over 10 minutes. It is never stopped. */
  slow: boolean;
  /** It has run for over an hour, so the user should look at it. Its provider stays held. */
  stalled: boolean;
  canCancel: boolean;
  approvalExpires: number | null;
}
