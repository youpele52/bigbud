import type { ServerRemoteAgentRuntimeSummary } from "@bigbud/contracts/server/server.ts";

import type { AppCheckStatus } from "../../lib/checkStatus";
import { resolveWorkspaceExecutionTargetId } from "../../lib/providerExecutionTargets";
import type { Project } from "../../models/types";
import { sshHostKey } from "../remote/SshHostDisplayName.logic";
import { parseRemoteExecutionTarget } from "../sidebar/Sidebar.remoteWorkspaces.logic";

/** Connection evidence the Settings card reads from the remote access store; never opens SSH. */
export interface RemoteAgentHostConnectionState {
  readonly disconnectedExecutionTargetIds: Readonly<Record<string, true>>;
  readonly verifiedExecutionTargetIds: Readonly<Record<string, true>>;
  readonly executionTargetChecks: Readonly<Record<string, { readonly status: AppCheckStatus }>>;
  readonly remoteConnections: Readonly<Record<string, ServerRemoteAgentRuntimeSummary>>;
}

export interface RemoteAgentHost {
  /** Saved workspace execution target (agent or Direct SSH). */
  readonly target: string;
  readonly hostName: string;
  readonly hostLabel: string;
  readonly transport: "agent" | "direct-ssh";
  readonly projects: ReadonlyArray<Project>;
  readonly connected: boolean;
  /** SSH verified in this app session; saved verification is not persisted across restarts. */
  readonly hasConnectedOverSsh: boolean;
  readonly agentVersion: string | null;
}

function hostLabel(target: string): string {
  const parsed = parseRemoteExecutionTarget(target);
  if (!parsed) return target;
  const destination = parsed.username ? `${parsed.username}@${parsed.host}` : parsed.host;
  return parsed.port ? `${destination}:${parsed.port}` : destination;
}

function isTargetConnected(target: string, state: RemoteAgentHostConnectionState): boolean {
  return (
    state.disconnectedExecutionTargetIds[target] !== true &&
    (state.verifiedExecutionTargetIds[target] === true || target in state.remoteConnections)
  );
}

/**
 * The target a host's actions use when its workspaces were saved with several (agent and Direct
 * SSH, or different auth): a connected one first, then the remote agent, then the stable order.
 */
function representativeTarget(
  targets: ReadonlyArray<string>,
  state: RemoteAgentHostConnectionState,
): string {
  const rank = (target: string) =>
    (isTargetConnected(target, state) ? 0 : 2) +
    (parseRemoteExecutionTarget(target)?.remoteTransport === "agent" ? 0 : 1);
  return targets.toSorted(
    (left, right) => rank(left) - rank(right) || left.localeCompare(right),
  )[0]!;
}

/**
 * Every saved remote host exactly once, keyed by `user@host:port` (the SSH config alias for alias
 * targets) across every target form its workspaces use. Connected hosts come first, then by host
 * name; disconnected hosts sort last.
 */
export function buildRemoteAgentHosts(
  projects: ReadonlyArray<Project>,
  state: RemoteAgentHostConnectionState,
): RemoteAgentHost[] {
  const byHost = new Map<string, { targets: Set<string>; projects: Project[] }>();
  for (const project of projects) {
    if (project.deletingAt) continue;
    const target = resolveWorkspaceExecutionTargetId(project);
    const key = target ? sshHostKey(target) : null;
    if (!target || key === null) continue;
    const entry = byHost.get(key) ?? { targets: new Set<string>(), projects: [] };
    entry.targets.add(target);
    entry.projects.push(project);
    byHost.set(key, entry);
  }
  const hosts = [...byHost.values()].map((entry): RemoteAgentHost => {
    const targets = [...entry.targets];
    const target = representativeTarget(targets, state);
    const parsed = parseRemoteExecutionTarget(target)!;
    const verified =
      state.verifiedExecutionTargetIds[target] === true ||
      state.executionTargetChecks[target]?.status === "verified";
    return {
      target,
      hostName: parsed.host,
      hostLabel: hostLabel(target),
      transport: parsed.remoteTransport,
      projects: entry.projects,
      connected: targets.some((candidate) => isTargetConnected(candidate, state)),
      hasConnectedOverSsh: verified,
      agentVersion: state.remoteConnections[target]?.currentVersion ?? null,
    };
  });
  return hosts.toSorted(
    (left, right) =>
      Number(right.connected) - Number(left.connected) ||
      left.hostName.localeCompare(right.hostName) ||
      left.hostLabel.localeCompare(right.hostLabel) ||
      left.target.localeCompare(right.target),
  );
}

export type RemoteAgentHostStatus =
  | { readonly kind: "version"; readonly version: string }
  | { readonly kind: "not-installed" }
  | { readonly kind: "not-checked" };

/** Read-only status: the connected agent version, a removal this session, or unknown. */
export function remoteAgentHostStatus(
  host: RemoteAgentHost,
  removedThisSession: boolean,
): RemoteAgentHostStatus {
  if (removedThisSession) return { kind: "not-installed" };
  if (host.agentVersion) return { kind: "version", version: host.agentVersion };
  return { kind: "not-checked" };
}

export function remoteAgentHostStatusLabel(status: RemoteAgentHostStatus): string {
  switch (status.kind) {
    case "version":
      return `Agent ${status.version}`;
    case "not-installed":
      return "Not installed";
    case "not-checked":
      return "Not checked";
  }
}
