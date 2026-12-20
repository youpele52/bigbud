import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  kill: vi.fn(),
  handedOff: false,
  runtime: vi.fn(async () => ({}) as NodeJS.ProcessEnv),
  lifecycle: [] as Array<{ scheduleRestart: (reason: string) => void; onDisconnected: () => void }>,
}));

vi.mock("electron", () => ({ app: { isPackaged: false } }));
vi.mock("./ownershipHandoff", () => ({
  attachOwnershipHandoff: vi.fn(),
  isOwnershipHandedOff: () => mocks.handedOff,
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  existsSync: () => true,
}));
vi.mock("../logging/logging", () => ({
  captureBackendOutput: vi.fn(),
  writeBackendLifecycleEvent: vi.fn(),
  writeBackendSessionBoundary: vi.fn(),
  readPersistedBackendObservabilitySettings: () => ({}),
}));
vi.mock("../env/pathResolver", () => ({
  resolveBackendCwd: () => "/tmp",
  resolveBackendEntry: () => "/tmp/server.mjs",
  resolveBackendLauncherPath: () => "/usr/bin/node",
  resolveBackendNodeExecutable: () => "/usr/bin/node",
  resolvePackagedBundledAgentsDir: () => null,
  resolvePackagedBundledSkillsDir: () => null,
  resolvePackagedWorkspaceAgentBinary: () => null,
  resolvePackagedDesktopSupervisorBinary: () => null,
  resolvePackagedSshOwnerBinary: () => null,
  resolvePackagedProviderSandboxBinary: () => null,
}));
vi.mock("./backendProcess", () => ({ killBackendProcess: mocks.kill }));
vi.mock("./backendShutdown", () => ({
  stopBackendChild: vi.fn(),
  stopBackendChildAndWait: vi.fn(),
}));
vi.mock("./backendStartupState", () => ({
  beginBackendStartup: () => 1,
  recordBackendStartupDevelopmentDiagnostics: vi.fn(),
  recordBackendStartupFailure: vi.fn(),
}));
vi.mock("./backendModulesStartup", () => ({
  ensureBackendModulesPath: () => null,
  reportBackendModulesStartupFailure: vi.fn(),
}));
vi.mock("./backendStartupStatusPipe", () => ({ listenForBackendStartupStatus: vi.fn() }));
vi.mock("./backendEnv", () => ({ buildBackendChildEnvironment: () => ({}) }));
vi.mock("./backendRuntimeEnv", () => ({ resolveComputerUseRuntimeEnv: mocks.runtime }));
vi.mock("./backendStartGuard", () => ({
  resolveBackendStartWhenAllowed: (resolve: () => Promise<NodeJS.ProcessEnv>) => resolve(),
}));
vi.mock("./installedProcessQuiescence", () => ({
  isInstalledProcessQuiescing: () => false,
  waitForInstalledProcessStarts: async () => undefined,
}));
vi.mock("../system-monitor/agentBridge", () => ({
  rotateSystemMonitorAgentToken: () => null,
  revokeSystemMonitorAgentToken: vi.fn(),
}));
vi.mock("./backendManager.child", () => ({
  attachBackendChildLifecycle: (
    _child: unknown,
    deps: { scheduleRestart: (reason: string) => void; onDisconnected: () => void },
  ) => {
    mocks.lifecycle.push(deps);
  },
}));

import {
  initBackendManager,
  restartUnresponsiveBackend,
  scheduleBackendRestart,
  startBackend,
} from "./backendManager";

/** A spawned backend whose fd 3 bootstrap envelope the test can read. */
function fakeChild() {
  const bootstrap = new PassThrough();
  let envelope = "";
  bootstrap.on("data", (chunk) => (envelope += String(chunk)));
  const stderr = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    pid: 4242,
    stdout: null,
    stderr,
    stdio: [
      null,
      null,
      stderr,
      bootstrap,
      new PassThrough(),
      new PassThrough(),
      new PassThrough(),
      new PassThrough(),
      new PassThrough(),
    ],
  });
  return { child, envelope: () => JSON.parse(envelope) as Record<string, unknown> };
}

let children: Array<ReturnType<typeof fakeChild>> = [];

beforeEach(() => {
  vi.useFakeTimers();
  children = [];
  mocks.handedOff = false;
  mocks.runtime.mockResolvedValue({});
  mocks.lifecycle.length = 0;
  mocks.spawn.mockImplementation(() => {
    const spawned = fakeChild();
    children.push(spawned);
    return spawned.child;
  });
  initBackendManager({
    rootDir: "/tmp",
    baseDir: "/tmp",
    cuaDriverBaseDir: "/tmp/cua-base",
    backendMaxOldSpaceMb: null,
    cuaDriverHostBundleId: "test",
    serverSettingsPath: "/tmp/settings.json",
    getIsQuitting: () => false,
    getBackendLogSink: () => null,
    isDevelopmentDiagnostics: false,
    runId: "run",
  });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("backend manager start", () => {
  it("blocks startup, scheduled restart and resume after a handoff", async () => {
    mocks.handedOff = true;
    await startBackend();
    restartUnresponsiveBackend("resume");
    scheduleBackendRestart("unexpected-exit");
    await vi.advanceTimersByTimeAsync(60000);
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.kill).not.toHaveBeenCalled();
  });
  it("does not spawn when pending environment resolution finishes after handoff", async () => {
    let resolve!: (env: NodeJS.ProcessEnv) => void;
    mocks.runtime.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const starting = startBackend();
    mocks.handedOff = true;
    resolve({});
    await starting;
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
  it("reserves separate lifecycle, ownership and voice cleanup pipes", async () => {
    await startBackend();
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    const stdio = mocks.spawn.mock.calls[0]![2].stdio as ReadonlyArray<string>;
    expect(stdio).toHaveLength(10);
    expect(stdio.slice(3)).toEqual(["pipe", "pipe", "pipe", "pipe", "pipe", "pipe", "ipc"]);
    expect(children[0]!.envelope()).toMatchObject({
      mode: "desktop",
      lifecycleHintFd: 5,
      cleanupFd: 8,
    });
    expect(children[0]!.envelope()).not.toHaveProperty("startReason");
    // The legacy Cua runtime resolves under its own base; the server home stays `baseDir`.
    expect(mocks.runtime).toHaveBeenCalledWith("/tmp/cua-base", "test");
    expect(children[0]!.envelope()).toMatchObject({ t3Home: "/tmp" });
    // Clean up the module's single backend for the next test.
    mocks.lifecycle[0]!.onDisconnected();
  });

  it("marks only the start after an unresponsive restart as a resume-probe restart", async () => {
    await startBackend();
    restartUnresponsiveBackend("refused after resume");
    expect(mocks.kill).toHaveBeenCalledWith(children[0]!.child);
    // The killed backend exits and the ordinary restart path starts the replacement.
    mocks.lifecycle[0]!.onDisconnected();
    mocks.lifecycle[0]!.scheduleRestart("exit");
    await vi.advanceTimersByTimeAsync(600);
    expect(children).toHaveLength(2);
    expect(children[1]!.envelope()).toMatchObject({ startReason: "resume-probe-restart" });

    mocks.lifecycle[1]!.onDisconnected();
    mocks.lifecycle[1]!.scheduleRestart("exit");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(children).toHaveLength(3);
    // A later exit the desktop did not ask for is still a crash, never an ordinary start.
    expect(children[2]!.envelope()).toMatchObject({ startReason: "unexpected-exit-restart" });
    mocks.lifecycle[2]!.onDisconnected();
  });

  it("marks the start after an unexpected exit, but never the first start", async () => {
    await startBackend();
    expect(children[0]!.envelope()).not.toHaveProperty("startReason");
    mocks.lifecycle[0]!.onDisconnected();
    mocks.lifecycle[0]!.scheduleRestart("code=null signal=SIGABRT");
    await vi.advanceTimersByTimeAsync(600);
    expect(children).toHaveLength(2);
    expect(children[1]!.envelope()).toMatchObject({ startReason: "unexpected-exit-restart" });
    mocks.lifecycle[1]!.onDisconnected();
  });

  it("sends no computer-use owner field when main provides no access (today)", async () => {
    await startBackend();
    expect(children[0]!.envelope()).not.toHaveProperty("computerUseOwner");
    mocks.lifecycle[0]!.onDisconnected();
  });

  it("takes fresh one-use owner access on every start, only through the envelope", async () => {
    let issued = 0;
    const getComputerUseOwnerAccess = vi.fn(() => ({
      endpoint: "/run/owner.sock",
      capability: `capability-${++issued}`,
      tupleDigest: "sha256:tuple",
      ownerGeneration: "1",
    }));
    initBackendManager({
      rootDir: "/tmp",
      baseDir: "/tmp",
      cuaDriverBaseDir: "/tmp/cua-base",
      getComputerUseOwnerAccess,
      backendMaxOldSpaceMb: null,
      cuaDriverHostBundleId: "test",
      serverSettingsPath: "/tmp/settings.json",
      getIsQuitting: () => false,
      getBackendLogSink: () => null,
      isDevelopmentDiagnostics: false,
      runId: "run",
    });

    await startBackend();
    expect(children[0]!.envelope()).toMatchObject({
      computerUseOwner: { capability: "capability-1" },
    });
    // Never in argv or env.
    const [, args, options] = mocks.spawn.mock.calls[0]!;
    expect(JSON.stringify([args, options.env])).not.toContain("capability-1");

    mocks.lifecycle[0]!.onDisconnected();
    mocks.lifecycle[0]!.scheduleRestart("exit");
    await vi.advanceTimersByTimeAsync(600);
    expect(children).toHaveLength(2);
    expect(children[1]!.envelope()).toMatchObject({
      computerUseOwner: { capability: "capability-2" },
    });
    expect(getComputerUseOwnerAccess).toHaveBeenCalledTimes(2);
    mocks.lifecycle[1]!.onDisconnected();
  });
});
