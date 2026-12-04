import { SshOwnerClientOwnerError } from "../ssh/sshOwnerClient.codec.wire.ts";

export type RemoteAgentRetryFailureCategory =
  | "authentication"
  | "host-key"
  | "network"
  | "agent-unavailable";

export const REMOTE_AGENT_RETRY_FAILURE_MESSAGES: Record<RemoteAgentRetryFailureCategory, string> =
  {
    authentication: "SSH authentication is required. Authenticate with the host, then retry.",
    "host-key": "SSH host verification is required. Verify the host key, then retry.",
    network: "The configured remote agent could not be reached. Check the network and retry.",
    "agent-unavailable":
      "The configured remote agent is unavailable. Existing terminals were not changed.",
  };

/** Classifies only; callers must show the fixed category message, never this raw detail. */
export function remoteAgentRetryFailureCategory(cause: unknown): RemoteAgentRetryFailureCategory {
  const messages: string[] = [];
  let current = cause;
  for (let depth = 0; depth < 8 && current !== undefined && current !== null; depth += 1) {
    if (current instanceof SshOwnerClientOwnerError) {
      if (current.code === "authRequired") return "authentication";
      if (current.code === "hostKeyChanged") return "host-key";
      if (
        current.code === "targetDisconnected" ||
        current.code === "transportLost" ||
        current.code === "ownerUnavailable" ||
        current.code === "targetUnreachableTimedOut" ||
        current.code === "targetUnreachableRefused" ||
        current.code === "targetUnreachableNoRoute" ||
        current.code === "connectionTimedOut"
      )
        return "network";
    }
    if (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    } else break;
  }
  const detail = messages.join(" ");
  if (/host key|host identification|known_hosts|host verification/i.test(detail)) return "host-key";
  if (/permission denied|authentication|passphrase|password|credential/i.test(detail))
    return "authentication";
  if (
    /timed? ?out|unreachable|network|connection refused|connection reset|no route|could not resolve hostname/i.test(
      detail,
    )
  )
    return "network";
  return "agent-unavailable";
}
