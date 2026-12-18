import type {
  DesktopComputerUsePermissionsStatus,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts";
import { computerUseDriverReasonCopy } from "../settings/ComputerUseDriverSettingsRow.logic";
import { normalizeComputerUsePermissionMessage } from "./computerUsePermissionMessage";

export interface ComputerUseStartupRepairNotice {
  readonly title: string;
  readonly description: string;
  readonly type: "error" | "warning";
}

function formatPermissionName(name: string): string {
  switch (name) {
    case "accessibility":
      return "Accessibility";
    case "screen_recording":
      return "Screen Recording";
    case "screen_recording_capturable":
      return "Screen contents capturable";
    default:
      return name.replaceAll("_", " ");
  }
}

/** Reason-coded notice from a guarded bridge; `undefined` defers to the legacy rule. */
function reasonNotice(
  status: DesktopComputerUseRuntimeStatus,
): ComputerUseStartupRepairNotice | null | undefined {
  const copy = computerUseDriverReasonCopy(status.reasonCode) ?? "Open Settings for details.";
  switch (status.reasonCode) {
    case undefined:
      return undefined;
    case "missing":
      return { type: "warning", title: "Computer Use driver not installed", description: copy };
    case "outdated":
      return { type: "warning", title: "Computer Use driver update available", description: copy };
    case "retired":
    case "daemon-stopped":
    case "incompatible":
    case "policy-mismatch":
    case "bundled-damaged":
    case "degraded":
    case "unknown":
      return { type: "error", title: "Computer Use needs attention", description: copy };
    default:
      // Ready, starting, access-only, system or unsupported: no runtime notice.
      return null;
  }
}

export function getComputerUseStartupRuntimeNotice(
  status: DesktopComputerUseRuntimeStatus,
): ComputerUseStartupRepairNotice | null {
  const coded = reasonNotice(status);
  if (coded !== undefined) return coded;
  if (!status.repairRequired) return null;
  return {
    type: "error",
    title: "Computer Use needs repair",
    description: status.message
      ? normalizeComputerUsePermissionMessage(status.message)
      : "The desktop automation driver is not ready. Open Settings to repair it.",
  };
}

export function getComputerUseStartupPermissionsNotice(
  status: DesktopComputerUsePermissionsStatus,
): ComputerUseStartupRepairNotice | null {
  switch (status.accessState) {
    case "granted":
    case "not-required":
      return null;
    case "pending":
      return {
        type: "warning",
        title: "Waiting for approval",
        description: "Approve bigbud in system settings, then check access in Settings.",
      };
    case "unknown":
    case "unavailable":
      // Missing data is unknown, never a denial or a reason to repair.
      return {
        type: "warning",
        title: "Desktop access not confirmed",
        description: "Open Settings and check access to finish enabling Computer Use.",
      };
    default:
      break;
  }
  if (status.granted) return null;
  if (!status.runtimeAvailable || status.permissions.length === 0) {
    return {
      type: "error",
      title: "Computer Use needs repair",
      description: status.message
        ? normalizeComputerUsePermissionMessage(status.message)
        : "bigbud could not check desktop permissions. Open Settings to repair Computer Use.",
    };
  }

  const missingPermissions = status.permissions.filter((permission) => !permission.granted);
  return {
    type: "warning",
    title: "Desktop permissions needed",
    description: status.message
      ? normalizeComputerUsePermissionMessage(status.message)
      : missingPermissions
          .map((permission) => `${formatPermissionName(permission.name)}: not granted.`)
          .join("\n") ||
        "Approve the required desktop permissions to finish enabling Computer Use.",
  };
}
