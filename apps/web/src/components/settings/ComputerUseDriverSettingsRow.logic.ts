import type {
  DesktopComputerUsePermissionSource,
  DesktopComputerUseReasonCode,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts";
import type { ComputerUseDriverTone } from "@bigbud/shared/cua-driver/settingsDecision";

/**
 * Allowlisted next-step copy per reason. Raw driver errors, paths and digests from another
 * profile are never shown; an unknown reason gets the generic fallback.
 */
export function computerUseDriverReasonCopy(
  reason: DesktopComputerUseReasonCode | undefined,
): string | null {
  switch (reason) {
    case "ready":
      return null;
    case "missing":
      return "Install the driver this build ships with to use desktop automation.";
    case "starting":
      return "The driver is starting. This usually takes a few seconds.";
    case "access-needed":
      return "Grant the requested system access to finish setup.";
    case "degraded":
      return "The driver is running with reduced capability. Check access, then check health.";
    case "incompatible":
      return "The installed driver did not pass validation. Repair reinstalls the approved version.";
    case "policy-mismatch":
      return "The driver's safety policy does not match this build. Repair restores it; no extra permissions are needed.";
    case "retired":
      return "The driver stopped and was not restarted automatically. Repair restarts it.";
    case "daemon-stopped":
      return "The driver is not running. Repair restarts it.";
    case "outdated":
      return "A newer approved driver is available for this build. Updating keeps the current version for rollback.";
    case "bundled-damaged":
      return "The driver bundled with bigbud is damaged. Update or reinstall bigbud.";
    case "system-runtime":
      return "bigbud uses a driver installed outside the app. Manage it with the tool that installed it.";
    case "unsupported-platform":
      return "Desktop automation is not available on this platform.";
    default:
      return "Check health for details, or restart bigbud.";
  }
}

export const COMPUTER_USE_TONE_CLASS: Record<ComputerUseDriverTone, string> = {
  progress: "text-blue-600 dark:text-blue-400",
  warning: "text-amber-600 dark:text-amber-400",
  error: "text-red-600 dark:text-red-400",
  success: "text-green-600 dark:text-green-400",
  neutral: "text-muted-foreground",
};

/** Technical details for the collapsed section; never paths or raw errors. */
export function computerUseDriverDetails(
  status: DesktopComputerUseRuntimeStatus,
  permissionSource?: DesktopComputerUsePermissionSource,
): ReadonlyArray<readonly [string, string]> {
  return [
    ["Selected version", status.version ?? "unknown"],
    ["Build install target", status.installTarget ?? status.expectedVersion],
    ["Platform", `${status.platform}/${status.architecture} (${status.platformHealth})`],
    ["Daemon", status.daemonState],
    ["Manifest", status.manifestSchema ? `schema ${status.manifestSchema}` : "not validated"],
    [
      "Policy",
      status.policyVersion
        ? `v${status.policyVersion}${status.policySha256 ? ` (${status.policySha256.slice(0, 12)}…)` : ""}`
        : "missing",
    ],
    ["Health", status.healthSummary ?? "not checked"],
    ...(permissionSource?.attribution
      ? [["Permission attribution", permissionSource.attribution] as const]
      : []),
    ...(permissionSource?.hostBundleId
      ? [["Host bundle", permissionSource.hostBundleId] as const]
      : []),
  ];
}
