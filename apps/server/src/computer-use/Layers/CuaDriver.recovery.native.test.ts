import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";

import {
  cuaDriverStateEnvironment,
  makeCuaDriverChildEnvironment,
} from "@bigbud/shared/cua-driver/childEnvironment";
import {
  cuaDriverEmbeddedEnvironment,
  cuaDriverServeArguments,
} from "@bigbud/shared/cua-driver/invocation";
import { Effect, Exit } from "effect";
import { afterAll, expect, it } from "vitest";

import { makeCuaDriver } from "./CuaDriver.ts";
import { makeCuaRecoveryRegistry } from "./CuaDriver.recovery.ts";
import {
  LAUNCH_ENDPOINT,
  makeFakeDesktop,
  nextEndpoint,
} from "./CuaDriver.recovery.testSupport.ts";

/**
 * Opt-in native qualification (plan Phase 5 recovery, macOS): the real server driver against
 * real 0.76.3 daemons, with this test playing Electron's end of the recovery pipe. Point
 * BIGBUD_TEST_CUA_NATIVE_BASE at a disposable base directory whose managed runtime is an
 * installed, checksum-verified 0.76.3. Only `check_permissions` without a prompt is called.
 */
const BASE = process.env.BIGBUD_TEST_CUA_NATIVE_BASE?.trim();
const HOST = "ai.bigbud.test";
const daemons: ChildProcess.ChildProcess[] = [];
const runDirs: string[] = [];

function readActive(base: string): { binaryPath: string; policyPath: string } {
  const pointer = JSON.parse(
    FS.readFileSync(Path.join(base, "runtime/cua-driver/active.json"), "utf8"),
  ) as Record<string, unknown>;
  if (pointer.runtimeVersion !== "0.76.3") throw new Error("the base must run 0.76.3");
  return { binaryPath: String(pointer.binaryPath), policyPath: String(pointer.policyPath) };
}

function backendEnvironment(base: string, endpoint: string, generation: number) {
  const active = readActive(base);
  return {
    BIGBUD_CUA_DRIVER_PATH: active.binaryPath,
    BIGBUD_CUA_RUNTIME_GENERATION: String(generation),
    BIGBUD_CUA_VALIDATE_MCP: "1",
    BIGBUD_CUA_RELEASE_PROFILE: "0.76.3",
    BIGBUD_CUA_DESKTOP_MANAGED: "1",
    CUA_DRIVER_POLICY_FILE: active.policyPath,
    ...cuaDriverStateEnvironment(Path.join(base, "runtime/cua-driver/homes/0.76.3")),
    ...cuaDriverEmbeddedEnvironment(endpoint, HOST),
  };
}

async function startDaemon(base: string, endpoint: string, generation: number) {
  const runDir = Path.dirname(endpoint);
  if (FS.existsSync(runDir)) throw new Error(`refusing to reuse ${runDir}`);
  FS.mkdirSync(runDir, { mode: 0o700 });
  runDirs.push(runDir);
  const child = ChildProcess.spawn(
    readActive(base).binaryPath,
    [...cuaDriverServeArguments(endpoint, HOST, { pidFile: Path.join(runDir, "cua.pid") })],
    {
      env: makeCuaDriverChildEnvironment(
        process.env,
        backendEnvironment(base, endpoint, generation),
      ),
      stdio: ["ignore", "ignore", "ignore"],
    },
  );
  daemons.push(child);
  const deadline = Date.now() + 15_000;
  while (!FS.existsSync(endpoint)) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error("daemon did not start");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return child;
}

const exited = (child: ChildProcess.ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise<void>((resolve) => child.once("exit", () => resolve()));

afterAll(() => {
  for (const child of daemons) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  for (const runDir of runDirs) FS.rmSync(runDir, { recursive: true, force: true });
});

it.skipIf(BASE === undefined || BASE === "" || process.platform !== "darwin")(
  "recovers real 0.76.3 daemons after Stop and after an unexpected loss",
  async () => {
    const base = BASE!;
    const first = await startDaemon(base, LAUNCH_ENDPOINT, 1);
    Object.assign(process.env, backendEnvironment(base, LAUNCH_ENDPOINT, 1));
    const desktop = makeFakeDesktop();
    const registry = makeCuaRecoveryRegistry();
    registry.attach(desktop.stream, process.env, { platform: "darwin" });
    const driver = makeCuaDriver({ recovery: registry });
    const check = () =>
      Effect.runPromise(Effect.exit(driver.callTool("check_permissions", { prompt: false })));
    // Electron's part: wait for exit, announce, start a fresh endpoint, activate on the ack.
    const replace = async (old: ChildProcess.ChildProcess, incarnation: number) => {
      await exited(old);
      desktop.retired(incarnation);
      await startDaemon(base, nextEndpoint(incarnation), incarnation + 1);
      desktop.onAck(incarnation, () => desktop.activate(incarnation));
      desktop.ready(incarnation);
    };

    try {
      expect(Exit.isSuccess(await check())).toBe(true);

      // Stop: the server stops the daemon with the real CLI and waits for the hand-off.
      const stopping = Effect.runPromise(Effect.exit(driver.stopAllActivity!("native stop")));
      void replace(first, 1);
      await stopping;
      expect(first.exitCode).toBe(0);
      expect(FS.existsSync(LAUNCH_ENDPOINT)).toBe(false);
      expect(desktop.acks()).toHaveLength(1);
      expect(Exit.isSuccess(await check())).toBe(true);

      // Unexpected loss with no Stop: the old proxy finds nothing listening, never another daemon.
      const second = daemons[1]!;
      second.kill("SIGKILL");
      await exited(second);
      expect(Exit.isFailure(await check())).toBe(true);
      await replace(second, 2);
      await expect(registry.waitForActivation(1, 20_000)).resolves.toBe(true);
      expect(Exit.isSuccess(await check())).toBe(true);
      expect(desktop.acks()).toHaveLength(2);
    } finally {
      await Effect.runPromise(driver.dispose);
    }
  },
  120_000,
);
