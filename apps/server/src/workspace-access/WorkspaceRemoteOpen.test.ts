import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import * as production from "../remote-agent/remoteAgentConnection.owner.production.ts";
import * as selection from "../remote-agent/remoteAgentControl.selection.ts";
import type { SshOwnerProductionRegistration } from "../ssh/sshOwnerProductionRegistry.ts";
import { fixture, target, runtime } from "./WorkspaceRemote.fixture.ts";
import { makeWorkspaceRemoteLease } from "./WorkspaceRemoteLease.ts";
import { openWorkspaceChild } from "./WorkspaceRemoteOpen.ts";
import * as status from "../remote-agent/remoteAgentReadOnlyStatus.ts";
import {
  emptyRemoteAgentRegistry,
  type RemoteAgentRegistry,
} from "../remote-agent/remoteAgentInstall.registry.ts";
import { remoteAgentBuildId } from "../remote-agent/remoteAgentRuntime.ts";

const id = remoteAgentBuildId(runtime);
const registry: RemoteAgentRegistry = {
  ...emptyRemoteAgentRegistry(),
  current: id,
  currentConnectionId: "conn-1",
  builds: [
    { id, runtime, health: "healthy", promotion: 1, binary: "present", authenticated: true },
  ],
  pins: [{ owner: "connection:conn-1", buildId: id }],
  launches: [{ id: runtime.generation, buildId: id, phase: "ready", epoch: "epoch-1" }],
  admissions: [{ id: "conn-1", buildId: id, phase: "ready", epoch: "epoch-1" }],
};

it("uses only the production scoped owner with the exact installed runtime and a held current owner epoch", async () => {
  const { pool, openChild, selected } = fixture();
  await pool.get(target);
  const parent = await Effect.runPromise(
    makeWorkspaceRemoteLease({ getBinding: selected }, () => pool)(target),
  );
  const readRegistry = vi
    .spyOn(status, "readRemoteAgentRegistryReadOnly")
    .mockResolvedValue(registry);
  const { connection } = await openChild();
  let registration: SshOwnerProductionRegistration | undefined;
  const deps = vi
    .spyOn(selection, "remoteAgentOwnerSelection")
    .mockReturnValue({ owner: () => registration });
  const scoped = vi.spyOn(production, "makeProductionScopedWorkspaceOwner");
  const general = vi.spyOn(production, "makeProductionRemoteAgentProxyOwner");
  const ssh = vi.spyOn(RemoteAgentConnection, "ssh").mockResolvedValue(connection);
  const signal = new AbortController().signal;
  try {
    await expect(openWorkspaceChild(target, parent, signal)).rejects.toThrow();
    expect(ssh).not.toHaveBeenCalled();
    const epoch = new Uint8Array(32).fill(1);
    const capabilities = new Set<string>();
    registration = {
      handle: { state: () => "open", ownerEpoch: epoch, capabilities },
    } as unknown as SshOwnerProductionRegistration;
    await expect(openWorkspaceChild(target, parent, signal)).rejects.toThrow();
    expect(readRegistry).not.toHaveBeenCalled();
    capabilities.add("workspace.scopedLease");
    const mismatches: (RemoteAgentRegistry | null)[] = [
      null,
      { ...registry, pins: [] },
      { ...registry, currentConnectionId: "other" },
      {
        ...registry,
        admissions: registry.admissions.map((admission) => ({ ...admission, epoch: "stale" })),
      },
      { ...registry, launches: registry.launches.map((launch) => ({ ...launch, epoch: "stale" })) },
      {
        ...registry,
        builds: [{ ...registry.builds[0]!, runtime: { ...runtime, sha256: "b".repeat(64) } }],
      },
    ];
    for (const mismatch of mismatches) {
      readRegistry.mockResolvedValueOnce(mismatch);
      await expect(openWorkspaceChild(target, parent, signal)).rejects.toThrow();
    }
    expect(ssh).not.toHaveBeenCalled();
    const child = await openWorkspaceChild(target, parent, signal);
    expect(child.current()).toBe(true);
    expect(child.connection).toBe(connection);
    expect(scoped).toHaveBeenCalledTimes(1);
    expect(general).not.toHaveBeenCalled();
    expect(ssh).toHaveBeenCalledWith({
      executionTargetId: target,
      runtime,
      signal,
      owner: scoped.mock.results[0]?.value,
      timeoutMs: 10000,
    });
    epoch[0] = 2;
    expect(child.current()).toBe(false);
    expect(scoped.mock.calls[0]?.[0].owner()).toBeUndefined();
    pool.close(target);
    await expect(openWorkspaceChild(target, parent, signal)).rejects.toThrow();
    expect(ssh).toHaveBeenCalledTimes(1);
  } finally {
    readRegistry.mockRestore();
    ssh.mockRestore();
    scoped.mockRestore();
    general.mockRestore();
    deps.mockRestore();
    pool.closeAll();
  }
});
