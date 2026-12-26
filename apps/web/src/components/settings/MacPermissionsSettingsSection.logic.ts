import type {
  DesktopSystemPermission,
  DesktopSystemPermissionState,
  DesktopSystemPermissionsStatus,
} from "@bigbud/contracts/server/ipc.desktopSystemPermissions.ts";

export type TrackedPermission = Exclude<DesktopSystemPermission, "full-disk-access">;

const NAMES: Record<TrackedPermission, string> = {
  accessibility: "Accessibility",
  "screen-recording": "Screen Recording",
  microphone: "Microphone",
};

export const PERMISSION_STATE_COPY: Record<
  DesktopSystemPermissionState,
  { readonly label: string; readonly className: string }
> = {
  granted: { label: "Allowed", className: "text-green-600 dark:text-green-400" },
  denied: { label: "Not allowed", className: "text-amber-600 dark:text-amber-400" },
  "not-requested": { label: "Not requested yet", className: "text-muted-foreground" },
  restricted: {
    label: "Restricted by this Mac’s settings",
    className: "text-amber-600 dark:text-amber-400",
  },
  unknown: { label: "Status unavailable", className: "text-muted-foreground" },
};

export function permissionState(
  status: DesktopSystemPermissionsStatus | null,
  permission: TrackedPermission,
): DesktopSystemPermissionState {
  if (!status) return "unknown";
  return permission === "screen-recording" ? status.screenRecording : status[permission];
}

const list = new Intl.ListFormat("en", { type: "conjunction" });

/** One line for a feature that links here: what is still missing, or that all of it is allowed. */
export function summarizePermissions(
  status: DesktopSystemPermissionsStatus | null,
  permissions: ReadonlyArray<TrackedPermission>,
): { readonly text: string; readonly className: string } {
  if (!status) return { text: "Checking access…", className: "text-muted-foreground" };
  const names = (matching: ReadonlyArray<TrackedPermission>) =>
    list.format(matching.map((permission) => NAMES[permission]));
  const missing = permissions.filter(
    (permission) => permissionState(status, permission) !== "granted",
  );
  return missing.length
    ? {
        text: `Needs access: ${names(missing)}.`,
        className: PERMISSION_STATE_COPY.denied.className,
      }
    : {
        text: `Allowed: ${names(permissions)}.`,
        className: PERMISSION_STATE_COPY.granted.className,
      };
}
