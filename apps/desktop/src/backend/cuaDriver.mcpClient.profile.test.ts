import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn() };
});

import * as ChildProcess from "node:child_process";
import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";
import { callCuaDriverTool, stopCuaDriverMcpClientAndWait } from "./cuaDriver.mcpClient";
import { HOST_ENV, makeMcpChild } from "./cuaDriver.mcpClient.fakeChild";

const mockedSpawn = vi.mocked(ChildProcess.spawn);
const V2_TOOLS = cuaDriverReleaseProfile("0.76.3").policy.requiredTools;
const SOCKET = { socketPath: "/run/live.sock" };

beforeEach(async () => {
  await stopCuaDriverMcpClientAndWait();
  mockedSpawn.mockReset();
});

afterEach(async () => {
  await stopCuaDriverMcpClientAndWait();
});

describe("shared desktop MCP session release profile", () => {
  it("fails closed on an unknown profile before starting a proxy", async () => {
    await expect(
      callCuaDriverTool(
        "/bin/cua-driver",
        "health_report",
        {},
        {
          ...SOCKET,
          environment: { ...HOST_ENV, BIGBUD_CUA_RELEASE_PROFILE: "0.76.4" },
        },
      ),
    ).rejects.toThrow("is not supported");
    expect(mockedSpawn).not.toHaveBeenCalled();
  });

  it("requires the legacy v1 inventory for a 0.38.0 or unverified runtime", async () => {
    for (const profile of [{ BIGBUD_CUA_RELEASE_PROFILE: "0.38.0" }, {}]) {
      mockedSpawn.mockReturnValueOnce(makeMcpChild(undefined, true, { tools: V2_TOOLS }) as never);
      await expect(
        callCuaDriverTool(
          "/bin/cua-driver",
          "health_report",
          {},
          {
            ...SOCKET,
            environment: { ...HOST_ENV, ...profile },
          },
        ),
      ).rejects.toThrow("missing required tools: get_session_state, get_accessibility_tree");
    }
  });

  it("validates the candidate inventory strictly at every handshake", async () => {
    mockedSpawn.mockReturnValueOnce(makeMcpChild(undefined, true, { tools: V2_TOOLS }) as never);
    // Names alone are not enough for 0.76.3: schemas are checked even once installed.
    await expect(
      callCuaDriverTool(
        "/bin/cua-driver",
        "health_report",
        {},
        {
          ...SOCKET,
          environment: { ...HOST_ENV, BIGBUD_CUA_RELEASE_PROFILE: "0.76.3" },
        },
      ),
    ).rejects.toThrow("incompatible input schema");
  });

  it("starts a fresh proxy when the runtime generation or profile changes", async () => {
    const first = makeMcpChild();
    const second = makeMcpChild();
    const third = makeMcpChild();
    mockedSpawn
      .mockReturnValueOnce(first as never)
      .mockReturnValueOnce(second as never)
      .mockReturnValueOnce(third as never);
    const call = (environment: NodeJS.ProcessEnv) =>
      callCuaDriverTool("/bin/cua-driver", "health_report", {}, { ...SOCKET, environment });
    await call({ ...HOST_ENV, BIGBUD_CUA_RUNTIME_GENERATION: "1" });
    await call({ ...HOST_ENV, BIGBUD_CUA_RUNTIME_GENERATION: "1" });
    expect(mockedSpawn).toHaveBeenCalledTimes(1);
    await call({ ...HOST_ENV, BIGBUD_CUA_RUNTIME_GENERATION: "2" });
    expect(first.kill).toHaveBeenCalledWith("SIGTERM");
    await call({
      ...HOST_ENV,
      BIGBUD_CUA_RUNTIME_GENERATION: "2",
      BIGBUD_CUA_RELEASE_PROFILE: "0.38.0",
    });
    expect(second.kill).toHaveBeenCalledWith("SIGTERM");
    expect(mockedSpawn).toHaveBeenCalledTimes(3);
  });
});
