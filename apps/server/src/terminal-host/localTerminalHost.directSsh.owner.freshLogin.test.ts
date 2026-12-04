import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { first, input, setup } from "./localTerminalHost.directSsh.owner.policy.testUtils.ts";

describe("fresh-login-only SSH terminal capability", () => {
  it("creates a separately marked fresh route and does not touch a retained legacy pane", async () => {
    let freshLoginOnly = false;
    const fixture = await setup({ freshLoginOnly: () => freshLoginOnly });
    const original = await Effect.runPromise(fixture.native.spawn(input));
    const originalRoute = await fixture.route();
    expect(originalRoute?.freshLoginOnly).toBeUndefined();
    expect(originalRoute?.transportOutcome).toEqual({
      actualTransport: "direct-ssh",
      attemptedAgent: false,
    });

    freshLoginOnly = true;
    const denied = await Effect.runPromise(
      Effect.result(fixture.native.spawn({ ...input, recoverOnly: true })),
    );
    expect(denied._tag).toBe("Failure");
    expect(fixture.port.reattach).not.toHaveBeenCalled();
    expect(fixture.port.prepareOpen).toHaveBeenCalledTimes(1);
    expect(fixture.port.open).toHaveBeenCalledTimes(1);
    expect(await fixture.route()).toEqual(originalRoute);
    expect(original.pid).toBe(7);
  });

  it("does not turn a host-key/authentication error into a new login", async () => {
    const fixture = await setup();
    const process = await Effect.runPromise(fixture.native.spawn(input));
    const route = await fixture.route();
    process.detach?.();
    fixture.port.reattach.mockRejectedValueOnce(new Error("Host key verification failed"));

    const result = await Effect.runPromise(
      Effect.result(fixture.native.spawn({ ...input, recoverOnly: true })),
    );
    expect(result._tag).toBe("Failure");
    expect(fixture.port.prepareOpen).toHaveBeenCalledTimes(1);
    expect(fixture.port.open).toHaveBeenCalledTimes(1);
    expect(fixture.port.close).not.toHaveBeenCalled();
    expect(await fixture.route()).toEqual(route);
  });

  it("persists an exact replacement source and reuses its single pane lease", async () => {
    const replacement = {
      originalThreadId: "thread",
      originalTerminalId: "old-pane",
      originalOwnerKey: `terminal:${JSON.stringify(["thread", "old-pane"])}`,
      originalTarget: first.targetId,
      originalResourceId: "old-resource",
      originalReservationId: "old-reservation",
      originalEpoch: "old-epoch",
      originalConnectionId: "ssh-owner:old-generation",
    } as const;
    const fixture = await setup({
      freshLoginOnly: () => true,
      authorizeFreshLoginLease: async (route) => {
        if (route.freshLoginOnly !== true) throw new Error("not a fresh route");
      },
    });
    const spawned = await Effect.runPromise(
      fixture.native.spawn({ ...input, terminalReplacement: replacement }),
    );
    const route = await fixture.route();
    expect(route?.replacementFor).toEqual(replacement);
    spawned.detach?.();
    await Effect.runPromise(
      fixture.native.spawn({ ...input, recoverOnly: true, terminalReplacement: replacement }),
    );
    expect(fixture.port.prepareOpen).toHaveBeenCalledTimes(1);
    expect(fixture.port.open).toHaveBeenCalledTimes(1);
    expect(fixture.port.reattach).toHaveBeenCalledTimes(1);
    expect(await fixture.route()).toEqual(route);
  });

  it("reports the selected Direct SSH transport only after shell open succeeds", async () => {
    const fixture = await setup();
    await Effect.runPromise(
      fixture.native.spawn({
        ...input,
        terminalTransportAttempt: { attemptedAgent: true, failureCategory: "network" },
      }),
    );
    expect(await fixture.route()).toMatchObject({
      transportOutcome: {
        actualTransport: "direct-ssh",
        attemptedAgent: true,
        failureCategory: "network",
      },
    });
  });

  it("marks a newly minted route and only reattaches that exact fresh-login lease", async () => {
    const fixture = await setup({
      freshLoginOnly: () => true,
      authorizeFreshLoginLease: async (route) => {
        if (route.freshLoginOnly !== true) throw new Error("not a fresh route");
      },
    });
    const firstShell = await Effect.runPromise(fixture.native.spawn(input));
    const route = await fixture.route();
    expect(route).toMatchObject({
      freshLoginOnly: true,
      resourceId: first.leaseId,
      state: "may-have-been-sent",
      transportOutcome: { actualTransport: "direct-ssh", attemptedAgent: false },
    });

    firstShell.detach?.();
    const recovered = await Effect.runPromise(
      fixture.native.spawn({
        ...input,
        recoverOnly: true,
        expectedRemoteResourceId: first.leaseId,
      }),
    );
    expect(recovered).toMatchObject({ recovered: true, remoteResourceId: first.leaseId });
    expect(fixture.port.reattach).toHaveBeenCalledExactlyOnceWith(first, expect.any(AbortSignal));
    expect(fixture.port.prepareOpen).toHaveBeenCalledTimes(1);
    expect(fixture.port.open).toHaveBeenCalledTimes(1);
    expect(await fixture.route()).toEqual(route);
  });
});
