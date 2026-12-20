import { Effect } from "effect";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { makeProductionScopedWorkspaceOwner } from "../remote-agent/remoteAgentConnection.owner.production.ts";
import { remoteAgentOwnerSelection } from "../remote-agent/remoteAgentControl.selection.ts";
import type { OpenWorkspaceChild } from "./WorkspaceRemoteChildren.ts";
import { readRemoteAgentRegistryReadOnly } from "../remote-agent/remoteAgentReadOnlyStatus.ts";
import { readyRemoteAgentStableSelection } from "../remote-agent/remoteAgentAdmission.selection.ts";
import { remoteAgentBuildId, remoteAgentRuntimeEqual } from "../remote-agent/remoteAgentRuntime.ts";
import type { WorkspaceRemoteParent } from "./WorkspaceRemoteLease.ts";
import type { RemoteAgentRegistry } from "../remote-agent/remoteAgentInstall.registry.ts";

/** The active supervisor authenticates the epoch. Require the exact signed runtime,
 * durable admission, launch generation and connection pin in the owner's registry too. */
export function isWorkspaceRuntimePinned(
  parent: WorkspaceRemoteParent,
  registry: RemoteAgentRegistry | null,
) {
  if (!registry || registry.removal || registry.currentConnectionId !== parent.connectionId)
    return false;
  const id = remoteAgentBuildId(parent.runtime);
  const ready = readyRemoteAgentStableSelection(registry, registry.current);
  if (!ready || ready.buildId !== id || ready.epoch !== parent.agentEpoch) return false;
  const build = registry.builds.find((record) => record.id === id);
  const launches = registry.launches.filter(
    (record) => record.buildId === id && record.phase !== "proven-dead",
  );
  return (
    !!build &&
    remoteAgentRuntimeEqual(build.runtime, parent.runtime) &&
    launches.length === 1 &&
    launches[0]?.id === parent.runtime.generation &&
    registry.admissions.some(
      (entry) =>
        entry.id === parent.connectionId &&
        entry.phase === "ready" &&
        entry.buildId === id &&
        entry.epoch === parent.agentEpoch,
    ) &&
    registry.pins.some(
      (pin) => pin.buildId === id && pin.owner === `connection:${parent.connectionId}`,
    ) &&
    !registry.retirementReservations.some(
      (entry) => entry.buildId === id && entry.phase !== "failed",
    )
  );
}

/** Never route through the general proxy owner, a new SSH login or a bootstrap recipe. */
export const openWorkspaceChild: OpenWorkspaceChild = async (executionTargetId, parent, signal) => {
  const selection = remoteAgentOwnerSelection();
  const registration = selection.owner();
  if (!registration || !parent.current()) throw new Error("Workspace owner unavailable");
  const epoch = Buffer.from(registration.handle.ownerEpoch);
  const current = () =>
    selection.owner() === registration &&
    registration.handle.state() === "open" &&
    registration.handle.capabilities?.has("workspace.scopedLease") === true &&
    epoch.equals(registration.handle.ownerEpoch);
  if (!epoch.length || !current()) throw new Error("Workspace owner changed");
  signal.throwIfAborted();
  const registry = await readRemoteAgentRegistryReadOnly(executionTargetId);
  signal.throwIfAborted();
  if (!isWorkspaceRuntimePinned(parent, registry) || !current())
    throw new Error("Workspace admission changed");
  await Effect.runPromise(parent.check(), { signal });
  if (!parent.current() || !current()) throw new Error("Workspace parent changed");
  const owner = makeProductionScopedWorkspaceOwner({
    owner: () => (parent.current() && current() ? registration : undefined),
  });
  const connection = await RemoteAgentConnection.ssh({
    executionTargetId,
    runtime: parent.runtime,
    owner,
    signal,
    timeoutMs: 10000,
  });
  return { connection, current };
};
