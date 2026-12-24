import { selectedComputerUseContractProfile } from "@bigbud/shared/computer-use/selection";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { wantsCuaRecoveryChannel } from "./backendManager.cuaRecovery";
import { resolveComputerUseRuntimeEnv } from "./backendRuntimeEnv";

const mocks = vi.hoisted(() => ({
  startDaemon: vi.fn(
    async (): Promise<NodeJS.ProcessEnv> => ({ BIGBUD_CUA_DRIVER_PATH: "/cua/bin/cua-driver" }),
  ),
}));

vi.mock("./cuaDriver.daemon", () => ({ startCuaDriverDaemon: mocks.startDaemon }));

describe("resolveComputerUseRuntimeEnv", () => {
  beforeEach(() => {
    mocks.startDaemon.mockClear();
  });

  it("selects the legacy profile for any pinned Driver", () => {
    expect(selectedComputerUseContractProfile).toBe("legacy");
  });

  it("starts the legacy daemon exactly as before under the pinned selection", async () => {
    const env = await resolveComputerUseRuntimeEnv("/base", "ai.bigbud.desktop");

    expect(mocks.startDaemon).toHaveBeenCalledTimes(1);
    expect(mocks.startDaemon).toHaveBeenCalledWith("/base", "ai.bigbud.desktop");
    expect(env).toEqual({
      BIGBUD_CUA_DESKTOP_MANAGED: "1",
      BIGBUD_CUA_DRIVER_PATH: "/cua/bin/cua-driver",
    });
  });

  it("never starts the legacy daemon when the supervised v2 profile is selected", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    const env = await resolveComputerUseRuntimeEnv("/base", "ai.bigbud.desktop", "v2");

    expect(mocks.startDaemon).not.toHaveBeenCalled();
    expect(env).toEqual({});
    info.mockRestore();
  });

  it("keeps continuing without the runtime when the legacy daemon fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.startDaemon.mockRejectedValueOnce(new Error("boom"));

    // Marked desktop-managed, so the backend never falls through to a PATH driver.
    await expect(resolveComputerUseRuntimeEnv("/base", "ai.bigbud.desktop")).resolves.toEqual({
      BIGBUD_CUA_DESKTOP_MANAGED: "1",
    });
    error.mockRestore();
  });

  it("asks for the private recovery pipe only for a candidate daemon env", async () => {
    mocks.startDaemon.mockResolvedValueOnce({
      BIGBUD_CUA_DRIVER_PATH: "/cua/bin/cua-driver",
      BIGBUD_CUA_ENDPOINT: "/tmp/bigbud-501/cua-0123456789ab-AbC123/cua.sock",
      BIGBUD_CUA_RELEASE_PROFILE: "0.76.3",
    });
    const candidate = await resolveComputerUseRuntimeEnv("/base", "ai.bigbud.desktop");
    expect(wantsCuaRecoveryChannel(candidate, "darwin")).toBe(true);

    mocks.startDaemon.mockResolvedValueOnce({
      BIGBUD_CUA_DRIVER_PATH: "/cua/bin/cua-driver",
      BIGBUD_CUA_ENDPOINT: "/tmp/bigbud-501/cua-0123456789ab-AbC123/cua.sock",
      BIGBUD_CUA_RELEASE_PROFILE: "0.38.0",
    });
    const reviewed = await resolveComputerUseRuntimeEnv("/base", "ai.bigbud.desktop");
    expect(wantsCuaRecoveryChannel(reviewed, "darwin")).toBe(false);

    // A daemon that failed or was retired yields no endpoint, so no pipe.
    mocks.startDaemon.mockResolvedValueOnce({});
    const failed = await resolveComputerUseRuntimeEnv("/base", "ai.bigbud.desktop");
    expect(wantsCuaRecoveryChannel(failed, "darwin")).toBe(false);
  });
});
