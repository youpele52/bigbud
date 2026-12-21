import { isRemoteExecutionTargetId } from "@bigbud/contracts/core/baseSchemas.ts";
import { BUILT_IN_CHATS_PROJECT_ID } from "@bigbud/contracts/constants/project.constant.ts";

import { isRemoteAgentExecutionTarget } from "../../remote-agent/remoteAgentTransport.ts";
import { formatSshDestination, parseSshExecutionTarget } from "../../ssh/sshExecutionTarget.ts";
import type { RuntimeMode } from "../../startup/config.ts";
import { resolveWorkspaceExecutionTargetId } from "../../workspace-target/workspaceTarget.ts";
import { encodeUntrustedText } from "../../workspace-access/untrustedText.ts";

export const PROJECT_REACHABILITY = {
  noFolder: "No folder recorded",
  isolated: "Not directly readable in this isolated session",
  readable: "Readable with your own tools at the path shown (normal approvals apply)",
  unreachable: "Not reachable from this thread (different host)",
} as const;

export type ProjectReachability = (typeof PROJECT_REACHABILITY)[keyof typeof PROJECT_REACHABILITY];

/** Where the current turn runs: everything `describeProjectLocation` compares a project to. */
export interface ProjectLocationContext {
  readonly currentProjectId: string;
  /** Provider runtime target of the session that receives this turn. */
  readonly providerRuntimeExecutionTargetId: string;
  /** Workspace target of the current thread. */
  readonly threadWorkspaceExecutionTargetId: string;
  readonly isolated: boolean;
  readonly serverMode: RuntimeMode;
  readonly hostname: string;
  /** Process environment for the remote-agent transport default; tests pass their own. */
  readonly environment?: NodeJS.ProcessEnv;
}

export interface ProjectLocationSubject {
  readonly id: string;
  readonly workspaceRoot: string | null;
  readonly workspaceExecutionTargetId?: string | null | undefined;
  readonly executionTargetId?: string | null | undefined;
}

export interface ProjectLocation {
  readonly location: "local" | "remote";
  readonly host: string;
  /** Absolute root on that host, or null when no folder is recorded. */
  readonly path: string | null;
  readonly reachability: ProjectReachability;
  readonly currentProject: boolean;
}

function viaRemoteAgent(targetId: string, environment: NodeJS.ProcessEnv | undefined): boolean {
  try {
    return isRemoteAgentExecutionTarget(targetId, environment);
  } catch {
    // An invalid transport setting is reported where the transport is used, not in context.
    return false;
  }
}

function describeHost(targetId: string, context: ProjectLocationContext): string {
  if (!isRemoteExecutionTargetId(targetId))
    return context.serverMode === "desktop"
      ? `this computer (${context.hostname})`
      : `the bigbud server's machine (${context.hostname})`;
  const ssh = parseSshExecutionTarget(targetId);
  if (!ssh) return `execution target ${targetId}`;
  const destination = `SSH · ${formatSshDestination(ssh)}${ssh.port ? `:${ssh.port}` : ""}`;
  return viaRemoteAgent(targetId, context.environment)
    ? `${destination} via bigbud remote agent`
    : destination;
}

/**
 * Where a project's files live and whether this turn can read them. Readable only when the
 * session runtime, the thread's workspace and the project's workspace share one target in a
 * non-isolated session; every other case fails safe as not reachable.
 */
export function describeProjectLocation(
  project: ProjectLocationSubject,
  context: ProjectLocationContext,
): ProjectLocation {
  const targetId = resolveWorkspaceExecutionTargetId(project);
  const builtInChats = project.id === BUILT_IN_CHATS_PROJECT_ID;
  const path = builtInChats ? null : (project.workspaceRoot?.trim() ?? "") || null;
  const reachability: ProjectReachability =
    path === null
      ? PROJECT_REACHABILITY.noFolder
      : context.isolated
        ? PROJECT_REACHABILITY.isolated
        : context.providerRuntimeExecutionTargetId === context.threadWorkspaceExecutionTargetId &&
            context.threadWorkspaceExecutionTargetId === targetId
          ? PROJECT_REACHABILITY.readable
          : PROJECT_REACHABILITY.unreachable;
  return {
    location: isRemoteExecutionTargetId(targetId) ? "remote" : "local",
    host: describeHost(targetId, context),
    path,
    reachability,
    currentProject: project.id === context.currentProjectId,
  };
}

/** `"name" (id) · location · "host" · "path" · reachability` with user-derived text encoded. */
export function formatProjectLocationLine(
  project: ProjectLocationSubject & { readonly title: string },
  location: ProjectLocation,
): string {
  return [
    `${encodeUntrustedText(project.title)} (${encodeUntrustedText(project.id)})`,
    location.location,
    encodeUntrustedText(location.host),
    location.path === null ? "no folder recorded" : encodeUntrustedText(location.path),
    location.reachability,
    ...(location.currentProject ? ["this thread's own project"] : []),
  ].join(" · ");
}
