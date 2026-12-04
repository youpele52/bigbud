import { REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE } from "@bigbud/contracts/constants/remoteBackend.constant.ts";
import type { DesktopOpenRemoteBackendWindowResult } from "@bigbud/contracts/server/ipc.desktopRemoteBackend.ts";

import { isRemoteBackendWindowOffered } from "./remoteBackendWindow.gate";

export const REMOTE_BACKEND_WINDOWS_CLIENT_REFUSAL = {
  status: "unavailable",
  reason: "not-supported",
  message: REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE,
} as const satisfies DesktopOpenRemoteBackendWindowResult;

/**
 * On Windows every open request is refused before any window is made (decision 2026-11-27).
 * Asset binding stays as is: it only serves windows this shell opened, so it never binds there.
 */
export function gateRemoteBackendWindowsForPlatform<
  W extends { readonly open: (...args: never[]) => DesktopOpenRemoteBackendWindowResult },
>(windows: W, platform: string = process.platform): W {
  if (isRemoteBackendWindowOffered(platform)) return windows;
  const refuse = (() => REMOTE_BACKEND_WINDOWS_CLIENT_REFUSAL) as unknown as W["open"];
  return { ...windows, open: refuse };
}
