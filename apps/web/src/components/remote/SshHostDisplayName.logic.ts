import { resolveWorkspaceExecutionTargetId } from "../../lib/providerExecutionTargets";
import type { Project } from "../../models/types";
import {
  deriveProjectTitleFromCwd,
  getRemoteWorkspaceTargetLabel,
  parseRemoteExecutionTarget,
} from "../sidebar/Sidebar.remoteWorkspaces.logic";

/** The fields a host name is resolved from; a subset of `Project`. */
export type SshHostDisplayNameProject = Pick<
  Project,
  "name" | "cwd" | "deletingAt" | "workspaceExecutionTargetId" | "executionTargetId"
>;

/** One SSH host regardless of transport, auth or key: `user@host:port` (port 22 by default), where
 * `host` is the SSH config alias for alias targets. */
export function sshHostKey(executionTargetId: string | null | undefined): string | null {
  const parsed = parseRemoteExecutionTarget(executionTargetId);
  if (!parsed) return null;
  return `${parsed.username ?? ""}@${parsed.host.toLowerCase()}:${parsed.port || "22"}`;
}

/**
 * The display name the user typed for a workspace: its title, unless that is the title bigbud
 * generates when Display name is left blank (`folder (user@host)`).
 */
function explicitDisplayName(project: SshHostDisplayNameProject, target: string): string | null {
  const name = project.name.trim();
  if (!name) return null;
  const label = getRemoteWorkspaceTargetLabel(target);
  const generated = label ? `${deriveProjectTitleFromCwd(project.cwd ?? "")} (${label})` : null;
  return name === generated ? null : name;
}

/**
 * The name to show for an SSH host. bigbud keeps no host-level name, so it comes from the
 * Display name of the saved remote workspaces on the same `user@host:port`: the one name they
 * share, or null when none has one or they differ (callers then fall back to the SSH config alias,
 * then `user@host`). Deterministic and independent of workspace order.
 */
export function resolveSshHostDisplayName(
  executionTargetId: string | null | undefined,
  projects: ReadonlyArray<SshHostDisplayNameProject>,
): string | null {
  const key = sshHostKey(executionTargetId);
  if (key === null) return null;
  const names = new Set<string>();
  for (const project of projects) {
    if (project.deletingAt) continue;
    const target = resolveWorkspaceExecutionTargetId(project);
    if (!target || sshHostKey(target) !== key) continue;
    const name = explicitDisplayName(project, target);
    if (name) names.add(name);
  }
  return names.size === 1 ? [...names][0]! : null;
}
