import { afterEach, describe, expect, it } from "vitest";

import {
  descriptorRuntimeId,
  markSshTargetsDisconnected,
  markSshTargetsReconnecting,
  publishSshTargetPhase,
  reconnectingSshTargets,
  resetSshConnectionStatesForTest,
  sshConnectionSnapshot,
  subscribeSshConnectionStates,
  tagDescriptorRuntimeId,
  type SshConnectionStateEvent,
} from "./sshConnectionStates.ts";
import { reprobeSshTargetsOnOwner } from "./sshConnectionStates.owner.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { SshOwnerTargetRefusal } from "./sshOwnerProductionTargets.ts";

afterEach(() => resetSshConnectionStatesForTest());

describe("published SSH connection states", () => {
  it("publishes one state per runtime id the descriptor serves, deduplicated", () => {
    const seen: SshConnectionStateEvent[] = [];
    subscribeSshConnectionStates((event) => seen.push(event));
    const alias = { targetId: "box" };
    tagDescriptorRuntimeId(alias, "ssh:box");
    tagDescriptorRuntimeId({ targetId: "box" }, "ssh:host=box&auth=password");
    publishSshTargetPhase("box", { phase: "connecting" });
    publishSshTargetPhase("box", { phase: "connecting" });
    publishSshTargetPhase("box", { phase: "idle" });
    publishSshTargetPhase("box", { phase: "connected" });
    expect(seen.map((e) => [e.executionTargetId, e.phase])).toEqual([
      ["ssh:box", "connecting"],
      ["ssh:host=box&auth=password", "connecting"],
      ["ssh:box", "connected"],
      ["ssh:host=box&auth=password", "connected"],
    ]);
    expect(descriptorRuntimeId(alias)).toBe("ssh:box");
  });

  it("moves usable targets to reconnecting on owner loss, then disconnected if none returns", () => {
    tagDescriptorRuntimeId({ targetId: "a" }, "ssh:a");
    tagDescriptorRuntimeId({ targetId: "b" }, "ssh:b");
    publishSshTargetPhase("a", { phase: "connected" });
    publishSshTargetPhase("b", { phase: "needsCredential", reason: "credentialRequired" });
    markSshTargetsReconnecting();
    expect(reconnectingSshTargets()).toEqual(["ssh:a"]);
    markSshTargetsDisconnected();
    expect(sshConnectionSnapshot().map((e) => [e.executionTargetId, e.phase])).toEqual([
      ["ssh:b", "needsCredential"],
      ["ssh:a", "disconnected"],
    ]);
  });

  it("a re-probe that fails on the new owner settles the host with a reason (never stuck)", async () => {
    tagDescriptorRuntimeId({ targetId: "a" }, "ssh:a");
    tagDescriptorRuntimeId({ targetId: "b" }, "ssh:b");
    publishSshTargetPhase("a", { phase: "connected" });
    publishSshTargetPhase("b", { phase: "connected" });
    markSshTargetsReconnecting();
    const probed: string[] = [];
    await reprobeSshTargetsOnOwner(
      {
        target: (descriptor) =>
          ({
            targetId: descriptor.targetId,
            listRemoteFolders: async () => {
              probed.push(descriptor.targetId);
              throw new SshOwnerClientOwnerError("ownerUnavailable");
            },
          }) as never,
      },
      async (id) => {
        if (id === "ssh:b") throw new SshOwnerTargetRefusal("config-refused");
        return { targetId: id.slice(4) };
      },
      1,
    );
    expect(probed).toEqual(["a"]);
    expect(sshConnectionSnapshot().map((e) => [e.executionTargetId, e.phase, e.reason])).toEqual([
      ["ssh:a", "disconnected", "ownerUnavailable"],
      ["ssh:b", "disconnected", "targetRefused:config-refused"],
    ]);
  });
});
