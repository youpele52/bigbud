import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transition = vi.hoisted(() => vi.fn());
vi.mock("../ssh/sshOwnerProductionPicker.ts", () => ({
  transitionProductionTarget: transition,
  resetProductionTargetConnection: vi.fn(async () => undefined),
}));

import {
  connectExecutionTargetEffect,
  disconnectExecutionTargetEffect,
} from "./wsRemoteConnection.ts";
import { reopenProductionOwnerTarget } from "./wsRemoteConnection.owner.ts";
import { makeRemoteDisconnectSteps } from "./wsRemoteConnection.steps.ts";
import {
  configureSshTargetDisconnects,
  isSshTargetDisconnected,
  listDisconnectedSshTargets,
  type SshTargetDisconnectStore,
} from "../ssh/sshTargetDisconnects.ts";
import { SshOwnerTargetRefusal } from "../ssh/sshOwnerProductionTargets.ts";

/** A Direct SSH workspace on an SSH-config alias: the owner records it as the bare alias. */
const alias = "H2-Atlas-prod";
const target = `ssh:host=${alias}&auth=ssh-key&transport=direct-ssh`;

function sqliteLikeStore(rows: Set<string>) {
  return {
    persist: vi.fn(async (id: string) => {
      rows.add(id);
    }),
    remove: vi.fn(async (id: string) => {
      rows.delete(id);
    }),
  } satisfies SshTargetDisconnectStore;
}

beforeEach(() => {
  transition.mockReset();
  transition.mockResolvedValue({ executionTargetId: target, disconnected: false });
});
afterEach(() => configureSshTargetDisconnects(undefined, []));

describe("Connect after Disconnect reopens the SSH owner", () => {
  it("sends the owner disconnect, then the owner connect before clearing the flag", async () => {
    const rows = new Set<string>();
    const store = sqliteLikeStore(rows);
    configureSshTargetDisconnects(store, []);
    const steps = makeRemoteDisconnectSteps({
      providerService: { listSessions: () => Effect.succeed([]), stopSession: () => Effect.void },
      terminalManager: { close: () => Effect.void },
      usesRemoteAgentPty: () => false,
      disconnectRemoteAgent: () => undefined,
      forgetMonitorTarget: () => undefined,
    });
    // The owner records its own disconnect under the alias in the same table.
    transition.mockImplementation(async (_id: string, action: string) => {
      if (action === "disconnect") rows.add(alias);
      else rows.delete(alias);
      return { executionTargetId: target, disconnected: action === "disconnect" };
    });

    await Effect.runPromise(disconnectExecutionTargetEffect({ executionTargetId: target }, steps));
    expect(rows).toEqual(new Set([target, alias]));
    const order: string[] = [];
    store.remove.mockImplementation(async (id: string) => {
      order.push(`remove:${id}`);
      rows.delete(id);
    });
    transition.mockImplementation(async (_id: string, action: string) => {
      order.push(`owner:${action}:${isSshTargetDisconnected(target)}`);
      rows.delete(alias);
      return { executionTargetId: target, disconnected: false };
    });

    await expect(
      Effect.runPromise(connectExecutionTargetEffect({ executionTargetId: target }, () => {})),
    ).resolves.toEqual({ executionTargetId: target, disconnected: false });

    expect(order).toEqual(["owner:connect:true", `remove:${target}`]);
    expect(transition).toHaveBeenCalledWith(target, "connect");
    expect(rows.size).toBe(0);
    expect(isSshTargetDisconnected(target)).toBe(false);
  });

  it("self-heals a leftover owner alias row: Connect reopens the owner and clears the row", async () => {
    const rows = new Set([alias]);
    const store = sqliteLikeStore(rows);
    configureSshTargetDisconnects(store, rows);
    expect(isSshTargetDisconnected(target)).toBe(true);

    await Effect.runPromise(connectExecutionTargetEffect({ executionTargetId: target }, () => {}));

    expect(transition).toHaveBeenCalledWith(target, "connect");
    expect(store.remove).toHaveBeenCalledWith(alias);
    expect(rows.size).toBe(0);
    expect(listDisconnectedSshTargets()).toEqual([]);
    expect(isSshTargetDisconnected(target)).toBe(false);
  });

  it("never sends the owner a Connect for a target that is not disconnected (Reconnect)", async () => {
    configureSshTargetDisconnects(sqliteLikeStore(new Set()), []);
    const wake = vi.fn();
    await Effect.runPromise(connectExecutionTargetEffect({ executionTargetId: target }, wake));
    expect(transition).not.toHaveBeenCalled();
    expect(wake).toHaveBeenCalledOnce();
  });

  it("stays disconnected on both sides when the owner refuses the Connect", async () => {
    const rows = new Set([target, alias]);
    const store = sqliteLikeStore(rows);
    configureSshTargetDisconnects(store, rows);
    const wake = vi.fn();
    const exit = await Effect.runPromiseExit(
      connectExecutionTargetEffect({ executionTargetId: target }, wake, async () => {
        throw new Error("The SSH owner refused the request.");
      }),
    );
    expect(exit._tag).toBe("Failure");
    expect(JSON.stringify(exit)).toContain("still disconnected");
    expect(store.remove).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
    expect(isSshTargetDisconnected(target)).toBe(true);
  });
});

describe("owner Connect", () => {
  it("skips remote-agent targets, whose disconnect never reached the owner", async () => {
    await reopenProductionOwnerTarget("ssh:host=box&auth=ssh-key&transport=agent");
    expect(transition).not.toHaveBeenCalled();
  });

  it("treats no live owner or an unresolvable target as nothing to reopen", async () => {
    transition.mockRejectedValueOnce(
      Object.assign(new Error("gone"), { code: "ownerUnavailable" }),
    );
    await expect(reopenProductionOwnerTarget(target)).resolves.toBeUndefined();
    transition.mockRejectedValueOnce(new SshOwnerTargetRefusal("config-refused"));
    await expect(reopenProductionOwnerTarget(target)).resolves.toBeUndefined();
  });

  it("surfaces any other owner refusal", async () => {
    transition.mockRejectedValueOnce(
      Object.assign(new Error("denied"), { code: "operationDenied" }),
    );
    await expect(reopenProductionOwnerTarget(target)).rejects.toThrow("denied");
  });
});
