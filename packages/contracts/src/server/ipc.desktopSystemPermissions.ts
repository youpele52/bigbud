export const desktopSystemPermissions = [
  "accessibility",
  "screen-recording",
  "microphone",
  "full-disk-access",
] as const;
export type DesktopSystemPermission = (typeof desktopSystemPermissions)[number];

export type DesktopSystemPermissionState =
  | "granted"
  | "denied"
  | "not-requested"
  | "restricted"
  | "unknown";

/** Access macOS currently gives this bigbud app. Full Disk Access has no status query. */
export interface DesktopSystemPermissionsStatus {
  readonly accessibility: DesktopSystemPermissionState;
  readonly screenRecording: DesktopSystemPermissionState;
  readonly microphone: DesktopSystemPermissionState;
  /** What System Settings calls the Accessibility page on this macOS version. */
  readonly accessibilityPageName: string;
}

/** Present only in the macOS desktop app, so its presence also identifies that app. */
export interface DesktopSystemPermissionsBridge {
  /** Never prompts. */
  getSystemPermissions?: () => Promise<DesktopSystemPermissionsStatus | null>;
  /** Asks macOS when it has not been asked yet, otherwise opens the System Settings page. */
  openSystemPermission?: (permission: DesktopSystemPermission) => Promise<boolean | null>;
}
