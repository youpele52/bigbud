import { afterEach, describe, expect, it, vi } from "vitest";

import {
  activateCuaDaemon,
  announceCuaDaemonReady,
  announceCuaDaemonRetired,
  attachCuaRecoveryChannel,
  detachCuaRecoveryChannel,
  isCuaRecoveryChannelAttached,
} from "./cuaDriver.recoveryChannel";
import { makeRecoveryPipe } from "./cuaDriver.recoveryChannel.testSupport";

const READY = {
  endpoint: "/tmp/bigbud-501/cua-0123456789ab-Zz9999/cua.sock",
  generation: "2",
  profile: "0.76.3",
};

afterEach(() => {
  detachCuaRecoveryChannel();
  vi.useRealTimers();
});

describe("desktop cua recovery channel", () => {
  it("sends retired, ready and activate for one acknowledged incarnation", async () => {
    const pipe = makeRecoveryPipe();
    attachCuaRecoveryChannel(pipe.stream);

    const incarnation = announceCuaDaemonRetired();
    expect(incarnation).toBe(1);
    const acked = announceCuaDaemonReady(1, READY, 1_000);
    pipe.ack(pipe.records[1]!);
    await expect(acked).resolves.toBe(true);
    await expect(activateCuaDaemon(1)).resolves.toBe(true);

    expect(pipe.records.map((record) => record.type)).toEqual(["retired", "ready", "activate"]);
    const launch = pipe.records[0]!.launch;
    expect(launch).toMatch(/^[0-9a-f]{32}$/);
    expect(pipe.records.every((record) => record.launch === launch && record.v === 1)).toBe(true);
    expect(pipe.records[1]).toMatchObject({ incarnation: 1, ...READY });
    expect(Object.keys(pipe.records[1]!).toSorted()).toEqual(
      ["endpoint", "generation", "incarnation", "launch", "profile", "type", "v"].toSorted(),
    );
  });

  it("ignores a stale or duplicate ack and times out without one", async () => {
    vi.useFakeTimers();
    const pipe = makeRecoveryPipe();
    attachCuaRecoveryChannel(pipe.stream);
    announceCuaDaemonRetired();
    announceCuaDaemonRetired();
    const acked = announceCuaDaemonReady(2, READY, 1_000);
    pipe.ack(pipe.records[2]!, 1);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(acked).resolves.toBe(false);
    expect(isCuaRecoveryChannelAttached()).toBe(true);
    // A late ack for the right incarnation no longer activates anything.
    pipe.ack(pipe.records[2]!, 2);
    await expect(activateCuaDaemon(1)).resolves.toBe(false);
  });

  it.each([
    ["a malformed frame", "not json\n"],
    ["an oversized frame", "x".repeat(5_000)],
    ["a desktop-only record type", `${JSON.stringify({ v: 1, type: "ready" })}\n`],
  ])("fails closed on %s", async (_label, line) => {
    const pipe = makeRecoveryPipe();
    attachCuaRecoveryChannel(pipe.stream);
    announceCuaDaemonRetired();
    const acked = announceCuaDaemonReady(1, READY, 5_000);
    pipe.reply(line);
    await expect(acked).resolves.toBe(false);
    expect(isCuaRecoveryChannelAttached()).toBe(false);
    expect(announceCuaDaemonRetired()).toBeNull();
  });

  it("fails closed on an ack from another launch", async () => {
    const pipe = makeRecoveryPipe();
    attachCuaRecoveryChannel(pipe.stream);
    announceCuaDaemonRetired();
    const acked = announceCuaDaemonReady(1, READY, 5_000);
    pipe.ack({ launch: "f".repeat(32) }, 1);
    await expect(acked).resolves.toBe(false);
    expect(isCuaRecoveryChannelAttached()).toBe(false);
  });

  it("fails closed when the pipe is lost while waiting", async () => {
    const pipe = makeRecoveryPipe();
    attachCuaRecoveryChannel(pipe.stream);
    announceCuaDaemonRetired();
    const acked = announceCuaDaemonReady(1, READY, 5_000);
    pipe.stream.destroy();
    await expect(acked).resolves.toBe(false);
    expect(isCuaRecoveryChannelAttached()).toBe(false);
  });

  it("does nothing without a channel", async () => {
    expect(announceCuaDaemonRetired()).toBeNull();
    await expect(announceCuaDaemonReady(1, READY, 10)).resolves.toBe(false);
    await expect(activateCuaDaemon(1)).resolves.toBe(false);
  });

  it("gives each backend launch its own launch id and incarnations", () => {
    const first = makeRecoveryPipe();
    attachCuaRecoveryChannel(first.stream);
    announceCuaDaemonRetired();
    const second = makeRecoveryPipe();
    attachCuaRecoveryChannel(second.stream);
    expect(first.stream.destroyed).toBe(true);
    expect(announceCuaDaemonRetired()).toBe(1);
    expect(second.records[0]!.launch).not.toBe(first.records[0]!.launch);
  });
});
