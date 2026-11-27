import { Schema } from "effect";
import { SshProxyApprovalChallenge } from "@bigbud/contracts/server/server.sshProxyApproval";

/** Must match the server's `SSH_PROXY_APPROVAL_REQUIRED_PREFIX` (sshOwnerProductionProxyApproval). */
const PREFIX = "SSH command approval is required: ";

/**
 * U27 step 4: an SSH config command (ProxyCommand or Match exec) awaiting approval travels
 * through the existing SSH setup-error flow, like host trust, never as a credential.
 */
export function getSshProxyApprovalChallenge(
  message: string | null | undefined,
): SshProxyApprovalChallenge | null {
  if (!message?.startsWith(PREFIX)) return null;
  try {
    return Schema.decodeUnknownSync(SshProxyApprovalChallenge)(
      JSON.parse(message.slice(PREFIX.length)),
    );
  } catch {
    return null;
  }
}

export function describeSshProxyApprovalKind(challenge: SshProxyApprovalChallenge): string {
  return challenge.kind === "match-exec" ? "Match exec" : "ProxyCommand";
}
