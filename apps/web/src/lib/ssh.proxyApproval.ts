import { Schema } from "effect";
import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import { SshProxyApprovalChallenge } from "@bigbud/contracts/server/server.sshProxyApproval";

/** Older servers' `SSH_PROXY_APPROVAL_REQUIRED_PREFIX` (sshOwnerProductionProxyApproval). */
const PREFIX = "SSH command approval is required: ";

/**
 * U27 step 4: an SSH config command (ProxyCommand or Match exec) awaiting approval travels
 * through the existing SSH setup-error flow, like host trust, never as a credential.
 */
export function getSshProxyApprovalChallenge(
  message: string | null | undefined,
  details?: SshErrorDetails | null,
): SshProxyApprovalChallenge | null {
  // The structured detail wins; older servers appended the challenge JSON to the text.
  if (details?.proxyApproval) return details.proxyApproval;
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
