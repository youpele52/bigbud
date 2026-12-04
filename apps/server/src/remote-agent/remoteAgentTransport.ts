import { parseSshExecutionTarget, parseSshExecutionTransport } from "../ssh/sshExecutionTarget.ts";

/**
 * Pure SSH transport selection (no connection, composition or process modules), so routing
 * decisions in Git, terminal and shell-profile code can share it without loading clients.
 *
 * @module remoteAgentTransport
 */

export type RemoteAgentTransport = "agent" | "direct-ssh";

/** The process default for legacy target IDs without a `transport` parameter. */
export function processRemoteAgentTransport(
  environment: NodeJS.ProcessEnv = process.env,
): RemoteAgentTransport {
  const requested = environment.BIGBUD_REMOTE_AGENT_TRANSPORT?.trim();
  if (requested && requested !== "agent" && requested !== "direct-ssh") {
    throw new Error("BIGBUD_REMOTE_AGENT_TRANSPORT must be either 'agent' or 'direct-ssh'.");
  }
  return requested === "direct-ssh" ? "direct-ssh" : "agent";
}

/** Resolve a project transport while retaining the process setting for legacy target IDs. */
export function resolveRemoteAgentTransport(
  executionTargetId: string | null | undefined,
  environment: NodeJS.ProcessEnv = process.env,
): RemoteAgentTransport {
  return parseSshExecutionTransport(executionTargetId) ?? processRemoteAgentTransport(environment);
}

export function isRemoteAgentExecutionTarget(
  executionTargetId: string | null | undefined,
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    parseSshExecutionTarget(executionTargetId) !== null &&
    resolveRemoteAgentTransport(executionTargetId, environment) === "agent"
  );
}

/**
 * A direct (non-agent) SSH target: the transport every direct-SSH owner path (terminal, shell
 * profiles, workspace Git) selects. The single rule shared by every such routing decision.
 */
export function isDirectSshExecutionTarget(
  executionTargetId: string | null | undefined,
  environment: NodeJS.ProcessEnv = process.env,
): executionTargetId is string {
  return (
    parseSshExecutionTarget(executionTargetId) !== null &&
    !isRemoteAgentExecutionTarget(executionTargetId, environment)
  );
}
