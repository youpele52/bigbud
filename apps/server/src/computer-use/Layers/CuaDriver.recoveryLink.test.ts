import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ServerConfig, type ServerConfigShape } from "../../startup/config.ts";
import {
  DesktopCuaRecoveryChannelLive,
  cuaRecoveryLaunchFromEnvironment,
  desktopCuaRecovery,
  makeCuaRecoveryRegistry,
} from "./CuaDriver.recovery.ts";
import { makeCuaRecoveryLink, type CuaRecoveryHandler } from "./CuaDriver.recoveryLink.ts";
import {
  CANDIDATE_ENV,
  LAUNCH_ENDPOINT,
  makeFakeDesktop,
  nextEndpoint,
} from "./CuaDriver.recovery.testSupport.ts";

const LAUNCH = { endpoint: LAUNCH_ENDPOINT, generation: 1, profile: "0.76.3" };
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

function setup(
  verify: CuaRecoveryHandler["verify"] = async () => undefined,
  retiredTimeoutMs = 1_000,
) {
  const desktop = makeFakeDesktop();
  const handler = {
    retired: vi.fn(),
    verify: vi.fn(verify),
    activated: vi.fn(),
    failed: vi.fn(),
  };
  const link = makeCuaRecoveryLink(desktop.stream, LAUNCH, () => handler, {
    platform: "darwin",
    verifyTimeoutMs: 100,
    activateTimeoutMs: 100,
    retiredTimeoutMs,
  });
  return { desktop, handler, link };
}

afterEach(() => vi.useRealTimers());

describe("server cua recovery link", () => {
  it("verifies, acknowledges and activates exactly one incarnation", async () => {
    const { desktop, handler, link } = setup();
    const activation = link.waitForActivation(0, 1_000);
    desktop.retired(1);
    desktop.ready(1);
    await flush();
    expect(handler.retired).toHaveBeenCalledTimes(1);
    expect(handler.verify).toHaveBeenCalledWith(nextEndpoint(1), 100);
    expect(desktop.acks()).toEqual([{ v: 1, type: "ack", launch: "a".repeat(32), incarnation: 1 }]);
    desktop.activate(1);
    await expect(activation).resolves.toBe(true);
    expect(handler.activated).toHaveBeenCalledWith(nextEndpoint(1));
    expect(link.activeIncarnation()).toBe(1);
    expect(handler.failed).not.toHaveBeenCalled();
  });

  it("discards stale, duplicate and out-of-order records without failing", async () => {
    const { desktop, handler, link } = setup();
    desktop.ready(1); // no retired yet
    desktop.activate(1);
    desktop.retired(2);
    desktop.retired(2); // duplicate
    desktop.retired(1); // stale
    desktop.ready(1); // wrong incarnation
    desktop.activate(2); // before ack
    await flush();
    expect(handler.retired).toHaveBeenCalledTimes(1);
    expect(handler.verify).not.toHaveBeenCalled();
    expect(link.isAttached()).toBe(true);
  });

  it.each([
    ["a malformed line", (d: ReturnType<typeof makeFakeDesktop>) => d.stream.push("{oops}\n")],
    [
      "an oversized line",
      (d: ReturnType<typeof makeFakeDesktop>) => d.stream.push("x".repeat(5000)),
    ],
    [
      "another launch",
      (d: ReturnType<typeof makeFakeDesktop>) =>
        d.send({ v: 1, type: "retired", launch: "b".repeat(32), incarnation: 2 }),
    ],
    [
      "an ack from the desktop",
      (d: ReturnType<typeof makeFakeDesktop>) =>
        d.send({ v: 1, type: "ack", launch: "a".repeat(32), incarnation: 1 }),
    ],
    [
      "another profile",
      (d: ReturnType<typeof makeFakeDesktop>) =>
        d.send({
          v: 1,
          type: "ready",
          launch: "a".repeat(32),
          incarnation: 1,
          endpoint: nextEndpoint(1),
          generation: "2",
          profile: "0.38.0",
        }),
    ],
    [
      "an endpoint in another scope",
      (d: ReturnType<typeof makeFakeDesktop>) =>
        d.ready(1, "/tmp/bigbud-501/cua-ffffffffffff-Next01/cua.sock"),
    ],
  ])("fails closed on %s mid-recovery", async (_label, misbehave) => {
    const { desktop, handler, link } = setup();
    const activation = link.waitForActivation(0, 1_000);
    desktop.retired(1);
    await flush();
    misbehave(desktop);
    await flush();
    expect(link.isAttached()).toBe(false);
    expect(handler.failed).toHaveBeenCalledTimes(1);
    expect(desktop.stream.destroyed).toBe(true);
    await expect(activation).resolves.toBe(false);
    expect(desktop.acks()).toEqual([]);
  });

  it("fails closed when Electron abandons the replacement before sending ready", async () => {
    const { desktop, handler } = setup(undefined, 100);
    desktop.retired(1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(handler.retired).toHaveBeenCalledTimes(1);
    expect(handler.failed).toHaveBeenCalledTimes(1);
    expect(handler.verify).not.toHaveBeenCalled();
  });

  it("does not let the retired-phase timer cut short a verification in progress", async () => {
    const { desktop, handler } = setup(() => new Promise((resolve) => setTimeout(resolve, 60)), 40);
    desktop.retired(1);
    desktop.ready(1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(desktop.acks()).toHaveLength(1);
    expect(handler.failed).not.toHaveBeenCalled();
  });

  it("fails closed when verification hangs or the activation never comes", async () => {
    const hanging = setup(() => new Promise(() => undefined));
    hanging.desktop.retired(1);
    hanging.desktop.ready(1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(hanging.desktop.acks()).toEqual([]);
    expect(hanging.handler.failed).toHaveBeenCalledTimes(1);

    const silent = setup();
    silent.desktop.retired(1);
    silent.desktop.ready(1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(silent.desktop.acks()).toHaveLength(1);
    expect(silent.handler.activated).not.toHaveBeenCalled();
    expect(silent.handler.failed).toHaveBeenCalledTimes(1);
  });

  it("reports a missed activation window without closing, and pipe loss as failure", async () => {
    const { desktop, link, handler } = setup();
    await expect(link.waitForActivation(0, 20)).resolves.toBe(false);
    expect(link.isAttached()).toBe(true);
    const waiting = link.waitForActivation(0, 1_000);
    desktop.stream.destroy();
    await expect(waiting).resolves.toBe(false);
    // Losing an idle pipe is not a failed recovery: the live daemon is still fine.
    expect(handler.failed).not.toHaveBeenCalled();
  });
});

describe("cua recovery registry", () => {
  it("reads the launch identity only for a candidate desktop env", () => {
    expect(cuaRecoveryLaunchFromEnvironment(CANDIDATE_ENV)).toEqual(LAUNCH);
    expect(
      cuaRecoveryLaunchFromEnvironment({ ...CANDIDATE_ENV, BIGBUD_CUA_RELEASE_PROFILE: "0.38.0" }),
    ).toBeNull();
    expect(
      cuaRecoveryLaunchFromEnvironment({ ...CANDIDATE_ENV, BIGBUD_CUA_RUNTIME_GENERATION: "x" }),
    ).toBeNull();
    expect(cuaRecoveryLaunchFromEnvironment({})).toBeNull();
  });

  it("closes the descriptor at once for a non-candidate launch", () => {
    const registry = makeCuaRecoveryRegistry();
    const desktop = makeFakeDesktop();
    expect(registry.attach(desktop.stream, {})).toBeNull();
    expect(desktop.stream.destroyed).toBe(true);
    expect(registry.isAttached()).toBe(false);
  });

  it("never opens a descriptor for a standalone server", async () => {
    const config = { mode: "web", desktopCuaRecoveryFd: 10 } as unknown as ServerConfigShape;
    await Effect.runPromise(
      Effect.scoped(Layer.build(DesktopCuaRecoveryChannelLive)).pipe(
        Effect.provideService(ServerConfig, config),
      ),
    );
    expect(desktopCuaRecovery.isAttached()).toBe(false);
  });
});
