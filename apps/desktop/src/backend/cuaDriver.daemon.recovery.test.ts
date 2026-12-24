import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runtimeFor } from "./cuaDriver.compatibility.testSupport";
import { makeRecoveryPipe } from "./cuaDriver.recoveryChannel.testSupport";

const mocks = vi.hoisted(() => ({
  spawned: [] as EventEmitter[],
  spawn: vi.fn(),
  version: "0.76.3" as string | null,
  stopMcpClient: vi.fn(),
  stopTree: vi.fn(),
  runDirCount: 0,
}));

vi.mock("node:child_process", () => ({ spawn: mocks.spawn, spawnSync: vi.fn() }));
vi.mock("node:fs", () => ({ chmodSync: vi.fn(), mkdirSync: vi.fn(), rmSync: vi.fn() }));
vi.mock("./backendShutdown", () => ({ stopChildProcessTreeAndWait: mocks.stopTree }));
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

/** Loads the daemon and channel modules fresh, with a backend that acks when `acks()`. */
async function setup(acks: () => boolean = () => true) {
  const daemon = await import("./cuaDriver.daemon");
  const channel = await import("./cuaDriver.recoveryChannel");
  const pipe = makeRecoveryPipe((record) => {
    if (record.type === "ready" && acks()) queueMicrotask(() => pipe.ack(record));
  });
  const environment = await daemon.startCuaDriverDaemon("/base", "host-id");
  channel.attachCuaRecoveryChannel(pipe.stream);
  return { daemon, channel, pipe, environment };
}

describe("daemon recovery through the private backend channel", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    mocks.version = "0.76.3";
    mocks.runDirCount = 0;
    mocks.spawned.length = 0;
    mocks.spawn.mockReset().mockImplementation(makeChild);
    mocks.stopMcpClient.mockClear();
    mocks.stopTree.mockReset().mockImplementation(async (child: EventEmitter) => crash(child));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("replaces a lost daemon at a fresh endpoint after the backend acknowledges it", async () => {
    const { daemon, pipe, environment } = await setup();
    expect(environment.BIGBUD_CUA_RELEASE_PROFILE).toBe("0.76.3");

    crash(mocks.spawned[0]!);
    await vi.advanceTimersByTimeAsync(500);

    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    expect(pipe.records.map((record) => [record.type, record.incarnation])).toEqual([
      ["retired", 1],
      ["ready", 1],
      ["activate", 1],
    ]);
    expect(pipe.records[1]).toMatchObject({
      endpoint: "/tmp/cua-run-2/cua.sock",
      profile: "0.76.3",
      generation: String(Number(environment.BIGBUD_CUA_RUNTIME_GENERATION) + 1),
    });
    expect(daemon.getCuaDriverDaemonEnvironment()?.BIGBUD_CUA_ENDPOINT).toBe(
      "/tmp/cua-run-2/cua.sock",
    );
    expect(daemon.getCuaDriverDaemonStatus()).toMatchObject({ state: "ready" });

    // A later loss of the replacement recovers again with the next incarnation.
    crash(mocks.spawned[1]!);
    await vi.advanceTimersByTimeAsync(500);
    expect(pipe.records.slice(3).map((record) => [record.type, record.incarnation])).toEqual([
      ["retired", 2],
      ["ready", 2],
      ["activate", 2],
    ]);
    expect(pipe.records[4]!.endpoint).toBe("/tmp/cua-run-3/cua.sock");
  });

  it("stays retired with repair required when the backend never acknowledges", async () => {
    const { daemon, pipe } = await setup(() => false);

    crash(mocks.spawned[0]!);
    await vi.advanceTimersByTimeAsync(25_000);

    expect(pipe.records.map((record) => record.type)).toEqual(["retired", "ready"]);
    expect(mocks.stopTree).toHaveBeenCalledWith(mocks.spawned[1], expect.anything(), 5_000);
    expect(daemon.getCuaDriverDaemonEnvironment()).toBeUndefined();
    expect(daemon.getCuaDriverDaemonStatus()).toMatchObject({
      state: "degraded",
      repairRequired: true,
      lastError: expect.stringContaining("did not acknowledge"),
    });
    // The abandoned replacement's exit never starts another recovery.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
  });

  it("stays retired when the pipe is lost before the acknowledgement", async () => {
    const { daemon, pipe } = await setup(() => {
      queueMicrotask(() => pipe.stream.destroy());
      return false;
    });

    crash(mocks.spawned[0]!);
    await vi.advanceTimersByTimeAsync(500);

    expect(pipe.records.map((record) => record.type)).toEqual(["retired", "ready"]);
    expect(daemon.getCuaDriverDaemonEnvironment()).toBeUndefined();
    expect(daemon.getCuaDriverDaemonStatus()).toMatchObject({ repairRequired: true });
  });

  it("keeps the current fallback when no channel is attached", async () => {
    const daemon = await import("./cuaDriver.daemon");
    await daemon.startCuaDriverDaemon("/base", "host-id");

    crash(mocks.spawned[0]!);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(daemon.getCuaDriverDaemonStatus()).toMatchObject({
      state: "degraded",
      lastError: expect.stringContaining("not restarted automatically"),
    });
  });

  it("never uses the channel for a reviewed 0.38.0 daemon", async () => {
    mocks.version = "0.38.0";
    const { pipe } = await setup();

    crash(mocks.spawned[0]!);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    expect(pipe.records).toEqual([]);
  });

  it("abandons the hand-off when a lifecycle stop runs during it", async () => {
    const { daemon, pipe } = await setup(() => false);

    crash(mocks.spawned[0]!);
    await vi.advanceTimersByTimeAsync(10);
    await daemon.stopCuaDriverDaemonAndWait();
    await vi.advanceTimersByTimeAsync(25_000);

    expect(pipe.records.map((record) => record.type)).not.toContain("activate");
    expect(daemon.getCuaDriverDaemonStatus().state).toBe("stopped");
  });
});
