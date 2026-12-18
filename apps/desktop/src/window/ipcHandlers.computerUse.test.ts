import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(
  () => new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
);
const ipcMain = vi.hoisted(() => ({
  handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
    handlers.set(channel, handler),
  ),
  removeHandler: vi.fn(),
}));

vi.mock("electron", () => ({ ipcMain }));

import { registerComputerUseIpcHandlers } from "./ipcHandlers.computerUse";
import {
  authorizeFakeSenders,
  fakeIpcSender,
  mainFrameEvent,
} from "./ipcAuthorization.testSupport";

const main = fakeIpcSender(1);

function register() {
  const requestHostAccessibilityPermission = vi.fn(() => false);
  const requestComputerUsePermissions = vi.fn(async () => ({
    runtimeAvailable: true,
    granted: false,
    message: null,
    permissions: [],
  }));
  registerComputerUseIpcHandlers({
    GET_COMPUTER_USE_RUNTIME_STATUS_CHANNEL: "runtime",
    GET_COMPUTER_USE_PERMISSIONS_STATUS_CHANNEL: "status",
    REQUEST_COMPUTER_USE_PERMISSIONS_CHANNEL: "request",
    INSTALL_COMPUTER_USE_RUNTIME_CHANNEL: "install",
    RUN_COMPUTER_USE_DOCTOR_CHANNEL: "doctor",
    getComputerUseRuntimeStatus: vi.fn(),
    getComputerUsePermissionsStatus: vi.fn(),
    requestHostAccessibilityPermission,
    requestComputerUsePermissions,
    installComputerUseRuntime: vi.fn(),
    runComputerUseDoctor: vi.fn(),
  });
  return { requestHostAccessibilityPermission, requestComputerUsePermissions };
}

describe("registerComputerUseIpcHandlers", () => {
  beforeEach(() => {
    handlers.clear();
    ipcMain.handle.mockClear();
    ipcMain.removeHandler.mockClear();
    authorizeFakeSenders([[main, "main"]]);
  });

  it("requests host Accessibility only for the explicit permission action", async () => {
    const calls = register();

    await handlers.get("status")?.(mainFrameEvent(main));
    expect(calls.requestHostAccessibilityPermission).not.toHaveBeenCalled();

    await handlers.get("request")?.(mainFrameEvent(main));
    expect(calls.requestHostAccessibilityPermission).toHaveBeenCalledOnce();
    expect(calls.requestComputerUsePermissions).toHaveBeenCalledWith(false);
    expect(calls.requestHostAccessibilityPermission.mock.invocationCallOrder[0]).toBeLessThan(
      calls.requestComputerUsePermissions.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
  });

  it("checks eligibility before any host Accessibility prompt", async () => {
    const requestHostAccessibilityPermission = vi.fn(() => true);
    const requestComputerUsePermissions = vi.fn();
    const passive = { runtimeAvailable: false, granted: false, message: null, permissions: [] };
    registerComputerUseIpcHandlers({
      GET_COMPUTER_USE_RUNTIME_STATUS_CHANNEL: "runtime",
      GET_COMPUTER_USE_PERMISSIONS_STATUS_CHANNEL: "status",
      REQUEST_COMPUTER_USE_PERMISSIONS_CHANNEL: "request",
      INSTALL_COMPUTER_USE_RUNTIME_CHANNEL: "install",
      RUN_COMPUTER_USE_DOCTOR_CHANNEL: "doctor",
      getComputerUseRuntimeStatus: vi.fn(),
      getComputerUsePermissionsStatus: vi.fn(async () => passive),
      requestHostAccessibilityPermission,
      requestComputerUsePermissions,
      installComputerUseRuntime: vi.fn(),
      runComputerUseDoctor: vi.fn(),
      isComputerUseAccessRequestEligible: async () => false,
    });

    await expect(handlers.get("request")?.(mainFrameEvent(main))).resolves.toBe(passive);
    expect(requestHostAccessibilityPermission).not.toHaveBeenCalled();
    expect(requestComputerUsePermissions).not.toHaveBeenCalled();
  });

  it("forwards the install request argument unchanged for the service to guard", async () => {
    const installComputerUseRuntime = vi.fn(async () => ({ ok: false }) as never);
    registerComputerUseIpcHandlers({
      GET_COMPUTER_USE_RUNTIME_STATUS_CHANNEL: "runtime",
      GET_COMPUTER_USE_PERMISSIONS_STATUS_CHANNEL: "status",
      REQUEST_COMPUTER_USE_PERMISSIONS_CHANNEL: "request",
      INSTALL_COMPUTER_USE_RUNTIME_CHANNEL: "install",
      RUN_COMPUTER_USE_DOCTOR_CHANNEL: "doctor",
      getComputerUseRuntimeStatus: vi.fn(),
      getComputerUsePermissionsStatus: vi.fn(),
      requestHostAccessibilityPermission: vi.fn(() => null),
      requestComputerUsePermissions: vi.fn(),
      installComputerUseRuntime,
      runComputerUseDoctor: vi.fn(),
    });
    const request = { intent: "repair", expectedSelectionRevision: "rev" };
    const handler = handlers.get("install") as (event: unknown, arg: unknown) => unknown;
    await handler(mainFrameEvent(main), request);
    expect(installComputerUseRuntime).toHaveBeenCalledWith(request);
  });
});
