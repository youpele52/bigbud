import * as Effect from "effect/Effect";
import { expect, it, vi } from "vitest";
import {
  profileOwner,
  spawnInput,
  profileLaunch,
} from "../remote-agent/remoteAgentOwnedPty.profile.testUtils.ts";
import { makeSshOwnerProductionTerminal } from "../ssh/sshOwnerProductionTerminal.ts";
import { HELPER_CONNECTION_PREFIX } from "./terminalHelper.identity.ts";
import { routeTerminalHelper } from "./terminalHelper.route.ts";

const target = "ssh:host=fixture&transport=direct-ssh";
const input = { ...spawnInput(), executionTargetId: target };
it.each([true, false])(
  "refuses fresh-login-only SSH authority for selected or retained helper panes (new: %s)",
  async (fresh) => {
    const owner = {
      ...profileOwner(),
      target,
      connectionId: HELPER_CONNECTION_PREFIX + "reservation",
    };
    const authorizeFreshLoginLease = vi.fn();
    const source = makeSshOwnerProductionTerminal({
      read: () => ({ freshLoginOnly: true, authorizeFreshLoginLease }) as never,
      owners: () => ({ get: async () => (fresh ? undefined : owner) }) as never,
      helperEnabled: () => fresh,
      targets: async () => [target],
      runtime: owner.runtime,
    });
    const adapter = source.wrapPtyAdapter({ spawn: vi.fn() } as never);
    const error = await Effect.runPromise(
      Effect.flip(adapter.spawn({ ...input, recoverOnly: !fresh })),
    );
    expect(error.adapter).toBe("terminal-helper");
    expect(authorizeFreshLoginLease).not.toHaveBeenCalled();
  },
);
it("preserves explicit native profiles and existing native reservations", async () => {
  const native = vi.fn(() => Effect.succeed({ pid: 42 } as never));
  let owner: ReturnType<typeof profileOwner> | undefined;
  const route = routeTerminalHelper(
    { enabled: () => true, owners: () => ({ get: async () => owner }) as never },
    native,
  );
  await Effect.runPromise(route({ ...input, shellLaunch: profileLaunch() }));
  owner = { ...profileOwner(), target, connectionId: "ssh-owner:1" };
  await Effect.runPromise(route(input));
  expect(native).toHaveBeenCalledTimes(2);
});
