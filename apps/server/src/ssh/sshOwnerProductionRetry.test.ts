import { afterEach, describe, expect, it, vi } from "vitest";

import { markUnsent } from "./sshOwnerClient.client.session.queue.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import {
  noteSshOwnerProductionLost,
  resetSshOwnerProductionOwnerForTest,
  type SshOwnerProductionRegistration,
} from "./sshOwnerProductionRegistry.ts";
import { withOwnerReattach } from "./sshOwnerProductionRetry.ts";

const owner = () => ({}) as SshOwnerProductionRegistration;

afterEach(() => resetSshOwnerProductionOwnerForTest());

describe("owner reattach retry", () => {
  it("runs a never-sent request once more on the respawned owner (new generation)", async () => {
    const old = owner();
    const respawned = owner();
    let live: SshOwnerProductionRegistration | undefined = old;
    const use = vi.fn(async (registration: SshOwnerProductionRegistration) => {
      if (registration === old) {
        live = undefined;
        setTimeout(() => (live = respawned), 30);
        throw markUnsent(new SshOwnerClientOwnerError("ownerUnavailable"));
      }
      return "served";
    });
    await expect(withOwnerReattach(() => live, use, { waitMs: 2_000 })).resolves.toBe("served");
    expect(use).toHaveBeenCalledTimes(2);
    expect(use.mock.calls[1]![0]).toBe(respawned);
  });

  it("never replays a request that may have reached the owner", async () => {
    const live = owner();
    const sent = new SshOwnerClientOwnerError("ownerUnavailable");
    const use = vi.fn(async () => Promise.reject(sent));
    await expect(withOwnerReattach(() => live, use, { waitMs: 50 })).rejects.toBe(sent);
    expect(use).toHaveBeenCalledTimes(1);
  });

  it("surfaces a busy refusal at once instead of waiting for another owner", async () => {
    const live = owner();
    const busy = markUnsent(new SshOwnerClientOwnerError("ownerBusy"));
    const started = Date.now();
    await expect(
      withOwnerReattach(
        () => live,
        async () => Promise.reject(busy),
      ),
    ).rejects.toBe(busy);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("fails at once when no owner exists and none was lost", async () => {
    const use = vi.fn(async () => "never");
    await expect(withOwnerReattach(() => undefined, use)).rejects.toMatchObject({
      code: "ownerUnavailable",
    });
    expect(use).not.toHaveBeenCalled();
  });

  it("waits through a respawn window after an owner loss", async () => {
    noteSshOwnerProductionLost();
    let live: SshOwnerProductionRegistration | undefined;
    setTimeout(() => (live = owner()), 30);
    await expect(
      withOwnerReattach(
        () => live,
        async () => "after respawn",
      ),
    ).resolves.toBe("after respawn");
  });

  it("never re-runs a callback that already sent an unsafe request before the owner was lost", async () => {
    const old = owner();
    let live: SshOwnerProductionRegistration | undefined = old;
    const use = vi.fn(async (_registration: SshOwnerProductionRegistration, dispatches) => {
      dispatches.unsafe = true; // a write reached the owner
      live = undefined;
      setTimeout(() => (live = owner()), 10);
      throw markUnsent(new SshOwnerClientOwnerError("ownerUnavailable")); // then a read was refused
    });
    await expect(withOwnerReattach(() => live, use, { waitMs: 500 })).rejects.toMatchObject({
      code: "ownerUnavailable",
    });
    expect(use).toHaveBeenCalledTimes(1);
  });
});
