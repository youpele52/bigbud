import { beforeEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({
  trusted: vi.fn((_prompt: boolean) => false),
  media: { screen: "granted", microphone: "granted" } as Record<string, string>,
  open: vi.fn(async (_url: string) => undefined),
  handle: vi.fn(),
  requestMicrophone: vi.fn(async () => undefined),
}));
vi.mock("electron", () => ({
  shell: { openExternal: os.open },
  systemPreferences: {
    isTrustedAccessibilityClient: os.trusted,
    getMediaAccessStatus: (kind: string) => os.media[kind],
  },
}));
vi.mock("./ipcAuthorization", () => ({ authorizedHandle: os.handle, BROAD_RENDERER_ROLES: [] }));
vi.mock("../voice/microphone", () => ({
  MACOS_MICROPHONE_SETTINGS_URL: "microphone-page",
  requestMicrophoneAccess: os.requestMicrophone,
}));

import {
  accessibilityPageName,
  openSystemPermission,
  readSystemPermissions,
  registerSystemPermissionsIpc,
} from "./systemPermissions";

beforeEach(() => {
  vi.clearAllMocks();
  os.trusted.mockReturnValue(false);
  os.media = { screen: "granted", microphone: "granted" };
  Object.defineProperty(process, "getSystemVersion", {
    configurable: true,
    value: () => "27.3.1",
  });
});

describe("macOS system permissions", () => {
  it("reads status without prompting", () => {
    os.media = { screen: "denied", microphone: "not-determined" };
    expect(readSystemPermissions()).toEqual({
      accessibility: "denied",
      screenRecording: "denied",
      microphone: "not-requested",
      accessibilityPageName: "System & App Protection Override",
    });
    expect(os.trusted.mock.calls).toEqual([[false]]);
  });

  it.each([
    ["26.4", "Accessibility"],
    ["27.2.1", "Accessibility"],
    ["27.3", "System & App Protection Override"],
    ["28.0", "System & App Protection Override"],
  ])("names the Accessibility page on macOS %s", (version, name) => {
    expect(accessibilityPageName(version)).toBe(name);
  });

  it("registers with macOS before opening Accessibility, only while access is missing", async () => {
    expect(await openSystemPermission("accessibility")).toBe(true);
    expect(os.trusted).toHaveBeenCalledWith(true);
    expect(os.open).toHaveBeenCalledWith(expect.stringContaining("Privacy_Accessibility"));

    os.trusted.mockClear().mockReturnValue(true);
    await openSystemPermission("accessibility");
    expect(os.trusted).not.toHaveBeenCalledWith(true);
  });

  it("uses the system prompt for a first microphone request and the page afterwards", async () => {
    os.media.microphone = "not-determined";
    await openSystemPermission("microphone");
    expect(os.requestMicrophone).toHaveBeenCalledOnce();
    expect(os.open).not.toHaveBeenCalled();

    os.media.microphone = "denied";
    await openSystemPermission("microphone");
    expect(os.open).toHaveBeenCalledWith("microphone-page");
  });

  it("refuses unknown names", async () => {
    expect(await openSystemPermission("https://example.com")).toBe(false);
    expect(os.open).not.toHaveBeenCalled();
  });

  it("registers its channels only on macOS", () => {
    const channels = { getSystemPermissions: "get", openSystemPermission: "open" };
    registerSystemPermissionsIpc(channels, "win32");
    registerSystemPermissionsIpc(channels, "linux");
    expect(os.handle).not.toHaveBeenCalled();
    registerSystemPermissionsIpc(channels, "darwin");
    expect(os.handle).toHaveBeenCalledTimes(2);
  });
});
