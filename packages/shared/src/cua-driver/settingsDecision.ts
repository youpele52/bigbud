import type {
  DesktopComputerUseOperation,
  DesktopComputerUsePermissionsStatus,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts/server/ipc.desktopComputerUse.ts";

/**
 * Browser-safe status-to-action decision shared by Settings, the enable flow and startup
 * notices. It only chooses what to offer: the desktop owns the facts and rechecks eligibility
 * (selection revision, intent, install lock) immediately before acting. Never authorize from
 * display strings, `available`, `repairRequired` or `result.ok`.
 */
export type ComputerUseDriverTone = "progress" | "warning" | "error" | "success" | "neutral";

export interface ComputerUseDriverAction {
  readonly kind: Exclude<DesktopComputerUseOperation, "none"> | "check-health" | "none";
  readonly label: string;
  /** Desktop-shown confirmation required before an update; `null` for no confirmation. */
  readonly confirmation: string | null;
}

export interface ComputerUseDriverDecision {
  readonly headline: string;
  readonly tone: ComputerUseDriverTone;
  readonly sourceLabel: string;
  readonly action: ComputerUseDriverAction;
  /** Offer **Check access** (a consent prompt) only for a valid runtime that needs it. */
  readonly offerAccessCheck: boolean;
  readonly automationReady: boolean;
}

export interface ComputerUseDriverDecisionInput {
  readonly status: DesktopComputerUseRuntimeStatus | null;
  readonly permissions: DesktopComputerUsePermissionsStatus | null;
  readonly enabled: boolean;
  readonly loading: boolean;
  /** Another install, repair, health or access operation is running. */
  readonly operationPending: boolean;
}

const NONE: ComputerUseDriverAction = { kind: "none", label: "", confirmation: null };
const CHECK_HEALTH: ComputerUseDriverAction = {
  kind: "check-health",
  label: "Check health",
  confirmation: null,
};

export function computerUseSourceLabel(status: DesktopComputerUseRuntimeStatus | null): string {
  switch (status?.source) {
    case "bundled":
      return "Bundled with bigbud";
    case "managed":
      return "Installed and managed by bigbud";
    case "system":
      return "Existing system installation";
    case "missing":
      return "Not installed";
    default:
      return "Unknown";
  }
}

/**
 * Automation ready: enabled, a validated runtime with completed recovery, and confirmed access
 * from a permission read paired with the same live runtime. Nothing else qualifies.
 */
export function isComputerUseAutomationReady(input: ComputerUseDriverDecisionInput): boolean {
  const { status, permissions } = input;
  if (!input.enabled || input.operationPending || !status || !permissions) return false;
  if (!status.ready || status.recoveryReady !== true || !status.runtimeId) return false;
  if (permissions.runtimeId !== status.runtimeId) return false;
  return permissions.accessState === "granted" || permissions.accessState === "not-required";
}

function managedAction(status: DesktopComputerUseRuntimeStatus): ComputerUseDriverAction {
  const target = status.installTarget ?? status.expectedVersion;
  switch (status.permittedOperation) {
    case "install":
      return { kind: "install", label: `Install Cua Driver ${target}`, confirmation: null };
    case "repair":
      return { kind: "repair", label: "Repair", confirmation: null };
    case "update":
      return {
        kind: "update",
        label: `Update to ${target}`,
        confirmation:
          `Update the Cua Driver from ${status.version ?? "the current version"} to ${target}? ` +
          "Computer use and the bigbud backend restart briefly. The current version is kept " +
          "and restored automatically if the update does not start correctly.",
      };
    default:
      return CHECK_HEALTH;
  }
}

function accessDecision(
  permissions: DesktopComputerUsePermissionsStatus | null,
): { readonly headline: string; readonly offer: boolean } | null {
  switch (permissions?.accessState) {
    case "pending":
      return { headline: "Waiting for approval", offer: false };
    case "access-needed":
    case "denied":
    case "revoked":
      return { headline: "Access needed", offer: true };
    case "unknown":
    case undefined:
      return { headline: "Access not confirmed", offer: true };
    default:
      return null;
  }
}

export function decideComputerUseDriver(
  input: ComputerUseDriverDecisionInput,
): ComputerUseDriverDecision {
  const { status } = input;
  const base = {
    sourceLabel: computerUseSourceLabel(status),
    offerAccessCheck: false,
    automationReady: false,
  };
  if (!status) {
    return input.loading
      ? { ...base, headline: "Checking Computer Use", tone: "progress", action: NONE }
      : { ...base, headline: "Computer Use status unavailable", tone: "warning", action: NONE };
  }
  // An older bridge cannot enforce the guarded install: status and passive rechecks only.
  if (status.guardedInstall !== true) {
    return {
      ...base,
      headline: status.ready ? "Driver running" : "Driver needs attention",
      tone: status.ready ? "neutral" : "warning",
      action: CHECK_HEALTH,
    };
  }
  const action = input.operationPending ? NONE : managedAction(status);
  switch (status.reasonCode) {
    case "starting":
      return { ...base, headline: "Starting", tone: "progress", action: NONE };
    case "unsupported-platform":
      return { ...base, headline: "Not supported on this platform", tone: "neutral", action: NONE };
    case "missing":
      return { ...base, headline: "Not installed", tone: "neutral", action };
    case "bundled-damaged":
      return {
        ...base,
        headline: "Bundled driver damaged: update or reinstall bigbud",
        tone: "error",
        action: CHECK_HEALTH,
      };
    case "system-runtime":
      return { ...base, headline: "Using a system driver", tone: "neutral", action: CHECK_HEALTH };
    case "retired":
      return { ...base, headline: "Stopped: restart required", tone: "error", action };
    case "policy-mismatch":
    case "incompatible":
    case "daemon-stopped":
    case "degraded":
      return { ...base, headline: "Needs repair", tone: "error", action };
    default:
      break;
  }
  // A working older driver stays usable while an update is offered; only access gates it.
  const updateAvailable = status.reasonCode === "outdated";
  // A running driver that lacks only permissions is an access problem, never a repair.
  const accessOnly = status.reasonCode === "access-needed";
  const access =
    accessDecision(input.permissions) ??
    (accessOnly ? { headline: "Access needed", offer: true } : null);
  if ((status.ready || accessOnly) && access) {
    return {
      ...base,
      headline: access.headline,
      tone: "warning",
      action,
      offerAccessCheck: access.offer && !input.operationPending,
    };
  }
  if (!status.ready) {
    return { ...base, headline: "Driver needs attention", tone: "warning", action };
  }
  const automationReady = isComputerUseAutomationReady(input);
  const headline = automationReady ? "Ready" : input.enabled ? "Checking readiness" : "Installed";
  return {
    ...base,
    headline: updateAvailable ? `${headline} · update available` : headline,
    tone: automationReady ? "success" : updateAvailable ? "warning" : "neutral",
    action,
    automationReady,
  };
}
