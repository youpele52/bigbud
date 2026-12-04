import { describe, expect, it, vi } from "vitest";
import { REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE } from "@bigbud/contracts/constants/remoteBackend.constant.ts";

import { isRemoteBackendWindowOffered } from "./remoteBackendWindow.gate";
import { gateRemoteBackendWindowsForPlatform } from "./remoteBackendWindow.platform";

function fakeWindows() {
  return {
    open: vi.fn((_profileId: unknown) => ({ status: "opened" as const })),
    bindAssets: vi.fn(() => false),
    profileFor: vi.fn(() => undefined),
  };
}

describe("remote backend windows on Windows clients (decision 2026-11-27)", () => {
  it("refuses every open on win32 without making a window", () => {
    const windows = fakeWindows();
    const gated = gateRemoteBackendWindowsForPlatform(windows, "win32");
    expect(gated.open("vps-1")).toEqual({
      status: "unavailable",
      reason: "not-supported",
      message: REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE,
    });
    expect(windows.open).not.toHaveBeenCalled();
    expect(gated.bindAssets).toBe(windows.bindAssets);
    expect(isRemoteBackendWindowOffered("win32")).toBe(false);
  });

  it("leaves macOS and Linux unchanged", () => {
    for (const platform of ["darwin", "linux"]) {
      const windows = fakeWindows();
      expect(gateRemoteBackendWindowsForPlatform(windows, platform)).toBe(windows);
      expect(isRemoteBackendWindowOffered(platform)).toBe(true);
    }
  });
});
