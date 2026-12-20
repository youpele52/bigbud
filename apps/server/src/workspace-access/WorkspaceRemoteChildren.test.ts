import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { capabilities, fixture, request, target } from "./WorkspaceRemote.fixture.ts";

it("uses a distinct scoped-only child for concurrent requests, never the shared connection", async () => {
  const { resolver, pool, channel, openChild, closeChild, create } = fixture();
  await pool.get(target);
  try {
    await Effect.runPromise(channel.remoteCandidate(target));
    expect(openChild).not.toHaveBeenCalled();
    const [a, b] = await Effect.runPromise(
      Effect.all([resolver.resolve(request), resolver.resolve(request)], { concurrency: 2 }),
    );
    expect(a.status).toBe("resolved");
    expect(b.status).toBe("resolved");
    expect(openChild).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(resolver.currentRemote(target)?.agentEpoch).toBe("child-epoch");
    expect(resolver.currentRemote(target)?.connection).not.toBe(pool.liveConnection(target));
  } finally {
    channel.close();
  }
  expect(closeChild).toHaveBeenCalledTimes(1);
  expect(pool.liveConnection(target)).not.toBeNull();
  expect(resolver.currentRemote(target)).toBeUndefined();
  expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("offline");
  expect(openChild).toHaveBeenCalledTimes(1);
});

it("refuses a stale parent epoch or untrusted target before spawning", async () => {
  const { resolver, pool, openChild, state } = fixture();
  await pool.get(target);
  state.epoch = "stale";
  expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("untrusted");
  state.epoch = "epoch-1";
  state.removed = true;
  expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("untrusted");
  expect(openChild).not.toHaveBeenCalled();
});

it("closes children with a missing dedicated capability, extra privileges, parent epoch or incorrect build", async () => {
  for (const scenario of ["shared", "shell", "epoch", "digest"]) {
    const { resolver, pool, closeChild, state, metadata } = fixture(
      scenario === "shared"
        ? capabilities.filter((c) => c !== "workspace.scoped-only")
        : scenario === "shell"
          ? [...capabilities, "terminal.pty"]
          : capabilities,
    );
    const probe = vi.spyOn(metadata, "identity");
    if (scenario === "epoch") state.childEpoch = state.epoch;
    if (scenario === "digest") state.childDigest = "foreign";
    await pool.get(target);
    expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("offline");
    expect(resolver.currentRemote(target)).toBeUndefined();
    expect(probe).not.toHaveBeenCalled();
    expect(closeChild).toHaveBeenCalledTimes(1);
  }
});

it("never handshakes or closes the parent when child acquisition returns the shared connection", async () => {
  const { resolver, pool, openChild } = fixture();
  const shared = await pool.get(target);
  const hello = vi.spyOn(shared, "handshake");
  const close = vi.spyOn(shared, "close");
  openChild.mockResolvedValue({ connection: shared, current: () => true });
  expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("offline");
  expect(hello).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("disposes an acquisition that completes after its scope closed", async () => {
  const { pool, resolver, openChild, channel, closeChild } = fixture();
  await pool.get(target);
  const child = await openChild();
  openChild.mockImplementationOnce(async () => {
    channel.close();
    return child;
  });
  expect(await Effect.runPromise(resolver.resolve(request))).toEqual({ status: "offline" });
  expect(closeChild).toHaveBeenCalledTimes(1);
  expect(resolver.currentRemote(target)).toBeUndefined();
});

it.each(["parent", "child", "owner", "idle"])(
  "releases only the scoped child on %s loss",
  async (reason) => {
    const { resolver, pool, fail, closeChild, state, channel } = fixture();
    await pool.get(target);
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("resolved");
      if (reason === "owner") state.ownerConnected = false;
      if (reason === "parent" || reason === "child") fail(reason === "child");
      vi.advanceTimersByTime(reason === "idle" ? 91_000 : 1_000);
      expect(closeChild).toHaveBeenCalledTimes(1);
      expect(resolver.currentRemote(target)).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      channel.close();
      vi.useRealTimers();
    }
  },
);
