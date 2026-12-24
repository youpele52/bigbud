import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runtimeFor } from "./cuaDriver.compatibility.testSupport";

const mocks = vi.hoisted(() => ({
  spawned: [] as EventEmitter[],
  spawn: vi.fn(),
  version: "0.76.3" as string | null,
  stopMcpClient: vi.fn(),
  runDirCount: 0,
}));

vi.mock("node:child_process", () => ({ spawn: mocks.spawn, spawnSync: vi.fn() }));
vi.mock("node:fs", () => ({ chmodSync: vi.fn(), mkdirSync: vi.fn(), rmSync: vi.fn() }));
vi.mock("@bigbud/shared/cua-driver/childEnvironment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@bigbud/shared/cua-driver/childEnvironment")>()),
  makeCuaDriverChildEnvironment: vi.fn(() => ({})),
}));
vi.mock("@bigbud/shared/cua-driver/invocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@bigbud/shared/cua-driver/invocation")>()),
  cuaDriverEmbeddedEnvironment: vi.fn((endpoint: string) => ({ BIGBUD_CUA_ENDPOINT: endpoint })),
  cuaDriverServeArguments: vi.fn(() => ["serve"]),
}));
vi.mock("./cuaDriver.cursorTheme", () => ({ prepareCuaCursorTheme: vi.fn(() => null) }));
vi.mock("./cuaDriver.runtime", () => ({
  resolveComputerUseRuntime: vi.fn(() => runtimeFor(mocks.version)),
}));
vi.mock("./cuaDriver.compatibility", async () => {
  const { compatibilityFor } = await import("./cuaDriver.compatibility.testSupport");
  return {
    inspectCuaDriverCompatibility: vi.fn(async () =>
      compatibilityFor(mocks.version, { verified: true }),
    ),
  };
});
vi.mock("./cuaDriver.mcpClient", () => ({
  callCuaDriverTool: vi.fn(async (_path: string, tool: string) => {
    if (tool === "kill_app")
      throw new Error("Permission denied: tool 'kill_app' is explicitly denied");
    return { structuredContent: { checks: [], overall: "ok" } };
  }),
  stopCuaDriverMcpClient: mocks.stopMcpClient,
  stopCuaDriverMcpClientAndWait: vi.fn(async () => undefined),
}));
vi.mock("./cuaDriver.daemon.endpoint", () => ({ removeStaleDaemonSocket: vi.fn(() => "absent") }));
vi.mock("./cuaDriver.paths", () => ({
  resolveManagedPaths: vi.fn(() => ({ rootDir: "/managed", homeDir: "/managed/home" })),
  resolvePrivateStateHome: vi.fn(() => "/managed/home"),
}));
vi.mock("./cuaDriver.daemon.paths", () => ({
  resolvePrivateEndpoint: vi.fn(() => {
    const runDir = `/tmp/cua-run-${++mocks.runDirCount}`;
    return { endpoint: `${runDir}/cua.sock`, runDir, pidFile: `${runDir}/cua.pid` };
  }),
}));
vi.mock("./cuaDriver.process", () => ({
  runCommand: vi.fn(async () => ({ code: 0, stdout: "", stderr: "" })),
  stopCuaDriverCommandsAndWait: vi.fn(async () => undefined),
}));

function makeChild(): EventEmitter {
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null,
    pid: 900 + mocks.spawned.length,
    kill: vi.fn(() => true),
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
  mocks.spawned.push(child);
  return child;
}

function crash(child: EventEmitter): void {
  Object.assign(child, { exitCode: 1 });
  child.emit("exit", 1, null);
}

describe("daemon loss under a candidate release", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    mocks.spawned.length = 0;
    mocks.spawn.mockReset().mockImplementation(makeChild);
    mocks.stopMcpClient.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retires the endpoint and never respawns a 0.76.3 daemon", async () => {
    mocks.version = "0.76.3";
    const daemon = await import("./cuaDriver.daemon");
    const environment = await daemon.startCuaDriverDaemon("/base", "host-id");
    expect(environment.BIGBUD_CUA_ENDPOINT).toBe("/tmp/cua-run-1/cua.sock");

    crash(mocks.spawned[0]!);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(mocks.stopMcpClient).toHaveBeenCalledTimes(1);
    expect(daemon.getCuaDriverDaemonEnvironment()).toBeUndefined();
    expect(daemon.getCuaDriverDaemonStatus()).toMatchObject({
      state: "degraded",
      repairRequired: true,
      lastError: expect.stringContaining("not restarted automatically"),
    });
    // A backend restart without a clean daemon stop gets no endpoint at all.
    await expect(daemon.startCuaDriverDaemon("/base", "host-id")).resolves.toEqual({});
    expect(mocks.spawn).toHaveBeenCalledTimes(1);

    // An explicit clean restart allocates a fresh endpoint and generation.
    await daemon.stopCuaDriverDaemonAndWait();
    const fresh = await daemon.startCuaDriverDaemon("/base", "host-id");
    expect(fresh.BIGBUD_CUA_ENDPOINT).toBe("/tmp/cua-run-2/cua.sock");
    expect(fresh.BIGBUD_CUA_RUNTIME_GENERATION).not.toBe(environment.BIGBUD_CUA_RUNTIME_GENERATION);
  });

  it("keeps restarting a reviewed 0.38.0 daemon as before", async () => {
    mocks.version = "0.38.0";
    const daemon = await import("./cuaDriver.daemon");
    await daemon.startCuaDriverDaemon("/base", "host-id");

    crash(mocks.spawned[0]!);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    expect(mocks.stopMcpClient).not.toHaveBeenCalled();
  });
});
