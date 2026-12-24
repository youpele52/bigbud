import * as FS from "node:fs";
import * as Path from "node:path";
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn() };
});

vi.mock("./cuaDriver.mcpClient", () => ({
  callCuaDriverTool: vi.fn(),
  openDisposableCuaDriverMcpSession: vi.fn(),
}));

vi.mock("./cuaDriver.process", () => ({
  runCommand: vi.fn(),
}));

vi.mock("./cuaDriver.processRegistry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cuaDriver.processRegistry")>();
  return { ...actual, stopTrackedCuaDriverProcessAndWait: vi.fn() };
});

import * as ChildProcess from "node:child_process";
import {
  CUA_DRIVER_ACTIVATION_TIMEOUT_MS,
  createCuaDriverValidationEndpoint,
  validateCuaDriverActivation,
} from "./cuaDriver.activation";
import { callCuaDriverTool, openDisposableCuaDriverMcpSession } from "./cuaDriver.mcpClient";
import { runCommand } from "./cuaDriver.process";
import { stopTrackedCuaDriverProcessAndWait } from "./cuaDriver.processRegistry";
import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";

const DENIED = "Permission denied: tool 'kill_app' is explicitly denied";
const OK_HEALTH = { structuredContent: { overall: "ok", checks: [] } };
const cleanupDirectories: string[] = [];
const mockedSharedCall = vi.mocked(callCuaDriverTool);
const mockedOpenSession = vi.mocked(openDisposableCuaDriverMcpSession);
const mockedRunCommand = vi.mocked(runCommand);
const mockedSpawn = vi.mocked(ChildProcess.spawn);
const mockedStopAndWait = vi.mocked(stopTrackedCuaDriverProcessAndWait);

function makeValidationChild(pid = 4242) {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    stderr: EventEmitter;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
  };
  child.pid = pid;
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  return child;
}

type SessionCall = (
  toolName: string,
  args: Record<string, unknown>,
  options: { timeoutMs: number; allowUnadvertisedTool?: boolean },
) => Promise<unknown>;

function mockSession(...responses: ReadonlyArray<() => Promise<unknown>>) {
  const call = vi.fn<SessionCall>();
  for (const response of responses) call.mockImplementationOnce(() => response());
  const stopAndWait = vi.fn((_timeoutMs: number) => Promise.resolve());
  mockedOpenSession.mockReturnValue({ call, stopAndWait });
  return { call, stopAndWait };
}

const probeInput = {
  binaryPath: "/tmp/cua-driver",
  policyPath: "/tmp/bigbud.yaml",
  hostBundleId: "ai.bigbud.desktop.dev",
  version: "0.38.0",
} as const;

function spawnedArgs(): { args: string[]; env: Record<string, string> } {
  const [, args, options] = mockedSpawn.mock.calls[0]! as unknown as [
    string,
    string[],
    { env: Record<string, string> },
  ];
  return { args, env: options.env };
}

beforeEach(() => {
  mockedSharedCall.mockReset();
  mockedOpenSession.mockReset();
  mockedRunCommand.mockReset();
  mockedSpawn.mockReset();
  mockedStopAndWait.mockReset();
  mockedStopAndWait.mockResolvedValue(undefined);
  mockedSpawn.mockImplementation(() => makeValidationChild() as never);
  mockedRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });
});

afterEach(() => {
  vi.useRealTimers();
  for (const directory of cleanupDirectories.splice(0)) {
    FS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("Computer Use activation endpoint", () => {
  it.skipIf(process.platform === "win32")(
    "uses a short private Unix socket path outside the versioned runtime directory",
    () => {
      const endpoint = createCuaDriverValidationEndpoint();
      cleanupDirectories.push(endpoint.cleanupDirectory);

      expect(endpoint.endpoint).toMatch(/^\/tmp\/bigbud-cua-validation-[^/]+\/cua\.sock$/);
      expect(Buffer.byteLength(endpoint.endpoint)).toBeLessThan(104);
      expect(FS.statSync(endpoint.cleanupDirectory).mode & 0o777).toBe(0o700);
      expect(Path.dirname(endpoint.endpoint)).toBe(endpoint.cleanupDirectory);
      expect(Path.dirname(endpoint.pidFile)).toBe(endpoint.cleanupDirectory);
      expect(FS.statSync(endpoint.stateHome).isDirectory()).toBe(true);
    },
  );
});

describe("Computer Use activation probe", () => {
  it.each(["ai.bigbud.desktop", "ai.bigbud.desktop.dev"])(
    "validates health and the no-target denial on its own disposable client for %s",
    async (hostBundleId) => {
      const session = mockSession(
        () => Promise.resolve(OK_HEALTH),
        () => Promise.reject(new Error(DENIED)),
      );

      await expect(
        validateCuaDriverActivation({ ...probeInput, hostBundleId }),
      ).resolves.toMatchObject({
        health: { overall: "ok", repairRequired: false },
      });

      expect(spawnedArgs().args).toEqual(
        expect.arrayContaining([
          "serve",
          "--embedded",
          "--host-bundle-id",
          hostBundleId,
          "--no-permissions-gate",
          "--no-overlay",
        ]),
      );
      expect(session.call.mock.calls.map(([name, args]) => [name, args])).toEqual([
        ["health_report", {}],
        ["kill_app", {}],
      ]);
      expect(session.call.mock.calls[0]?.[2]).not.toHaveProperty("allowUnadvertisedTool");
      expect(session.call.mock.calls[1]?.[2]).toMatchObject({ allowUnadvertisedTool: true });
      // The shared desktop client is never touched, so the live proxy cannot be evicted.
      expect(mockedSharedCall).not.toHaveBeenCalled();
      expect(mockedOpenSession.mock.calls[0]?.[1]).toBe(spawnedArgs().env.BIGBUD_CUA_ENDPOINT);
      expect(spawnedArgs().env.CUA_DRIVER_HOST_BUNDLE_ID).toBe(hostBundleId);
      // Strict protocol and schema checks against the staged release's profile.
      expect(mockedOpenSession.mock.calls[0]?.[3]).toEqual({
        requiredTools: cuaDriverReleaseProfile("0.38.0").policy.requiredTools,
        strict: true,
        exclusive: false,
      });
    },
  );

  it("validates the 0.76.3 candidate against its own v2 tool list", async () => {
    mockSession(
      () => Promise.resolve(OK_HEALTH),
      () => Promise.reject(new Error(DENIED)),
    );
    await validateCuaDriverActivation({ ...probeInput, version: "0.76.3" });
    expect(mockedOpenSession.mock.calls[0]?.[3]?.requiredTools).not.toContain("get_session_state");
    expect(mockedOpenSession.mock.calls[0]?.[3]).toMatchObject({ exclusive: true });
  });

  it("never opens a client when status succeeds only after the deadline", async () => {
    vi.useFakeTimers();
    mockSession(() => Promise.resolve(OK_HEALTH));
    mockedRunCommand.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ code: 0, stdout: "", stderr: "" }),
            CUA_DRIVER_ACTIVATION_TIMEOUT_MS + 500,
          ),
        ),
    );
    const result = validateCuaDriverActivation(probeInput).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(CUA_DRIVER_ACTIVATION_TIMEOUT_MS + 2_000);
    await expect(result).resolves.toMatch(/deadline/);
    expect(mockedOpenSession).not.toHaveBeenCalled();
  });

  it("bounds every request by the one activation deadline, never the 15-minute default", async () => {
    const session = mockSession(
      () => Promise.resolve(OK_HEALTH),
      () => Promise.reject(new Error(DENIED)),
    );
    await validateCuaDriverActivation(probeInput);
    for (const [, , options] of session.call.mock.calls) {
      expect(options.timeoutMs).toBeGreaterThan(0);
      expect(options.timeoutMs).toBeLessThanOrEqual(CUA_DRIVER_ACTIVATION_TIMEOUT_MS);
    }
    for (const call of mockedRunCommand.mock.calls) {
      expect(call[3]).toBeLessThanOrEqual(1_000);
    }
  });

  it("fails on a hung health call at the absolute deadline and still cleans up", async () => {
    vi.useFakeTimers();
    const session = mockSession(() => new Promise(() => {}));
    const result = validateCuaDriverActivation(probeInput).then(
      () => "resolved",
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(CUA_DRIVER_ACTIVATION_TIMEOUT_MS + 1);
    await expect(result).resolves.toMatch(/did not finish before its deadline/);
    expect(session.stopAndWait).toHaveBeenCalledTimes(1);
    expect(mockedStopAndWait).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["0.9.1 JSON-RPC denial", DENIED],
    [
      "0.38 tool-error denial",
      "Permission denied: user policy: tool 'kill_app' is explicitly denied",
    ],
  ])("accepts the %s", async (_label, text) => {
    mockSession(
      () => Promise.resolve(OK_HEALTH),
      () => Promise.reject(new Error(text)),
    );
    await expect(validateCuaDriverActivation(probeInput)).resolves.toBeDefined();
  });

  it("accepts permission-only degradation without making it a repair", async () => {
    mockSession(
      () =>
        Promise.resolve({
          structuredContent: {
            overall: "degraded",
            checks: [
              { name: "tcc_accessibility", status: "fail" },
              { name: "binary_version", status: "pass" },
            ],
          },
        }),
      () => Promise.reject(new Error(DENIED)),
    );
    await expect(validateCuaDriverActivation(probeInput)).resolves.toMatchObject({
      health: { overall: "degraded", repairRequired: false, failedChecks: ["tcc_accessibility"] },
    });
  });

  it.each([
    ["an unknown-tool error", OK_HEALTH, () => Promise.reject(new Error("Unknown tool: kill_app"))],
    ["a successful probe", OK_HEALTH, () => Promise.resolve({ structuredContent: {} })],
    ["a generic denial", OK_HEALTH, () => Promise.reject(new Error("Permission denied"))],
    ["malformed health", { structuredContent: { overall: "ready" } }, null],
    ["missing health", {}, null],
    ["failed health", { structuredContent: { overall: "failed", checks: [] } }, null],
    [
      "non-permission degradation",
      {
        structuredContent: {
          overall: "degraded",
          checks: [{ name: "platform_supported", status: "fail" }],
        },
      },
      null,
    ],
  ])("does not promote on %s", async (_label, health, probe) => {
    const session = mockSession(
      () => Promise.resolve(health),
      probe ?? (() => Promise.reject(new Error(DENIED))),
    );
    await expect(validateCuaDriverActivation(probeInput)).rejects.toThrow();
    if (!probe) expect(session.call).toHaveBeenCalledTimes(1);
    expect(session.stopAndWait).toHaveBeenCalledTimes(1);
    expect(mockedStopAndWait).toHaveBeenCalledTimes(1);
  });

  it("removes the private directory only after both owned children have exited", async () => {
    const order: string[] = [];
    const session = mockSession(
      () => Promise.resolve(OK_HEALTH),
      () => Promise.reject(new Error(DENIED)),
    );
    session.stopAndWait.mockImplementation(async () => {
      order.push(`session-stopped:${FS.existsSync(spawnedArgs().env.CUA_DRIVER_RS_HOME!)}`);
    });
    mockedStopAndWait.mockImplementation(async () => {
      order.push(`daemon-stopped:${FS.existsSync(spawnedArgs().env.CUA_DRIVER_RS_HOME!)}`);
    });
    await validateCuaDriverActivation(probeInput);
    expect(order.toSorted()).toEqual(["daemon-stopped:true", "session-stopped:true"]);
    expect(FS.existsSync(spawnedArgs().env.CUA_DRIVER_RS_HOME!)).toBe(false);
  });

  it("refuses to promote when an owned child's exit cannot be confirmed", async () => {
    mockSession(
      () => Promise.resolve(OK_HEALTH),
      () => Promise.reject(new Error(DENIED)),
    );
    mockedStopAndWait.mockRejectedValueOnce(new Error("still running"));
    await expect(validateCuaDriverActivation(probeInput)).rejects.toThrow(
      "Could not confirm Computer Use validation daemon shutdown.",
    );
    // Files of a possibly running child are kept, never removed under it.
    const stateHome = spawnedArgs().env.CUA_DRIVER_RS_HOME!;
    expect(FS.existsSync(stateHome)).toBe(true);
    cleanupDirectories.push(Path.dirname(stateHome));
  });

  it("fails before opening a client when the daemon exits early", async () => {
    mockedSpawn.mockImplementation(() => {
      const child = makeValidationChild();
      child.exitCode = 1;
      return child as never;
    });
    await expect(validateCuaDriverActivation(probeInput)).rejects.toThrow("exited early");
    expect(mockedOpenSession).not.toHaveBeenCalled();
    expect(mockedStopAndWait).toHaveBeenCalledTimes(1);
  });
});

describe("Computer Use activation isolation and PID ownership", () => {
  it.each([
    ["0.38.0", true],
    ["0.76.3", true],
    ["0.9.1", false],
  ] as const)(
    "runs %s with the private state env and a version-gated pid file",
    async (version, pid) => {
      mockSession(
        () => Promise.resolve(OK_HEALTH),
        () => Promise.reject(new Error(DENIED)),
      );
      const result = await validateCuaDriverActivation({ ...probeInput, version });

      const { args, env } = spawnedArgs();
      const stateHome = env.CUA_DRIVER_RS_HOME!;
      expect(stateHome).toMatch(/bigbud-cua-validation-[^/]+\/state$/);
      expect(env.CUA_DRIVER_TELEMETRY_HOME).toBe(stateHome);
      expect(env.BIGBUD_CUA_STATE_HOME).toBe(stateHome);
      expect(env.HOME).toBe(process.env.HOME);
      const pidIndex = args.indexOf("--pid-file");
      if (pid) {
        expect(Path.dirname(args[pidIndex + 1]!)).toBe(Path.dirname(stateHome));
        expect(result.pidFile).toBe("not-observed");
      } else {
        expect(pidIndex).toBe(-1);
        expect(result.pidFile).toBe("not-requested");
      }
      expect(mockedRunCommand.mock.calls[0]?.[2]).toMatchObject({ CUA_DRIVER_RS_HOME: stateHome });
      expect(mockedOpenSession.mock.calls[0]?.[2]).toMatchObject({ CUA_DRIVER_RS_HOME: stateHome });
    },
  );

  it.each([
    ["names the probed daemon", "4242\n", "written"],
    ["names another process", "99", null],
    ["is empty", "", "not-observed"],
    ["is a partial write", "42", "not-observed"],
    ["is not numeric", "pid", "not-observed"],
  ] as const)("checks a PID file that %s", async (_label, contents, expected) => {
    mockSession(
      () => Promise.resolve(OK_HEALTH),
      () => Promise.reject(new Error(DENIED)),
    );
    mockedRunCommand.mockImplementation(async () => {
      const { args } = spawnedArgs();
      FS.writeFileSync(args[args.indexOf("--pid-file") + 1]!, contents);
      return { code: 0, stdout: "", stderr: "" };
    });
    const run = validateCuaDriverActivation(probeInput);
    if (expected) {
      await expect(run).resolves.toMatchObject({ pidFile: expected });
    } else {
      await expect(run).rejects.toThrow("PID file does not name the probed process");
      expect(mockedOpenSession).not.toHaveBeenCalled();
    }
  });
});

// Last: quiescence is process-wide and cannot be undone within this file.
describe("Computer Use activation after update quiescence", () => {
  it("refuses activation validation after update quiescence begins", async () => {
    const { beginInstalledProcessQuiescence } = await import("./installedProcessQuiescence");
    beginInstalledProcessQuiescence();

    await expect(validateCuaDriverActivation(probeInput)).rejects.toThrow(
      "cannot start while update installation is preparing",
    );
    expect(mockedSpawn).not.toHaveBeenCalled();
  });
});
