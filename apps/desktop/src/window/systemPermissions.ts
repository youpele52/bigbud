import { shell, systemPreferences } from "electron";
import {
  desktopSystemPermissions,
  type DesktopSystemPermission,
  type DesktopSystemPermissionState,
  type DesktopSystemPermissionsStatus,
} from "@bigbud/contracts/server/ipc.desktopSystemPermissions.ts";
import { MACOS_SCREEN_RECORDING_SETTINGS_URL } from "@bigbud/shared/screenRecording";
import { MACOS_MICROPHONE_SETTINGS_URL, requestMicrophoneAccess } from "../voice/microphone";
import { authorizedHandle, BROAD_RENDERER_ROLES } from "./ipcAuthorization";

const SETTINGS_URLS: Record<DesktopSystemPermission, string> = {
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  "screen-recording": MACOS_SCREEN_RECORDING_SETTINGS_URL,
  microphone: MACOS_MICROPHONE_SETTINGS_URL,
  "full-disk-access": "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
};

/** macOS 27.3 renamed the page; the page link and the permission itself are unchanged. */
export function accessibilityPageName(systemVersion: string): string {
  const [major = 0, minor = 0] = systemVersion.split(".").map(Number);
  return major > 27 || (major === 27 && minor >= 3)
    ? "System & App Protection Override"
    : "Accessibility";
}

function mediaState(kind: "microphone" | "screen"): DesktopSystemPermissionState {
  const status = systemPreferences.getMediaAccessStatus(kind);
  return status === "not-determined" ? "not-requested" : status;
}

export function readSystemPermissions(): DesktopSystemPermissionsStatus {
  return {
    accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "denied",
    screenRecording: mediaState("screen"),
    microphone: mediaState("microphone"),
    accessibilityPageName: accessibilityPageName(process.getSystemVersion()),
  };
}

export async function openSystemPermission(permission: unknown): Promise<boolean> {
  const name = desktopSystemPermissions.find((known) => known === permission);
  if (!name) return false;
  if (name === "microphone" && mediaState("microphone") === "not-requested") {
    await requestMicrophoneAccess();
    return true;
  }
  // Asking registers bigbud with macOS, which then offers it on the page opened below.
  if (name === "accessibility" && !systemPreferences.isTrustedAccessibilityClient(false)) {
    systemPreferences.isTrustedAccessibilityClient(true);
  }
  await shell.openExternal(SETTINGS_URLS[name]);
  return true;
}

export function registerSystemPermissionsIpc(
  channels: {
    readonly getSystemPermissions: string;
    readonly openSystemPermission: string;
  },
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== "darwin") return;
  authorizedHandle(channels.getSystemPermissions, BROAD_RENDERER_ROLES, () =>
    readSystemPermissions(),
  );
  authorizedHandle(
    channels.openSystemPermission,
    BROAD_RENDERER_ROLES,
    (_event, permission: unknown) => openSystemPermission(permission),
  );
}
