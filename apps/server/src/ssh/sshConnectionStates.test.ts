import { afterEach, describe, expect, it, vi } from "vitest";

import {
  descriptorRuntimeId,
  markSshTargetsDisconnected,
  markSshTargetsReconnecting,
  publishSshRuntimePhase,
  publishSshTargetPhase,
  reconnectingSshTargets,
  resetSshConnectionStatesForTest,
  sshConnectionSnapshot,
  sshRuntimePhase,
  subscribeSshConnectionStates,
  tagDescriptorRuntimeId,
  type SshConnectionStateEvent,
} from "./sshConnectionStates.ts";
import { reprobeSshTargetsOnOwner } from "./sshConnectionStates.owner.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { SshOwnerTargetRefusal } from "./sshOwnerProductionTargets.ts";

afterEach(() => {
  vi.useRealTimers();
  resetSshConnectionStatesForTest();
});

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

  it("gives a runtime id first used after its host connected the host's current state", () => {
    tagDescriptorRuntimeId({ targetId: "box" }, "ssh:box");
    publishSshTargetPhase("box", { phase: "connected" });
    const seen: SshConnectionStateEvent[] = [];
    subscribeSshConnectionStates((event) => seen.push(event));
    // The gate is already connected, so no transition follows for the second id.
    tagDescriptorRuntimeId({ targetId: "box" }, "ssh:host=box&user=dev");
    tagDescriptorRuntimeId({ targetId: "box" }, "ssh:host=box&user=dev");
    expect(seen.map((e) => [e.executionTargetId, e.phase])).toEqual([
      ["ssh:host=box&user=dev", "connected"],
    ]);
    expect(sshRuntimePhase("ssh:host=box&user=dev")).toBe("connected");
    // A host with no published state yet gives a new id nothing to inherit.
    tagDescriptorRuntimeId({ targetId: "fresh" }, "ssh:fresh");
    expect(sshRuntimePhase("ssh:fresh")).toBeUndefined();
  });

  it("lets a new id inherit the newest sibling state over its own older one", () => {
    vi.useFakeTimers({ now: 1_000 });
    // A failed manual reconnect left this id disconnected before it was ever recorded.
    publishSshRuntimePhase("ssh:host=box&user=dev", { phase: "disconnected", reason: "x" });
    vi.setSystemTime(2_000);
    tagDescriptorRuntimeId({ targetId: "box" }, "ssh:box");
    vi.setSystemTime(3_000);
    publishSshTargetPhase("box", { phase: "connected" });
    vi.setSystemTime(4_000);
    tagDescriptorRuntimeId({ targetId: "box" }, "ssh:host=box&user=dev");
    expect(sshRuntimePhase("ssh:host=box&user=dev")).toBe("connected");
    // Its own state wins when it is the newer one.
    publishSshRuntimePhase("ssh:host=box&user=ops", { phase: "disconnected" });
    tagDescriptorRuntimeId({ targetId: "box" }, "ssh:host=box&user=ops");
    expect(sshRuntimePhase("ssh:host=box&user=ops")).toBe("disconnected");
  });

  it("copies a sign-in prompt with its details and inherits nothing past the id cap", () => {
    tagDescriptorRuntimeId({ targetId: "box" }, "ssh:box");
    const promptDetails = { kind: "password" } as never;
    publishSshTargetPhase("box", { phase: "needsCredential", prompt: "p", promptDetails });
    tagDescriptorRuntimeId({ targetId: "box" }, "ssh:host=box&auth=password");
    const copied = sshConnectionSnapshot().find(
      (e) => e.executionTargetId === "ssh:host=box&auth=password",
    );
    expect(copied).toMatchObject({ phase: "needsCredential", prompt: "p", promptDetails });
    for (let index = 0; index < 14; index += 1)
      tagDescriptorRuntimeId({ targetId: "box" }, `ssh:host=box&n=${index}`);
    tagDescriptorRuntimeId({ targetId: "box" }, "ssh:host=box&n=overflow");
    expect(sshRuntimePhase("ssh:host=box&n=13")).toBe("needsCredential");
    expect(sshRuntimePhase("ssh:host=box&n=overflow")).toBeUndefined();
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
