import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
vi.mock("./cuaDriver.runtime", () => ({ resolveComputerUseRuntime: vi.fn() }));
vi.mock("./cuaDriver.manifest", async () => {
  const { CUA_DRIVER_POLICY_SHA256 } = await import("@bigbud/shared/cua-driver/policy");
  return {
    validateCuaDriverRuntime: vi.fn(),
    cuaDriverPolicyDigest: () => CUA_DRIVER_POLICY_SHA256,
  };
});
vi.mock("./cuaDriver.paths", () => ({ resolvePrivateStateHome: vi.fn(() => "/state") }));
vi.mock("./cuaDriver.daemon", () => ({
  getCuaDriverDaemonStatus: vi.fn(),
  getCuaDriverDaemonEnvironment: vi.fn(),
  refreshCuaDriverDaemonHealth: vi.fn(),
}));
vi.mock("./cuaDriver.mcpClient", () => ({ callCuaDriverTool: vi.fn() }));

import { getComputerUsePermissionsStatus } from "./cuaDriver";
import { getCuaDriverDaemonEnvironment, getCuaDriverDaemonStatus } from "./cuaDriver.daemon";
import { validateCuaDriverRuntime } from "./cuaDriver.manifest";
import { callCuaDriverTool } from "./cuaDriver.mcpClient";
import { resolveComputerUseRuntime } from "./cuaDriver.runtime";

const daemon = (incarnation: string) => ({
  state: "ready" as const,
  binaryPath: "/driver",
  lastError: null,
  healthSummary: "ok",
  repairRequired: false,
  retired: false,
  incarnation,
  hostBundleId: "ai.bigbud.desktop.dev",
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(resolveComputerUseRuntime).mockReturnValue({
    source: "managed",
    binaryPath: "/driver",
    policyPath: "/policy",
    version: "0.38.0",
    verifiedVersion: null,
  });
  vi.mocked(validateCuaDriverRuntime).mockResolvedValue({
    schema_version: "1",
    binary_version: "0.38.0",
    binary_path: "/driver",
    mcp_invocation: { command: "/driver", args: ["mcp"] },
  });
  vi.mocked(getCuaDriverDaemonEnvironment).mockReturnValue({ BIGBUD_CUA_ENDPOINT: "/s" });
  vi.mocked(getCuaDriverDaemonStatus).mockReturnValue(daemon("1.10"));
  vi.mocked(callCuaDriverTool).mockResolvedValue({
    structuredContent: { permissions: [{ name: "accessibility", granted: true }] },
  });
});

describe("paired permission reads", () => {
  it("stamps a read with the live runtime identity and its access state", async () => {
    const result = await getComputerUsePermissionsStatus("/base");
    expect(result.accessState).toBe("granted");
    expect(result.runtimeId).toMatch(/^[0-9a-f]{24}$/);
  });

  it("does not pair a read during which the daemon was replaced", async () => {
    vi.mocked(callCuaDriverTool).mockImplementation(async () => {
      vi.mocked(getCuaDriverDaemonStatus).mockReturnValue(daemon("2.11"));
      return { structuredContent: { permissions: [{ name: "accessibility", granted: true }] } };
    });
    const result = await getComputerUsePermissionsStatus("/base");
    expect(result.runtimeId).toBeNull();
  });
});
