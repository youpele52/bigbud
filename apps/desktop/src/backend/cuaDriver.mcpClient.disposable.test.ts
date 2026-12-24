import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn() };
});

import * as ChildProcess from "node:child_process";
import {
  callCuaDriverTool,
  openDisposableCuaDriverMcpSession,
  stopCuaDriverMcpClientAndWait,
} from "./cuaDriver.mcpClient";
import { HOST_ENV, makeMcpChild } from "./cuaDriver.mcpClient.fakeChild";

const mockedSpawn = vi.mocked(ChildProcess.spawn);

beforeEach(async () => {
  await stopCuaDriverMcpClientAndWait();
  mockedSpawn.mockReset();
});

afterEach(async () => {
  await stopCuaDriverMcpClientAndWait();
});

describe("openDisposableCuaDriverMcpSession", () => {
  it("never evicts or reuses the live shared desktop proxy", async () => {
    const live = makeMcpChild();
    const disposable = makeMcpChild();
    mockedSpawn.mockReturnValueOnce(live as never).mockReturnValueOnce(disposable as never);

    await callCuaDriverTool(
      "/bin/cua-driver",
      "health_report",
      {},
      {
        socketPath: "/run/live.sock",
        environment: HOST_ENV,
      },
    );
    const session = openDisposableCuaDriverMcpSession(
      "/bin/cua-driver",
      "/tmp/bigbud-cua-validation-x/cua.sock",
      HOST_ENV,
    );
    await session.call("health_report", {}, { timeoutMs: 1_000 });
    await session.stopAndWait(1_000);

    expect(disposable.kill).toHaveBeenCalledWith("SIGTERM");
    expect(live.kill).not.toHaveBeenCalled();
    // The shared client keeps using the same live proxy afterwards.
    await callCuaDriverTool(
      "/bin/cua-driver",
      "health_report",
      {},
      {
        socketPath: "/run/live.sock",
        environment: HOST_ENV,
      },
    );
    expect(mockedSpawn).toHaveBeenCalledTimes(2);
    expect(mockedSpawn.mock.calls[1]?.[1]).toContain("/tmp/bigbud-cua-validation-x/cua.sock");
  });

  it("requires the probe opt-in for unadvertised tools and still requires every tool", async () => {
    const child = makeMcpChild(undefined, true, { tools: ["health_report"] });
    mockedSpawn.mockReturnValueOnce(child as never);
    const session = openDisposableCuaDriverMcpSession("/bin/cua-driver", "/tmp/s.sock", HOST_ENV);
    await expect(
      session.call("kill_app", {}, { timeoutMs: 1_000, allowUnadvertisedTool: true }),
    ).rejects.toThrow("missing required tools");
    await session.stopAndWait(1_000);
  });

  it("times out a silent proxy within the caller's bound", async () => {
    vi.useFakeTimers();
    try {
      const child = makeMcpChild();
      child.stdin.removeAllListeners("data");
      mockedSpawn.mockReturnValueOnce(child as never);
      const session = openDisposableCuaDriverMcpSession("/bin/cua-driver", "/tmp/s.sock", HOST_ENV);
      const call = session.call("health_report", {}, { timeoutMs: 500 }).then(
        () => "resolved",
        (error: Error) => error.message,
      );
      await vi.advanceTimersByTimeAsync(501);
      await expect(call).resolves.toMatch(/timed out/);
      await session.stopAndWait(1_000);
    } finally {
      vi.useRealTimers();
    }
  });
});
