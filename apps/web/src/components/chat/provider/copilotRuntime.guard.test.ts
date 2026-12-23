import type { NativeApi } from "@bigbud/contracts";
import {
  INCOMPATIBLE_COPILOT_MESSAGE,
  type CopilotRuntimeState,
} from "@bigbud/contracts/server/copilotRuntime";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ add: vi.fn(), requestSetup: vi.fn() }));
vi.mock("../../ui/toast", () => ({ toastManager: { add: mocks.add } }));
vi.mock("../../../hooks/useCopilotRuntime", () => ({ requestCopilotSetup: mocks.requestSetup }));
vi.mock("../../../rpc/nativeApi", () => ({ readNativeApi: () => null }));

import { ensureCopilotRuntimeForChat } from "./copilotRuntime.guard";
import {
  COPILOT_INCOMPATIBLE_TOAST_ID,
  INCOMPATIBLE_COPILOT_TITLE,
} from "./copilotRuntime.incompatible";

const baseState: CopilotRuntimeState = {
  available: true,
  source: "existing",
  path: "/usr/local/bin/copilot",
  version: "1.0.113",
  installedSizeBytes: null,
  managed: [],
  activeLeases: 0,
  onboarding: false,
  pinnedVersion: "1.0.105",
  job: null,
  error: null,
  diagnostic: null,
};

const apiWith = (state: Partial<CopilotRuntimeState>) => {
  const copilotRuntime = vi.fn(async () => ({ ...baseState, ...state }));
  return { api: { server: { copilotRuntime } } as unknown as NativeApi, copilotRuntime };
};

afterEach(() => {
  mocks.add.mockReset();
  mocks.requestSetup.mockReset();
});

describe("ensureCopilotRuntimeForChat", () => {
  it("blocks an incompatible runtime with a warning toast that opens Copilot settings", async () => {
    const openSettings = vi.fn();
    const { api, copilotRuntime } = apiWith({ compatibility: "incompatible" });

    await expect(ensureCopilotRuntimeForChat(api, openSettings)).resolves.toBe(false);

    expect(copilotRuntime).toHaveBeenCalledWith({ action: "status" });
    expect(mocks.requestSetup).not.toHaveBeenCalled();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    const toast = mocks.add.mock.calls[0]![0];
    expect(toast).toMatchObject({
      id: COPILOT_INCOMPATIBLE_TOAST_ID,
      type: "warning",
      title: INCOMPATIBLE_COPILOT_TITLE,
      description: INCOMPATIBLE_COPILOT_MESSAGE,
      actionProps: { children: "Open Copilot settings" },
    });
    toast.actionProps.onClick();
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it("shows the same warning without an action when no settings route exists", async () => {
    const { api } = apiWith({ compatibility: "incompatible" });

    await expect(ensureCopilotRuntimeForChat(api)).resolves.toBe(false);

    const toast = mocks.add.mock.calls[0]![0];
    expect(toast).toMatchObject({ type: "warning", title: INCOMPATIBLE_COPILOT_TITLE });
    expect(toast).not.toHaveProperty("actionProps");
    expect(mocks.requestSetup).not.toHaveBeenCalled();
  });

  it("keeps the missing-runtime setup prompt unchanged", async () => {
    const openSettings = vi.fn();
    const { api } = apiWith({ available: false, source: "missing", path: null, version: null });

    await expect(ensureCopilotRuntimeForChat(api, openSettings)).resolves.toBe(false);

    expect(mocks.requestSetup).toHaveBeenCalledTimes(1);
    expect(mocks.add).not.toHaveBeenCalled();
    expect(openSettings).not.toHaveBeenCalled();
  });

  it.each([
    ["compatible", { compatibility: "compatible" }],
    ["unknown", { compatibility: "unknown" }],
    ["absent (older server)", {}],
  ] as const)("allows an available runtime whose compatibility is %s", async (_label, state) => {
    const { api } = apiWith(state);

    await expect(ensureCopilotRuntimeForChat(api, vi.fn())).resolves.toBe(true);

    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.requestSetup).not.toHaveBeenCalled();
  });
});
