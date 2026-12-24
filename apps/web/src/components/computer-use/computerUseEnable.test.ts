import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DesktopComputerUseInstallResult,
  DesktopComputerUsePermissionsStatus,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts";

import { makeDesktopBridge } from "../../rpc/wsNativeApi.test.helpers";
import { runComputerUseOperation } from "../../lib/desktopComputerUseOperations";
import { disableComputerUse, enableComputerUseInBackground } from "./computerUseEnable";

const { addToast, closeToast } = vi.hoisted(() => ({ addToast: vi.fn(), closeToast: vi.fn() }));
vi.mock("../ui/toast", () => ({ toastManager: { add: addToast, close: closeToast } }));

const granted: DesktopComputerUsePermissionsStatus = {
  runtimeAvailable: true,
  granted: true,
  message: null,
  permissions: [{ name: "accessibility", granted: true }],
  runtimeId: "rt-1",
  accessState: "granted",
};

const ready: DesktopComputerUseRuntimeStatus = {
  available: true,
  ready: true,
  repairRequired: false,
  state: "ready",
  source: "managed",
  binaryPath: null,
  version: "0.38.0",
  expectedVersion: "0.38.0",
  manifestSchema: "1",
  policyVersion: "1",
  policySha256: "digest",
  daemonState: "ready",
  platform: "darwin",
  architecture: "arm64",
  platformHealth: "ready",
  healthSummary: "ok",
  lastError: null,
  message: null,
  diagnostics: null,
  runtimeId: "rt-1",
  selectionRevision: "sel-1",
  recoveryReady: true,
  reasonCode: "ready",
  permittedOperation: "none",
  installTarget: "0.38.0",
  guardedInstall: true,
};

const missing: DesktopComputerUseRuntimeStatus = {
  ...ready,
  available: false,
  ready: false,
  state: "missing",
  source: "missing",
  version: null,
  daemonState: "stopped",
  runtimeId: null,
  reasonCode: "missing",
  permittedOperation: "install",
};

function setBridge(overrides: Parameters<typeof makeDesktopBridge>[0]) {
  (globalThis as { window?: unknown }).window ??= {};
  (window as unknown as { desktopBridge: unknown }).desktopBridge = makeDesktopBridge({
    getComputerUsePermissionsStatus: async () => granted,
    requestComputerUsePermissions: async () => granted,
    ...overrides,
  });
}

function enable() {
  const queryClient = new QueryClient();
  const updateSettings = vi.fn();
  enableComputerUseInBackground({ queryClient, updateSettings });
  return { queryClient, updateSettings };
}

const lastToast = () => addToast.mock.calls.at(-1)?.[0];

describe("enableComputerUseInBackground", () => {
  beforeEach(() => {
    addToast.mockReset().mockReturnValue("progress");
    closeToast.mockReset();
  });

  it("enables at once and reports ready only from a paired, granted read", async () => {
    const install = vi.fn();
    setBridge({
      getComputerUseRuntimeStatus: async () => ready,
      installComputerUseRuntime: install,
    });
    const { updateSettings } = enable();
    expect(updateSettings).toHaveBeenCalledWith({ computerUseEnabled: true });
    await vi.waitFor(() => expect(lastToast()).toMatchObject({ title: "Computer Use enabled" }));
    expect(install).not.toHaveBeenCalled();
  });

  it("installs a confirmed missing runtime with the guarded request", async () => {
    let installed = false;
    const install = vi.fn(async (): Promise<DesktopComputerUseInstallResult> => {
      installed = true;
      return { ok: true, outcome: "applied", status: ready };
    });
    setBridge({
      getComputerUseRuntimeStatus: async () => (installed ? ready : missing),
      installComputerUseRuntime: install,
    });
    enable();
    await vi.waitFor(() => expect(lastToast()).toMatchObject({ title: "Computer Use enabled" }));
    expect(install).toHaveBeenCalledWith({ intent: "install", expectedSelectionRevision: "sel-1" });
    expect(closeToast).toHaveBeenCalledExactlyOnceWith("progress");
  });

  it("repairs the same version but never updates from the enable flow", async () => {
    const install = vi.fn(async () => ({ ok: true, outcome: "applied" as const, status: ready }));
    setBridge({
      getComputerUseRuntimeStatus: async () => ({
        ...ready,
        ready: false,
        reasonCode: "incompatible",
        permittedOperation: "repair",
      }),
      installComputerUseRuntime: install,
    });
    enable();
    await vi.waitFor(() =>
      expect(install).toHaveBeenCalledWith(expect.objectContaining({ intent: "repair" })),
    );

    install.mockClear();
    addToast.mockClear();
    setBridge({
      getComputerUseRuntimeStatus: async () => ({
        ...ready,
        reasonCode: "outdated",
        permittedOperation: "update",
      }),
      installComputerUseRuntime: install,
    });
    enable();
    await vi.waitFor(() =>
      expect(addToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Computer Use driver update available" }),
      ),
    );
    // The working older driver keeps going: enable continues to access and readiness.
    await vi.waitFor(() => expect(lastToast()).toMatchObject({ title: "Computer Use enabled" }));
    expect(install).not.toHaveBeenCalled();
  });

  it("reports a failed install and requests no access", async () => {
    const request = vi.fn(async () => granted);
    setBridge({
      getComputerUseRuntimeStatus: async () => missing,
      installComputerUseRuntime: async () => ({
        ok: false,
        outcome: "failed",
        status: { ...missing, message: "offline" },
      }),
      requestComputerUsePermissions: request,
    });
    enable();
    await vi.waitFor(() =>
      expect(lastToast()).toMatchObject({
        type: "error",
        title: "Computer Use driver setup failed",
      }),
    );
    // The desktop's raw message never reaches the toast.
    expect(JSON.stringify(lastToast())).not.toContain("offline");
    expect(request).not.toHaveBeenCalled();
    expect(closeToast).toHaveBeenCalledExactlyOnceWith("progress");
  });

  it("asks for access without reinstalling a permission-only runtime", async () => {
    const install = vi.fn();
    const pending = { ...granted, granted: false, accessState: "pending" as const, message: null };
    setBridge({
      getComputerUseRuntimeStatus: async () => ({
        ...ready,
        ready: false,
        reasonCode: "access-needed",
        state: "degraded",
      }),
      installComputerUseRuntime: install,
      requestComputerUsePermissions: async () => pending,
      getComputerUsePermissionsStatus: async () => pending,
    });
    enable();
    await vi.waitFor(() => expect(lastToast()).toMatchObject({ type: "warning" }));
    expect(install).not.toHaveBeenCalled();
  });

  it("never combines reads from different runtimes into a success", async () => {
    setBridge({
      getComputerUseRuntimeStatus: async () => ready,
      getComputerUsePermissionsStatus: async () => ({ ...granted, runtimeId: "rt-old" }),
    });
    enable();
    await vi.waitFor(() => expect(lastToast()).toMatchObject({ type: "warning" }));
  });

  it("stops after a disable during setup", async () => {
    let finishInstall!: (result: DesktopComputerUseInstallResult) => void;
    const request = vi.fn(async () => granted);
    setBridge({
      getComputerUseRuntimeStatus: async () => missing,
      installComputerUseRuntime: () => new Promise((resolve) => (finishInstall = resolve)),
      requestComputerUsePermissions: request,
    });
    const { updateSettings } = enable();
    await vi.waitFor(() => expect(finishInstall).toBeTypeOf("function"));
    disableComputerUse(updateSettings);
    finishInstall({ ok: true, outcome: "applied", status: ready });
    await vi.waitFor(() => expect(closeToast).toHaveBeenCalled());
    expect(request).not.toHaveBeenCalled();
    expect(updateSettings).toHaveBeenLastCalledWith({ computerUseEnabled: false });
  });

  it("keeps an older bridge passive", async () => {
    const install = vi.fn();
    const request = vi.fn();
    setBridge({
      getComputerUseRuntimeStatus: async () => ({ ...missing, guardedInstall: false }),
      installComputerUseRuntime: install,
      requestComputerUsePermissions: request,
    });
    enable();
    await vi.waitFor(() =>
      expect(lastToast()).toMatchObject({ title: "Computer Use needs attention" }),
    );
    expect(install).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses to start while another operation runs", async () => {
    let release!: () => void;
    const running = runComputerUseOperation(
      "health",
      () => new Promise<void>((r) => (release = r)),
    );
    setBridge({ getComputerUseRuntimeStatus: async () => ready });
    enable();
    await vi.waitFor(() => expect(lastToast()).toMatchObject({ title: "Computer Use is busy" }));
    release();
    await running;
  });
});
