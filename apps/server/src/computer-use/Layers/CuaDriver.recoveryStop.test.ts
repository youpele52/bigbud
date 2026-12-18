import { Effect, Exit, Fiber } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../utils/processRunner.ts", () => ({ runProcess: vi.fn() }));

import { runProcess } from "../../utils/processRunner.ts";
import { makeCuaDriver } from "./CuaDriver.ts";
import { installFakeCuaDriver } from "./CuaDriver.fake.testSupport.ts";
import { makeCuaRecoveryRegistry } from "./CuaDriver.recovery.ts";
import {
  CANDIDATE_ENV,
  LAUNCH_ENDPOINT,
  TOOLS_FIXTURE,
  makeFakeDesktop,
  nextEndpoint,
} from "./CuaDriver.recovery.testSupport.ts";

const FAILING_ENDPOINT = "/tmp/bigbud-501/cua-0123456789ab-Bad001/cua.sock";
const ok = { stdout: "", stderr: "", code: 0, signal: null, timedOut: false };

let fake: ReturnType<typeof installFakeCuaDriver>;
let desktop: ReturnType<typeof makeFakeDesktop>;
let driver: ReturnType<typeof makeCuaDriver>;
/** What Electron does when the server's `stop` makes the daemon exit. */
let onDaemonStopped: () => void;

const stopCommands = () =>
  vi.mocked(runProcess).mock.calls.filter(([, args]) => (args as string[])[0] === "stop");
const listApps = () => Effect.runPromise(driver.callTool("list_apps", {}));

describe("CuaDriver recovery through the private desktop channel", () => {
  beforeEach(() => {
    fake = installFakeCuaDriver("click", {
      toolsListFile: TOOLS_FIXTURE,
      failSocket: FAILING_ENDPOINT,
    });
    Object.assign(process.env, CANDIDATE_ENV);
    desktop = makeFakeDesktop();
    const registry = makeCuaRecoveryRegistry();
    registry.attach(desktop.stream, process.env, { platform: "darwin", activateTimeoutMs: 300 });
    driver = makeCuaDriver({ recovery: registry });
    onDaemonStopped = () => desktop.replaceDaemon();
    vi.mocked(runProcess)
      .mockReset()
      .mockImplementation(async (_command, args) => {
        if ((args as string[])[0] === "stop") setTimeout(() => onDaemonStopped(), 0);
        return ok;
      });
  });

  afterEach(async () => {
    await Effect.runPromise(driver.dispose);
    fake.restore();
  });

  it("runs a new action on the replacement after Stop, without replaying input", async () => {
    await listApps();
    const click = Effect.runPromise(Effect.exit(driver.callTool("click", { x: 1, y: 1 })));
    await fake.waitForCall("click");

    await expect(Effect.runPromise(driver.stopAllActivity!("user stop"))).resolves.toBe("reset");

    expect(Exit.isFailure(await click)).toBe(true);
    expect(stopCommands()).toHaveLength(1);
    expect(stopCommands()[0]![1]).toEqual(["stop", "--socket", LAUNCH_ENDPOINT]);
    expect(desktop.acks()).toEqual([expect.objectContaining({ incarnation: 1 })]);
    const generation = driver.generation!();
    await expect(listApps()).resolves.toMatchObject({ content: [{ text: "ok" }] });
    expect(fake.calls()).toEqual(["list_apps", "click", "list_apps"]);
    expect(fake.sockets().at(-1)).toBe(nextEndpoint(1));
    expect(driver.generation!()).toBe(generation);

    // The next Stop stops the replacement's endpoint, never the retired one.
    await Effect.runPromise(driver.stopAllActivity!("second stop"));
    expect(stopCommands()[1]![1]).toEqual(["stop", "--socket", nextEndpoint(1)]);
    await expect(listApps()).resolves.toMatchObject({ content: [{ text: "ok" }] });
    expect(fake.sockets().at(-1)).toBe(nextEndpoint(2));
  }, 30_000);

  it("recovers from an unexpected daemon loss with no Stop", async () => {
    const click = Effect.runPromise(Effect.exit(driver.callTool("click", { x: 1, y: 1 })));
    await fake.waitForCall("click");

    desktop.retired(1);
    const lost = await click;
    expect(Exit.isFailure(lost) && String(lost.cause)).toContain("reconnecting");
    await expect(listApps()).rejects.toThrow("reconnecting");

    const activated = new Promise<void>((resolve) =>
      desktop.onAck(1, () => {
        desktop.activate(1);
        setTimeout(resolve, 20);
      }),
    );
    desktop.ready(1);
    await activated;

    await expect(listApps()).resolves.toMatchObject({ content: [{ text: "ok" }] });
    expect(runProcess).not.toHaveBeenCalled();
    expect(fake.calls()).toEqual(["click", "list_apps"]);
    expect(fake.sockets().at(-1)).toBe(nextEndpoint(1));
  }, 30_000);

  it("shares one daemon stop and one hand-off between two quick Stops", async () => {
    await listApps();
    await Promise.all([
      Effect.runPromise(driver.stopAllActivity!("first")),
      Effect.runPromise(driver.stopAllActivity!("second")),
    ]);
    expect(stopCommands()).toHaveLength(1);
    expect(desktop.acks()).toHaveLength(1);
    await expect(listApps()).resolves.toMatchObject({ content: [{ text: "ok" }] });
  }, 30_000);

  it("recovers after an interrupted mutating action through the same hand-off", async () => {
    const fiber = Effect.runFork(driver.callTool("click", { x: 1, y: 1 }));
    await fake.waitForCall("click");
    await Effect.runPromise(Fiber.interrupt(fiber));

    expect(stopCommands()).toHaveLength(1);
    await expect(listApps()).resolves.toMatchObject({ content: [{ text: "ok" }] });
    expect(fake.calls()).toEqual(["click", "list_apps"]);
  }, 30_000);

  it("keeps a retirement Electron announced while the stop command itself failed", async () => {
    await listApps();
    vi.mocked(runProcess).mockImplementation(async (_command, args) => {
      if ((args as string[])[0] !== "stop") return ok;
      desktop.retired(1);
      await new Promise((resolve) => setTimeout(resolve, 10));
      throw new Error("stop timed out");
    });
    await Effect.runPromise(Effect.exit(driver.stopAllActivity!("stop")));

    await expect(listApps()).rejects.toThrow("reconnecting to a fresh desktop driver");
    expect(fake.calls()).toEqual(["list_apps"]);
  }, 30_000);

  it("stays unavailable when Electron never activates the acknowledged replacement", async () => {
    onDaemonStopped = () => desktop.replaceDaemon({ activate: false });
    await Effect.runPromise(driver.stopAllActivity!("stop"));

    expect(desktop.acks()).toHaveLength(1);
    await expect(listApps()).rejects.toThrow("not restarted automatically");
  }, 30_000);

  it("never acknowledges a replacement that fails strict inventory", async () => {
    onDaemonStopped = () => desktop.replaceDaemon({ endpoint: FAILING_ENDPOINT });
    await Effect.runPromise(driver.stopAllActivity!("stop"));

    expect(desktop.acks()).toEqual([]);
    await expect(listApps()).rejects.toThrow("not restarted automatically");
  }, 30_000);

  it.each([
    ["a malformed frame", () => desktop.send({ v: 1, type: "nonsense" })],
    ["pipe loss", () => desktop.stream.destroy()],
    ["a replacement at the retired launch endpoint", () => desktop.ready(1, LAUNCH_ENDPOINT)],
    ["a non-increasing generation", () => desktop.ready(1, nextEndpoint(1), "1")],
  ])(
    "fails closed on %s during recovery",
    async (_label, misbehave) => {
      onDaemonStopped = () => {
        desktop.retired(1);
        misbehave();
      };
      await Effect.runPromise(driver.stopAllActivity!("stop"));

      expect(desktop.acks()).toEqual([]);
      await expect(listApps()).rejects.toThrow("not restarted automatically");
    },
    30_000,
  );

  it("discards stale, duplicate and out-of-order records", async () => {
    onDaemonStopped = () => {
      desktop.activate(1); // before any ready or ack
      desktop.replaceDaemon();
    };
    await Effect.runPromise(driver.stopAllActivity!("stop"));
    await expect(listApps()).resolves.toMatchObject({ content: [{ text: "ok" }] });

    desktop.retired(1);
    desktop.ready(1, nextEndpoint(9), "9");
    desktop.activate(1);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(desktop.acks()).toHaveLength(1);
    await expect(listApps()).resolves.toMatchObject({ content: [{ text: "ok" }] });
    expect(fake.sockets()).not.toContain(nextEndpoint(9));
  }, 30_000);
});
