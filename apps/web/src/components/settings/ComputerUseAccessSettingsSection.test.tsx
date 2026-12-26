import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockSettings = vi.hoisted(() => ({
  computerUseEnabled: false,
  computerUseDeliveryMode: "background" as "background" | "foreground",
  hasSeenComputerUsePrompt: false,
  computerUseCheckInIntervalMs: 10 * 60_000,
  computerUseActionTimeoutMs: 15 * 60_000,
}));
const mockNativeApi = vi.hoisted(() => ({ present: true as boolean }));
const mockComputerUse = vi.hoisted(() => ({
  permissions: null as null | {
    runtimeAvailable: boolean;
    granted: boolean;
    pendingHostAccessibilityApproval?: boolean;
    message: string | null;
    permissions: Array<{ name: string; granted: boolean }>;
    source?: { attribution: string | null; embedded: boolean | null; hostBundleId: string | null };
  },
}));

vi.mock("../../hooks/useSettings", () => ({
  useSettings: () => mockSettings,
  useUpdateSettings: () => ({ updateSettings: vi.fn() }),
}));

vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => (mockNativeApi.present ? ({} as never) : null),
}));

vi.mock("../../lib/desktopComputerUseReactQuery", () => ({
  useDesktopComputerUseStatus: () => ({ data: null, isLoading: false }),
  useDesktopComputerUsePermissions: () => ({
    data: mockComputerUse.permissions,
    isLoading: false,
  }),
  desktopComputerUsePermissionsQueryOptions: () => ({ queryKey: ["permissions"] }),
  setDesktopComputerUseStatusQueryData: vi.fn(),
  setDesktopComputerUsePermissionsQueryData: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

import { ComputerUseAccessSettingsSection } from "./ComputerUseAccessSettingsSection";
import { computerUseDriverDetails } from "./ComputerUseDriverSettingsRow.logic";
import { SettingsAiIcon } from "./SettingsAiIcon";
import { normalizeComputerUsePermissionMessage } from "../computer-use/computerUsePermissionMessage";

vi.mock("../../lib/systemPermissions", () => ({
  useSystemPermissions: () => ({
    accessibility: "denied",
    screenRecording: "granted",
    microphone: "granted",
    accessibilityPageName: "Accessibility",
  }),
}));
vi.mock("./settingsAnchor", () => ({
  SettingsAnchorLink: ({ children }: { children: string }) => <button>{children}</button>,
  useSettingsAnchorTarget: () => false,
}));

const setMacDesktopApp = (mac: boolean) =>
  vi.stubGlobal("window", { desktopBridge: mac ? { getSystemPermissions: vi.fn() } : {} });

describe("ComputerUseAccessSettingsSection", () => {
  beforeEach(() => setMacDesktopApp(true));
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    Object.defineProperty(Navigator.prototype, "platform", {
      configurable: true,
      value: "MacIntel",
    });
  });

  beforeEach(() => {
    mockSettings.computerUseEnabled = false;
    mockSettings.computerUseDeliveryMode = "background";
    mockNativeApi.present = true;
    mockComputerUse.permissions = null;
  });

  it("renders nothing outside the desktop shell", () => {
    mockNativeApi.present = false;

    expect(renderToStaticMarkup(<ComputerUseAccessSettingsSection />)).toBe("");
  });

  it("uses the shared AI artwork for the Computer Use heading", () => {
    const markup = renderToStaticMarkup(<ComputerUseAccessSettingsSection />);

    expect(markup).toContain(renderToStaticMarkup(<SettingsAiIcon className="size-3" />));
    expect(markup).not.toContain("lucide-bot");
  });

  it("shows limited capability guidance when desktop automation is disabled", () => {
    mockSettings.computerUseEnabled = false;

    const markup = renderToStaticMarkup(<ComputerUseAccessSettingsSection />);

    expect(markup).toContain("Computer Use");
    expect(markup).toContain("Limited capability");
    expect(markup).toContain("agents cannot open or read native apps");
    expect(markup).toContain("Check-in interval");
    expect(markup).toContain("Action timeout");
  });

  it("shows the macOS permissions row in the desktop shell on macOS", () => {
    mockSettings.computerUseEnabled = true;

    const markup = renderToStaticMarkup(<ComputerUseAccessSettingsSection />);

    expect(markup).toContain("macOS permissions");
    expect(markup).toContain("Needs access: Accessibility.");
    expect(markup).toContain("Go to macOS permissions");
    expect(markup).toContain("Computer use interaction preference");
    expect(markup).toContain("Background");
    expect(markup).toContain("Unsupported actions stop");
  });

  it("shows pending host approval", () => {
    mockSettings.computerUseEnabled = true;
    mockComputerUse.permissions = {
      runtimeAvailable: true,
      granted: false,
      pendingHostAccessibilityApproval: true,
      message: "Approve Accessibility, then check again.",
      permissions: [{ name: "accessibility", granted: false }],
      source: {
        attribution: "host",
        embedded: true,
        hostBundleId: "ai.bigbud.desktop.dev",
      },
    };

    const markup = renderToStaticMarkup(<ComputerUseAccessSettingsSection />);

    expect(markup).toContain("Waiting for Accessibility approval");
  });

  it("hides technical guidance after all permissions are granted", () => {
    mockSettings.computerUseEnabled = true;
    mockComputerUse.permissions = {
      runtimeAvailable: true,
      granted: true,
      message: "ℹ️ Embedded mode: status reflects the HOST app's TCC grant.",
      permissions: [{ name: "accessibility", granted: true }],
      source: {
        attribution: "host",
        embedded: true,
        hostBundleId: "ai.bigbud.desktop.dev",
      },
    };

    const markup = renderToStaticMarkup(<ComputerUseAccessSettingsSection />);

    expect(markup).not.toContain("Embedded mode:");
    expect(markup).not.toContain("Permission attribution:");
  });

  it("uses generic desktop wording on non-mac platforms", () => {
    Object.defineProperty(Navigator.prototype, "platform", {
      configurable: true,
      value: "Linux x86_64",
    });
    setMacDesktopApp(false);
    mockSettings.computerUseEnabled = true;

    const markup = renderToStaticMarkup(<ComputerUseAccessSettingsSection />);

    expect(markup).toContain("Desktop permissions");
    expect(markup).toContain("native desktop apps");
    expect(markup).not.toContain("macOS permissions");
    expect(markup).not.toContain("Calendar and Reminders");
    expect(markup).not.toContain("System Settings");
  });

  it("shows no macOS wording in a browser on a Mac", () => {
    setMacDesktopApp(false);

    const markup = renderToStaticMarkup(<ComputerUseAccessSettingsSection />);

    expect(markup).toContain("Desktop permissions");
    expect(markup).not.toContain("macOS");
  });

  it("keeps identity details in the driver details", () => {
    const details = computerUseDriverDetails({} as never, {
      attribution: "host",
      embedded: true,
      hostBundleId: "ai.bigbud.desktop",
    });
    expect(details).toContainEqual(["Permission attribution", "host"]);
    expect(details).toContainEqual(["Host bundle", "ai.bigbud.desktop"]);
  });

  it("keeps every driver permission status alongside informational guidance", () => {
    expect(
      normalizeComputerUsePermissionMessage(
        "✅ Accessibility: granted. ✅ Screen Recording: granted. ℹ️ Embedded mode: status reflects the HOST app's TCC grant.",
      ),
    ).toBe(
      "Accessibility: granted.\nScreen Recording: granted.\nEmbedded mode: status reflects the HOST app's TCC grant.",
    );
  });
});
