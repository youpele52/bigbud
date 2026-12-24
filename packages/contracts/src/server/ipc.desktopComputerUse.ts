export type DesktopComputerUseRuntimeSource = "bundled" | "managed" | "system" | "missing";

export interface DesktopComputerUsePermissionItem {
  readonly name: string;
  readonly granted: boolean;
}

export interface DesktopComputerUsePermissionSource {
  readonly attribution: string | null;
  readonly embedded: boolean | null;
  readonly hostBundleId: string | null;
}

/**
 * Explicit access classification. `denied`/`revoked` need an explicit platform signal and
 * `not-required` an explicit verified classification; an incomplete or failed query is
 * `unknown`, never a grant or a denial.
 */
export type DesktopComputerUseAccessState =
  | "granted"
  | "not-required"
  | "access-needed"
  | "pending"
  | "denied"
  | "revoked"
  | "unknown"
  | "unavailable";

export interface DesktopComputerUsePermissionsStatus {
  /** Same opaque identity as the paired status read; differing ids must not be combined. */
  readonly runtimeId?: string | null;
  readonly accessState?: DesktopComputerUseAccessState;
  readonly runtimeAvailable: boolean;
  readonly granted: boolean;
  readonly message: string | null;
  readonly pendingHostAccessibilityApproval?: boolean;
  readonly permissions: ReadonlyArray<DesktopComputerUsePermissionItem>;
  readonly source?: DesktopComputerUsePermissionSource;
}

/** Bounded cause behind a status; UI copy is chosen from this, never from raw errors. */
export type DesktopComputerUseReasonCode =
  | "ready"
  | "missing"
  | "starting"
  | "access-needed"
  | "degraded"
  | "incompatible"
  | "policy-mismatch"
  | "retired"
  | "daemon-stopped"
  | "outdated"
  | "bundled-damaged"
  | "system-runtime"
  | "unsupported-platform"
  | "unknown";

/** The one managed operation the desktop would accept now, for `installTarget`. */
export type DesktopComputerUseOperation = "none" | "install" | "repair" | "update";

export interface DesktopComputerUseRuntimeStatus {
  /**
   * Opaque identity of the live runtime (host, selected generation, policy, daemon
   * incarnation); `null` without a live daemon. Rotates on any change, including respawns.
   */
  readonly runtimeId?: string | null;
  /** Opaque revision of the selection and its allowed operation; present even when missing. */
  readonly selectionRevision?: string;
  /** A validated initial start or a completed, acknowledged recovery. */
  readonly recoveryReady?: boolean;
  readonly reasonCode?: DesktopComputerUseReasonCode;
  readonly permittedOperation?: DesktopComputerUseOperation;
  /** The exact version this build installs; a build target, not a live update check. */
  readonly installTarget?: string;
  /** Set by bridges that enforce `DesktopComputerUseInstallRequest`. */
  readonly guardedInstall?: boolean;
  available: boolean;
  ready: boolean;
  repairRequired: boolean;
  state:
    | "missing"
    | "installed-unvalidated"
    | "incompatible"
    | "starting"
    | "ready"
    | "degraded"
    | "unavailable";
  source: DesktopComputerUseRuntimeSource;
  binaryPath: string | null;
  version: string | null;
  expectedVersion: string;
  manifestSchema: string | null;
  policyVersion: string | null;
  policySha256: string | null;
  daemonState: "stopped" | "starting" | "ready" | "restarting" | "degraded";
  platform: string;
  architecture: string;
  platformHealth: "ready" | "degraded" | "unsupported";
  healthSummary: string | null;
  lastError: string | null;
  message: string | null;
  diagnostics: string | null;
}

export interface DesktopComputerUseInstallRequest {
  readonly intent: Exclude<DesktopComputerUseOperation, "none">;
  /** The `selectionRevision` the user confirmed; a changed selection is refused. */
  readonly expectedSelectionRevision: string;
}

export type DesktopComputerUseInstallOutcome =
  | "applied"
  | "cancelled"
  | "unchanged"
  | "rolled-back"
  | "failed";

export interface DesktopComputerUseInstallResult {
  /** `true` only for `applied` with a verified post-refresh runtime. */
  ok: boolean;
  readonly outcome?: DesktopComputerUseInstallOutcome;
  status: DesktopComputerUseRuntimeStatus;
}

export interface DesktopComputerUseBridge {
  getComputerUseRuntimeStatus: () => Promise<DesktopComputerUseRuntimeStatus>;
  getComputerUsePermissionsStatus: () => Promise<DesktopComputerUsePermissionsStatus>;
  requestComputerUsePermissions: () => Promise<DesktopComputerUsePermissionsStatus>;
  installComputerUseRuntime: (
    request?: DesktopComputerUseInstallRequest,
  ) => Promise<DesktopComputerUseInstallResult>;
  runComputerUseDoctor: () => Promise<DesktopComputerUseRuntimeStatus>;
}
